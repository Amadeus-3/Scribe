import { describe, expect, it } from 'vitest';
import { RateLimiter } from './rate-limit';

const MINUTE = 60_000;

function setup(maxKeys?: number) {
  let now = 1_000_000;
  const limiter = new RateLimiter({ now: () => now, maxKeys });
  const rule = (key: string, limit = 3) => ({ key, limit, windowMs: 15 * MINUTE });
  return { limiter, rule, advance: (ms: number) => (now += ms) };
}

describe('RateLimiter', () => {
  it('allows up to the limit, then says how long to wait, then opens again', () => {
    const { limiter, rule, advance } = setup();
    for (let i = 0; i < 3; i += 1) expect(limiter.take([rule('ip:a')])).toBe(0);
    advance(5 * MINUTE);
    expect(limiter.take([rule('ip:a')])).toBe(10 * MINUTE);
    expect(limiter.take([rule('ip:b')])).toBe(0);
    advance(10 * MINUTE);
    expect(limiter.take([rule('ip:a')])).toBe(0);
  });

  it('counts a blocked attempt against none of its keys', () => {
    const { limiter, rule } = setup();
    for (let i = 0; i < 3; i += 1) limiter.take([rule('email:x')]);
    for (let i = 0; i < 10; i += 1) {
      expect(limiter.take([rule('ip:a'), rule('email:x')])).toBe(15 * MINUTE);
    }
    expect(limiter.take([rule('ip:a')])).toBe(0);
  });

  it('gives back an attempt that succeeded, and forgets a key on request', () => {
    const { limiter, rule } = setup();
    for (let i = 0; i < 10; i += 1) {
      expect(limiter.take([rule('ip:a')])).toBe(0);
      limiter.refund([rule('ip:a')]);
    }
    for (let i = 0; i < 3; i += 1) limiter.take([rule('email:x')]);
    limiter.clear('email:x');
    expect(limiter.take([rule('email:x')])).toBe(0);
    limiter.refund([rule('never-seen')]);
  });

  it('never holds more keys than its cap, dropping the oldest first', () => {
    const { limiter, rule } = setup(100);
    limiter.take([rule('first', 1)]);
    for (let i = 0; i < 99; i += 1) limiter.take([rule(`k${i}`, 1)]);
    expect(limiter.take([rule('first', 1)])).toBeGreaterThan(0);
    for (let i = 0; i < 500; i += 1) limiter.take([rule(`more${i}`, 1)]);
    expect(limiter.size).toBe(100);
    expect(limiter.take([rule('first', 1)])).toBe(0);
    expect(limiter.take([rule('more499', 1)])).toBeGreaterThan(0);
  });
});
