import NextAuth from 'next-auth';
import Credentials from 'next-auth/providers/credentials';
import Google from 'next-auth/providers/google';
import {
  prisma,
  logger,
  authenticateWithGoogle,
  authenticateWithPassword,
  findUserIdByEmail,
  getUserAccess,
} from '@scribe/core';
import type { Role } from '@scribe/core';
import { authConfig } from './auth.config';
import { GOOGLE_REFUSAL_CODE, googleSignInCredentials } from './lib/google-sign-in';
import { UnverifiedEmailSignin } from './lib/unverified-sign-in';

/**
 * Full Auth.js config (Node runtime): email + password, plus Google when
 * AUTH_GOOGLE_ID/SECRET are set, with JWT sessions (Spec §10.2). Who may sign
 * in lives in @scribe/core (authenticateWithPassword, authenticateWithGoogle)
 * so it is integration-tested without Auth.js. A Google-verified email with no
 * account gets one, with its own workspace, exactly like an email sign-up.
 *
 * JWT sessions let middleware authorize at the edge without a DB hit; this
 * file re-reads role, status and organisation from the database at sign-in and
 * again every ACCESS_REFRESH_MS, so a demoted or disabled account loses its
 * session without waiting for the JWT to expire.
 */
const ACCESS_REFRESH_MS = 5 * 60 * 1000;

const google = googleSignInCredentials();

export const { handlers, auth, signIn, signOut } = NextAuth({
  ...authConfig,
  session: { strategy: 'jwt' },
  trustHost: true,
  providers: [
    Credentials({
      credentials: { email: {}, password: {} },
      async authorize(credentials) {
        const result = await authenticateWithPassword(prisma, {
          email: credentials?.email,
          password: credentials?.password,
        });
        if (!result.ok) {
          logger.warn({ reason: result.reason }, 'Blocked sign-in');
          // Core reports 'unverified' only once the password matched, so the
          // person who chose it may learn why; every other reason stays
          // server-side and the UI only ever says "invalid".
          if (result.reason === 'unverified') throw new UnverifiedEmailSignin();
          return null;
        }
        return {
          id: result.user.id,
          email: result.user.email,
          role: result.user.role,
          organizationId: result.user.organizationId,
        };
      },
    }),
    ...(google ? [Google({ clientId: google.clientId, clientSecret: google.clientSecret })] : []),
  ],
  callbacks: {
    ...authConfig.callbacks,
    async signIn({ account, profile }) {
      if (account?.provider !== 'google') return true;
      const result = await authenticateWithGoogle(prisma, {
        email: profile?.email,
        subject: account.providerAccountId,
        // Names the workspace of a first-time Google sign-up ("Ana's workspace").
        name: profile?.name,
        emailVerified: profile?.email_verified,
      });
      if (!result.ok) {
        logger.warn({ reason: result.reason }, 'Blocked Google sign-in');
        return `/login?error=${GOOGLE_REFUSAL_CODE[result.reason]}`;
      }
      return true;
    },
    async jwt({ token, user, account }) {
      // `user` is only present on sign-in; read the authoritative role and
      // organisation from the DB rather than trusting the provider's object.
      if (user) {
        // A Google `user.id` is Google's id, not ours: map the email signIn
        // just admitted to its Scribe account.
        const id =
          account?.provider === 'google' ? await findUserIdByEmail(prisma, user.email) : user.id;
        if (!id) return null;
        const access = await getUserAccess(prisma, id);
        if (!access) return null;
        token.id = id;
        token.role = access.role;
        token.organizationId = access.organizationId;
        token.accessCheckedAt = Date.now();
        return token;
      }
      // A token minted before tenancy has no organisation and so no scope to
      // query in; signing it out makes the person sign in again and get one.
      if (typeof token.id !== 'string' || typeof token.organizationId !== 'string') return null;
      const checkedAt = typeof token.accessCheckedAt === 'number' ? token.accessCheckedAt : 0;
      if (checkedAt + ACCESS_REFRESH_MS < Date.now()) {
        const access = await getUserAccess(prisma, token.id);
        // Returning null makes Auth.js clear the session cookie.
        if (!access || access.status !== 'ACTIVE') return null;
        token.role = access.role;
        token.organizationId = access.organizationId;
        token.accessCheckedAt = Date.now();
      }
      return token;
    },
    session({ session, token }) {
      if (typeof token.id === 'string') session.user.id = token.id;
      if (typeof token.role === 'string') session.user.role = token.role as Role;
      if (typeof token.organizationId === 'string') {
        session.user.organizationId = token.organizationId;
      }
      return session;
    },
  },
});
