import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuthorizationError, type Actor } from '../auth/authorize';
import { BudgetExceededError, assertWithinBudget } from '../cost/usage';
import { UserFacingError } from '../domain/user-facing-error';
import { resolveEmailConfig, setEmailConfig } from '../notify/email-config';
import { getSettingsForActor, updateSetting } from './settings-service';
import { getOpenRouterApiKey, setOpenRouterApiKey } from './provider-credential-service';
import { createTestUser, getTestPrisma, truncateAll } from '../test/db';
import { getWorkspaceForActor, renameWorkspace } from '../tenancy/workspace';
import {
  authenticateWithGoogle,
  authenticateWithPassword,
  bootstrapAdmin,
  confirmEmail,
  needsSetup,
  purgeUnverifiedAccounts,
  resendEmailVerification,
  signUp,
  type IssuedCode,
  type SignUpResult,
} from './auth-service';

const db = getTestPrisma();
const PW = 'correct horse battery';
const PLATFORM_KEYS = [
  'PLATFORM_ORGANIZATION_ID',
  'ORG_MONTHLY_BUDGET_CAP_USD',
  'PLATFORM_MONTHLY_BUDGET_USD',
  'OPENROUTER_API_KEY',
  'EMAIL_SERVER',
  'EMAIL_FROM',
] as const;
const savedEnv = Object.fromEntries(PLATFORM_KEYS.map((k) => [k, process.env[k]]));
/** The operator, in the platform workspace: sign-up only opens once /setup is done. */
let owner: Actor;

