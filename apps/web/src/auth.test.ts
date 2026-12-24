import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextAuthConfig } from 'next-auth';
import { authenticateWithPassword, getUserAccess } from '@scribe/core';
import { authLimiter, signInRules } from './lib/auth-limits';

// Auth.js itself is not under test: capture the config it is given and call the
// two callbacks that decide who gets in and who stays in.
const captured = vi.hoisted(() => ({ config: undefined as unknown }));
vi.mock('next-auth', () => ({
  default: (config: unknown) => {
    captured.config = config;
    return {};
  },
  CredentialsSignin: class extends Error {},
}));
vi.mock('next-auth/providers/credentials', () => ({ default: (options: unknown) => options }));
vi.mock('next-auth/providers/google', () => ({ default: (options: unknown) => options }));
vi.mock('@scribe/core', async (importActual) => ({
  ...(await importActual<object>()),
  authenticateWithPassword: vi.fn(),
  getUserAccess: vi.fn(),
}));

const { TooManySignInsError } = await import('./auth');
const config = captured.config as NextAuthConfig;

const user = {
  id: 'u1',
  email: 'a@test.local',
  role: 'ADMIN' as const,
  organizationId: 'org_default',
};

describe('password sign-in', () => {
  const headers = new Headers({ 'x-real-ip': '203.0.113.7' });
  const credentials = { email: user.email, password: 'guess' };
  const { authorize } = config.providers[0] as unknown as {
    authorize: (credentials: unknown, request: Request) => Promise<unknown>;
  };
  const attempt = () =>
    authorize(credentials, new Request('http://localhost/api/auth', { headers }));

  beforeEach(() => {
    vi.mocked(authenticateWithPassword).mockReset();
    for (const { key } of signInRules(headers, user.email)) authLimiter.clear(key);
  });

  it('stops checking passwords after ten failures, even for the right one', async () => {
    vi.mocked(authenticateWithPassword).mockResolvedValue({ ok: false, reason: 'bad_password' });
    for (let i = 0; i < 10; i += 1) expect(await attempt()).toBeNull();

    vi.mocked(authenticateWithPassword).mockResolvedValue({ ok: true, user });
    await expect(attempt()).rejects.toBeInstanceOf(TooManySignInsError);
    // The refusal comes before the costly password check.
    expect(authenticateWithPassword).toHaveBeenCalledTimes(10);
  });

  it('does not count sign-ins that succeed', async () => {
    vi.mocked(authenticateWithPassword).mockResolvedValue({ ok: true, user });
    for (let i = 0; i < 40; i += 1) expect(await attempt()).toMatchObject({ id: 'u1' });
  });
});

describe('session refresh', () => {
  const access = {
    role: 'ADMIN' as const,
    status: 'ACTIVE' as const,
    organizationId: 'org_default',
  };
  const jwt = (token: Record<string, unknown>, signedIn?: typeof user) =>
    config.callbacks?.jwt?.({ token, user: signedIn } as unknown as Parameters<
      NonNullable<NonNullable<NextAuthConfig['callbacks']>['jwt']>
    >[0]);
  const old = { id: 'u1', role: 'ADMIN', organizationId: 'org_default', accessCheckedAt: 0 };
  const changedAt = new Date('2026-12-24T12:00:00Z');

  it('ends sessions that began before the password changed, and keeps the ones after', async () => {
    vi.mocked(getUserAccess).mockResolvedValue({ ...access, passwordChangedAt: null });
    const before = await jwt({}, user);
    // No password change yet: neither this session nor a pre-deploy one is touched.
    expect(await jwt({ ...before, accessCheckedAt: 0 })).toMatchObject({ id: 'u1' });
    expect(await jwt({ ...old })).toMatchObject({ id: 'u1' });

    vi.mocked(getUserAccess).mockResolvedValue({ ...access, passwordChangedAt: changedAt });
    expect(await jwt({ ...before, accessCheckedAt: 0 })).toBeNull();
    expect(await jwt({ ...old })).toBeNull();
    const after = await jwt({}, user);
    expect(await jwt({ ...after, accessCheckedAt: 0 })).toMatchObject({ id: 'u1' });
  });
});
