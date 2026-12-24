/**
 * Counts attempts per key (an address, an email) in memory, to slow down
 * password guessing and email flooding on the public sign-in pages.
 *
 * In memory is enough because production runs exactly one web process
 * (docker-compose.prod.yml); a restart only resets the counts. With several web
 * processes each would count on its own and the real limit would be higher.
 */
export interface RateLimitRule {
  key: string;
  /** Attempts allowed within one window. */
  limit: number;
  windowMs: number;
}

export class RateLimiter {
  // A Map keeps insertion order, and a key is re-inserted when its window
  // restarts, so the first entry is always the oldest window.
  private readonly windows = new Map<string, { count: number; endsAt: number }>();
  private readonly now: () => number;
  private readonly maxKeys: number;

  constructor(options: { now?: () => number; maxKeys?: number } = {}) {
    this.now = options.now ?? Date.now;
    // Anyone can invent keys (emails), so the map must not grow without end.
    this.maxKeys = options.maxKeys ?? 10_000;
  }

  get size(): number {
    return this.windows.size;
  }

  /**
   * Count one attempt against every rule and return 0, or return how many
   * milliseconds to wait. A refused attempt counts against no rule, so someone
   * who keeps pressing the button on one blocked email does not also use up
   * the attempts of everyone sharing their address.
   */
  take(rules: readonly RateLimitRule[]): number {
    const now = this.now();
    let waitMs = 0;
    for (const { key, limit } of rules) {
      const window = this.windows.get(key);
      if (window && window.endsAt > now && window.count >= limit) {
        waitMs = Math.max(waitMs, window.endsAt - now);
      }
    }
    if (waitMs > 0) return waitMs;

    for (const { key, windowMs } of rules) {
      const window = this.windows.get(key);
      if (window && window.endsAt > now) {
        window.count += 1;
        continue;
      }
      this.windows.delete(key);
      const oldest = this.windows.keys().next();
      if (this.windows.size >= this.maxKeys && !oldest.done) this.windows.delete(oldest.value);
      this.windows.set(key, { count: 1, endsAt: now + windowMs });
    }
    return 0;
  }

  /** Give back an attempt that turned out to be legitimate, so only failures add up. */
  refund(rules: readonly RateLimitRule[]): void {
    for (const { key } of rules) {
      const window = this.windows.get(key);
      if (window && window.count > 0) window.count -= 1;
    }
  }

  clear(key: string): void {
    this.windows.delete(key);
  }
}