beforeAll(async () => {
  await db.$connect();
});
afterAll(async () => {
  await db.$disconnect();
});
beforeEach(async () => {
  await truncateAll(db);
  for (const k of PLATFORM_KEYS) delete process.env[k];
  owner = (await createTestUser(db, { email: 'owner@scribe.test', role: 'ADMIN' })).actor;
});
afterEach(() => {
  for (const k of PLATFORM_KEYS) {
    const v = savedEnv[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

function signUpAna(overrides: Record<string, string> = {}): Promise<SignUpResult> {
  return signUp(db, {
    name: 'Ana Lopez',
    email: 'Ana@Agency.test',
    password: PW,
    workspaceName: 'Lopez Agency',
    ...overrides,
  });
}

function codeOf(result: SignUpResult): string {
  if (result.kind !== 'verify') throw new Error(`expected a verification link, got ${result.kind}`);
  return result.issued.code;
}

describe('signUp', () => {
  it('waits for /setup, and never closes /setup to the operator', async () => {
    await db.user.deleteMany();
    expect(await needsSetup(db)).toBe(true);
    await expect(signUpAna()).rejects.toThrow('not set up yet');
    // A workspace other than the platform's does not count as "set up".
    await createTestUser(db, {
      email: 'stray@agency.test',
      role: 'ADMIN',
      organizationId: 'org_x',
    });
    expect(await needsSetup(db)).toBe(true);
    const admin = await bootstrapAdmin(db, { email: 'boss@scribe.test', password: PW });
    expect(admin.organizationId).toBe('org_default');
    expect(await needsSetup(db)).toBe(false);
    await expect(signUpAna()).resolves.toMatchObject({ kind: 'verify' });
  });

  it('creates an unconfirmed admin in a new, capped workspace, audited', async () => {
    const result = await signUpAna();
    expect(result.kind).toBe('verify');
    const user = await db.user.findUniqueOrThrow({
      where: { email: 'ana@agency.test' },
      include: { organization: true },
    });
    expect(user).toMatchObject({ role: 'ADMIN', status: 'UNVERIFIED', name: 'Ana Lopez' });
    expect(user.organization.name).toBe('Lopez Agency');
    expect(user.organization.slug).toMatch(/^lopez-agency-[0-9a-f]{8}$/);
    expect(user.organizationId).not.toBe('org_default');
    const budget = await db.setting.findUnique({
      where: {
        organizationId_key: { organizationId: user.organizationId, key: 'monthly_budget_usd' },
      },
    });
    expect(budget?.value).toBe(5);
    const actions = (
      await db.auditLog.findMany({ where: { organizationId: user.organizationId } })
    ).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['organization.created', 'user.signedUp']));
  });

  it('an unconfirmed account cannot sign in, and only the right password learns why', async () => {
    await signUpAna();
    expect(await authenticateWithPassword(db, { email: 'ana@agency.test', password: PW })).toEqual({
      ok: false,
      reason: 'unverified',
    });
    expect(
      await authenticateWithPassword(db, { email: 'ana@agency.test', password: 'wrong one!!' }),
    ).toEqual({ ok: false, reason: 'bad_password' });
  });

  it('never touches an address that already has an account or an invitation', async () => {
    const { user } = await createTestUser(db, { email: 'owner@agency.test', role: 'ADMIN' });
    const result = await signUp(db, {
      name: 'Mallory',
      email: 'owner@agency.test',
      password: 'mallory password',
      workspaceName: 'Takeover',
    });
    expect(result).toEqual({ kind: 'exists', email: 'owner@agency.test' });
    const after = await db.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.organizationId).toBe(user.organizationId);
    expect(after.passwordHash).toBe(user.passwordHash);
    expect(await db.organization.count()).toBe(1);
    expect(user.organizationId).toBe(owner.organizationId);
  });

  it('signing up again while unconfirmed replaces the attempt; only the newest link works', async () => {
    const first = codeOf(await signUpAna());
    const second = codeOf(
      await signUpAna({ password: 'a brand new password', workspaceName: 'Ana Co' }),
    );
    const workspaces = await db.organization.findMany({ where: { id: { not: 'org_default' } } });
    expect(workspaces.map((w) => w.name)).toEqual(['Ana Co']);
    await expect(
      confirmEmail(db, { code: first, password: 'a brand new password' }),
    ).rejects.toThrow(/invalid, expired or already used/);
    const user = await confirmEmail(db, { code: second, password: 'a brand new password' });
    expect(user.email).toBe('ana@agency.test');
  });
});

describe('confirmEmail', () => {
  it('needs the sign-up password; a wrong one leaves the link usable', async () => {
    const code = codeOf(await signUpAna());
    await expect(confirmEmail(db, { code, password: 'not my password' })).rejects.toThrow(
      'That is not the password chosen at sign-up.',
    );
    const user = await confirmEmail(db, { code, password: PW });
    expect(user).toMatchObject({ email: 'ana@agency.test', role: 'ADMIN' });
    const row = await db.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.status).toBe('ACTIVE');
    expect(row.emailVerified).not.toBeNull();
    expect(
      await authenticateWithPassword(db, { email: 'ana@agency.test', password: PW }),
    ).toMatchObject({ ok: true });
    // Single use.
    await expect(confirmEmail(db, { code, password: PW })).rejects.toThrow(/already used/);
  });

  it('refuses an expired link', async () => {
    const code = codeOf(await signUpAna());
    await db.authToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(confirmEmail(db, { code, password: PW })).rejects.toThrow(/expired/);
  });
});

describe('resendEmailVerification', () => {
  it('sends a fresh link only to an unconfirmed account and stays silent otherwise', async () => {
    const sent: Array<{ to: string; issued: IssuedCode }> = [];
    const deliver = async (to: string, issued: IssuedCode) => {
      sent.push({ to, issued });
    };
    const old = codeOf(await signUpAna());
    await createTestUser(db, { email: 'active@agency.test', role: 'ADMIN' });
    await resendEmailVerification(db, 'active@agency.test', deliver);
    await resendEmailVerification(db, 'nobody@agency.test', deliver);
    await resendEmailVerification(db, ' ANA@agency.test ', deliver);
    expect(sent.map((s) => s.to)).toEqual(['ana@agency.test']);
    await expect(confirmEmail(db, { code: old, password: PW })).rejects.toThrow(/already used/);
    const fresh = sent[0]?.issued.code ?? '';
    await expect(confirmEmail(db, { code: fresh, password: PW })).resolves.toMatchObject({
      email: 'ana@agency.test',
    });
  });
});

