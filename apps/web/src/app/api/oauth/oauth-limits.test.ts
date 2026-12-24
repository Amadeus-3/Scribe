import { beforeEach, expect, it, vi } from 'vitest';
import { exchangeOAuthAuthorizationCode, McpAuthError, registerOAuthClient } from '@scribe/core';
import { POST as register } from './register/route';
import { POST as token } from './token/route';

vi.mock('@scribe/core', async (importActual) => ({
  ...(await importActual<object>()),
  exchangeOAuthAuthorizationCode: vi.fn(),
  registerOAuthClient: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(registerOAuthClient)
    .mockReset()
    .mockResolvedValue({} as never);
  vi.mocked(exchangeOAuthAuthorizationCode)
    .mockReset()
    .mockResolvedValue({} as never);
});

function post(ip: string): Request {
  return new Request('http://localhost/api/oauth', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': ip },
    body: '{}',
  });
}

it('refuses endless app registrations from one address', async () => {
  for (let i = 0; i < 20; i += 1) expect((await register(post('10.1.0.1'))).status).toBe(201);
  const refused = await register(post('10.1.0.1'));
  expect(refused.status).toBe(429);
  expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
  expect(await refused.json()).toMatchObject({
    error_description: expect.stringMatching(/^Too many attempts/),
  });
  expect(registerOAuthClient).toHaveBeenCalledTimes(20);
  expect((await register(post('10.1.0.2'))).status).toBe(201);
});

it('counts only failed code exchanges', async () => {
  for (let i = 0; i < 40; i += 1) expect((await token(post('10.2.0.1'))).status).toBe(200);
  vi.mocked(exchangeOAuthAuthorizationCode).mockRejectedValue(
    new McpAuthError('Invalid authorization code.', 'invalid_grant'),
  );
  for (let i = 0; i < 30; i += 1) expect((await token(post('10.2.0.1'))).status).toBe(400);
  expect((await token(post('10.2.0.1'))).status).toBe(429);
});
