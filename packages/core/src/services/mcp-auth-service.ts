import { createHash, randomBytes } from 'node:crypto';
import type { McpToken, Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { AuthorizationError, type Actor } from '../auth/authorize';
import { asMcpActor } from '../auth/mcp-actor';
import { constantTimeEquals, generateTokenSecret, hashTokenSecret } from '../auth/auth-token';
import { auditActorFields } from '../auth/system-actor';
import { recordAudit } from '../audit/audit-log';
import type { Db } from '../db/types';

const MCP_TOKEN_PREFIX = 'scr_';
const OAUTH_CODE_TTL_MS = 5 * 60 * 1000;
/** How long an app connected through the consent page keeps access. Shown on that page. */
export const OAUTH_TOKEN_TTL_DAYS = 90;
const OAUTH_TOKEN_TTL_SECONDS = OAUTH_TOKEN_TTL_DAYS * 24 * 60 * 60;
const LAST_USED_THROTTLE_MS = 60 * 1000;

export type OAuthErrorCode =
  | 'invalid_request'
  | 'invalid_client'
  | 'invalid_grant'
  | 'unsupported_grant_type'
  | 'access_denied';

export class McpAuthError extends Error {
  readonly code: OAuthErrorCode;

  constructor(message: string, code: OAuthErrorCode = 'invalid_request') {
    super(message);
    this.name = 'McpAuthError';
    this.code = code;
  }
}

export interface McpTokenDTO {
  id: string;
  name: string;
  prefix: string;
  userId: string;
  clientId: string | null;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  createdAt: Date;
}

export type McpTokenAuthResult =
  | {
      ok: true;
      actor: Actor;
      userEmail: string;
      tokenId: string;
    }
  | {
      ok: false;
      reason: 'missing' | 'malformed' | 'not_found' | 'revoked' | 'expired' | 'user_disabled';
    };

export const CreateMcpTokenInputSchema = z.object({
  name: z.string().trim().min(1, 'Token name is required.').max(80),
  expiresInDays: z.number().int().min(1).max(365).optional(),
});

const LOCAL_HTTP_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export const OAuthRedirectUriSchema = z
  .string()
  .url('Redirect URI must be a valid URL.')
  .refine((value) => {
    try {
      const url = new URL(value);
      if (url.hash !== '') return false;
      if (url.protocol === 'https:') return true;
      return url.protocol === 'http:' && LOCAL_HTTP_HOSTS.has(url.hostname);
    } catch {
      return false;
    }
  }, 'Redirect URI must use https (or http on localhost) without a fragment.');

export const OAuthRedirectUrisSchema = z.array(OAuthRedirectUriSchema).min(1).max(10);

export const RegisterOAuthClientSchema = z.object({
  client_name: z.string().trim().min(1).max(120).default('MCP Client'),
  redirect_uris: OAuthRedirectUrisSchema,
});

export const OAuthAuthorizeParamsSchema = z.object({
  response_type: z.literal('code'),
  client_id: z.string().min(1),
  redirect_uri: OAuthRedirectUriSchema,
  code_challenge: z
    .string()
    .min(43)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/, 'Invalid PKCE code_challenge.'),
  code_challenge_method: z.literal('S256'),
  state: z.string().max(512).optional(),
  scope: z.string().max(120).optional(),
});

export type OAuthAuthorizeParams = z.infer<typeof OAuthAuthorizeParamsSchema>;

export const OAuthTokenExchangeSchema = z.object({
  grant_type: z.literal('authorization_code'),
  code: z.string().min(1),
  redirect_uri: OAuthRedirectUriSchema,
  client_id: z.string().min(1),
  code_verifier: z
    .string()
    .min(43)
    .max(128)
    .regex(/^[A-Za-z0-9._~-]+$/, 'Invalid PKCE code_verifier.'),
});

function toMcpTokenDTO(row: McpToken): McpTokenDTO {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    userId: row.userId,
    clientId: row.clientId,
    expiresAt: row.expiresAt,
    lastUsedAt: row.lastUsedAt,
    createdAt: row.createdAt,
  };
}

function makeRawMcpToken(): { rawToken: string; tokenHash: string; prefix: string } {
  const rawToken = `${MCP_TOKEN_PREFIX}${generateTokenSecret()}`;
  return {
    rawToken,
    tokenHash: hashTokenSecret(rawToken),
    prefix: rawToken.slice(0, 12),
  };
}

function computeS256Challenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

/**
 * Create a revocable MCP Bearer token for an authenticated ACTIVE user.
 * The raw `scr_...` secret is returned once; only its SHA-256 hash is stored.
 */
