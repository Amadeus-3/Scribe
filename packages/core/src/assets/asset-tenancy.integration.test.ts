import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../auth/authorize';
import { systemActorFor } from '../auth/system-actor';
import { createCampaign } from '../campaign/campaign-service';
import { storeRenderedMediaFile } from '../media/media-service';
import { MemoryMediaStorage } from '../media/storage';
import { loadRenderContext, saveRenderedOutputs } from '../render/render-service';
import { CrossTenantAccessError } from '../tenancy/scope';
import { createTestBrand, createTestUser, getTestPrisma, truncateAll } from '../test/db';
import {
  createAsset,
  findAssetTenant,
  recordAssetOutputs,
  verifyAssetExportGrant,
} from './asset-service';

/**
 * By-id paths of assets, campaigns and rendering that the shared
 * cross-tenant spec does not reach: ids supplied by a caller (campaign, source
 * article, media file) and system work that only knows an asset id.
 */

const db = getTestPrisma();
const storage = new MemoryMediaStorage();
const ORG_A = 'org_a';
const ORG_B = 'org_b';
const PNG = { mimeType: 'image/png' as const, width: 1, height: 1, durationMs: null };

let adminA: Actor;
let adminB: Actor;
let brandA: string;
let brandB: string;
let assetA: string;
let articleA: string;

beforeEach(async () => {
  await truncateAll(db);
  adminA = (await createTestUser(db, { email: 'a@a.test', role: 'ADMIN', organizationId: ORG_A }))
    .actor;
  adminB = (await createTestUser(db, { email: 'b@b.test', role: 'ADMIN', organizationId: ORG_B }))
    .actor;
  brandA = (await createTestBrand(db, { organizationId: ORG_A })).id;
  brandB = (await createTestBrand(db, { organizationId: ORG_B })).id;
  const site = await db.site.create({
    data: { brandId: brandA, name: 'A blog', baseUrl: 'https://a.example.com' },
  });
  const keyword = await db.keyword.create({ data: { siteId: site.id, term: 'secret' } });
  articleA = (
    await db.article.create({
      data: {
        siteId: site.id,
        keywordId: keyword.id,
        title: 'A only',
        contentMarkdown: 'A confidential article body.',
        status: 'PUBLISHED',
        currentVersion: 1,
      },
    })
  ).id;
  assetA = (
    await createAsset(db, adminA, {
      brandId: brandA,
      kind: 'POST',
      title: 'A post',
      templateId: 'post.quote.v1',
      formatProfiles: ['instagram_feed'],
    })
  ).id;
  await db.mediaAsset.update({ where: { id: assetA }, data: { status: 'RENDERING' } });
});

afterAll(async () => {
  await db.$disconnect();
});

describe('ids supplied by the caller', () => {
  it('B cannot hang its work on A’s campaign or source article', async () => {
    const campaignA = await createCampaign(db, adminA, {
      brandId: brandA,
      title: 'A campaign',
      plan: [{ kind: 'POST', count: 1 }],
      sourceArticleId: articleA,
    });
    await expect(
      createAsset(db, adminB, {
        brandId: brandB,
        campaignId: campaignA.id,
        kind: 'POST',
        title: 'Joined A',
        templateId: 'post.quote.v1',
      }),
    ).rejects.toThrow(CrossTenantAccessError);
    await expect(
      createCampaign(db, adminB, {
        brandId: brandB,
        title: 'Reads A',
        plan: [{ kind: 'POST', count: 1 }],
        sourceArticleId: articleA,
      }),
    ).rejects.toThrow(CrossTenantAccessError);
    expect(await db.mediaAsset.count({ where: { brandId: brandB } })).toBe(0);
    expect(await db.campaign.count({ where: { brandId: brandB } })).toBe(0);
  });

  it('render outputs cannot point at another organisation’s file', async () => {
    const fileB = await storeRenderedMediaFile(db, storage, adminB, {
      ...PNG,
      brandId: brandB,
      bytes: Buffer.from('b-file'),
      provenance: {},
    });
    await expect(
      recordAssetOutputs(db, assetA, 1, [
        { role: 'cover', index: 0, mediaFileId: fileB.id, renderHash: 'h' },
      ]),
    ).rejects.toThrow(CrossTenantAccessError);
    expect(await db.assetOutput.count()).toBe(0);
  });
});

describe('system work on an asset id', () => {
  it('derives the organisation from the asset, never from the caller', async () => {
    expect(await findAssetTenant(db, assetA)).toEqual({ organizationId: ORG_A, brandId: brandA });
    expect(await findAssetTenant(db, 'missing')).toBeNull();
    // A scope naming the wrong organisation gets no grant.
    expect(await verifyAssetExportGrant(db, assetA, { organizationId: ORG_B })).toBeNull();
  });

  it('a renderer acting for B can neither read nor fill A’s asset', async () => {
    const systemB = systemActorFor(ORG_B);
    expect(
      await loadRenderContext(db, storage, systemB, { assetId: assetA, version: 1 }),
    ).toBeNull();
    const output = {
      role: 'cover',
      index: 0,
      renderHash: 'h',
      mimeType: 'image/png' as const,
      bytes: Buffer.from('drawn'),
    };
    await expect(
      saveRenderedOutputs(db, storage, systemB, {
        assetId: assetA,
        brandId: brandA,
        version: 1,
        outputs: [output],
      }),
    ).rejects.toThrow(CrossTenantAccessError);
    // The right organisation with the wrong brand is refused too.
    const systemA = systemActorFor(ORG_A);
    await expect(
      saveRenderedOutputs(db, storage, systemA, {
        assetId: assetA,
        brandId: brandB,
        version: 1,
        outputs: [output],
      }),
    ).rejects.toThrow(CrossTenantAccessError);
    expect(await db.mediaFile.count({ where: { organizationId: ORG_B } })).toBe(0);

    // Acting for the asset's own organisation works as before.
    expect(
      await loadRenderContext(db, storage, systemA, { assetId: assetA, version: 1 }),
    ).not.toBeNull();
    await saveRenderedOutputs(db, storage, systemA, {
      assetId: assetA,
      brandId: brandA,
      version: 1,
      outputs: [output],
    });
    expect(await db.assetOutput.count({ where: { assetId: assetA } })).toBe(1);
  });
});
