import { headers } from 'next/headers';

/** Anything with a case-insensitive `get`, so the parser is testable without Next. */
interface HeaderLookup {
  get(name: string): string | null;
}

/**
 * The visitor's address as the reverse proxy saw it, for rate limiting only.
 *
 * `x-real-ip` first: production nginx sets it to `$remote_addr`, overwriting
 * whatever the client sent. Otherwise the LAST `x-forwarded-for` entry: nginx
 * appends the peer it accepted the connection from, and Caddy sets only the
 * client, so the last entry is the one our proxy wrote. Earlier entries are
 * whatever the client claimed and would let anyone pick a fresh key per
 * request. Without either header there is nothing trustworthy, and every such
 * request shares the 'unknown' bucket.
 */
export function clientIpFrom(lookup: HeaderLookup): string {
  const realIp = lookup.get('x-real-ip')?.trim();
  if (realIp) return realIp;
  const forwarded = lookup.get('x-forwarded-for');
  if (forwarded) {
    const last = forwarded
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)
      .at(-1);
    if (last) return last;
  }
  return 'unknown';
}

/** The current request's client address (server components and actions only). */
export async function clientIp(): Promise<string> {
  return clientIpFrom(await headers());
}
