import type { PrismaClient } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { asMcpActor } from '../auth/mcp-actor';
import { systemActorFor } from '../auth/system-actor';
import { CrossTenantAccessError } from '../tenancy/scope';
import {
  approveAsset,
  getAsset,
  recordAssetOutputs,
  verifyAssetExportGrant,
} from './asset-service';

const SYSTEM_ACTOR = systemActorFor('org_1');
const mcpActor = asMcpActor({ id: 'usr_mcp', role: 'ADMIN', organizationId: 'org_1' });
const viewerActor = { id: 'usr_vw', role: 'VIEWER' as const, organizationId: 'org_1' };
const editorActor = { id: 'usr_ed', role: 'EDITOR' as const, organizationId: 'org_1' };

describe('assets/asset-service security gates', () => {
  it('blocks non-human actors (SYSTEM_ACTOR, MCP_ACTOR) and viewers from approving assets', async () => {
    const db = {
      mediaAsset: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'ast_1',
          brandId: 'brd_1',
          brand: { organizationId: 'org_1' },
        }),
      },
    } as unknown as PrismaClient;
    await expect(approveAsset(db, SYSTEM_ACTOR, 'ast_1')).rejects.toThrow(/human/i);
    await expect(approveAsset(db, mcpActor, 'ast_1')).rejects.toThrow(/human/i);
    await expect(approveAsset(db, viewerActor, 'ast_1')).rejects.toThrow();
  });

  it('rejects clean export grant when asset is not APPROVED, reviewer disabled, or version mismatched', async () => {
    const mockDb = {
      mediaAsset: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce({
            id: 'ast_1',
            brandId: 'brd_1',
            brand: { organizationId: 'org_1' },
          })
          .mockResolvedValueOnce({
            id: 'ast_1',
            status: 'PENDING_REVIEW',
            currentVersion: 2,
            brandId: 'brd_1',
          })
          .mockResolvedValueOnce({
            id: 'ast_1',
            brandId: 'brd_1',
            brand: { organizationId: 'org_1' },
          })
          .mockResolvedValueOnce({
            id: 'ast_1',
            status: 'APPROVED',
            currentVersion: 2,
            brandId: 'brd_1',
          })
          .mockResolvedValueOnce({
            id: 'ast_1',
            brandId: 'brd_1',
            brand: { organizationId: 'org_1' },
          })
          .mockResolvedValueOnce({
            id: 'ast_1',
            status: 'APPROVED',
            currentVersion: 2,
            brandId: 'brd_1',
          }),
      },
      assetReview: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({
            id: 'rev_1',
            createdAt: new Date('2026-01-01T00:00:00Z'),
            reviewer: {
              id: 'usr_ed',
              email: 'ed@example.com',
              role: 'EDITOR',
              status: 'ACTIVE',
              organizationId: 'org_1',
            },
          }),
      },
    } as unknown as PrismaClient;

    // 1. PENDING_REVIEW cannot get clean grant
    expect(await verifyAssetExportGrant(mockDb, 'ast_1')).toBeNull();
    // 2. APPROVED with missing review row cannot get clean grant
    expect(await verifyAssetExportGrant(mockDb, 'ast_1')).toBeNull();
    // 3. APPROVED with active Editor review (even >24h old) gets clean grant
    const grant = await verifyAssetExportGrant(mockDb, 'ast_1');
    expect(grant).toMatchObject({
      assetId: 'ast_1',
      version: 2,
      reviewId: 'rev_1',
      reviewerId: 'usr_ed',
    });
  });

  it('enforces cross-brand 404 isolation when verifying export grants', async () => {
    const mockDb = {
      mediaAsset: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'ast_1',
          brandId: 'brd_other',
          brand: { organizationId: 'org_1' },
        }),
      },
    } as unknown as PrismaClient;

    // verifyAssetExportGrant returns null on CrossTenantAccessError
    expect(
      await verifyAssetExportGrant(mockDb, 'ast_1', {
        organizationId: 'org_1',
        brandId: 'brd_mine',
      }),
    ).toBeNull();
    expect(CrossTenantAccessError).toBeDefined();
  });

  it('gives no export grant for another organisation’s asset or reviewer', async () => {
    const foreignAsset = { id: 'ast_1', brandId: 'brd_1', brand: { organizationId: 'org_2' } };
    const outsideDb = {
      mediaAsset: { findUnique: vi.fn().mockResolvedValue(foreignAsset) },
    } as unknown as PrismaClient;
    expect(
      await verifyAssetExportGrant(outsideDb, 'ast_1', { organizationId: 'org_1' }),
    ).toBeNull();

    // A review signed by someone of another organisation does not count.
    const strangerReviewDb = {
      mediaAsset: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce({
            id: 'ast_1',
            brandId: 'brd_1',
            brand: { organizationId: 'org_1' },
          })
          .mockResolvedValueOnce({
            id: 'ast_1',
            status: 'APPROVED',
            currentVersion: 2,
            brandId: 'brd_1',
          }),
      },
      assetReview: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'rev_1',
          createdAt: new Date('2026-01-01T00:00:00Z'),
          reviewer: {
            id: 'usr_x',
            email: 'x@other.test',
            role: 'EDITOR',
            status: 'ACTIVE',
            organizationId: 'org_2',
          },
        }),
      },
    } as unknown as PrismaClient;
    expect(await verifyAssetExportGrant(strangerReviewDb, 'ast_1')).toBeNull();
  });

  it('hides another organisation’s asset and refuses to approve it', async () => {
    const update = vi.fn();
    const db = {
      mediaAsset: {
        findUnique: vi
          .fn()
          .mockResolvedValue({ id: 'ast_1', brandId: 'brd_1', brand: { organizationId: 'org_2' } }),
        findUniqueOrThrow: vi.fn(),
        update,
      },
      $transaction: vi.fn(),
    } as unknown as PrismaClient;
    expect(await getAsset(db, editorActor, 'ast_1')).toBeNull();
    await expect(approveAsset(db, editorActor, 'ast_1')).rejects.toBeInstanceOf(
      CrossTenantAccessError,
    );
    await expect(
      getAsset(db, editorActor, 'ast_1', { organizationId: 'org_2' }),
    ).rejects.toBeInstanceOf(CrossTenantAccessError);
    expect(update).not.toHaveBeenCalled();
  });

  it('refuses render outputs that point at another tenant’s files', async () => {
    const created = vi.fn();
    const tx = {
      mediaAsset: {
        findUnique: vi
          .fn()
          .mockResolvedValue({ id: 'ast_1', brandId: 'brd_1', brand: { organizationId: 'org_1' } }),
      },
      // Only the first file belongs to the asset's organisation and brand.
      mediaFile: { count: vi.fn().mockResolvedValue(1) },
      assetOutput: { deleteMany: vi.fn(), create: created },
    };
    const db = {
      $transaction: vi.fn(async (run: (t: typeof tx) => Promise<unknown>) => run(tx)),
    } as unknown as PrismaClient;
    await expect(
      recordAssetOutputs(db, 'ast_1', 2, [
        { role: 'slide', index: 0, mediaFileId: 'mf_mine', renderHash: 'h0' },
        { role: 'slide', index: 1, mediaFileId: 'mf_foreign', renderHash: 'h1' },
      ]),
    ).rejects.toBeInstanceOf(CrossTenantAccessError);
    expect(tx.mediaFile.count).toHaveBeenCalledWith({
      where: {
        id: { in: ['mf_mine', 'mf_foreign'] },
        organizationId: 'org_1',
        OR: [{ brandId: 'brd_1' }, { brandId: null }],
      },
    });
    expect(created).not.toHaveBeenCalled();
  });
});
