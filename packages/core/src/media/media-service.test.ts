import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import type { Actor } from '../auth/authorize';
import { CrossTenantAccessError } from '../tenancy/scope';
import {
  MediaFileReferencedError,
  deleteMediaFile,
  getMediaFile,
  getMediaFileBytes,
  uploadMediaFile,
} from './media-service';
import { MemoryMediaStorage } from './storage';

const admin: Actor = { id: 'u_admin', role: 'ADMIN', organizationId: 'org_default' };

describe('media-service', () => {
  it('uploads sanitized media to storage, persists MediaFile, and reads bytes back', async () => {
    const png = await sharp({
      create: {
        width: 20,
        height: 10,
        channels: 4,
        background: { r: 20, g: 120, b: 220, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    const storage = new MemoryMediaStorage();
    let savedRow: Record<string, unknown> | null = null;

    const tx = {
      mediaFile: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          savedRow = { id: 'mf_1', createdAt: new Date(), durationMs: null, ...data };
          return savedRow;
        }),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    const db = {
      brand: {
        findUnique: vi.fn().mockResolvedValue({ id: 'brand_1', organizationId: 'org_default' }),
      },
      mediaFile: {
        findUnique: vi.fn(async () => savedRow),
      },
      $transaction: vi.fn(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    } as unknown as PrismaClient;

    const { file } = await uploadMediaFile(db, storage, admin, {
      brandId: 'brand_1',
      bytes: png,
      source: 'UPLOAD',
      tags: ['hero'],
    });

    expect(file.mimeType).toBe('image/png');
    expect(file.width).toBe(20);
    expect(file.height).toBe(10);

    const downloaded = await getMediaFileBytes(db, storage, admin, 'mf_1', {
      brandId: 'brand_1',
    });
    expect(downloaded.body.byteLength).toBe(file.bytes);
  });

  it('refuses cross-brand media reads with 404 CrossTenantAccessError', async () => {
    const storage = new MemoryMediaStorage();
    const db = {
      mediaFile: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'mf_other',
          organizationId: 'org_default',
          brandId: 'brand_other',
        }),
      },
    } as unknown as PrismaClient;

    await expect(
      getMediaFileBytes(db, storage, admin, 'mf_other', { brandId: 'brand_mine' }),
    ).rejects.toMatchObject({ name: 'CrossTenantAccessError', statusCode: 404 });
    await expect(
      getMediaFileBytes(db, storage, admin, 'mf_other', { brandId: 'brand_mine' }),
    ).rejects.toBeInstanceOf(CrossTenantAccessError);
  });

  it('treats another organisation’s file exactly like a missing one', async () => {
    const storage = new MemoryMediaStorage();
    const foreign = {
      id: 'mf_foreign',
      organizationId: 'org_other',
      brandId: 'brand_other',
      storageKey: 'org/org_other/brand/brand_other/x.png',
    };
    const db = {
      mediaFile: {
        findUnique: vi.fn().mockResolvedValue(foreign),
        // A scoped findFirst filters by the actor's organisation, so it finds nothing.
        findFirst: vi.fn(async ({ where }: { where: { organizationId?: string } }) =>
          where.organizationId === foreign.organizationId ? foreign : null,
        ),
        update: vi.fn(),
        delete: vi.fn(),
      },
      article: { count: vi.fn().mockResolvedValue(0) },
      articleImage: { count: vi.fn().mockResolvedValue(0) },
      $transaction: vi.fn(),
    } as unknown as PrismaClient;

    await expect(getMediaFileBytes(db, storage, admin, 'mf_foreign')).rejects.toBeInstanceOf(
      CrossTenantAccessError,
    );
    expect(await getMediaFile(db, admin, 'mf_foreign')).toBeNull();
    await expect(deleteMediaFile(db, storage, admin, 'mf_foreign')).rejects.toBeInstanceOf(
      CrossTenantAccessError,
    );
    // Naming the other organisation in the narrowing is refused, not obeyed.
    await expect(
      getMediaFileBytes(db, storage, admin, 'mf_foreign', { organizationId: 'org_other' }),
    ).rejects.toBeInstanceOf(CrossTenantAccessError);
    expect(db.mediaFile.delete).not.toHaveBeenCalled();
  });

  it('blocks deletion when a MediaFile is still referenced', async () => {
    const storage = new MemoryMediaStorage();
    const db = {
      mediaFile: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'mf_1',
          organizationId: 'org_default',
          brandId: 'brand_1',
        }),
      },
      article: { count: vi.fn().mockResolvedValue(1) },
      articleImage: { count: vi.fn().mockResolvedValue(0) },
    } as unknown as PrismaClient;

    await expect(deleteMediaFile(db, storage, admin, 'mf_1')).rejects.toBeInstanceOf(
      MediaFileReferencedError,
    );
  });
});