describe('Google sign-up', () => {
  it('a new verified Google address gets an account and its own workspace', async () => {
    const result = await authenticateWithGoogle(db, {
      email: 'new@gmail.test',
      subject: 'google-sub-1',
      name: 'Bruno Diaz',
      emailVerified: true,
    });
    expect(result).toMatchObject({ ok: true, user: { email: 'new@gmail.test', role: 'ADMIN' } });
    const user = await db.user.findUniqueOrThrow({
      where: { email: 'new@gmail.test' },
      include: { organization: true },
    });
    expect(user).toMatchObject({ status: 'ACTIVE', googleSubject: 'google-sub-1' });
    expect(user.organization.name).toBe("Bruno's workspace");
    expect(user.passwordHash).toBeNull();
  });

  it('a Google account already linked elsewhere cannot open a second account', async () => {
    await authenticateWithGoogle(db, {
      email: 'first@gmail.test',
      subject: 'google-sub-1',
      emailVerified: true,
    });
    expect(
      await authenticateWithGoogle(db, {
        email: 'second@gmail.test',
        subject: 'google-sub-1',
        emailVerified: true,
      }),
    ).toEqual({ ok: false, reason: 'google_account_mismatch' });
  });

  it('confirms an unconfirmed sign-up and drops the password nobody proved', async () => {
    const code = codeOf(await signUpAna());
    const result = await authenticateWithGoogle(db, {
      email: 'ana@agency.test',
      subject: 'google-ana',
      emailVerified: true,
    });
    expect(result.ok).toBe(true);
    const row = await db.user.findUniqueOrThrow({ where: { email: 'ana@agency.test' } });
    expect(row).toMatchObject({
      status: 'ACTIVE',
      passwordHash: null,
      googleSubject: 'google-ana',
    });
    expect(await authenticateWithPassword(db, { email: 'ana@agency.test', password: PW })).toEqual({
      ok: false,
      reason: 'no_password',
    });
    await expect(confirmEmail(db, { code, password: PW })).rejects.toThrow(/already used/);
  });
});

describe('purgeUnverifiedAccounts', () => {
  const DAY = 24 * 60 * 60 * 1000;

  it('deletes week-old unconfirmed sign-ups with their workspace and keeps everyone else', async () => {
    await signUpAna();
    await signUp(db, {
      name: 'Recent',
      email: 'recent@agency.test',
      password: PW,
      workspaceName: 'Recent',
    });
    await createTestUser(db, { email: 'owner@agency.test', role: 'ADMIN' });
    const ana = await db.user.findUniqueOrThrow({ where: { email: 'ana@agency.test' } });
    await db.user.update({
      where: { id: ana.id },
      data: { createdAt: new Date(Date.now() - 8 * DAY) },
    });
    await db.authToken.updateMany({
      where: { userId: ana.id },
      data: { expiresAt: new Date(Date.now() - 6 * DAY) },
    });

    expect(await purgeUnverifiedAccounts(db)).toBe(1);
    expect(await db.user.findUnique({ where: { id: ana.id } })).toBeNull();
    expect(await db.organization.findUnique({ where: { id: ana.organizationId } })).toBeNull();
    expect((await db.user.findMany({ orderBy: { email: 'asc' } })).map((u) => u.email)).toEqual([
      'owner@agency.test',
      'owner@scribe.test',
      'recent@agency.test',
    ]);
    expect(await db.auditLog.count({ where: { action: 'user.unverifiedPurged' } })).toBe(1);
  });

  it('keeps an old sign-up that just asked for a new link', async () => {
    await signUpAna();
    await db.user.updateMany({ data: { createdAt: new Date(Date.now() - 8 * DAY) } });
    expect(await purgeUnverifiedAccounts(db)).toBe(0);
  });
});

