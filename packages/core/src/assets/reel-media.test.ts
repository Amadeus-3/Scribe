import { Buffer } from 'node:buffer';
import type { PrismaClient } from '@prisma/client';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { systemActorFor } from '../auth/system-actor';
import { BudgetExceededError } from '../cost/usage';
import { MemoryMediaStorage } from '../media/storage';
import {
  collectReelClip,
  discloseReelMedia,
  generateReelMusic,
  pickClipSeconds,
  startReelClips,
  type ReelClipJob,
} from './reel-media';

const ACTOR = systemActorFor('org_1');
const POLL = 'https://openrouter.ai/api/v1/videos/job_1';
const MP4 = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisom'), Buffer.alloc(16)]);
const MP3 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0]), Buffer.alloc(413)]);

interface FileRow {
  id: string;
  source: string;
  tags: string[];
  description: string | null;
  storageKey: string;
  [key: string]: unknown;
}

async function setup(options: { spentUsd?: number; settings?: object; source?: string } = {}) {
  const storage = new MemoryMediaStorage();
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#456' } })
    .png()
    .toBuffer();
  const files: FileRow[] = ['pic_1', 'pic_2'].map((id) => ({
    id,
    organizationId: 'org_1',
    brandId: 'brd_1',
    source: options.source ?? 'GENERATED',
    tags: ['image-pool'],
    description: `A bike, ${id}`,
    storageKey: id,
    provenance: {},
    focalPoint: null,
  }));
  for (const { storageKey } of files) {
    await storage.put({ key: storageKey, body: png, contentType: 'image/png' });
  }
  const scene = (imageId?: string) => ({
    kind: 'image',
    onScreenText: 'Hi',
    voiceover: 'Hi',
    imageId,
  });
  const asset = {
    id: 'ast_1',
    brandId: 'brd_1',
    campaignId: null,
    title: 'Winter bike check',
    currentVersion: 2,
    spec: { scenes: [scene(), scene('pic_1'), scene('pic_2')] },
    aiDisclosure: { imagesGenerated: true, recommendedPlatformLabel: 'ai_assisted' },
    brand: { organizationId: 'org_1' },
  };
  const usage: Array<Record<string, unknown>> = [];
  const db = {
    mediaAsset: {
      findUnique: async () => asset,
      findUniqueOrThrow: async () => asset,
      update: async () => asset,
      updateMany: vi.fn(async (_args: { data: { aiDisclosure: unknown } }) => ({ count: 1 })),
    },
    brand: { findUnique: async () => ({ id: 'brd_1', organizationId: 'org_1', name: 'Acme' }) },
    brandKit: { findUnique: async () => null },
    setting: {
      findMany: async () =>
        options.settings ? [{ key: 'media_models', value: options.settings }] : [],
    },
    usageRecord: {
      aggregate: async ({ where }: { where: { assetId?: string } }) => ({
        _sum: { costUsd: where.assetId ? (options.spentUsd ?? 0) : 0 },
      }),
      create: async ({ data }: { data: Record<string, unknown> }) => usage.push(data),
    },
    mediaFile: {
      findUnique: async ({ where }: { where: { id?: string; storageKey?: string } }) =>
        files.find((f) => f.id === where.id || f.storageKey === where.storageKey) ?? null,
      findFirst: async ({ where }: { where: { tags: { has: string } } }) =>
        files.find((f) => f.tags.includes(where.tags.has)) ?? null,
      findMany: async ({ where }: { where: { id: { in: string[] }; source: string } }) =>
        files.filter((f) => where.id.in.includes(f.id) && f.source === where.source),
      create: async ({ data }: { data: Omit<FileRow, 'id'> }) => {
        const row = { ...data, id: `new_${files.length}` } as FileRow;
        files.push(row);
        return row;
      },
    },
    auditLog: { create: vi.fn(async () => ({})) },
  };
  const client = { ...db, $transaction: async (run: (tx: typeof db) => unknown) => run(db) };
  return { db: client as unknown as PrismaClient, mocks: db, storage, usage };
}

