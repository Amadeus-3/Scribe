import type { PrismaClient } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { systemActorFor } from '../auth/system-actor';
import { defaultBrandKitSnapshot } from '../brand/schemas';
import { generateCampaignBriefWithLlm } from '../campaign/brief-generator';
import { BudgetExceededError } from '../cost/usage';
import { MemoryMediaStorage } from '../media/storage';
import { generateAssetContent, markAssetFailed } from './content-service';
import { defaultAssetSpec, templateIdForPost, PostSpecSchema } from './specs';

const POST_ANSWER = {
  spec: {
    layout: 'tip',
    headline: 'Check your brakes before winter',
    body: 'Worn pads take twice as long to stop in the wet.',
    imageId: 'img_invented',
    altText: 'Tip card about brakes',
  },
  copy: {
    instagram_feed: { caption: 'Two minutes now saves a fall later.', hashtags: ['#cycling'] },
  },
  imagePrompt: null,
};

function chatResponse(payload: unknown) {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    text: async () => '',
    json: async () => ({
      choices: [{ message: { content: JSON.stringify(payload) } }],
      usage: { prompt_tokens: 100, completion_tokens: 50 },
    }),
  };
}

function makeDb(options: { status?: string; savedCount?: number; spentUsd?: number } = {}) {
  const asset = {
    id: 'ast_1',
    brandId: 'brd_1',
    campaignId: null,
    kind: 'POST',
    status: options.status ?? 'QUEUED',
    title: 'Winter bike check',
    language: 'en',
    templateId: 'post.quote.v1',
    aspectRatio: '4:5',
    formatProfiles: ['instagram_feed'],
    spec: defaultAssetSpec('POST', 'Winter bike check'),
    copy: {},
    currentVersion: 1,
    brand: { organizationId: 'org_1' },
  };
  const db = {
    mediaAsset: {
      findUnique: vi.fn().mockImplementation(async () => ({ ...asset })),
      findUniqueOrThrow: vi.fn().mockImplementation(async () => ({ ...asset })),
      update: vi.fn(async ({ data }: { data: { status?: string } }) => {
        if (data.status) asset.status = data.status;
        return { ...asset };
      }),
      updateMany: vi.fn().mockResolvedValue({ count: options.savedCount ?? 1 }),
    },
    brand: {
      findUnique: vi.fn().mockResolvedValue({ id: 'brd_1', organizationId: 'org_1' }),
      findUniqueOrThrow: vi.fn().mockResolvedValue({ id: 'brd_1', name: 'Acme Bikes' }),
    },
    brandKit: { findUnique: vi.fn().mockResolvedValue(null) },
    mediaFile: { findMany: vi.fn().mockResolvedValue([]) },
    assetReview: { findFirst: vi.fn().mockResolvedValue(null) },
    assetRevision: { create: vi.fn().mockResolvedValue({}) },
    setting: { findMany: vi.fn().mockResolvedValue([]) },
    usageRecord: {
      aggregate: vi.fn().mockResolvedValue({ _sum: { costUsd: options.spentUsd ?? 0 } }),
      create: vi.fn().mockResolvedValue({}),
    },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
  };
  const client = {
    ...db,
    $transaction: vi.fn(async (run: (tx: typeof db) => Promise<unknown>) => run(db)),
  };
  return { db: client as unknown as PrismaClient, mocks: db, asset };
}

const SYSTEM_ACTOR = systemActorFor('org_1');

const run = (db: PrismaClient, textFetchFn: () => Promise<ReturnType<typeof chatResponse>>) =>
  generateAssetContent(db, new MemoryMediaStorage(), SYSTEM_ACTOR, 'ast_1', {
    openRouterApiKey: 'test-key',
    textFetchFn,
  });