export async function createMcpToken(
  db: PrismaClient,
  actor: Actor,
  input: unknown,
  now: Date = new Date(),
): Promise<{ token: string; record: McpTokenDTO }> {
  const parsed = CreateMcpTokenInputSchema.parse(input);
  const user = await db.user.findUnique({
    where: { id: actor.id },
    select: { id: true, status: true },
  });
  if (!user || user.status !== 'ACTIVE') {
    throw new McpAuthError('Your account must be active to create an MCP token.');
  }

  const { rawToken, tokenHash, prefix } = makeRawMcpToken();
  const expiresAt =
    parsed.expiresInDays !== undefined
      ? new Date(now.getTime() + parsed.expiresInDays * 24 * 60 * 60 * 1000)
      : null;

  const record = await db.$transaction(async (tx) => {
    const created = await tx.mcpToken.create({
      data: {
        name: parsed.name,
        tokenHash,
        prefix,
        userId: user.id,
        expiresAt,
      },
    });
    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'mcp.token.created',
      entityType: 'McpToken',
      entityId: created.id,
      organizationId: actor.organizationId,
      metadata: {
        name: created.name,
        prefix,
        expiresAt: expiresAt?.toISOString() ?? null,
      } as Prisma.InputJsonValue,
    });
    return created;
  });

  return { token: rawToken, record: toMcpTokenDTO(record) };
}

/** List active (non-revoked) MCP tokens belonging to `actor`. */
export async function listUserMcpTokens(db: PrismaClient, actor: Actor): Promise<McpTokenDTO[]> {
  const rows = await db.mcpToken.findMany({
    where: { userId: actor.id, revokedAt: null },
    orderBy: { createdAt: 'desc' },
  });
  return rows.map(toMcpTokenDTO);
}

/** Revoke an MCP token. Allowed for the token owner or an ADMIN of the owner's organisation. */
export async function revokeMcpToken(
  db: PrismaClient,
  actor: Actor,
  tokenId: string,
  now: Date = new Date(),
): Promise<void> {
  const existing = await db.mcpToken.findUnique({
    where: { id: tokenId },
    include: { user: { select: { organizationId: true } } },
  });
  // A token of another organisation's user reads as missing: an ADMIN's reach
  // stops at their own organisation, and its ids must not be probeable.
  if (!existing || existing.user.organizationId !== actor.organizationId) {
    throw new McpAuthError('MCP token not found.');
  }
  if (existing.userId !== actor.id && actor.role !== 'ADMIN') {
    throw new AuthorizationError(actor, 'user.manage');
  }
  if (existing.revokedAt) {
    return;
  }

  await db.$transaction(async (tx) => {
    await tx.mcpToken.update({
      where: { id: tokenId },
      data: { revokedAt: now },
    });
    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'mcp.token.revoked',
      entityType: 'McpToken',
      entityId: tokenId,
      organizationId: existing.user.organizationId,
      metadata: {
        name: existing.name,
        targetUserId: existing.userId,
      } as Prisma.InputJsonValue,
    });
  });
}

/**
 * Disconnect every AI app a person connected, and void consents not yet turned
 * into a token. Runs inside the caller's transaction when their password
 * changes: whoever knew the old one may have connected an app with it.
 */
export async function revokeMcpAccessOnPasswordChange(
  tx: Db,
  user: { id: string; organizationId: string },
  now: Date,
): Promise<void> {
  await tx.oAuthAuthCode.updateMany({
    where: { userId: user.id, usedAt: null },
    data: { usedAt: now },
  });
  const active = await tx.mcpToken.findMany({
    where: { userId: user.id, revokedAt: null },
    select: { id: true, name: true },
  });
  for (const token of active) {
    await tx.mcpToken.update({ where: { id: token.id }, data: { revokedAt: now } });
    await recordAudit(tx, {
      actorId: user.id,
      actorType: 'human',
      action: 'mcp.token.revoked',
      entityType: 'McpToken',
      entityId: token.id,
      organizationId: user.organizationId,
      metadata: { name: token.name, targetUserId: user.id, reason: 'password_changed' },
    });
  }
}

/**
 * Authenticate a raw `scr_...` Bearer token against the database, verifying
 * revocation, expiry, and live user status/role.
 */
