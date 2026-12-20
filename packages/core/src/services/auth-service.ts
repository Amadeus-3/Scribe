import type { AuthTokenPurpose, PrismaClient, Role } from '@prisma/client';
import { z } from 'zod';
import { authorize, type Actor } from '../auth/authorize';
import { recordAudit } from '../audit/audit-log';
import {
  EMAIL_VERIFY_TTL_MS,
  INVITE_TTL_MS,
  PASSWORD_RESET_TTL_MS,
  UNVERIFIED_ACCOUNT_TTL_MS,
  constantTimeEquals,
  generateTokenSecret,
  hashTokenSecret,
} from '../auth/auth-token';
import {
  PASSWORD_MAX_LENGTH,
  PasswordSchema,
  hashPassword,
  verifyPassword,
} from '../auth/password';
import type { Db } from '../db/types';
import { isPlatformOrganization } from '../tenancy/platform';
import {
  WorkspaceNameSchema,
  createWorkspace,
  defaultWorkspaceName,
  ensurePlatformOrganization,
  platformMemberCount,
} from '../tenancy/workspace';

/**
 * Email + password authentication, with open sign-up.
 *
 * Doors into an account:
 *  - sign-up: anyone creates an account and their own workspace (its ADMIN).
 *    The account is UNVERIFIED until the emailed link is opened together with
 *    the password chosen at sign-up; unconfirmed accounts are purged.
 *  - /setup: the first visitor of an empty self-hosted instance becomes ADMIN
 *    of the default workspace. Optional SETUP_TOKEN guards it.
 *  - invite code: an ADMIN creates an INVITED row in their workspace
 *    (user-service) and hands over a single-use code.
 *  - reset code: for an existing account, issued by an admin from the Team
 *    page, by the owner via email, or by the operator's recovery command.
 *  - Google (when configured): admits the account for a Google-verified email,
 *    creating it with its own workspace when there is none, and pins the
 *    Google account it first saw.
 *
 * Every mutation writes its AuditLog row in the same transaction (Spec
 * §10.1.6); admin-only operations go through authorize().
 */

/** Operator-facing failure; the message is safe to show in the UI. */
export class AuthFlowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthFlowError';
  }
}

export interface AuthenticatedUser {
  id: string;
  email: string;
  role: Role;
  /** The one workspace this person acts in; every session carries it. */
  organizationId: string;
}

const EmailSchema = z.string().trim().toLowerCase().email('Enter a valid email address.');

// ── First administrator (/setup) ──────────────────────────────────────────────

export const SetupInputSchema = z.object({
  email: EmailSchema,
  name: z
    .string()
    .trim()
    .max(80, 'Keep the name under 80 characters.')
    .optional()
    .transform((v) => (v ? v : undefined)),
  password: PasswordSchema,
  setupToken: z.string().optional(),
});

/**
 * True while the operator's workspace has no one in it. Counted there, not
 * across all users, so a stranger's sign-up can never close /setup to the
 * operator (sign-up also waits for setup; see signUp).
 */
export async function needsSetup(db: PrismaClient): Promise<boolean> {
  return (await platformMemberCount(db)) === 0;
}

export function setupTokenAccepted(
  provided: string | undefined,
  required: string | undefined,
): boolean {
  if (!required) return true;
  if (!provided) return false;
  return constantTimeEquals(provided, required);
}

