import { describe, expect, it } from 'vitest';
import { RateLimiter } from '@scribe/core';
import { clientIp, forgotRules, signInRules, tooManyAttempts } from './auth-limits';

const from = (ip: string, extra: Record<string, string> = {}) =>
  new Headers({ 'x-real-ip': ip, ...extra });

describe('clientIp', () => {
  it('trusts only the header our proxy overwrites, never the one a visitor can add to', () => {
    expect(clientIp(from('203.0.113.7', { 'x-forwarded-for': '1.2.3.4, 203.0.113.7' }))).toBe(
      '203.0.113.7',
    );
    // Without the proxy (local development) everyone shares one count.
    expect(clientIp(new Headers({ 'x-forwarded-for': '1.2.3.4' }))).toBe('unknown');
  });

  it('counts an IPv6 visitor by network, because one customer owns the whole /64', () => {
    expect(clientIp(from('2001:db8:1:2:aaaa:bbbb:cccc:dddd'))).toBe('2001:db8:1:2');
    expect(clientIp(from('2001:db8:1:2::9'))).toBe('2001:db8:1:2');
    expect(clientIp(from('2001:db8::9'))).toBe('2001:db8:0:0');
    expect(clientIp(from('::1'))).toBe('0:0:0:0');
    expect(clientIp(from('::ffff:203.0.113.7'))).toBe('::ffff:203.0.113.7');
  });
});

describe('sign-in limits', () => {
  it('stops guessing one account from many addresses, and many accounts from one address', () => {
    const limiter = new RateLimiter({ now: () => 0 });
    const guess = (ip: string, email: unknown) => limiter.take(signInRules(from(ip), email));
    for (let i = 0; i < 10; i += 1) expect(guess(`10.0.0.${i}`, 'a@test.local')).toBe(0);
    expect(guess('10.0.1.1', ' A@Test.local ')).toBeGreaterThan(0);

    for (let i = 0; i < 30; i += 1) expect(guess('10.9.9.9', `u${i}@test.local`)).toBe(0);
    expect(guess('10.9.9.9', 'someone@test.local')).toBeGreaterThan(0);
  });

  it('limits reset emails separately from sign-in', () => {
    const limiter = new RateLimiter({ now: () => 0 });
    for (let i = 0; i < 5; i += 1) {
      expect(limiter.take(forgotRules(from(`10.0.0.${i}`), 'a@test.local'))).toBe(0);
    }
    expect(limiter.take(forgotRules(from('10.0.1.1'), 'a@test.local'))).toBeGreaterThan(0);
    expect(limiter.take(signInRules(from('10.0.1.1'), 'a@test.local'))).toBe(0);
  });
});

it('says how long to wait in whole minutes', () => {
  expect(tooManyAttempts(1)).toBe('Too many attempts. Try again in 1 minute.');
  expect(tooManyAttempts(61_000)).toBe('Too many attempts. Try again in 2 minutes.');
});
