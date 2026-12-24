import { describe, expect, it } from 'vitest';
import { RateLimiter } from '@scribe/core';
import {
  authLimiter,
  clientIp,
  forgetFailedSignIns,
  forgotRules,
  signInRules,
  tooManyAttempts,
} from './auth-limits';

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

  it('looks behind Cloudflare, or every visitor would share one count', () => {
    const visitor = { 'cf-connecting-ip': '198.51.100.9' };
    expect(clientIp(from('188.114.97.5', visitor))).toBe('198.51.100.9');
    expect(clientIp(from('2a06:98c1:3121::2', visitor))).toBe('198.51.100.9');
    expect(clientIp(from('172.70.1.1', { 'cf-connecting-ip': '2001:db8:1:2::9' }))).toBe(
      '2001:db8:1:2',
    );
    // Cloudflare always sends the header; without it, its own address is all we know.
    expect(clientIp(from('188.114.97.5'))).toBe('188.114.97.5');
  });

  it('ignores a Cloudflare header from anyone who is not Cloudflare', () => {
    expect(clientIp(from('203.0.113.7', { 'cf-connecting-ip': '1.2.3.4' }))).toBe('203.0.113.7');
    expect(clientIp(from('nonsense', { 'cf-connecting-ip': '1.2.3.4' }))).toBe('nonsense');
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
    for (let i = 0; i < 50; i += 1) expect(guess(`10.0.0.${i}`, 'a@test.local')).toBe(0);
    expect(guess('10.0.1.1', ' A@Test.local ')).toBeGreaterThan(0);

    for (let i = 0; i < 30; i += 1) expect(guess('10.9.9.9', `u${i}@test.local`)).toBe(0);
    expect(guess('10.9.9.9', 'someone@test.local')).toBeGreaterThan(0);
  });

  it('blocks the visitor who keeps guessing, not the owner of the account', () => {
    const limiter = new RateLimiter({ now: () => 0 });
    const guess = (ip: string) => limiter.take(signInRules(from(ip), 'client@test.local'));
    for (let i = 0; i < 10; i += 1) expect(guess('10.6.6.6')).toBe(0);
    for (let i = 0; i < 40; i += 1) expect(guess('10.6.6.6')).toBeGreaterThan(0);
    expect(guess('10.1.1.1')).toBe(0);
  });

  it('starts again from zero for someone who proved the account is theirs', () => {
    const headers = from('10.2.2.2');
    const rules = signInRules(headers, 'back@test.local');
    for (let i = 0; i < 10; i += 1) authLimiter.take(rules);
    expect(authLimiter.take(rules)).toBeGreaterThan(0);
    forgetFailedSignIns(headers, 'back@test.local');
    expect(authLimiter.take(rules)).toBe(0);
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