export async function bootstrapAdmin(
  db: PrismaClient,
  input: unknown,
  options: { requiredSetupToken?: string } = {},
): Promise<AuthenticatedUser> {
  const data = SetupInputSchema.parse(input);
  if (!setupTokenAccepted(data.setupToken, options.requiredSetupToken)) {
    throw new AuthFlowError(
      'The setup token is missing or wrong. It is SETUP_TOKEN in the server environment.',
    );
  }
  const passwordHash = await hashPassword(data.password);
  return db.$transaction(async (tx) => {
    // Two people submitting /setup at once must not both become admin: the
    // lock serialises them, and the loser sees a non-empty table.
    await tx.$executeRaw`LOCK TABLE "User" IN SHARE ROW EXCLUSIVE MODE`;
    if ((await platformMemberCount(tx)) > 0) {
      throw new AuthFlowError('This instance already has an administrator. Sign in instead.');
    }
    const now = new Date();
    const organization = await ensurePlatformOrganization(tx);
    const user = await tx.user.create({
      data: {
        email: data.email,
        name: data.name,
        organizationId: organization.id,
        role: 'ADMIN',
        status: 'ACTIVE',
        passwordHash,
        emailVerified: now,
        lastLoginAt: now,
      },
      select: { id: true, email: true, role: true, organizationId: true },
    });
    await recordAudit(tx, {
      actorId: user.id,
      actorType: 'human',
      action: 'user.bootstrapped',
      organizationId: user.organizationId,
      entityType: 'User',
      entityId: user.id,
      metadata: { setupTokenRequired: Boolean(options.requiredSetupToken) },
    });
    return user;
  });
}

// ── Password sign-in ──────────────────────────────────────────────────────────

export type PasswordSignInFailure =
  | 'invalid_input'
  | 'unknown_email'
  | 'no_password'
  | 'disabled'
  | 'bad_password'
  | 'unverified';

export type PasswordSignInResult =
  | { ok: true; user: AuthenticatedUser }
  | { ok: false; reason: PasswordSignInFailure };

const CredentialsSchema = z.object({
  email: EmailSchema,
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});

// A real hash to verify against when the email is unknown, so that path costs
// one scrypt like every other and timing does not reveal which emails exist.
let decoy: Promise<string> | undefined;
function decoyHash(): Promise<string> {
  decoy ??= hashPassword(generateTokenSecret());
  return decoy;
}

export async function authenticateWithPassword(
  db: PrismaClient,
  input: { email: unknown; password: unknown },
): Promise<PasswordSignInResult> {
  const parsed = CredentialsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: 'invalid_input' };

  const user = await db.user.findUnique({
    where: { email: parsed.data.email },
    select: {
      id: true,
      email: true,
      role: true,
      status: true,
      passwordHash: true,
      organizationId: true,
    },
  });
  const matches = await verifyPassword(
    parsed.data.password,
    user?.passwordHash ?? (await decoyHash()),
  );
  if (!user) return { ok: false, reason: 'unknown_email' };
  if (!user.passwordHash) return { ok: false, reason: 'no_password' };
  if (user.status === 'DISABLED') return { ok: false, reason: 'disabled' };
  if (!matches) return { ok: false, reason: 'bad_password' };
  // After the password check, so only the person who chose it learns that the
  // address is waiting for confirmation.
  if (user.status === 'UNVERIFIED') return { ok: false, reason: 'unverified' };

  await db.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  return {
    ok: true,
    user: { id: user.id, email: user.email, role: user.role, organizationId: user.organizationId },
  };
}

// ── Google sign-in ────────────────────────────────────────────────────────────

export type GoogleSignInFailure =
  | 'invalid_input'
  | 'unverified_email'
  | 'disabled'
  | 'google_account_mismatch';

export type GoogleSignInResult =
  | { ok: true; user: AuthenticatedUser }
  | { ok: false; reason: GoogleSignInFailure };

const GoogleProfileSchema = z.object({
  email: EmailSchema,
  // Google's stable account id ("sub"). Emails can move between accounts; this cannot.
  subject: z.string().trim().min(1).max(255),
  name: z.string().trim().max(80).optional().catch(undefined),
});

/**
 * Admit a Google sign-in for an email Google has verified. A new address gets
 * an account and its own workspace; an invitation is accepted; an unconfirmed
 * sign-up is confirmed (Google has just proven the address). The first Google
 * sign-in links that Google account; afterwards only that one is accepted.
 */
