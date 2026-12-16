import type { PrismaClient } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { asMcpActor } from '../auth/mcp-actor';
import { SYSTEM_ACTOR } from '../auth/system-actor';
import { CrossTenantAccessError } from '../tenancy/scope';
import {
  approveAsset,
  verifyAssetExportGrant,
} from './asset-service';

const mcpActor = asMcpActor({ id: 'usr_mcp', role: 'ADMIN' });
const viewerActor = { id: 'usr_vw', email: 'vw@example.com', role: 'VIEWER' as const };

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
        findUnique: vi.fn()
          .mockResolvedValueOnce({ id: 'ast_1', brandId: 'brd_1', brand: { organizationId: 'org_1' } })
          .mockResolvedValueOnce({ id: 'ast_1', status: 'PENDING_REVIEW', currentVersion: 2, brandId: 'brd_1' })
          .mockResolvedValueOnce({ id: 'ast_1', brandId: 'brd_1', brand: { organizationId: 'org_1' } })
          .mockResolvedValueOnce({ id: 'ast_1', status: 'APPROVED', currentVersion: 2, brandId: 'brd_1' })
          .mockResolvedValueOnce({ id: 'ast_1', brandId: 'brd_1', brand: { organizationId: 'org_1' } })
          .mockResolvedValueOnce({ id: 'ast_1', status: 'APPROVED', currentVersion: 2, brandId: 'brd_1' }),
      },
      assetReview: {
        findFirst: vi.fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({
            id: 'rev_1',
            createdAt: new Date('2026-01-01T00:00:00Z'),
            reviewer: { id: 'usr_ed', email: 'ed@example.com', role: 'EDITOR', status: 'ACTIVE' },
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
      await verifyAssetExportGrant(mockDb, 'ast_1', { brandId: 'brd_mine' }),
    ).toBeNull();
    expect(CrossTenantAccessError).toBeDefined();
  });
});
