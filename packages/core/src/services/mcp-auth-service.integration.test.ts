import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuthorizationError, type Actor } from '../auth/authorize';
import { createTestUser, getTestPrisma, truncateAll } from '../test/db';
import {
  authenticateMcpToken,
  createMcpToken,
  createOAuthAuthorizationCode,
  exchangeOAuthAuthorizationCode,
  listUserMcpTokens,
  McpAuthError,
  registerOAuthClient,
  revokeMcpToken,
} from './mcp-auth-service';

const db = getTestPrisma();

let admin: Actor;
let editor: Actor;

beforeAll(async () => {
  await db.$connect();
});

afterAll(async () => {
  await db.$disconnect();
});

beforeEach(async () => {
  await truncateAll(db);
  const a = (await createTestUser(db, { email: 'admin@test.local', role: 'ADMIN' })).user;
  const e = (await createTestUser(db, { email: 'editor@test.local', role: 'EDITOR' })).user;
  admin = { id: a.id, role: 'ADMIN', organizationId: a.organizationId };
  editor = { id: e.id, role: 'EDITOR', organizationId: e.organizationId };
});

describe('MCP bearer token lifecycle', () => {
  it('creates a scr_ token, stores only its SHA-256 hash, authenticates, and audits', async () => {
    const { token, record } = await createMcpToken(db, admin, { name: 'Claude Desktop' });
    expect(token.startsWith('scr_')).toBe(true);
    expect(record.prefix).toBe(token.slice(0, 12));

    const row = await db.mcpToken.findUniqueOrThrow({ where: { id: record.id } });
    expect(row.tokenHash).not.toBe(token);
    expect(row.tokenHash).not.toContain(token.slice(12));

    const audit = await db.auditLog.findFirstOrThrow({ where: { action: 'mcp.token.created' } });
    expect(audit.actorId).toBe(admin.id);
    expect(audit.entityId).toBe(record.id);

    const auth = await authenticateMcpToken(db, token);
    expect(auth).toMatchObject({
      ok: true,
      actor: admin,
      userEmail: 'admin@test.local',
      tokenId: record.id,
    });

    const refreshed = await db.mcpToken.findUniqueOrThrow({ where: { id: record.id } });
    expect(refreshed.lastUsedAt).toBeInstanceOf(Date);
  });

  it('rejects revoked, expired, malformed, and disabled-user tokens', async () => {
    const { token: revocable, record } = await createMcpToken(db, editor, { name: 'Laptop' });
    await revokeMcpToken(db, editor, record.id);
    expect(await authenticateMcpToken(db, revocable)).toEqual({ ok: false, reason: 'revoked' });

    const now = new Date('2026-06-01T00:00:00Z');
    const { token: expToken } = await createMcpToken(
      db,
      editor,
      { name: 'Short-lived', expiresInDays: 1 },
      now,
    );
    expect(await authenticateMcpToken(db, expToken, new Date('2026-06-03T00:00:00Z'))).toEqual({
      ok: false,
      reason: 'expired',
    });

    const { token: disabledUserToken } = await createMcpToken(db, editor, { name: 'StillValid' });
    await db.user.update({ where: { id: editor.id }, data: { status: 'DISABLED' } });
    expect(await authenticateMcpToken(db, disabledUserToken)).toEqual({
      ok: false,
      reason: 'user_disabled',
    });

    expect(await authenticateMcpToken(db, 'not-a-scribe-token')).toEqual({
      ok: false,
      reason: 'malformed',
    });
    expect(await authenticateMcpToken(db, null)).toEqual({ ok: false, reason: 'missing' });
  });

  it('prevents non-owners from revoking another user token, while allowing ADMIN', async () => {
    const { record } = await createMcpToken(db, admin, { name: 'Admin Key' });
    await expect(revokeMcpToken(db, editor, record.id)).rejects.toThrow(AuthorizationError);

    const { record: editorToken } = await createMcpToken(db, editor, { name: 'Editor Key' });
    await revokeMcpToken(db, admin, editorToken.id);
    expect(await listUserMcpTokens(db, editor)).toHaveLength(0);
  });

  it("carries the token owner's organisation, and an ADMIN cannot revoke another organisation's token", async () => {
    const outsider = await createTestUser(db, {
      email: 'owner@agency-b.test',
      role: 'ADMIN',
      organizationId: 'org_b',
    });
    const { token, record } = await createMcpToken(db, outsider.actor, { name: 'B laptop' });

    // The tenant comes from the live user row, so every MCP tool call runs in B.
    const auth = await authenticateMcpToken(db, token);
    expect(auth).toMatchObject({
      ok: true,
      actor: { id: outsider.user.id, organizationId: 'org_b' },
    });
    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: 'mcp.token.created', entityId: record.id },
    });
    expect(audit.organizationId).toBe('org_b');

    // Organisation A's admin gets the not-found answer and the token keeps working.
    await expect(revokeMcpToken(db, admin, record.id)).rejects.toThrow('MCP token not found.');
    expect(await authenticateMcpToken(db, token)).toMatchObject({ ok: true });
    expect(await listUserMcpTokens(db, outsider.actor)).toHaveLength(1);
  });
});