export async function authenticateWithGoogle(
  db: PrismaClient,
  input: { email: unknown; subject?: unknown; name?: unknown; emailVerified: unknown },
): Promise<GoogleSignInResult> {
  const parsed = GoogleProfileSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: 'invalid_input' };
  // Strictly boolean true: anything else (missing, "true") is not Google's word.
  if (input.emailVerified !== true) return { ok: false, reason: 'unverified_email' };
  const { email, subject, name } = parsed.data;

  return db.$transaction(async (tx) => {
    const user = await tx.user.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        role: true,
        status: true,
        googleSubject: true,
        emailVerified: true,
        organizationId: true,
      },
    });
    if (!user) return createGoogleAccount(tx, { email, subject, name });
    if (user.status === 'DISABLED') return { ok: false, reason: 'disabled' } as const;
    if (user.googleSubject && user.googleSubject !== subject) {
      return { ok: false, reason: 'google_account_mismatch' } as const;
    }
    const linkedByAnother = await tx.user.findUnique({
      where: { googleSubject: subject },
      select: { id: true },
    });
    if (linkedByAnother && linkedByAnother.id !== user.id) {
      return { ok: false, reason: 'google_account_mismatch' } as const;
    }

    const now = new Date();
    const accepting = user.status === 'INVITED';
    const confirming = user.status === 'UNVERIFIED';
    await tx.user.update({
      where: { id: user.id },
      data: {
        googleSubject: subject,
        status: 'ACTIVE',
        emailVerified: user.emailVerified ?? now,
        lastLoginAt: now,
        // Whoever typed the sign-up password never proved this address (it may
        // not have been its owner), so that password must not open the account
        // Google has just confirmed. The owner can set one with "forgot password".
        ...(confirming ? { passwordHash: null } : {}),
      },
    });
    if (confirming) {
      await tx.authToken.updateMany({
        where: { userId: user.id, purpose: 'EMAIL_VERIFY', usedAt: null },
        data: { usedAt: now },
      });
      await recordAudit(tx, {
        actorId: user.id,
        actorType: 'human',
        action: 'user.emailVerified',
        organizationId: user.organizationId,
        entityType: 'User',
        entityId: user.id,
        metadata: { via: 'google' },
      });
    }
    if (accepting) {
      // The invitation is answered; its code must not work a second time.
      await tx.authToken.updateMany({
        where: { userId: user.id, purpose: 'INVITE', usedAt: null },
        data: { usedAt: now },
      });
      await recordAudit(tx, {
        actorId: user.id,
        actorType: 'human',
        action: 'user.invitationAccepted',
        entityType: 'User',
        entityId: user.id,
        metadata: { via: 'google' },
      });
    }
    if (!user.googleSubject) {
      await recordAudit(tx, {
        actorId: user.id,
        actorType: 'human',
        action: 'user.googleLinked',
        entityType: 'User',
        entityId: user.id,
      });
    }
    return {
      ok: true,
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
        organizationId: user.organizationId,
      },
    } as const;
  });
}

/** A first Google sign-in for an unknown address: a new account in a new workspace. */
async function createGoogleAccount(
  tx: Db,
  input: { email: string; subject: string; name: string | undefined },
): Promise<GoogleSignInResult> {
  const linkedByAnother = await tx.user.findUnique({
    where: { googleSubject: input.subject },
    select: { id: true },
  });
  if (linkedByAnother) return { ok: false, reason: 'google_account_mismatch' };
  const now = new Date();
  const organization = await createWorkspace(tx, defaultWorkspaceName(input.name, input.email));
  const user = await tx.user.create({
    data: {
      email: input.email,
      name: input.name,
      organizationId: organization.id,
      role: 'ADMIN',
      status: 'ACTIVE',
      googleSubject: input.subject,
      emailVerified: now,
      lastLoginAt: now,
    },
    select: { id: true, email: true, role: true, organizationId: true },
  });
  await recordSignUp(tx, user, organization.name, 'google');
  return { ok: true, user };
}

/** The account a signed-in Google email belongs to, for building the session. */
export async function findUserIdByEmail(db: PrismaClient, email: unknown): Promise<string | null> {
  const parsed = EmailSchema.safeParse(email);
  if (!parsed.success) return null;
  const user = await db.user.findUnique({ where: { email: parsed.data }, select: { id: true } });
  return user?.id ?? null;
}

// ── Single-use codes ──────────────────────────────────────────────────────────

export interface IssuedCode {
  /** The secret itself. Shown or sent once; never stored or logged. */
  code: string;
  expiresAt: Date;
}

