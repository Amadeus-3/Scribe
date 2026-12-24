import { BlockList, isIP, isIPv6 } from 'node:net';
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

// https://www.cloudflare.com/ips/ (read 2026-12-24; it changes every few years).
// An address missing here only means its visitors share one count.
const CLOUDFLARE_NETWORKS = [
  ...['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22'],
  ...['141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20'],
  ...['197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13'],
  ...['104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22'],
  ...['2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32'],
  ...['2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32'],
];
const cloudflare = new BlockList();
for (const network of CLOUDFLARE_NETWORKS) {
  const [address = '', prefix] = network.split('/');
  cloudflare.addSubnet(address, Number(prefix), isIPv6(address) ? 'ipv6' : 'ipv4');
}

function isCloudflare(ip: string): boolean {
  return isIP(ip) !== 0 && cloudflare.check(ip, isIPv6(ip) ? 'ipv6' : 'ipv4');
}

/**
 * The visitor's address, from the one header the reverse proxy always overwrites
 * (deploy/nginx-scribe.conf, deploy/Caddyfile). X-Forwarded-For is not used:
 * nginx adds to whatever the visitor sent, so its start can be made up.
 *
 * With Cloudflare in front, that header holds Cloudflare's own address, and the
 * visitor's is in CF-Connecting-IP. Anyone can send that one, so it counts only
 * when the connection did come from Cloudflare.
 */
export function clientIp(headers: Headers): string {
  const peer = headers.get('x-real-ip')?.trim().slice(0, 64);
  if (!peer) return 'unknown';
  const visitor = headers.get('cf-connecting-ip')?.trim().slice(0, 64);
  const ip = visitor && isCloudflare(peer) ? visitor : peer;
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
