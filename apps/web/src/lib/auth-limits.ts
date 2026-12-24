import { RateLimiter, type RateLimitRule } from '@scribe/core';

/**
 * How often one visitor may try the public account pages. Limits are per
 * address (someone guessing many accounts) and per email (many addresses
 * guessing one account), and count the same whether or not the account exists.
 */
const MINUTE_MS = 60_000;

// Next can load this file once for pages and once for API routes; keeping the
// counts on globalThis makes both use the same ones.
const shared = globalThis as unknown as { scribeAuthLimiter?: RateLimiter };
export const authLimiter: RateLimiter = (shared.scribeAuthLimiter ??= new RateLimiter());

/**
 * The visitor's address, from the one header the reverse proxy always overwrites
 * (deploy/nginx-scribe.conf, deploy/Caddyfile). X-Forwarded-For is not used:
 * nginx adds to whatever the visitor sent, so its start can be made up.
 */
export function clientIp(headers: Headers): string {
  const ip = headers.get('x-real-ip')?.trim().slice(0, 64);
  if (!ip) return 'unknown';
  if (!ip.includes(':') || ip.includes('.')) return ip;
  // One IPv6 customer owns a whole /64 and can use a new address every time.
  const [head = '', tail] = ip.split('::');
  const left = head.split(':').filter(Boolean);
  const right = (tail ?? '').split(':').filter(Boolean);
  const skipped = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  return [...left, ...Array<string>(skipped).fill('0'), ...right].slice(0, 4).join(':');
}

function byIp(action: string, headers: Headers, limit: number, minutes: number): RateLimitRule {
  return { key: `${action}:ip:${clientIp(headers)}`, limit, windowMs: minutes * MINUTE_MS };
}

function byEmail(action: string, email: unknown, limit: number, minutes: number): RateLimitRule {
  const address = typeof email === 'string' ? email.trim().toLowerCase().slice(0, 320) : '';
  return { key: `${action}:email:${address}`, limit, windowMs: minutes * MINUTE_MS };
}

/**
 * Failed password sign-ins. The strict limit is for one visitor on one account.
 * The one for the account as a whole is far higher than one visitor can reach,
 * or anybody who knows a client's email could lock that client out.
 */
export function signInRules(headers: Headers, email: unknown): RateLimitRule[] {
  const visitor = `sign-in:${clientIp(headers)}`;
  return [
    byIp('sign-in', headers, 30, 15),
    byEmail(visitor, email, 10, 15),
    byEmail('sign-in', email, 50, 15),
  ];
}

/** Someone who just proved the account is theirs starts again from zero. */
export function forgetFailedSignIns(headers: Headers, email: string): void {
  for (const { key } of signInRules(headers, email)) authLimiter.clear(key);
}

/** Failed setup tokens, invite codes and reset codes. */
export function codeRules(headers: Headers): RateLimitRule[] {
  return [byIp('code', headers, 20, 15)];
}

/** Reset emails asked for, found or not. */
export function forgotRules(headers: Headers, email: unknown): RateLimitRule[] {
  return [byIp('forgot', headers, 10, 60), byEmail('forgot', email, 5, 60)];
}

/** Apps registering themselves for MCP access. */
export function appRegistrationRules(headers: Headers): RateLimitRule[] {
  return [byIp('app-registration', headers, 20, 60)];
}

/** Failed exchanges of an MCP consent for a token. */
export function tokenExchangeRules(headers: Headers): RateLimitRule[] {
  return [byIp('token-exchange', headers, 30, 15)];
}

export function tooManyAttempts(waitMs: number): string {
  const minutes = Math.max(1, Math.ceil(waitMs / MINUTE_MS));
  return `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
}