/**
 * Mint a code inside the caller's transaction. Older unused codes of the same
 * purpose for this user are retired, so only the latest one works.
 */
export async function createAuthToken(
  tx: Db,
  input: { userId: string; purpose: AuthTokenPurpose; createdById?: string | null },
): Promise<IssuedCode> {
  const now = new Date();
  await tx.authToken.updateMany({
    where: { userId: input.userId, purpose: input.purpose, usedAt: null },
    data: { usedAt: now },
  });
  const code = generateTokenSecret();
  const ttl =
    input.purpose === 'INVITE'
      ? INVITE_TTL_MS
      : input.purpose === 'EMAIL_VERIFY'
        ? EMAIL_VERIFY_TTL_MS
        : PASSWORD_RESET_TTL_MS;
  const expiresAt = new Date(now.getTime() + ttl);
  await tx.authToken.create({
    data: {
      tokenHash: hashTokenSecret(code),
      purpose: input.purpose,
      userId: input.userId,
      createdById: input.createdById ?? null,
      expiresAt,
    },
  });
  return { code, expiresAt };
}

/** A fresh invite code for a pending invitation (the previous one stops working). */
export async function issueInviteCode(
  db: PrismaClient,
  actor: Actor,
  userId: string,
): Promise<IssuedCode & { email: string; role: Role }> {
  authorize(actor, 'user.manage');
  return db.$transaction(async (tx) => {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { email: true, role: true, status: true, organizationId: true },
    });
    // Someone in another organisation is reported exactly like nobody.
    if (!user || user.organizationId !== actor.organizationId) {
      throw new AuthFlowError('User not found.');
    }
    if (user.status !== 'INVITED') {
      throw new AuthFlowError(
        'Only a pending invitation can get a new invite code. Use a password reset link for an existing account.',
      );
    }
    const issued = await createAuthToken(tx, { userId, purpose: 'INVITE', createdById: actor.id });
    await recordAudit(tx, {
      actorId: actor.id,
      actorType: 'human',
      action: 'user.inviteCodeIssued',
      entityType: 'User',
      entityId: userId,
    });
    return { ...issued, email: user.email, role: user.role };
  });
}

/**
 * A reset code for an existing account. `actor` null means the operator's
 * recovery command on the server, audited as a system action.
 */
export async function issuePasswordResetCode(
  db: PrismaClient,
  actor: Actor | null,
  userId: string,
): Promise<IssuedCode & { email: string }> {
  if (actor) authorize(actor, 'user.manage');
  return db.$transaction(async (tx) => {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { email: true, status: true, organizationId: true },
    });
    // The operator command (actor null) may reset anyone; an admin only their own team.
    if (!user || (actor && user.organizationId !== actor.organizationId)) {
      throw new AuthFlowError('User not found.');
    }
    if (user.status === 'DISABLED') {
      throw new AuthFlowError('That account is disabled. Enable it first.');
    }
    const issued = await createAuthToken(tx, {
      userId,
      purpose: 'PASSWORD_RESET',
      createdById: actor?.id ?? null,
    });
    await recordAudit(tx, {
      actorId: actor?.id ?? null,
      actorType: actor ? 'human' : 'system',
      action: 'user.passwordResetIssued',
      entityType: 'User',
      entityId: userId,
      metadata: { via: actor ? 'team_page' : 'operator' },
    });
    return { ...issued, email: user.email };
  });
}

/**
 * Self-service "forgot password". Resolves silently when the address has no
 * active account, so the response never reveals whether one exists. `deliver`
 * is the caller's sender (email); its failure propagates so it can be logged.
 */
export async function requestPasswordReset(
  db: PrismaClient,
  email: unknown,
  deliver: (to: string, issued: IssuedCode) => Promise<void>,
): Promise<void> {
  const parsed = EmailSchema.safeParse(email);
  if (!parsed.success) return;
  const user = await db.user.findUnique({
    where: { email: parsed.data },
    select: { id: true, status: true },
  });
  if (!user || user.status !== 'ACTIVE') return;
  const issued = await db.$transaction(async (tx) => {
    const token = await createAuthToken(tx, { userId: user.id, purpose: 'PASSWORD_RESET' });
    await recordAudit(tx, {
      actorId: user.id,
      actorType: 'human',
      action: 'user.passwordResetIssued',
      entityType: 'User',
      entityId: user.id,
      metadata: { via: 'self_service' },
    });
    return token;
  });
  await deliver(parsed.data, issued);
}