const models = (clipsPerReel: number, video = 'alibaba/happywan') => ({
  image: { model: 'google/gemini-nano-banana-3', quality: 'high' },
  voice: { enabled: true, model: 'elevenlabs/eleven-v4-turbo', voice: 'default' },
  music: { enabled: true, model: 'google/lyria-3-clip-preview' },
  video: { clipsPerReel, model: video },
});
const submitted = () =>
  vi.fn<typeof fetch>(async () =>
    Response.json({ id: 'job_1', polling_url: POLL }, { status: 202 }),
  );
const bodyOf = (fetchFn: ReturnType<typeof submitted>, call = 0) =>
  JSON.parse(String(fetchFn.mock.calls[call]?.[1]?.body)) as Record<string, unknown>;
const args = { assetId: 'ast_1', sceneDurationsMs: [2000, 4300, 3000] };

describe('pickClipSeconds', () => {
  it('covers the scene without paying for much more', () => {
    expect(pickClipSeconds([2, 3, 4, 5, 6], 4300)).toBe(5);
    expect(pickClipSeconds([8, 4, 6], 2000)).toBe(4);
    expect(pickClipSeconds([4, 5, 8, 15], 20_000)).toBe(8);
    expect(pickClipSeconds([10, 15], 3000)).toBe(10);
  });
});