describe('OAuth 2.1 DCR + PKCE S256', () => {
  const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  const challenge = createHash('sha256').update(verifier).digest('base64url');

  it('validates redirect URIs on dynamic client registration', async () => {
    const valid = await registerOAuthClient(db, {
      client_name: 'Claude Web',
      redirect_uris: ['https://claude.ai/api/mcp/auth_callback', 'http://localhost:3000/cb'],
    });
    expect(valid.client_id.startsWith('scr_client_')).toBe(true);

    await expect(
      registerOAuthClient(db, {
        client_name: 'Bad',
        redirect_uris: ['http://evil.example.com/cb'],
      }),
    ).rejects.toThrow(McpAuthError);

    await expect(
      registerOAuthClient(db, {
        client_name: 'Fragment',
        redirect_uris: ['https://claude.ai/cb#frag'],
      }),
    ).rejects.toThrow(McpAuthError);

    await expect(
      registerOAuthClient(db, {
        client_name: 'XSS',
        redirect_uris: ['javascript:alert(1)'],
      }),
    ).rejects.toThrow(McpAuthError);
  });

  it('issues a PKCE S256 authorization code and exchanges it once for a working Bearer token', async () => {
    const client = await registerOAuthClient(db, {
      client_name: 'ChatGPT',
      redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
    });

    const { code, redirectUrl } = await createOAuthAuthorizationCode(db, admin, {
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'xyz123',
    });

    const parsedRedirect = new URL(redirectUrl);
    expect(parsedRedirect.searchParams.get('code')).toBe(code);
    expect(parsedRedirect.searchParams.get('state')).toBe('xyz123');

    // Wrong code_verifier is rejected without consuming the code.
    await expect(
      exchangeOAuthAuthorizationCode(db, {
        grant_type: 'authorization_code',
        code,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
        client_id: client.client_id,
        code_verifier: 'wrong-verifier-with-enough-length-0123456789abcdef',
      }),
    ).rejects.toThrow(McpAuthError);

    // Mismatched redirect_uri is rejected.
    await expect(
      exchangeOAuthAuthorizationCode(db, {
        grant_type: 'authorization_code',
        code,
        redirect_uri: 'https://claude.ai/other',
        client_id: client.client_id,
        code_verifier: verifier,
      }),
    ).rejects.toThrow(McpAuthError);

    // Valid exchange succeeds and mints a working McpToken.
    const tokenRes = await exchangeOAuthAuthorizationCode(db, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
      client_id: client.client_id,
      code_verifier: verifier,
    });
    expect(tokenRes.token_type).toBe('Bearer');
    expect(tokenRes.access_token.startsWith('scr_')).toBe(true);

    const auth = await authenticateMcpToken(db, tokenRes.access_token);
    expect(auth).toMatchObject({ ok: true, actor: admin });

    // Replaying the same authorization code fails.
    await expect(
      exchangeOAuthAuthorizationCode(db, {
        grant_type: 'authorization_code',
        code,
        redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
        client_id: client.client_id,
        code_verifier: verifier,
      }),
    ).rejects.toThrow(McpAuthError);
  });
});
