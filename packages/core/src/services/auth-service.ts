import type { AuthTokenPurpose, PrismaClient, Role } from '@prisma/client';
import { z } from 'zod';
import { authorize, type Actor } from '../auth/authorize';
import { recordAudit } from '../audit/audit-log';
import {
  INVITE_TTL_MS,
  PASSWORD_RESET_TTL_MS,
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
import { ensureDefaultOrganization } from '../tenancy/organization';
import { revokeMcpAccessOnPasswordChange } from './mcp-auth-service';

/**
 * Email + password authentication (Spec §10.2: no open sign-up).
 *
 * Three doors into an account, all ending in a password:
 *  - /setup: the first visitor of an empty instance becomes ADMIN. Optional
 *    SETUP_TOKEN guards an instance that is public before its owner arrives.
 *  - invite code: an ADMIN creates an INVITED row (user-service) and hands
 *    over a single-use code; redeeming it sets the password and activates.
 *  - reset code: for an existing account, issued by an admin from the Team
 *    page, by the owner via email, or by the operator's recovery command.
 *
 * Google sign-in (when configured) is a fourth way in, never a way to create
 * an account: it admits an existing account or a pending invitation for the
 * same verified email, and pins the Google account it first saw.
 *
 * Nothing here needs SMTP. Every mutation writes its AuditLog row in the same
 * transaction (Spec §10.1.6); admin-only operations go through authorize().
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

/** True while the instance has no accounts at all. */
export async function needsSetup(db: PrismaClient): Promise<boolean> {
  return (await db.user.count()) === 0;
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
    if ((await tx.user.count()) > 0) {
      throw new AuthFlowError('This instance already has an administrator. Sign in instead.');
    }
    const now = new Date();
    const organization = await ensureDefaultOrganization(tx);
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
  | 'bad_password';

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
  | 'unknown_email'
  | 'disabled'
  | 'google_account_mismatch';

export type GoogleSignInResult =
  | { ok: true; user: AuthenticatedUser }
  | { ok: false; reason: GoogleSignInFailure };

const GoogleProfileSchema = z.object({
  email: EmailSchema,
  // Google's stable account id ("sub"). Emails can move between accounts; this cannot.
  subject: z.string().trim().min(1).max(255),
});

/**
 * Admit a Google sign-in. The email must be one Google has verified and must
 * already belong to an account or a pending invitation: this never creates an
 * account (Spec §10.2, no open sign-up). The first Google sign-in links that
 * Google account; afterwards only that one is accepted for this email.
 */
export async function authenticateWithGoogle(
  db: PrismaClient,
  input: { email: unknown; subject?: unknown; emailVerified: unknown },
): Promise<GoogleSignInResult> {
  const parsed = GoogleProfileSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: 'invalid_input' };
  // Strictly boolean true: anything else (missing, "true") is not Google's word.
  if (input.emailVerified !== true) return { ok: false, reason: 'unverified_email' };
  const { email, subject } = parsed.data;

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
    if (!user) return { ok: false, reason: 'unknown_email' } as const;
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
    await tx.user.update({
      where: { id: user.id },
      data: {
        googleSubject: subject,
        status: 'ACTIVE',
        emailVerified: user.emailVerified ?? now,
        lastLoginAt: now,
      },
    });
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
        organizationId: user.organizationId,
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
        organizationId: user.organizationId,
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
 * purpose for this user are retired, so only the latest one works, unless
 * `keepOlder` is set.
 */
export async function createAuthToken(
  tx: Db,
  input: {
    userId: string;
    purpose: AuthTokenPurpose;
    createdById?: string | null;
    keepOlder?: boolean;
  },
): Promise<IssuedCode> {
  const now = new Date();
  if (!input.keepOlder) {
    await tx.authToken.updateMany({
      where: { userId: input.userId, purpose: input.purpose, usedAt: null },
      data: { usedAt: now },
    });
  }
  const code = generateTokenSecret();
  const ttl = input.purpose === 'INVITE' ? INVITE_TTL_MS : PASSWORD_RESET_TTL_MS;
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
      organizationId: user.organizationId,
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
      organizationId: user.organizationId,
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
    select: { id: true, status: true, organizationId: true },
  });
  if (!user || user.status !== 'ACTIVE') return;
  const issued = await db.$transaction(async (tx) => {
    // Anyone can type this address into the public form, so asking must not
    // cancel a link the person already has. Using one link voids the rest.
    const token = await createAuthToken(tx, {
      userId: user.id,
      purpose: 'PASSWORD_RESET',
      keepOlder: true,
    });
    await recordAudit(tx, {
      actorId: user.id,
      actorType: 'human',
      action: 'user.passwordResetIssued',
      entityType: 'User',
      entityId: user.id,
      organizationId: user.organizationId,
      metadata: { via: 'self_service' },
    });
    return token;
  });
  await deliver(parsed.data, issued);
}

/**
 * Everything given out under the old password stops working with it: reset
 * links still in circulation, and connected AI apps. Sessions end through
 * `passwordChangedAt` (see sessionPredatesPassword).
 */
async function endAccessFromOldPassword(
  tx: Db,
  user: { id: string; organizationId: string },
  now: Date,
): Promise<void> {
  await tx.authToken.updateMany({
    where: { userId: user.id, purpose: 'PASSWORD_RESET', usedAt: null },
    data: { usedAt: now },
  });
  await revokeMcpAccessOnPasswordChange(tx, user, now);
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
        passwordChangedAt: now,
        status: 'ACTIVE',
        emailVerified: user.emailVerified ?? now,
        lastLoginAt: now,
      },
    });
    await endAccessFromOldPassword(tx, user, now);
    await recordAudit(tx, {
      actorId: user.id,
      actorType: 'human',
      action: purpose === 'INVITE' ? 'user.invitationAccepted' : 'user.passwordChanged',
      entityType: 'User',
      entityId: user.id,
      organizationId: user.organizationId,
      metadata: { via: purpose === 'INVITE' ? 'invite_code' : 'reset_code' },
    });
    return { id: user.id, email: user.email, role: user.role, organizationId: user.organizationId };
  });
}

export const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Enter your current password.'),
  newPassword: PasswordSchema,
});

/** Returns the account's email, so the caller can renew the session it was called from. */
export async function changeOwnPassword(
  db: PrismaClient,
  actor: Actor,
  input: unknown,
): Promise<{ email: string }> {
  const { currentPassword, newPassword } = ChangePasswordSchema.parse(input);
  const user = await db.user.findUnique({
    where: { id: actor.id },
    select: { id: true, email: true, passwordHash: true, organizationId: true },
  });
  if (user && !user.passwordHash) {
    throw new AuthFlowError(
      'Your account has no password yet because you sign in with Google. To set one, use a reset link: choose “Forgot your password?” on the sign-in page, or ask an admin for one.',
    );
  }
  if (!user || !(await verifyPassword(currentPassword, user.passwordHash))) {
    throw new AuthFlowError('Your current password is wrong.');
  }
  const passwordHash = await hashPassword(newPassword);
  await db.$transaction(async (tx) => {
    const now = new Date();
    await tx.user.update({
      where: { id: user.id },
      data: { passwordHash, passwordChangedAt: now },
    });
    await endAccessFromOldPassword(tx, user, now);
    await recordAudit(tx, {
      actorId: actor.id,
      actorType: 'human',
      action: 'user.passwordChanged',
      entityType: 'User',
      entityId: actor.id,
      organizationId: user.organizationId,
      metadata: { via: 'settings' },
    });
  });
  return { email: user.email };
}
