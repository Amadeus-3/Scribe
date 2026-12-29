import { NextResponse } from 'next/server';
import type { NextAuthConfig } from 'next-auth';

/**
 * Edge-safe Auth.js config used by middleware (Spec §10.2). It must NOT import
 * Prisma or anything Node-only; those live in auth.ts. The `authorized`
 * callback gates every non-public route; UI hiding is never the gate (the
 * per-action `authorize()` helper enforces RBAC server-side).
 */

/**
 * Routes a signed-out visitor may open: sign in, first-run setup, redeem codes,
 * OAuth consent (checks session itself), and client approval links, where the
 * secret in the address is checked on every request.
 */
export const PUBLIC_PATHS = [
  '/login',
  '/setup',
  '/join',
  '/forgot',
  '/reset',
  '/oauth/authorize',
  '/client',
  '/api/client',
] as const;

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export const authConfig = {
  // Self-hosted behind a reverse proxy / Docker — trust the incoming host so
  // both the middleware instance and the full auth.ts instance accept it.
  trustHost: true,
  pages: { signIn: '/login', error: '/login' },
  providers: [],
  callbacks: {
    authorized({ auth, request }) {
      // The public studio overview has its own layout. Keep signed-in home
      // requests and all server actions on the protected dashboard route.
      const { pathname } = request.nextUrl;
      if (pathname === '/welcome' || pathname === '/icon.svg') return true;
      if (!auth?.user && pathname === '/' && ['GET', 'HEAD'].includes(request.method)) {
        const url = request.nextUrl.clone();
        url.pathname = '/welcome';
        // Not a rewrite: this address is AUTH_URL's, so the server would fetch its
        // own public site and fail wherever it cannot reach it.
        return NextResponse.redirect(url);
      }
      if (isPublicPath(request.nextUrl.pathname)) return true;
      return !!auth?.user;
    },
  },
} satisfies NextAuthConfig;
