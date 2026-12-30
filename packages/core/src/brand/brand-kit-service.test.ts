import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { AuthorizationError, type Actor } from '../auth/authorize';
import { CrossTenantAccessError } from '../tenancy/scope';
import {
  applyBrandKitSuggestion,
  dismissBrandKitSuggestion,
  getBrandKit,
  saveBrandKit,
} from './brand-kit-service';
import { defaultBrandKitSnapshot } from './schemas';

const admin: Actor = { id: 'u_admin', role: 'ADMIN', organizationId: 'org_default' };
const editor: Actor = { id: 'u_editor', role: 'EDITOR', organizationId: 'org_default' };

describe('brand-kit-service', () => {
  it('denies EDITOR from updating BrandKit', async () => {
    const db = {} as PrismaClient;
    await expect(
      saveBrandKit(db, editor, 'brand_1', { paletteColors: ['#2563eb'] }),
    ).rejects.toBeInstanceOf(AuthorizationError);
  });

  it('versions BrandKit on every save and records BrandKitVersion + AuditLog atomically', async () => {
    const existingSnapshot = defaultBrandKitSnapshot(['#1d4ed8']);
    const upsert = vi
      .fn()
      .mockImplementation(async ({ update }: { update: Record<string, unknown> }) => ({
        id: 'kit_1',
        brandId: 'brand_1',
        ...update,
        updatedAt: new Date(),
      }));
    const versionCreate = vi.fn().mockResolvedValue({});
    const auditCreate = vi.fn().mockResolvedValue({});

    const tx = {
      brand: {
        findUnique: vi.fn().mockResolvedValue({ id: 'brand_1', organizationId: 'org_default' }),
      },
      brandKit: {
        findUnique: vi.fn().mockResolvedValue({
          ...existingSnapshot,
          id: 'kit_1',
          brandId: 'brand_1',
          version: 2,
          updatedAt: new Date(),
        }),
        upsert,
      },
      brandKitVersion: { create: versionCreate },
      auditLog: { create: auditCreate },
    };

    const db = {
      $transaction: vi.fn(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    } as unknown as PrismaClient;

    const saved = await saveBrandKit(db, admin, 'brand_1', {
      paletteColors: ['#0ea5e9', '#111827'],
      voice: {
        tone: 'Direct and helpful',
        audience: 'Founders',
        readingLevel: 'Grade 8',
        bannedPhrases: ['synergy'],
        emojiPolicy: 'none',
        defaultCta: 'Start free',
        hashtagSets: [],
        requiredDisclaimer: null,
      },
    });

    expect(saved.version).toBe(3);
    expect(versionCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        brandId: 'brand_1',
        version: 3,
        createdById: 'u_admin',
      }),
    });
    expect(auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'brandKit.updated',
        entityType: 'BrandKit',
        brandId: 'brand_1',
      }),
    });
  });

  it('applies a BrandKitSuggestion only on explicit human confirmation and audits it', async () => {
    const suggestionUpdate = vi.fn().mockResolvedValue({});
    const auditCreate = vi.fn().mockResolvedValue({});
    const versionCreate = vi.fn().mockResolvedValue({});
    const kitUpsert = vi
      .fn()
      .mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({
        id: 'kit_1',
        ...create,
        updatedAt: new Date(),
      }));

    const tx = {
      brand: {
        findUnique: vi.fn().mockResolvedValue({ id: 'brand_1', organizationId: 'org_default' }),
      },
      brandKit: { findUnique: vi.fn().mockResolvedValue(null), upsert: kitUpsert },
      brandKitVersion: { create: versionCreate },
      brandKitSuggestion: { update: suggestionUpdate },
      auditLog: { create: auditCreate },
    };

    const db = {
      brand: {
        findUnique: vi.fn().mockResolvedValue({ id: 'brand_1', organizationId: 'org_default' }),
      },
      brandKit: { findUnique: vi.fn().mockResolvedValue(null) },
      brandKitSuggestion: {
        findMany: vi.fn().mockResolvedValue([]),
        findFirst: vi.fn().mockResolvedValue({
          id: 'sug_1',
          brandId: 'brand_1',
          status: 'pending',
          payload: {
            sourceUrl: 'https://brand.example.com',
            extractedAt: '2026-12-13T18:00:00.000Z',
            paletteColors: ['#10b981'],
            fontFamilies: ['Plus Jakarta Sans'],
            handles: { instagram: '@brand' },
            voice: { tone: 'Warm and technical' },
            context: { summary: 'Modern developer tools.' },
          },
        }),
      },
      $transaction: vi.fn(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    } as unknown as PrismaClient;

    const applied = await applyBrandKitSuggestion(db, admin, 'sug_1', { useExtractedColors: true });
    expect(applied.snapshot.palette.inputs).toEqual(['#10b981']);
    expect(applied.snapshot.typography.heading.family).toBe('Plus Jakarta Sans');
    expect(suggestionUpdate).toHaveBeenCalledWith({
      where: { id: 'sug_1' },
      data: { status: 'applied' },
    });
    expect(auditCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'brandKit.suggestionApplied',
        entityId: 'sug_1',
      }),
    });
  });

  it('hides another organisation’s brand kit and suggestions like missing ones', async () => {
    const foreignBrand = { id: 'brand_other', organizationId: 'org_other' };
    const suggestionUpdate = vi.fn();
    const kitUpsert = vi.fn();
    const tx = {
      brand: { findUnique: vi.fn().mockResolvedValue(foreignBrand) },
      brandKit: { findUnique: vi.fn().mockResolvedValue(null), upsert: kitUpsert },
    };
    const db = {
      brand: { findUnique: vi.fn().mockResolvedValue(foreignBrand) },
      brandKit: { findUnique: vi.fn().mockResolvedValue(null) },
      brandKitSuggestion: {
        // The lookup is filtered by the actor's organisation, as Prisma would.
        findFirst: vi.fn(async ({ where }: { where: { brand: { organizationId: string } } }) =>
          where.brand.organizationId === 'org_other'
            ? { id: 'sug_other', brandId: 'brand_other', status: 'pending', payload: {} }
            : null,
        ),
        update: suggestionUpdate,
      },
      $transaction: vi.fn(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    } as unknown as PrismaClient;

    await expect(getBrandKit(db, admin, 'brand_other')).rejects.toBeInstanceOf(
      CrossTenantAccessError,
    );
    await expect(
      saveBrandKit(db, admin, 'brand_other', { paletteColors: ['#2563eb'] }),
    ).rejects.toBeInstanceOf(CrossTenantAccessError);
    await expect(applyBrandKitSuggestion(db, admin, 'sug_other')).rejects.toBeInstanceOf(
      CrossTenantAccessError,
    );
    await expect(dismissBrandKitSuggestion(db, admin, 'sug_other')).rejects.toBeInstanceOf(
      CrossTenantAccessError,
    );
    await expect(
      getBrandKit(db, admin, 'brand_other', { organizationId: 'org_other' }),
    ).rejects.toBeInstanceOf(CrossTenantAccessError);
    expect(kitUpsert).not.toHaveBeenCalled();
    expect(suggestionUpdate).not.toHaveBeenCalled();
  });
});