export const RedeemCodeSchema = z.object({
  code: z.string().trim().min(16, 'Enter the full code.'),
  password: PasswordSchema,
});

/**
 * Spend a code: set the password, activate the account, sign the person in
 * (the caller establishes the session from the returned user).
 */
export async function redeemAuthCode(
  db: PrismaClient,
  purpose: AuthTokenPurpose,
  input: unknown,
): Promise<AuthenticatedUser> {
  const { code, password } = RedeemCodeSchema.parse(input);
  const passwordHash = await hashPassword(password);
  const tokenHash = hashTokenSecret(code);
  return db.$transaction(async (tx) => {
    const now = new Date();
    // Claim atomically: two redeems of one code race on this update; one loses.
    const claimed = await tx.authToken.updateMany({
      where: { tokenHash, purpose, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (claimed.count !== 1) {
      throw new AuthFlowError(
        purpose === 'INVITE'
          ? 'That invite code is invalid, expired or already used. Ask an admin for a new one.'
          : 'That reset link is invalid, expired or already used. Request a new one.',
      );
    }
    const token = await tx.authToken.findUniqueOrThrow({
      where: { tokenHash },
      select: { userId: true },
    });
    const user = await tx.user.findUniqueOrThrow({
      where: { id: token.userId },
      select: {
        id: true,
        email: true,
        role: true,
        status: true,
        emailVerified: true,
        organizationId: true,
      },
    });
    if (user.status === 'DISABLED') throw new AuthFlowError('That account is disabled.');
    await tx.user.update({
      where: { id: user.id },
      data: {
        passwordHash,
        status: 'ACTIVE',
        emailVerified: user.emailVerified ?? now,
        lastLoginAt: now,
      },
    });
    await recordAudit(tx, {
      actorId: user.id,
      actorType: 'human',
      action: purpose === 'INVITE' ? 'user.invitationAccepted' : 'user.passwordChanged',
      entityType: 'User',
      entityId: user.id,
      metadata: { via: purpose === 'INVITE' ? 'invite_code' : 'reset_code' },
    });
    return { id: user.id, email: user.email, role: user.role, organizationId: user.organizationId };
  });
}

export const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Enter your current password.'),
  newPassword: PasswordSchema,
});

export async function changeOwnPassword(
  db: PrismaClient,
  actor: Actor,
  input: unknown,
): Promise<void> {
  const { currentPassword, newPassword } = ChangePasswordSchema.parse(input);
  const user = await db.user.findUnique({
    where: { id: actor.id },
    select: { passwordHash: true },
  });
  if (!user || !(await verifyPassword(currentPassword, user.passwordHash))) {
    throw new AuthFlowError('Your current password is wrong.');
  }
  const passwordHash = await hashPassword(newPassword);
  await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: actor.id }, data: { passwordHash } });
    // Outstanding reset links are moot once the owner has set a password.
    await tx.authToken.updateMany({
      where: { userId: actor.id, purpose: 'PASSWORD_RESET', usedAt: null },
      data: { usedAt: new Date() },
    });
    await recordAudit(tx, {
      actorId: actor.id,
      actorType: 'human',
      action: 'user.passwordChanged',
      entityType: 'User',
      entityId: actor.id,
      metadata: { via: 'settings' },
    });
  });
}

// ── Open sign-up ──────────────────────────────────────────────────────────────

export const SignUpInputSchema = z.object({
  name: z.string().trim().min(1, 'Enter your name.').max(80, 'Keep the name under 80 characters.'),
  email: EmailSchema,
  password: PasswordSchema,
  workspaceName: WorkspaceNameSchema,
});

/**
 * What the caller must email. Both outcomes get the same on-screen reply, so
 * the sign-up form never reveals which addresses already have an account.
 */
export type SignUpResult =
  | { kind: 'verify'; email: string; issued: IssuedCode }
  | { kind: 'exists'; email: string };

