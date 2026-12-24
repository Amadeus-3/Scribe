import type { AssetStatus, Prisma } from '@prisma/client';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../auth/authorize';
import { asMcpActor } from '../auth/mcp-actor';
import { systemActorFor } from '../auth/system-actor';
import {
  createCampaign,
  fanOutCampaignAssets,
  saveCampaignBrief,
} from '../campaign/campaign-service';
import { MemoryMediaStorage } from '../media/storage';
import { createTestBrand, createTestUser, getTestPrisma, truncateAll } from '../test/db';
import {
  createAsset,
  findAssetUsingImage,
  isStuckGenerating,
  requeueAsset,
  updateAssetSpec,
} from './asset-service';
import { generateAssetContent, markAssetFailed } from './content-service';

const db = getTestPrisma();
const ORG = 'org_edit';
const SYSTEM = systemActorFor(ORG);
const BRIEF = {
  topic: 'Winter',
  angle: 'Safety',
  audience: 'Riders',
  coreMessage: 'Check it.',
  keyPoints: ['Brakes', 'Lights', 'Tyres'],
  cta: { text: 'Book' },
};
const EDITED = { layout: 'tip', headline: 'Written by a person', body: 'Keep this.' };

let editor: Actor;
let brandId: string;

beforeEach(async () => {
  await truncateAll(db);
  editor = (await createTestUser(db, { email: 'e@e.test', role: 'ADMIN', organizationId: ORG }))
    .actor;
  brandId = (await createTestBrand(db, { organizationId: ORG })).id;
});

afterAll(async () => {
  await db.$disconnect();
});

async function assetIn(status: AssetStatus, data: Prisma.MediaAssetUncheckedUpdateInput = {}) {
  const { id } = await createAsset(db, editor, {
    brandId,
    kind: 'POST',
    title: 'Winter check',
    templateId: 'post.tip.v1',
    formatProfiles: ['instagram_feed'],
  });
  await db.mediaAsset.update({ where: { id }, data: { status, ...data } });
  return id;
}

const read = (id: string) => db.mediaAsset.findUniqueOrThrow({ where: { id } });

/** The worker picks up a "write this" job; counts how often the model is called. */
async function runGenerateJob(id: string): Promise<number> {
  let calls = 0;
  await generateAssetContent(db, new MemoryMediaStorage(), SYSTEM, id, {
    openRouterApiKey: 'test-key',
    textFetchFn: async () => {
      calls += 1;
      throw new Error('the model must not be called');
    },
  }).catch(() => undefined);
  return calls;
}

describe('editing an asset', () => {
  it.each<AssetStatus>([
    'QUEUED',
    'GENERATING',
    'GENERATION_FAILED',
    'RENDER_FAILED',
    'REJECTED',
    'CHANGES_REQUESTED',
    'PENDING_REVIEW',
    'APPROVED',
  ])('sends a person’s edit of a %s asset to be drawn, never to be rewritten', async (from) => {
    const id = await assetIn(from, { renderError: 'boom' });
    await updateAssetSpec(db, editor, id, { spec: EDITED });

    expect(await read(id)).toMatchObject({
      status: 'RENDERING',
      currentVersion: 2,
      renderError: null,
    });
    const audit = await db.auditLog.findFirstOrThrow({
      where: { entityId: id, action: 'asset.edit.rerender' },
    });
    expect(audit).toMatchObject({ actorId: editor.id, organizationId: ORG });
    expect(audit.metadata).toMatchObject({ from, to: 'RENDERING', version: 2 });

    // A writing job that was still waiting must leave the edit alone.
    expect(await runGenerateJob(id)).toBe(0);
    // So must pressing the restart button.
    expect((await requeueAsset(db, editor, id)).mode).toBe('render');
    expect((await read(id)).spec).toMatchObject(EDITED);
  });

  it('shows why a piece failed before its writing even started, and lets it be restarted', async () => {
    const id = await assetIn('QUEUED');
    await markAssetFailed(db, SYSTEM, id, 'Add an OpenRouter API key in Settings.');
    expect(await read(id)).toMatchObject({
      status: 'GENERATION_FAILED',
      renderError: 'Add an OpenRouter API key in Settings.',
    });
    expect((await requeueAsset(db, editor, id)).mode).toBe('generate');
  });

  it('still only draws the edit after the drawing fails and is restarted', async () => {
    const id = await assetIn('GENERATION_FAILED');
    await updateAssetSpec(db, editor, id, { spec: EDITED });
    await markAssetFailed(db, SYSTEM, id, 'Chromium crashed');
    expect((await read(id)).status).toBe('RENDER_FAILED');

    expect((await requeueAsset(db, editor, id)).mode).toBe('render');
    // The request to draw may get lost, and the person presses the button again.
    expect((await requeueAsset(db, editor, id)).mode).toBe('render');
    expect(await runGenerateJob(id)).toBe(0);
  });

  it('refuses to edit an archived asset instead of pretending to draw it', async () => {
    const id = await assetIn('ARCHIVED');
    await expect(updateAssetSpec(db, editor, id, { spec: EDITED })).rejects.toThrow(/archived/);
    expect((await read(id)).currentVersion).toBe(1);
  });

  it('lets an assistant fix a failed asset but not reopen one a person rejected', async () => {
    const assistant = asMcpActor(editor);
    const failed = await assetIn('RENDER_FAILED');
    await updateAssetSpec(db, assistant, failed, { spec: EDITED });
    expect((await read(failed)).status).toBe('RENDERING');

    const rejected = await assetIn('REJECTED');
    await expect(updateAssetSpec(db, assistant, rejected, { spec: EDITED })).rejects.toThrow();
    expect(await read(rejected)).toMatchObject({ status: 'REJECTED', currentVersion: 1 });
  });

  it('forgets that the old version was posted, so the new one can be shared', async () => {
    const id = await assetIn('APPROVED', { postedAt: new Date() });
    await updateAssetSpec(db, editor, id, { spec: EDITED });
    expect((await read(id)).postedAt).toBeNull();
  });
});