export async function authenticateMcpToken(
  db: PrismaClient,
  rawToken: string | null | undefined,
  now: Date = new Date(),
): Promise<McpTokenAuthResult> {
  if (!rawToken || !rawToken.trim()) {
    return { ok: false, reason: 'missing' };
  }
  const trimmed = rawToken.trim();
  if (!trimmed.startsWith(MCP_TOKEN_PREFIX) || trimmed.length < 20) {
    return { ok: false, reason: 'malformed' };
  }

  const tokenHash = hashTokenSecret(trimmed);
  const record = await db.mcpToken.findUnique({
    where: { tokenHash },
    include: {
      user: { select: { id: true, email: true, role: true, status: true, organizationId: true } },
    },
  });

  if (!record) {
    return { ok: false, reason: 'not_found' };
  }
  if (record.revokedAt) {
    return { ok: false, reason: 'revoked' };
  }
  if (record.expiresAt && record.expiresAt.getTime() <= now.getTime()) {
    return { ok: false, reason: 'expired' };
  }
  if (record.user.status !== 'ACTIVE') {
    return { ok: false, reason: 'user_disabled' };
  }

  const shouldTouchLastUsed =
    !record.lastUsedAt || now.getTime() - record.lastUsedAt.getTime() > LAST_USED_THROTTLE_MS;
  if (shouldTouchLastUsed) {
    await db.mcpToken.update({
      where: { id: record.id },
      data: { lastUsedAt: now },
    });
  }

  return {
    ok: true,
    // The organisation comes from the live user row, never from the client, so
    // every tool call runs inside the token owner's own tenant.
    actor: asMcpActor(
      { id: record.user.id, role: record.user.role, organizationId: record.user.organizationId },
      record.id,
    ),
    userEmail: record.user.email,
    tokenId: record.id,
  };
}

/** RFC 7591 Dynamic Client Registration for public OAuth 2.1 MCP clients. */
export async function registerOAuthClient(
  db: PrismaClient,
  input: unknown,
): Promise<{
  client_id: string;
  client_name: string;
  redirect_uris: string[];
  token_endpoint_auth_method: 'none';
  grant_types: ['authorization_code'];
  response_types: ['code'];
}> {
  const parsed = RegisterOAuthClientSchema.safeParse(input);
  if (!parsed.success) {
    throw new McpAuthError(
      parsed.error.issues.map((i) => i.message).join('; ') || 'Invalid client registration.',
      'invalid_request',
    );
  }

  const clientId = `scr_client_${randomBytes(16).toString('hex')}`;
  const redirectUris = OAuthRedirectUrisSchema.parse(parsed.data.redirect_uris);

  await db.oAuthClient.create({
    data: {
      clientId,
      clientName: parsed.data.client_name,
      redirectUris: redirectUris as Prisma.InputJsonValue,
    },
  });

  return {
    client_id: clientId,
    client_name: parsed.data.client_name,
    redirect_uris: redirectUris,
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code'],
    response_types: ['code'],
  };
}

/** Validate OAuth 2.1 authorization request parameters and redirect_uri ownership. */
export async function validateOAuthAuthorizeRequest(
  db: PrismaClient,
  rawParams: unknown,
): Promise<{
  client: { clientId: string; clientName: string };
  params: OAuthAuthorizeParams;
}> {
  const parsed = OAuthAuthorizeParamsSchema.safeParse(rawParams);
  if (!parsed.success) {
    throw new McpAuthError(
      parsed.error.issues.map((i) => i.message).join('; ') || 'Invalid authorization request.',
      'invalid_request',
    );
  }

  const client = await db.oAuthClient.findUnique({
    where: { clientId: parsed.data.client_id },
  });
  if (!client) {
    throw new McpAuthError('Unknown OAuth client.', 'invalid_client');
  }

  const registeredUris = OAuthRedirectUrisSchema.parse(client.redirectUris);
  if (!registeredUris.includes(parsed.data.redirect_uri)) {
    throw new McpAuthError('Redirect URI is not registered for this client.', 'invalid_request');
  }

  return {
    client: { clientId: client.clientId, clientName: client.clientName },
    params: parsed.data,
  };
}

/**
 * Issue a short-lived single-use authorization code for the signed-in user after
 * they approve the OAuth consent prompt.
 */
export async function createOAuthAuthorizationCode(
  db: PrismaClient,
  actor: Actor,
  rawParams: unknown,
  now: Date = new Date(),
): Promise<{ code: string; redirectUrl: string }> {
  const { client, params } = await validateOAuthAuthorizeRequest(db, rawParams);
  const user = await db.user.findUnique({
    where: { id: actor.id },
    select: { id: true, status: true },
  });
  if (!user || user.status !== 'ACTIVE') {
    throw new McpAuthError('Active account required to authorize an MCP client.', 'access_denied');
  }

  const code = generateTokenSecret();
  const codeHash = hashTokenSecret(code);
  const expiresAt = new Date(now.getTime() + OAUTH_CODE_TTL_MS);
  const scope = params.scope?.trim() || 'scribe:write';

  await db.$transaction(async (tx) => {
    await tx.oAuthAuthCode.create({
      data: {
        codeHash,
        clientId: client.clientId,
        userId: user.id,
        redirectUri: params.redirect_uri,
        codeChallenge: params.code_challenge,
        codeChallengeMethod: params.code_challenge_method,
        scope,
        expiresAt,
      },
    });
    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'mcp.oauth.authorized',
      entityType: 'OAuthClient',
      entityId: client.clientId,
      organizationId: actor.organizationId,
      metadata: {
        clientName: client.clientName,
        scope,
      } as Prisma.InputJsonValue,
    });
  });

  const redirectUrl = new URL(params.redirect_uri);
  redirectUrl.searchParams.set('code', code);
  if (params.state) {
    redirectUrl.searchParams.set('state', params.state);
  }

  return { code, redirectUrl: redirectUrl.toString() };
}

