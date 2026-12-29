import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createTestUser, getTestPrisma, truncateAll } from '../test/db';
import { CrossTenantAccessError } from '../tenancy/scope';
import { AuthorizationError, type Actor } from '../auth/authorize';
import {
  UserManagementError,
  deleteInvitation,
  inviteUser,
  listTeam,
  setUserStatus,
  updateUserRole,
} from './user-service';
import { resolveDigestRecipients } from './pipeline-service';
import { issueInviteCode, issuePasswordResetCode, redeemAuthCode } from './auth-service';

const db = getTestPrisma();

let admin: Actor;
let editor: Actor;

beforeAll(async () => {
  await db.$connect();
});
afterAll(async () => {
  await db.$disconnect();
});
beforeEach(async () => {
  await truncateAll(db);
  admin = (await createTestUser(db, { email: 'admin@test.local', role: 'ADMIN' })).actor;
  editor = (await createTestUser(db, { email: 'editor@test.local', role: 'EDITOR' })).actor;
});

describe('inviteUser', () => {
  it('only ADMIN may invite; the row is INVITED and audited in the same transaction', async () => {
    await expect(inviteUser(db, editor, { email: 'x@test.local', role: 'VIEWER' })).rejects.toThrow(
      AuthorizationError,
    );

    const invited = await inviteUser(db, admin, { email: ' New@Test.local ', role: 'EDITOR' });
    expect(invited.email).toBe('new@test.local');

    const row = await db.user.findUniqueOrThrow({ where: { id: invited.id } });
    expect(row).toMatchObject({ status: 'INVITED', role: 'EDITOR', invitedById: admin.id });
    expect(row.invitedAt).toBeInstanceOf(Date);

    const audit = await db.auditLog.findFirstOrThrow({ where: { action: 'user.invited' } });
    expect(audit).toMatchObject({
      actorId: admin.id,
      entityId: invited.id,
      metadata: { role: 'EDITOR' },
    });

    // The invite code comes back once; the database only holds its hash.
    expect(invited.code).toHaveLength(43);
    const token = await db.authToken.findFirstOrThrow({ where: { userId: invited.id } });
    expect(token.purpose).toBe('INVITE');
    expect(token.tokenHash).not.toContain(invited.code);
    expect(token.createdById).toBe(admin.id);
  });

  it('rejects malformed email and duplicate accounts', async () => {
    await expect(inviteUser(db, admin, { email: 'nope', role: 'VIEWER' })).rejects.toMatchObject({
      name: 'ZodError',
    });
    await expect(
      inviteUser(db, admin, { email: 'editor@test.local', role: 'VIEWER' }),
    ).rejects.toThrow(UserManagementError);
  });

  it('listTeam resolves the inviter email and is ADMIN-only', async () => {
    const invited = await inviteUser(db, admin, { email: 'new@test.local', role: 'VIEWER' });
    const team = await listTeam(db, admin);
    expect(team.find((m) => m.id === invited.id)?.invitedByEmail).toBe('admin@test.local');
    expect(team.find((m) => m.id === admin.id)?.invitedByEmail).toBeNull();
    await expect(listTeam(db, editor)).rejects.toThrow(AuthorizationError);
  });
});

