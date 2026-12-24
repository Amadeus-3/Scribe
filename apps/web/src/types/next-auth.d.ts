import type { Role } from '@prisma/client';
import type { DefaultSession } from 'next-auth';

// Augment Auth.js types with our `id` + `role` (Spec §10.2 RBAC) and the
// organisation every query is scoped to.
declare module 'next-auth' {
  interface Session {
    user: {
      id: string;
      role: Role;
      organizationId: string;
    } & DefaultSession['user'];
  }
  interface User {
    role?: Role;
    organizationId?: string;
  }
}

declare module 'next-auth/jwt' {
  interface JWT {
    id?: string;
    role?: Role;
    /** The user's organisation, re-read with role/status. Absent on pre-tenancy tokens. */
    organizationId?: string;
    /** Epoch ms of the last role/status re-read from the database. */
    accessCheckedAt?: number;
    /**
     * When the password had last been set at sign-in (epoch ms, 0 for never).
     * Absent on tokens from before this was saved.
     */
    passwordChangedAt?: number;
  }
}