describe('platform AI keys, email and caps', () => {
  async function stranger() {
    await signUpAna();
    const user = await db.user.findUniqueOrThrow({ where: { email: 'ana@agency.test' } });
    await db.user.update({ where: { id: user.id }, data: { status: 'ACTIVE' } });
    return { id: user.id, role: user.role, organizationId: user.organizationId };
  }

  it('every workspace generates with the platform key; only the platform workspace sets it', async () => {
    const ana = await stranger();
    await setOpenRouterApiKey(db, owner, 'sk-platform-key');
    expect(await getOpenRouterApiKey(db, ana)).toBe('sk-platform-key');
    await expect(setOpenRouterApiKey(db, ana, 'sk-anas-key')).rejects.toBeInstanceOf(
      AuthorizationError,
    );
    expect(await getOpenRouterApiKey(db, owner)).toBe('sk-platform-key');
  });

  it('every workspace sends through the platform sender; others cannot replace it', async () => {
    const ana = await stranger();
    const smtp = {
      serverUrl: 'smtp://u:p@mail.scribe.test:587',
      from: 'Scribe <no-reply@scribe.test>',
    };
    await setEmailConfig(db, owner, smtp);
    expect(await resolveEmailConfig(db, ana.organizationId)).toEqual({
      config: smtp,
      source: 'stored',
    });
    await expect(
      setEmailConfig(db, ana, { serverUrl: 'smtp://x:y@evil.test:25', from: 'x@evil.test' }),
    ).rejects.toBeInstanceOf(AuthorizationError);
  });

  it('holds other workspaces to the per-org cap, whatever their setting says', async () => {
    const ana = await stranger();
    await expect(updateSetting(db, ana, 'monthly_budget_usd', 50)).rejects.toBeInstanceOf(
      UserFacingError,
    );
    await expect(updateSetting(db, ana, 'monthly_budget_usd', 0)).rejects.toBeInstanceOf(
      UserFacingError,
    );
    await updateSetting(db, ana, 'monthly_budget_usd', 3);
    expect((await getSettingsForActor(db, ana)).monthly_budget_usd).toBe(3);

    // Even a value written around the service is clamped by the guard.
    await db.setting.update({
      where: {
        organizationId_key: { organizationId: ana.organizationId, key: 'monthly_budget_usd' },
      },
      data: { value: 0 },
    });
    await db.usageRecord.create({
      data: {
        organizationId: ana.organizationId,
        provider: 'openrouter',
        model: 'test-model',
        purpose: 'draft',
        costUsd: 5,
      },
    });
    const err = await assertWithinBudget(db, { organizationId: ana.organizationId }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(BudgetExceededError);
    expect(err).toMatchObject({ scope: 'monthly', limitUsd: 5 });
  });

  it('the platform workspace is not capped per org, but everyone stops at the platform total', async () => {
    const ana = await stranger();
    await updateSetting(db, owner, 'monthly_budget_usd', 500);
    await db.usageRecord.create({
      data: {
        organizationId: owner.organizationId,
        provider: 'openrouter',
        model: 'test-model',
        purpose: 'draft',
        costUsd: 20,
      },
    });
    await expect(assertWithinBudget(db, { organizationId: owner.organizationId })).resolves.toBe(
      undefined,
    );
    process.env.PLATFORM_MONTHLY_BUDGET_USD = '20';
    await expect(
      assertWithinBudget(db, { organizationId: ana.organizationId }),
    ).rejects.toMatchObject({ scope: 'platform' });
    await expect(
      assertWithinBudget(db, { organizationId: owner.organizationId }),
    ).rejects.toMatchObject({ scope: 'platform' });
  });

  it('shows each workspace its name and cap, and lets its admin rename it', async () => {
    const ana = await stranger();
    expect(await getWorkspaceForActor(db, ana)).toMatchObject({
      name: 'Lopez Agency',
      isPlatform: false,
      monthlyBudgetCapUsd: 5,
    });
    await renameWorkspace(db, ana, 'Lopez & Co');
    expect((await getWorkspaceForActor(db, ana)).name).toBe('Lopez & Co');
    expect(await getWorkspaceForActor(db, owner)).toMatchObject({
      isPlatform: true,
      monthlyBudgetCapUsd: null,
    });
  });
});
