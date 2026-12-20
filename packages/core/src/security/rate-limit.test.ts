import { afterEach, describe, expect, it } from 'vitest';
import {
  RATE_LIMITS,
  RateLimiter,
  rateLimit,
  resetRateLimitsForTests,
  retryAfterText,
} from './rate-limit';

describe('RateLimiter', () => {
  it('allows the limit inside a window, then refuses with the time left', () => {
    let now = 1_000;
    const limiter = new RateLimiter({ limit: 2, windowMs: 60_000 }, () => now);
    expect(limiter.consume('a').ok).toBe(true);
    now += 10_000;
    expect(limiter.consume('a').ok).toBe(true);
    now += 10_000;
    expect(limiter.consume('a')).toEqual({ ok: false, retryAfterMs: 40_000 });
    // Another key has its own budget.
    expect(limiter.consume('b').ok).toBe(true);
  });

  it('slides: an attempt leaves the window and frees a slot', () => {
    let now = 0;
    const limiter = new RateLimiter({ limit: 1, windowMs: 1_000 }, () => now);
    expect(limiter.consume('a').ok).toBe(true);
    now = 999;
    expect(limiter.consume('a').ok).toBe(false);
    now = 1_001;
    expect(limiter.consume('a').ok).toBe(true);
  });

  it('does not count refused attempts, so hammering does not extend the lockout', () => {
    let now = 0;
    const limiter = new RateLimiter({ limit: 1, windowMs: 1_000 }, () => now);
    limiter.consume('a');
    for (let i = 0; i < 50; i += 1) {
      now += 10;
      limiter.consume('a');
    }
    now = 1_001;
    expect(limiter.consume('a').ok).toBe(true);
  });
});

describe('named limits', () => {
  afterEach(() => resetRateLimitsForTests());

  it('sign-up allows 5 per IP per hour', () => {
    for (let i = 0; i < RATE_LIMITS.signUp.limit; i += 1) {
      expect(rateLimit('signUp', ['203.0.113.7']).ok).toBe(true);
    }
    expect(rateLimit('signUp', ['203.0.113.7']).ok).toBe(false);
    expect(rateLimit('signUp', ['198.51.100.2']).ok).toBe(true);
  });

  it('keys ignore case and spaces, so an email cannot dodge the limit by its spelling', () => {
    for (let i = 0; i < RATE_LIMITS.verifyResend.limit; i += 1) {
      rateLimit('verifyResend', ['1.2.3.4', 'Ana@Example.com']);
    }
    expect(rateLimit('verifyResend', ['1.2.3.4', ' ana@example.com ']).ok).toBe(false);
  });

  it('words the wait for people', () => {
    expect(retryAfterText(10_000)).toBe('in a minute');
    expect(retryAfterText(42 * 60_000)).toBe('in 42 minutes');
  });
});