describe('restarting an asset that stopped while being written', () => {
  const MINUTE = 60_000;
  /** Set directly: Prisma would overwrite updatedAt. */
  const lastTouched = (id: string, minutesAgo: number) =>
    db.$executeRaw`UPDATE "MediaAsset" SET "updatedAt" = ${new Date(Date.now() - minutesAgo * MINUTE)} WHERE id = ${id}`;

  it('waits until the job is certainly gone, then queues it again', async () => {
    const id = await assetIn('GENERATING');
    await lastTouched(id, 10);
    expect(isStuckGenerating(await read(id))).toBe(false);
    await expect(requeueAsset(db, editor, id)).rejects.toThrow(/still being written/i);

    await lastTouched(id, 16);
    expect(isStuckGenerating(await read(id))).toBe(true);
    expect((await requeueAsset(db, editor, id)).mode).toBe('generate');
    expect((await read(id)).status).toBe('QUEUED');
  });
});

describe('aspect ratio', () => {
  it('defaults to the shape the kind is posted in', async () => {
    const make = (kind: 'REEL' | 'STORY' | 'SLIDES' | 'POST', aspectRatio?: string) =>
      createAsset(db, editor, { brandId, kind, title: 'X', templateId: 'x.v1', aspectRatio });
    expect((await make('REEL')).aspectRatio).toBe('9:16');
    expect((await make('STORY')).aspectRatio).toBe('9:16');
    expect((await make('SLIDES')).aspectRatio).toBe('16:9');
    expect((await make('POST')).aspectRatio).toBe('4:5');
    expect((await make('POST', '1:1')).aspectRatio).toBe('1:1');
  });
});

describe('findAssetUsingImage', () => {
  it('names the piece whose content uses a picture, at any depth', async () => {
    const post = await assetIn('PENDING_REVIEW', {
      title: 'Bike post',
      spec: { layout: 'photo_headline', headline: 'Hi', imageId: 'img_post' },
    });
    await db.mediaAsset.create({
      data: {
        brandId,
        kind: 'CAROUSEL',
        title: 'Bike carousel',
        templateId: 'carousel.bold-split.v1',
        aspectRatio: '4:5',
        spec: { slides: [{ layout: 'hook', headline: 'Hi', imageId: 'img_slide' }] },
        copy: {},
        aiDisclosure: {},
      },
    });

    expect(await findAssetUsingImage(db, editor, 'img_post')).toMatchObject({ title: 'Bike post' });
    expect((await findAssetUsingImage(db, editor, 'img_slide'))?.title).toBe('Bike carousel');
    expect(await findAssetUsingImage(db, editor, 'img_none')).toBeNull();

    // An archived piece is never drawn again.
    await db.mediaAsset.update({ where: { id: post }, data: { status: 'ARCHIVED' } });
    expect(await findAssetUsingImage(db, editor, 'img_post')).toBeNull();

    const outsider = (
      await createTestUser(db, { email: 'o@o.test', role: 'ADMIN', organizationId: 'org_other' })
    ).actor;
    expect(await findAssetUsingImage(db, outsider, 'img_slide')).toBeNull();
  });
});

describe('campaign status', () => {
  const campaign = async (title = 'Winter', count = 2) => {
    const { id } = await createCampaign(db, editor, {
      brandId,
      title,
      brief: BRIEF,
      plan: [{ kind: 'POST', count }],
    });
    return id;
  };
  const statusOf = async (id: string) =>
    (await db.campaign.findUniqueOrThrow({ where: { id } })).status;

  it('moves on when the last asset fails instead of waiting forever', async () => {
    const id = await campaign();
    const { createdAssetIds } = await fanOutCampaignAssets(db, editor, id);
    expect(await statusOf(id)).toBe('GENERATING');

    const [first = '', second = ''] = createdAssetIds;
    await db.mediaAsset.update({ where: { id: first }, data: { status: 'PENDING_REVIEW' } });
    await db.mediaAsset.update({ where: { id: second }, data: { status: 'GENERATING' } });
    await markAssetFailed(db, SYSTEM, second, 'boom');
    expect(await statusOf(id)).toBe('IN_REVIEW');
  });

  it('keeps its status when the brief is edited after the assets exist', async () => {
    const id = await campaign();
    await saveCampaignBrief(db, editor, id, BRIEF);
    expect(await statusOf(id)).toBe('BRIEFING');

    await fanOutCampaignAssets(db, editor, id);
    await db.campaign.update({ where: { id }, data: { status: 'IN_REVIEW' } });
    await saveCampaignBrief(db, editor, id, { ...BRIEF, angle: 'Comfort' });
    expect(await statusOf(id)).toBe('IN_REVIEW');
  });

  it('creates numbered assets for the longest title a campaign may have', async () => {
    const id = await campaign('é'.repeat(200));
    const { createdAssetIds } = await fanOutCampaignAssets(db, editor, id);
    const titles = await Promise.all(createdAssetIds.map(async (a) => (await read(a)).title));
    expect(titles.map((title) => title.slice(-4))).toEqual(['é #1', 'é #2']);
  });

  it('draws a planned reel upright when the plan does not say a shape', async () => {
    const { id } = await createCampaign(db, editor, {
      brandId,
      title: 'Reels',
      brief: BRIEF,
      plan: [{ kind: 'REEL' }],
    });
    const { createdAssetIds } = await fanOutCampaignAssets(db, editor, id);
    expect((await read(createdAssetIds[0] ?? '')).aspectRatio).toBe('9:16');
  });
});