describe('roles and status', () => {
  it('changes a role with an audit row carrying from/to', async () => {
    await updateUserRole(db, admin, editor.id, 'ADMIN');
    expect((await db.user.findUniqueOrThrow({ where: { id: editor.id } })).role).toBe('ADMIN');
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: 'user.roleChanged' } });
    expect(audit.metadata).toMatchObject({ from: 'EDITOR', to: 'ADMIN' });
  });

  it('refuses to demote or disable the last active admin', async () => {
    await expect(updateUserRole(db, admin, admin.id, 'EDITOR')).rejects.toThrow(
      /last active admin/,
    );
    await expect(setUserStatus(db, admin, admin.id, 'DISABLED')).rejects.toThrow(
      UserManagementError,
    );
    // A second ACTIVE admin lifts the guard; an INVITED admin does not count.
    const invitedAdmin = await inviteUser(db, admin, { email: 'a2@test.local', role: 'ADMIN' });
    await expect(updateUserRole(db, admin, admin.id, 'EDITOR')).rejects.toThrow(
      /last active admin/,
    );
    await redeemAuthCode(db, 'INVITE', { code: invitedAdmin.code, password: 'a fine password' });
    await updateUserRole(db, admin, admin.id, 'EDITOR');
    expect((await db.user.findUniqueOrThrow({ where: { id: admin.id } })).role).toBe('EDITOR');
  });

  it('disables and re-enables with audits; never lets you disable yourself', async () => {
    await setUserStatus(db, admin, editor.id, 'DISABLED');
    expect((await db.user.findUniqueOrThrow({ where: { id: editor.id } })).status).toBe('DISABLED');
    await setUserStatus(db, admin, editor.id, 'ACTIVE');
    expect(
      await db.auditLog.count({ where: { action: { in: ['user.disabled', 'user.enabled'] } } }),
    ).toBe(2);
    await expect(setUserStatus(db, admin, admin.id, 'DISABLED')).rejects.toThrow(/your own/);
    await expect(setUserStatus(db, editor, admin.id, 'DISABLED')).rejects.toThrow(
      AuthorizationError,
    );
  });

  it('deletes only unused invitations', async () => {
    const invited = await inviteUser(db, admin, { email: 'new@test.local', role: 'VIEWER' });
    await expect(deleteInvitation(db, admin, editor.id)).rejects.toThrow(/unused invitations/);
    await deleteInvitation(db, admin, invited.id);
    expect(await db.user.findUnique({ where: { id: invited.id } })).toBeNull();
    expect(await db.auditLog.count({ where: { action: 'user.invitationDeleted' } })).toBe(1);
  });

  it('digest recipients skip invited and disabled accounts', async () => {
    await inviteUser(db, admin, { email: 'pending@test.local', role: 'EDITOR' });
    await setUserStatus(db, admin, editor.id, 'DISABLED');
    expect(await resolveDigestRecipients(db, 'org_default', [])).toEqual(['admin@test.local']);
  });
});

describe('one workspace per person', () => {
  let outsider: Actor;
  beforeEach(async () => {
    outsider = (
      await createTestUser(db, {
        email: 'owner@other.test',
        role: 'ADMIN',
        organizationId: 'org_b',
      })
    ).actor;
  });

  it('an invitee joins the inviter’s organisation', async () => {
    const invited = await inviteUser(db, outsider, { email: 'hire@other.test', role: 'EDITOR' });
    const row = await db.user.findUniqueOrThrow({ where: { id: invited.id } });
    expect(row.organizationId).toBe('org_b');
  });

  it('an address that already has an account elsewhere cannot be invited, without saying where', async () => {
    await expect(
      inviteUser(db, outsider, { email: 'editor@test.local', role: 'VIEWER' }),
    ).rejects.toThrow('This email already has a Plurafold account.');
  });

  it('another organisation’s people are not found for any team action', async () => {
    const pending = await inviteUser(db, admin, { email: 'pending@test.local', role: 'EDITOR' });
    await expect(updateUserRole(db, outsider, editor.id, 'ADMIN')).rejects.toBeInstanceOf(
      CrossTenantAccessError,
    );
    await expect(setUserStatus(db, outsider, editor.id, 'DISABLED')).rejects.toBeInstanceOf(
      CrossTenantAccessError,
    );
    await expect(deleteInvitation(db, outsider, pending.id)).rejects.toBeInstanceOf(
      CrossTenantAccessError,
    );
    await expect(issueInviteCode(db, outsider, pending.id)).rejects.toThrow('User not found.');
    await expect(issuePasswordResetCode(db, outsider, editor.id)).rejects.toThrow(
      'User not found.',
    );
    expect((await listTeam(db, outsider)).map((m) => m.email)).toEqual(['owner@other.test']);
  });

  it('the last-admin guard counts admins of the same organisation only', async () => {
    // org_default has one admin; org_b's admin must not count as "another admin" for it.
    await expect(updateUserRole(db, admin, admin.id, 'EDITOR')).rejects.toThrow(
      'Cannot demote the last active admin.',
    );
  });
});
