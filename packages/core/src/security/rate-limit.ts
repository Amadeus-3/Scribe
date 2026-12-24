/**
 * In-memory sliding-window rate limits for the public auth forms (sign-up,
 * sign-in, verification resends, password resets).
 *
 * In memory is enough for the single web container Scribe runs as: a restart
 * forgets the counts, which only ever errs towards letting a person in. If the
 * web tier is ever scaled out, move this to Postgres or Redis.
 */

export interface RateLimitRule {
  /** Attempts allowed inside one window. */
  limit: number;
  windowMs: number;
}

export interface RateLimitResult {
  ok: boolean;
  /** When `ok` is false: how long until the oldest attempt leaves the window. */
  retryAfterMs: number;
}

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

export const RATE_LIMITS = {
  signUp: { limit: 5, windowMs: HOUR },
  signIn: { limit: 10, windowMs: 15 * MINUTE },
  verifyResend: { limit: 3, windowMs: HOUR },
  passwordReset: { limit: 3, windowMs: HOUR },
} as const satisfies Record<string, RateLimitRule>;

export type RateLimitName = keyof typeof RATE_LIMITS;

/** Keys kept per limiter before the stalest are dropped, so a flood cannot grow memory without bound. */
const MAX_KEYS = 10_000;

export class RateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly rule: RateLimitRule,
    private readonly now: () => number = Date.now,
  ) {}

  /** Count one attempt for `key`; refused attempts are not counted. */
  consume(key: string): RateLimitResult {
    const now = this.now();
    const since = now - this.rule.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((t) => t > since);
    if (recent.length >= this.rule.limit) {
      this.hits.set(key, recent);
      const oldest = recent[0] ?? now;
      return { ok: false, retryAfterMs: Math.max(0, oldest + this.rule.windowMs - now) };
    }
    recent.push(now);
    // Re-insert so Map order tracks recency; the first key is then the stalest.
    this.hits.delete(key);
    this.hits.set(key, recent);
    this.evict();
    return { ok: true, retryAfterMs: 0 };
  }

  reset(): void {
    this.hits.clear();
  }

  private evict(): void {
    while (this.hits.size > MAX_KEYS) {
      const stalest = this.hits.keys().next();
      if (stalest.done) return;
      this.hits.delete(stalest.value);
    }
  }
}

const limiters = new Map<RateLimitName, RateLimiter>();

/**
 * Count an attempt against one of the named limits. Every key part is joined,
 * so callers pass e.g. `[ip]` or `[ip, email]`.
 */
export function rateLimit(name: RateLimitName, keyParts: readonly string[]): RateLimitResult {
  let limiter = limiters.get(name);
  if (!limiter) {
    limiter = new RateLimiter(RATE_LIMITS[name]);
    limiters.set(name, limiter);
  }
  return limiter.consume(keyParts.map((p) => p.trim().toLowerCase()).join('|'));
}

/** Test-only: forget every count. */
export function resetRateLimitsForTests(): void {
  for (const limiter of limiters.values()) limiter.reset();
}

/** "in 42 minutes" style wording for a refusal message. */
export function retryAfterText(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / MINUTE));
  return minutes === 1 ? 'in a minute' : `in ${minutes} minutes`;
}
