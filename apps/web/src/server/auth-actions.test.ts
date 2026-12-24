import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthFlowError, logger, redeemAuthCode, requestPasswordReset } from '@scribe/core';
import { signIn } from '@/auth';
import { forgotPasswordAction, loginAction, resetPasswordAction } from './auth-actions';

const request = vi.hoisted(() => ({ ip: '', after: [] as Array<() => unknown> }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-real-ip': request.ip }) }));
vi.mock('next/server', () => ({ after: (task: () => unknown) => request.after.push(task) }));
vi.mock('next-auth', () => ({ AuthError: class extends Error {} }));
vi.mock('@/auth', () => ({
  signIn: vi.fn(),
  signOut: vi.fn(),
  TooManySignInsError: class extends Error {
    waitMs = 5 * 60_000;
  },
}));
vi.mock('@scribe/core', async (importActual) => ({
  ...(await importActual<object>()),
  getEnv: () => ({
    EMAIL_SERVER: 'smtp://mail.test',
    EMAIL_FROM: 'scribe@test.local',
    APP_BASE_URL: 'http://localhost:3000',
  }),
  requestPasswordReset: vi.fn(),
  redeemAuthCode: vi.fn(),
}));

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

let visitor = 0;
beforeEach(() => {
  vi.resetAllMocks();
  request.after = [];
  // Counts live for the whole process, so each test is a new visitor.
  request.ip = `203.0.113.${(visitor += 1)}`;
});

describe('forgotPasswordAction', () => {
  const ask = (email: string) => forgotPasswordAction({ ok: false }, form({ email }));

  it('answers before looking the address up, so the time taken reveals nothing', async () => {
    const state = await ask('a@test.local');
    expect(state).toMatchObject({ ok: true, message: expect.stringMatching(/If that address/) });
    expect(requestPasswordReset).not.toHaveBeenCalled();

    expect(request.after).toHaveLength(1);
    await request.after[0]?.();
    expect(requestPasswordReset).toHaveBeenCalledTimes(1);
  });

  it('logs a failed email without the address', async () => {
    const warn = vi.spyOn(logger, 'warn');
    vi.mocked(requestPasswordReset).mockRejectedValue(new Error('no mailbox b@test.local'));
    await ask('b@test.local');
    await request.after[0]?.();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('b@test.local');
  });

  it('stops after five requests for one address', async () => {
    for (let i = 0; i < 5; i += 1) expect((await ask('c@test.local')).ok).toBe(true);
    expect(await ask('c@test.local')).toEqual({
      ok: false,
      error: 'Too many attempts. Try again in 60 minutes.',
    });
    expect(request.after).toHaveLength(5);
  });
});

describe('loginAction', () => {
  it('says plainly when sign-in is blocked for a while', async () => {
    const { TooManySignInsError } = await import('@/auth');
    vi.mocked(signIn).mockRejectedValue(new TooManySignInsError(5 * 60_000));
    expect(await loginAction({ ok: false }, form({ email: 'a@test.local' }))).toEqual({
      ok: false,
      error: 'Too many attempts. Try again in 5 minutes.',
    });
  });
});

describe('resetPasswordAction', () => {
  it('stops trying codes after twenty failures', async () => {
    vi.mocked(redeemAuthCode).mockRejectedValue(new AuthFlowError('That reset link is invalid.'));
    const attempt = () =>
      resetPasswordAction(
        { ok: false },
        form({ code: 'x'.repeat(43), password: 'new password', confirmPassword: 'new password' }),
      );
    for (let i = 0; i < 20; i += 1) await attempt();
    expect((await attempt()).error).toMatch(/^Too many attempts/);
    expect(redeemAuthCode).toHaveBeenCalledTimes(20);
  });
});