describe('generateAssetContent', () => {
  it('writes the content, meters the call and hands over to rendering', async () => {
    const { db, mocks, asset } = makeDb();
    const result = await run(db, async () => chatResponse(POST_ANSWER));

    expect(result).toEqual({ status: 'generated', version: 2 });
    expect(asset.status).toBe('RENDERING');
    expect(mocks.usageRecord.create).toHaveBeenCalledTimes(1);

    const saved = mocks.mediaAsset.updateMany.mock.calls[0]?.[0] as {
      where: unknown;
      data: { spec: { imageId?: string }; templateId: string };
    };
    expect(saved.where).toEqual({ id: 'ast_1', status: 'GENERATING', currentVersion: 1 });
    expect(saved.data.templateId).toBe('post.tip.v1');
    // An id the model made up would break the render.
    expect(saved.data.spec.imageId).toBeUndefined();
  });

  it('drops its result when a person changed the asset meanwhile', async () => {
    const { db, mocks, asset } = makeDb({ savedCount: 0 });
    const result = await run(db, async () => chatResponse(POST_ANSWER));
    expect(result.status).toBe('skipped');
    expect(mocks.assetRevision.create).not.toHaveBeenCalled();
    expect(asset.status).toBe('GENERATING');
  });

  it('never touches an asset that already reached review', async () => {
    const { db } = makeDb({ status: 'PENDING_REVIEW' });
    const fetchFn = vi.fn(async () => chatResponse(POST_ANSWER));
    expect(await run(db, fetchFn)).toEqual({ status: 'skipped', reason: 'status_pending_review' });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('checks the budget before calling the model', async () => {
    const { db } = makeDb({ spentUsd: 999 });
    const fetchFn = vi.fn(async () => chatResponse(POST_ANSWER));
    await expect(run(db, fetchFn)).rejects.toBeInstanceOf(BudgetExceededError);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe('markAssetFailed', () => {
  it('records a failure only while the asset is still being made', async () => {
    const generating = makeDb({ status: 'GENERATING' });
    await markAssetFailed(generating.db, SYSTEM_ACTOR, 'ast_1', 'boom');
    expect(generating.asset.status).toBe('GENERATION_FAILED');

    const approved = makeDb({ status: 'APPROVED' });
    await markAssetFailed(approved.db, SYSTEM_ACTOR, 'ast_1', 'boom');
    expect(approved.asset.status).toBe('APPROVED');
  });
});

describe('generateCampaignBriefWithLlm', () => {
  it('ignores facts the model invents', async () => {
    const brandKit = defaultBrandKitSnapshot();
    brandKit.context.proofPoints = [{ claim: '1,200 riders', sourceUrl: 'user_provided' }];
    const brief = await generateCampaignBriefWithLlm({
      topic: 'Winter bike check',
      brandName: 'Acme Bikes',
      brandKit,
      openRouterApiKey: 'test-key',
      model: 'test/model',
      fetchFn: async () =>
        chatResponse({
          angle: 'Safety first',
          audience: 'Commuters',
          coreMessage: 'Check it before it rains.',
          keyPoints: ['Brakes', 'Lights', 'Tyres'],
          ctaText: 'Book a check',
          facts: [{ id: 'f9', claim: '94% of crashes', source: 'brand_provided' }],
        }),
    });
    expect(brief.facts.map((fact) => fact.claim)).toEqual(['1,200 riders']);
  });
});

describe('templateIdForPost', () => {
  it('falls back to a text design when there is no picture', () => {
    const post = PostSpecSchema.parse({ layout: 'photo_headline', headline: 'Hi' });
    expect(templateIdForPost(post)).toBe('post.announcement.v1');
    expect(templateIdForPost({ ...post, imageId: 'img_1' })).toBe('post.photo-headline.v1');
  });

  it('never picks the one-line quote design for a post with body text', () => {
    const post = PostSpecSchema.parse({ layout: 'quote', headline: '3 tips' });
    expect(templateIdForPost(post)).toBe('post.quote.v1');
    expect(templateIdForPost({ ...post, body: '1. Plan 2. Save' })).toBe('post.announcement.v1');
  });
});
