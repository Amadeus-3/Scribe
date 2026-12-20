import { describe, it, expect, vi } from 'vitest';
import { NonRetriableError } from 'inngest';
import type { PrismaClient } from '@scribe/core';
import { eventTenant, eventTenantForFailure, tenantScope } from './tenant';

/** An asset that belongs to org_a / brd_a in the database, whatever an event says. */
function dbWithAsset(found: boolean): PrismaClient {
  const row = found ? { brandId: 'brd_a', brand: { organizationId: 'org_a' } } : null;
  return { mediaAsset: { findUnique: vi.fn().mockResolvedValue(row) } } as unknown as PrismaClient;
}

const asset = { kind: 'asset', id: 'ast_1' } as const;

describe('eventTenant', () => {
  it('takes the tenant from the entity, not the payload', async () => {
    const tenant = await eventTenant(dbWithAsset(true), asset, {
      organizationId: 'org_a',
      brandId: 'brd_a',
    });
    expect(tenant).toEqual({ organizationId: 'org_a', brandId: 'brd_a', siteId: null });
    expect(tenant && tenantScope(tenant)).toEqual({ organizationId: 'org_a', brandId: 'brd_a' });
  });

  it('stops the run without retrying when the payload names another organisation', async () => {
    await expect(
      eventTenant(dbWithAsset(true), asset, { organizationId: 'org_b', brandId: 'brd_a' }),
    ).rejects.toBeInstanceOf(NonRetriableError);
  });

  it('stops the run when the payload names another brand of the same organisation', async () => {
    await expect(
      eventTenant(dbWithAsset(true), asset, { organizationId: 'org_a', brandId: 'brd_b' }),
    ).rejects.toBeInstanceOf(NonRetriableError);
  });

  it('returns null when the entity is gone', async () => {
    await expect(eventTenant(dbWithAsset(false), asset)).resolves.toBeNull();
  });
});

describe('eventTenantForFailure', () => {
  it('returns null on a mismatch so the failure handler changes nothing', async () => {
    await expect(
      eventTenantForFailure(dbWithAsset(true), asset, { organizationId: 'org_b' }),
    ).resolves.toBeNull();
  });

  it('returns the tenant when the payload matches', async () => {
    await expect(
      eventTenantForFailure(dbWithAsset(true), asset, { organizationId: 'org_a' }),
    ).resolves.toMatchObject({ organizationId: 'org_a' });
  });
});
