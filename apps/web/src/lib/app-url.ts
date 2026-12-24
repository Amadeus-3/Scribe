import { getEnv } from '@scribe/core';

/** Absolute URL on this instance, for links that leave the app (emails, copy-paste). */
export function absoluteUrl(path: string): string {
  return new URL(path, getEnv().APP_BASE_URL).toString();
}

export function appHost(): string {
  return new URL(getEnv().APP_BASE_URL).host;
}

/**
 * Reduce a post-login destination to a path on this instance. The auth
 * middleware sends the full URL of the page that was asked for, so a
 * same-origin absolute URL is accepted; anything else falls back to `/`.
 * Parsing first means disguised forms (`/\evil`, `/<tab>/evil`) are judged the
 * way a browser would read them.
 */
export function safeRedirectPath(candidate: unknown): string {
  if (typeof candidate !== 'string') return '/';
  const { origin } = new URL(getEnv().APP_BASE_URL);
  let url: URL;
  try {
    url = new URL(candidate, origin);
  } catch {
    return '/';
  }
  // A path starting with `//` would be read as another host once it stands alone.
  if (url.origin !== origin || url.pathname.startsWith('//')) return '/';
  return `${url.pathname}${url.search}${url.hash}`;
}