describe('startReelClips', () => {
  it('animates the first generated picture for as long as its scene', async () => {
    const { db, storage } = await setup();
    const fetchFn = submitted();
    const jobs = await startReelClips(db, storage, ACTOR, args, { apiKey: 'k', fetchFn });

    expect(jobs).toEqual([
      expect.objectContaining({ sceneIndex: 1, pollingUrl: POLL, seconds: 5, estimatedUsd: 0.5 }),
    ]);
    expect(bodyOf(fetchFn)).toMatchObject({
      duration: 5,
      resolution: '720p',
      aspect_ratio: '9:16',
    });
    expect(JSON.stringify(bodyOf(fetchFn).frame_images)).toContain('data:image/jpeg;base64,');
  });

  it("never animates a client's own photo", async () => {
    const { db, storage } = await setup({ source: 'UPLOAD' });
    const fetchFn = submitted();
    await expect(
      startReelClips(db, storage, ACTOR, args, { apiKey: 'k', fetchFn }),
    ).resolves.toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('describes the picture to a model that cannot start from one', async () => {
    const { db, storage } = await setup({ settings: models(1, 'meta/muse-video-2') });
    const fetchFn = submitted();
    await startReelClips(db, storage, ACTOR, args, { apiKey: 'k', fetchFn });
    expect(bodyOf(fetchFn)).not.toHaveProperty('frame_images');
    expect(bodyOf(fetchFn).prompt).toContain('A bike, pic_1');
  });

  it('checks the price first, counting clips that are not billed yet', async () => {
    const poor = await setup({ spentUsd: 2.6 });
    const unused = submitted();
    await expect(
      startReelClips(poor.db, poor.storage, ACTOR, args, { apiKey: 'k', fetchFn: unused }),
    ).rejects.toThrow(BudgetExceededError);
    expect(unused).not.toHaveBeenCalled();

    // $2.10 spent + $0.50 fits under $3, but not another $0.30 on top. The clip
    // that started is paid for, so it is kept.
    const tight = await setup({ spentUsd: 2.1, settings: models(2) });
    const fetchFn = submitted();
    const jobs = await startReelClips(tight.db, tight.storage, ACTOR, args, {
      apiKey: 'k',
      fetchFn,
    });
    expect(jobs.map(({ sceneIndex }) => sceneIndex)).toEqual([1]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('leaves room for the voice, which a reel cannot do without', async () => {
    // The $0.50 clip alone would fit under $3, and the next rewrite would not.
    const { db, storage } = await setup({ spentUsd: 2.4 });
    const fetchFn = submitted();
    await expect(
      startReelClips(db, storage, ACTOR, args, { apiKey: 'k', fetchFn }),
    ).rejects.toThrow(BudgetExceededError);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('orders one clip when the same picture is used twice', async () => {
    const { db, mocks, storage } = await setup({ settings: models(2) });
    const asset = await mocks.mediaAsset.findUnique();
    asset.spec.scenes = asset.spec.scenes.map((scene, i) =>
      i === 2 ? { ...scene, imageId: 'pic_1' } : scene,
    );
    const fetchFn = submitted();
    const jobs = await startReelClips(
      db,
      storage,
      ACTOR,
      { ...args, sceneDurationsMs: [2000, 4300, 4300] },
      { apiKey: 'k', fetchFn },
    );
    expect(jobs.map(({ sceneIndex }) => sceneIndex)).toEqual([1, 2]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('retries under the same idempotency key', async () => {
    const { db, storage } = await setup();
    const fetchFn = submitted();
    await startReelClips(db, storage, ACTOR, args, { apiKey: 'k', fetchFn });
    await startReelClips(db, storage, ACTOR, args, { apiKey: 'k', fetchFn });
    const keys = fetchFn.mock.calls.map(
      ([, init]) => (init?.headers as Record<string, string>)['Idempotency-Key'],
    );
    expect(keys[0]).toBeTruthy();
    expect(keys[0]).toBe(keys[1]);
  });

  it('does nothing when clips are turned off', async () => {
    const { db, storage } = await setup({ settings: models(0) });
    const fetchFn = submitted();
    await expect(
      startReelClips(db, storage, ACTOR, args, { apiKey: 'k', fetchFn }),
    ).resolves.toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe('collectReelClip', () => {
  const job: ReelClipJob = {
    sceneIndex: 1,
    mediaFileId: null,
    pollingUrl: POLL,
    cacheTag: 'clip:abc',
    model: 'alibaba/happywan',
    seconds: 5,
    estimatedUsd: 0.5,
  };
  const finished: typeof fetch = async (url) =>
    String(url).endsWith('/content?index=0')
      ? new Response(new Uint8Array(MP4))
      : Response.json({
          status: 'completed',
          unsigned_urls: [`${POLL}/content?index=0`],
          usage: { cost: 0.48 },
        });

  it('stores a finished clip and records its real cost once', async () => {
    const { db, storage, usage } = await setup();
    const collect = () =>
      collectReelClip(
        db,
        storage,
        ACTOR,
        { assetId: 'ast_1', job },
        { apiKey: 'k', fetchFn: finished },
      );
    const first = await collect();
    expect(first.state).toBe('ready');
    await expect(collect()).resolves.toEqual(first);
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ purpose: 'reel_clip', costUsd: 0.48, quantity: 5 });
  });

  it('waits for a running job and reports a failed one', async () => {
    const { db, storage, usage } = await setup();
    const collect = (body: unknown) =>
      collectReelClip(
        db,
        storage,
        ACTOR,
        { assetId: 'ast_1', job },
        { apiKey: 'k', fetchFn: async () => Response.json(body) },
      );
    await expect(collect({ status: 'in_progress' })).resolves.toEqual({ state: 'running' });
    await expect(collect({ status: 'failed', error: 'moderated' })).resolves.toEqual({
      state: 'failed',
      reason: 'moderated',
    });
    expect(usage).toHaveLength(0);
  });
});

describe('generateReelMusic', () => {
  it('buys one track per reel and reuses it on the next render', async () => {
    const { db, storage, usage } = await setup();
    const chunk = { choices: [{ delta: { audio: { data: MP3.toString('base64') } } }] };
    const fetchFn = vi.fn<typeof fetch>(
      async () => new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n`),
    );
    const make = () => generateReelMusic(db, storage, ACTOR, 'ast_1', { apiKey: 'k', fetchFn });
    const id = await make();
    expect(id).toBeTruthy();
    await expect(make()).resolves.toBe(id);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(bodyOf(fetchFn))).toContain('Winter bike check');
    // The stream gave no cost, so the list price is recorded.
    expect(usage).toEqual([expect.objectContaining({ purpose: 'reel_music', costUsd: 0.04 })]);
  });
});

describe('discloseReelMedia', () => {
  it('labels a reel with AI video, keeps what was known, and audits it', async () => {
    const { db, mocks } = await setup();
    await discloseReelMedia(db, ACTOR, { assetId: 'ast_1', version: 2, voice: true, video: true });
    expect(mocks.mediaAsset.updateMany.mock.calls[0]?.[0].data.aiDisclosure).toMatchObject({
      imagesGenerated: true,
      voiceGenerated: true,
      videoGenerated: true,
      recommendedPlatformLabel: 'made_with_ai',
    });
    expect(mocks.auditLog.create).toHaveBeenCalledTimes(1);
  });
});
