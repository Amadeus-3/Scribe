import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { AuthorizationError, type Actor } from '../auth/authorize';
import { CrossTenantAccessError } from '../tenancy/scope';
import { createBrand, getBrand, listBrands, setBrandStatus, updateBrand } from './brand-service';

const admin: Actor = { id: 'u_admin', role: 'ADMIN', organizationId: 'org_default' };
const editor: Actor = { id: 'u_editor', role: 'EDITOR', organizationId: 'org_default' };
const viewer: Actor = { id: 'u_viewer', role: 'VIEWER', organizationId: 'org_default' };

function makeBrandRow(overrides: Record<string, unknown> = {}) {
  const now = new Date('2026-12-13T18:00:00Z');
  return {
    id: 'brand_1',
    organizationId: 'org_default',
    name: 'Acme Studio',
    slug: 'acme-studio',
    primaryUrl: 'https://acme.example.com',
    status: 'ACTIVE',
    languages: ['en', 'ar'],
    timezone: 'UTC',
    _count: { sites: 2 },
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('brand-service', () => {
  it('enforces RBAC on brand reads and mutations', async () => {
    const db = {
      brand: { findMany: vi.fn().mockResolvedValue([makeBrandRow()]) },
    } as unknown as PrismaClient;

    await expect(listBrands(db, viewer)).resolves.toHaveLength(1);
    await expect(listBrands(db, editor)).resolves.toHaveLength(1);

    await expect(
      createBrand(db, editor, { name: 'Nope', primaryUrl: 'https://nope.example.com' }),
    ).rejects.toBeInstanceOf(AuthorizationError);
    await expect(
      createBrand(db, viewer, { name: 'Nope', primaryUrl: 'https://nope.example.com' }),
    ).rejects.toBeInstanceOf(AuthorizationError);
  });

  it("creates a brand in the actor's organisation, resolves unique slug, and writes audit", async () => {
    const row = makeBrandRow({ slug: 'acme-studio-2', _count: { sites: 0 } });
    const brandFindUnique = vi
      .fn()
      .mockResolvedValueOnce({ id: 'existing_brand' })
      .mockResolvedValueOnce(null);
    const brandCreate = vi.fn().mockResolvedValue(row);
    const auditCreate = vi.fn().mockResolvedValue({});

    const tx = {
      brand: { findUnique: brandFindUnique, create: brandCreate },
      auditLog: { create: auditCreate },
    };
    const db = {
      $transaction: vi.fn(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    } as unknown as PrismaClient;

    const created = await createBrand(db, admin, {
      name: 'Acme Studio',
      primaryUrl: 'https://acme.example.com',
      languages: ['en', 'ar'],
    });

    expect(brandCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          organizationId: 'org_default',
          slug: 'acme-studio-2',
        }),
      }),
    );
    expect(auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'brand.created',
        entityType: 'Brand',
        entityId: 'brand_1',
        organizationId: 'org_default',
        brandId: 'brand_1',
      }),
    });
    expect(created.slug).toBe('acme-studio-2');
  });

  it('never lets a narrowing redirect a new brand into another organisation', async () => {
    const db = { $transaction: vi.fn() } as unknown as PrismaClient;
    await expect(
      createBrand(
        db,
        admin,
        { name: 'Elsewhere', primaryUrl: 'https://x.example.com' },
        { organizationId: 'org_other' },
      ),
    ).rejects.toBeInstanceOf(CrossTenantAccessError);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('denies cross-organization and cross-brand updates with CrossTenantAccessError (404)', async () => {
    const findUnique = vi.fn().mockResolvedValue({ id: 'brand_1', organizationId: 'org_other' });
    const tx = { brand: { findUnique } };
    const db = {
      brand: { findFirst: vi.fn().mockResolvedValue(null) },
      $transaction: vi.fn(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    } as unknown as PrismaClient;

    await expect(
      getBrand(db, admin, 'brand_1', { organizationId: 'org_default' }),
    ).resolves.toBeNull();

    await expect(
      updateBrand(
        db,
        admin,
        'brand_1',
        { name: 'Hijack', primaryUrl: 'https://evil.example.com' },
        { organizationId: 'org_default' },
      ),
    ).rejects.toBeInstanceOf(CrossTenantAccessError);

    await expect(
      setBrandStatus(db, admin, 'brand_1', 'ARCHIVED', { brandId: 'brand_2' }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });
});