/** Build an OAuth `access_denied` redirect URL after verifying client ownership. */
export async function buildOAuthDenyRedirectUrl(
  db: PrismaClient,
  rawParams: unknown,
): Promise<string> {
  const { params } = await validateOAuthAuthorizeRequest(db, rawParams);
  const redirectUrl = new URL(params.redirect_uri);
  redirectUrl.searchParams.set('error', 'access_denied');
  if (params.state) {
    redirectUrl.searchParams.set('state', params.state);
  }
  return redirectUrl.toString();
}

/**
 * Exchange a single-use PKCE authorization code for a 90-day revocable `McpToken`.
 */
export async function exchangeOAuthAuthorizationCode(
  db: PrismaClient,
  rawInput: unknown,
  now: Date = new Date(),
): Promise<{
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  scope: string;
}> {
  if (
    rawInput &&
    typeof rawInput === 'object' &&
    'grant_type' in rawInput &&
    rawInput.grant_type !== 'authorization_code'
  ) {
    throw new McpAuthError('Unsupported grant_type.', 'unsupported_grant_type');
  }

  const parsed = OAuthTokenExchangeSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new McpAuthError(
      parsed.error.issues.map((i) => i.message).join('; ') || 'Invalid token request.',
      'invalid_request',
    );
  }

  const codeHash = hashTokenSecret(parsed.data.code);
  const authCode = await db.oAuthAuthCode.findUnique({
    where: { codeHash },
    include: {
      client: { select: { clientId: true, clientName: true } },
      user: { select: { id: true, role: true, status: true, organizationId: true } },
    },
  });

  if (!authCode) {
    throw new McpAuthError('Invalid authorization code.', 'invalid_grant');
  }
  if (authCode.usedAt) {
    throw new McpAuthError('Authorization code has already been used.', 'invalid_grant');
  }
  if (authCode.expiresAt.getTime() <= now.getTime()) {
    throw new McpAuthError('Authorization code has expired.', 'invalid_grant');
  }
  if (authCode.clientId !== parsed.data.client_id) {
    throw new McpAuthError('Client ID mismatch.', 'invalid_grant');
  }
  if (authCode.redirectUri !== parsed.data.redirect_uri) {
    throw new McpAuthError('Redirect URI mismatch.', 'invalid_grant');
  }
  if (authCode.user.status !== 'ACTIVE') {
    throw new McpAuthError('User account is disabled.', 'invalid_grant');
  }

  const expectedChallenge = computeS256Challenge(parsed.data.code_verifier);
  if (!constantTimeEquals(expectedChallenge, authCode.codeChallenge)) {
    throw new McpAuthError('PKCE verification failed.', 'invalid_grant');
  }

  const { rawToken, tokenHash, prefix } = makeRawMcpToken();
  const expiresAt = new Date(now.getTime() + OAUTH_TOKEN_TTL_SECONDS * 1000);
  const tokenName = `${authCode.client.clientName} (OAuth)`.slice(0, 80);
  const actor: Actor = {
    id: authCode.user.id,
    role: authCode.user.role,
    organizationId: authCode.user.organizationId,
  };

  await db.$transaction(async (tx) => {
    const consumed = await tx.oAuthAuthCode.updateMany({
      where: { id: authCode.id, usedAt: null },
      data: { usedAt: now },
    });
    if (consumed.count !== 1) {
      throw new McpAuthError('Authorization code has already been used.', 'invalid_grant');
    }

    const created = await tx.mcpToken.create({
      data: {
        name: tokenName,
        tokenHash,
        prefix,
        userId: authCode.user.id,
        clientId: authCode.client.clientId,
        expiresAt,
      },
    });

    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'mcp.token.issuedViaOAuth',
      entityType: 'McpToken',
      entityId: created.id,
      organizationId: actor.organizationId,
      metadata: {
        clientId: authCode.client.clientId,
        clientName: authCode.client.clientName,
        prefix,
      } as Prisma.InputJsonValue,
    });
  });

  return {
    access_token: rawToken,
    token_type: 'Bearer',
    expires_in: OAUTH_TOKEN_TTL_SECONDS,
    scope: authCode.scope,
  };
}