async function recordSignUp(
  tx: Db,
  user: { id: string; organizationId: string },
  workspaceName: string,
  via: 'email' | 'google',
): Promise<void> {
  await recordAudit(tx, {
    actorId: user.id,
    actorType: 'human',
    action: 'organization.created',
    organizationId: user.organizationId,
    entityType: 'Organization',
    entityId: user.organizationId,
    metadata: { name: workspaceName },
  });
  await recordAudit(tx, {
    actorId: user.id,
    actorType: 'human',
    action: 'user.signedUp',
    organizationId: user.organizationId,
    entityType: 'User',
    entityId: user.id,
    metadata: { via },
  });
}

/**
 * Create an account and its workspace, unconfirmed. Signing up again with an
 * address that is still unconfirmed replaces that attempt (nobody has proven
 * the address yet, so the latest sign-up wins and gets a fresh link). An
 * address with a confirmed account or an invitation is left untouched.
 */
export async function signUp(db: PrismaClient, input: unknown): Promise<SignUpResult> {
  const data = SignUpInputSchema.parse(input);
  // Before /setup there is no operator: no AI keys, no sender, and a sign-up
  // now would be a workspace nobody runs. The owner sets up first.
  if (await needsSetup(db)) {
    throw new AuthFlowError('This Scribe server is not set up yet. Try again later.');
  }
  const passwordHash = await hashPassword(data.password);
  return db.$transaction(async (tx) => {
    const existing = await tx.user.findUnique({
      where: { email: data.email },
      select: { id: true, status: true, organizationId: true },
    });
    if (existing && existing.status !== 'UNVERIFIED') {
      return { kind: 'exists', email: data.email } as const;
    }
    if (existing) {
      await tx.user.update({
        where: { id: existing.id },
        data: { name: data.name, passwordHash },
      });
      await tx.organization.update({
        where: { id: existing.organizationId },
        data: { name: data.workspaceName },
      });
      const issued = await createAuthToken(tx, { userId: existing.id, purpose: 'EMAIL_VERIFY' });
      await recordAudit(tx, {
        actorId: existing.id,
        actorType: 'human',
        action: 'user.signedUp',
        organizationId: existing.organizationId,
        entityType: 'User',
        entityId: existing.id,
        metadata: { via: 'email', repeated: true },
      });
      return { kind: 'verify', email: data.email, issued } as const;
    }
    const organization = await createWorkspace(tx, data.workspaceName);
    const user = await tx.user.create({
      data: {
        email: data.email,
        name: data.name,
        organizationId: organization.id,
        role: 'ADMIN',
        status: 'UNVERIFIED',
        passwordHash,
      },
      select: { id: true, organizationId: true },
    });
    await recordSignUp(tx, user, organization.name, 'email');
    const issued = await createAuthToken(tx, { userId: user.id, purpose: 'EMAIL_VERIFY' });
    return { kind: 'verify', email: data.email, issued } as const;
  });
}

export const ConfirmEmailSchema = z.object({
  code: z.string().trim().min(16, 'Open the full link from the email.'),
  password: z.string().min(1, 'Enter your password.').max(PASSWORD_MAX_LENGTH),
});

const CONFIRM_LINK_DEAD =
  'That confirmation link is invalid, expired or already used. Sign in to get a new one.';

/**
 * Confirm an address: the emailed link plus the password chosen at sign-up.
 * Asking for the password means a link reaching someone who did not sign up
 * cannot switch on an account a stranger created with their address. A wrong
 * password leaves the link usable.
 */
