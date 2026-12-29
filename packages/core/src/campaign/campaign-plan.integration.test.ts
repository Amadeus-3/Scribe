import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../auth/authorize';
import { createTestBrand, createTestUser, getTestPrisma, truncateAll } from '../test/db';
import {
  createCampaign,
  fanOutCampaignAssets,
  repurposeArticleIntoCampaign,
} from './campaign-service';

const db = getTestPrisma();
let admin: Actor;
let brandId: string;

beforeEach(async () => {
  await truncateAll(db);
  admin = (await createTestUser(db, { email: 'admin@a.test', role: 'ADMIN' })).actor;
  brandId = (await createTestBrand(db)).id;
});

afterAll(async () => {
  await db.$disconnect();
});

const pieces = (campaignId: string) =>
  db.mediaAsset.findMany({
    where: { campaignId, status: { not: 'ARCHIVED' } },
    orderBy: { createdAt: 'asc' },
  });

const campaignOf = (plan: unknown) =>
  createCampaign(db, admin, { brandId, title: 'Where did the money go?', plan });

const TITLED_PLAN = [
  { kind: 'POST', title: 'Name the bill that surprises you', notes: 'One yearly bill.' },
  { kind: 'POST', title: 'Pay yourself first fails', notes: 'It assumes money is left.' },
  { kind: 'REEL', title: 'Reading your bank app at lunch' },
];

describe('the pieces of a campaign plan', () => {
  it('get the title and notes the plan gives them', async () => {
    const campaign = await campaignOf(TITLED_PLAN);
    await fanOutCampaignAssets(db, admin, campaign.id);

    const made = await pieces(campaign.id);
    expect(made.map(({ kind, title, notes }) => ({ kind, title, notes }))).toEqual([
      { kind: 'POST', title: 'Name the bill that surprises you', notes: 'One yearly bill.' },
      { kind: 'POST', title: 'Pay yourself first fails', notes: 'It assumes money is left.' },
      { kind: 'REEL', title: 'Reading your bank app at lunch', notes: null },
    ]);
  });

  it('are numbered when the plan only gives a count', async () => {
    const campaign = await campaignOf([{ kind: 'POST', count: 2 }, { kind: 'REEL' }]);
    await fanOutCampaignAssets(db, admin, campaign.id);
    expect((await pieces(campaign.id)).map(({ title }) => title)).toEqual([
      'Where did the money go? #1',
      'Where did the money go? #2',
      'Where did the money go?',
    ]);
  });

  it('come back as themselves when one was removed', async () => {
    const campaign = await campaignOf(TITLED_PLAN);
    await fanOutCampaignAssets(db, admin, campaign.id);
    const [first] = await pieces(campaign.id);
    await db.mediaAsset.update({ where: { id: first?.id }, data: { status: 'ARCHIVED' } });

    const { createdAssetIds } = await fanOutCampaignAssets(db, admin, campaign.id);
    expect(createdAssetIds).toHaveLength(1);
    expect((await pieces(campaign.id)).map(({ title }) => title).sort()).toEqual(
      TITLED_PLAN.map(({ title }) => title).sort(),
    );
  });

  it('come back as themselves when another one was renamed', async () => {
    const campaign = await campaignOf(TITLED_PLAN);
    await fanOutCampaignAssets(db, admin, campaign.id);
    const [first, second] = await pieces(campaign.id);
    await db.mediaAsset.update({ where: { id: first?.id }, data: { title: 'A better title' } });
    await db.mediaAsset.update({ where: { id: second?.id }, data: { status: 'ARCHIVED' } });

    await fanOutCampaignAssets(db, admin, campaign.id);
    expect((await pieces(campaign.id)).map(({ title }) => title).sort()).toEqual([
      'A better title',
      'Pay yourself first fails',
      'Reading your bank app at lunch',
    ]);
  });

  it('are not made twice after someone renames one', async () => {
    const campaign = await campaignOf(TITLED_PLAN);
    await fanOutCampaignAssets(db, admin, campaign.id);
    const [first] = await pieces(campaign.id);
    await db.mediaAsset.update({ where: { id: first?.id }, data: { title: 'A better title' } });

    expect((await fanOutCampaignAssets(db, admin, campaign.id)).createdAssetIds).toEqual([]);
  });
});

describe('repurposeArticleIntoCampaign', () => {
  it('leaves an article in the campaign it was written for', async () => {
    const campaign = await campaignOf(TITLED_PLAN);
    const site = await db.site.create({
      data: { brandId, name: 'Blog', baseUrl: 'https://a.example.com' },
    });
    const keyword = await db.keyword.create({
      data: { siteId: site.id, term: 'sinking funds', status: 'DONE' },
    });
    const article = await db.article.create({
      data: {
        siteId: site.id,
        keywordId: keyword.id,
        title: 'Sinking funds, explained',
        status: 'PUBLISHED',
        campaignId: campaign.id,
      },
    });

    await repurposeArticleIntoCampaign(db, admin, article.id);
    const after = await db.article.findUniqueOrThrow({ where: { id: article.id } });
    expect(after.campaignId).toBe(campaign.id);
  });
});