export async function confirmEmail(db: PrismaClient, input: unknown): Promise<AuthenticatedUser> {
  const { code, password } = ConfirmEmailSchema.parse(input);
  const tokenHash = hashTokenSecret(code);
  const now = new Date();
  const token = await db.authToken.findUnique({
    where: { tokenHash },
    select: {
      purpose: true,
      usedAt: true,
      expiresAt: true,
      user: { select: { id: true, status: true, passwordHash: true } },
    },
  });
  if (!token || token.purpose !== 'EMAIL_VERIFY' || token.usedAt || token.expiresAt <= now) {
    throw new AuthFlowError(CONFIRM_LINK_DEAD);
  }
  if (!(await verifyPassword(password, token.user.passwordHash))) {
    throw new AuthFlowError('That is not the password chosen at sign-up.');
  }
  return db.$transaction(async (tx) => {
    const claimed = await tx.authToken.updateMany({
      where: { tokenHash, purpose: 'EMAIL_VERIFY', usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (claimed.count !== 1) throw new AuthFlowError(CONFIRM_LINK_DEAD);
    const user = await tx.user.findUniqueOrThrow({
      where: { id: token.user.id },
      select: { id: true, email: true, role: true, status: true, organizationId: true },
    });
    if (user.status !== 'UNVERIFIED') {
      throw new AuthFlowError('This email is already confirmed. Sign in instead.');
    }
    await tx.user.update({
      where: { id: user.id },
      data: { status: 'ACTIVE', emailVerified: now, lastLoginAt: now },
    });
    await recordAudit(tx, {
      actorId: user.id,
      actorType: 'human',
      action: 'user.emailVerified',
      organizationId: user.organizationId,
      entityType: 'User',
      entityId: user.id,
      metadata: { via: 'email_link' },
    });
    return { id: user.id, email: user.email, role: user.role, organizationId: user.organizationId };
  });
}

/**
 * Send a fresh confirmation link. Resolves silently unless the address has an
 * unconfirmed account, so the reply never reveals which addresses exist.
 */
export async function resendEmailVerification(
  db: PrismaClient,
  email: unknown,
  deliver: (to: string, issued: IssuedCode) => Promise<void>,
): Promise<void> {
  const parsed = EmailSchema.safeParse(email);
  if (!parsed.success) return;
  const user = await db.user.findUnique({
    where: { email: parsed.data },
    select: { id: true, status: true, organizationId: true },
  });
  if (!user || user.status !== 'UNVERIFIED') return;
  const issued = await db.$transaction(async (tx) => {
    const token = await createAuthToken(tx, { userId: user.id, purpose: 'EMAIL_VERIFY' });
    await recordAudit(tx, {
      actorId: user.id,
      actorType: 'human',
      action: 'user.verificationResent',
      organizationId: user.organizationId,
      entityType: 'User',
      entityId: user.id,
    });
    return token;
  });
  await deliver(parsed.data, issued);
}

/**
 * Delete sign-ups nobody confirmed within UNVERIFIED_ACCOUNT_TTL_MS, together
 * with their workspace when it has no one else (it cannot hold anything: an
 * unconfirmed account never signs in). An account holding a still-valid link
 * (it signed up again recently) is kept until that link expires.
 */
export async function purgeUnverifiedAccounts(
  db: PrismaClient,
  now: Date = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - UNVERIFIED_ACCOUNT_TTL_MS);
  const stale = await db.user.findMany({
    where: {
      status: 'UNVERIFIED',
      createdAt: { lt: cutoff },
      authTokens: { none: { purpose: 'EMAIL_VERIFY', usedAt: null, expiresAt: { gt: now } } },
    },
    select: { id: true, organizationId: true },
    take: 500,
  });
  let purged = 0;
  for (const user of stale) {
    await db.$transaction(async (tx) => {
      // Re-checked inside the transaction: a confirmation may have just landed.
      const deleted = await tx.user.deleteMany({ where: { id: user.id, status: 'UNVERIFIED' } });
      if (deleted.count === 0) return;
      purged += 1;
      const remaining = await tx.user.count({ where: { organizationId: user.organizationId } });
      const dropWorkspace = remaining === 0 && !isPlatformOrganization(user.organizationId);
      if (dropWorkspace) await tx.organization.delete({ where: { id: user.organizationId } });
      await recordAudit(tx, {
        actorId: null,
        actorType: 'system',
        action: 'user.unverifiedPurged',
        // The workspace may be gone, so the row is kept platform-level.
        organizationId: dropWorkspace ? null : user.organizationId,
        entityType: 'User',
        entityId: user.id,
        metadata: { organizationId: user.organizationId, workspaceDeleted: dropWorkspace },
      });
    });
  }
  return purged;
}
