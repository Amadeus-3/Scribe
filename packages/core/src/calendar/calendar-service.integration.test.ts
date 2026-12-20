import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../auth/authorize';
import { systemActorFor } from '../auth/system-actor';
import { approveAsset, updateAssetSpec } from '../assets/asset-service';
import { createTestBrand, createTestUser, getTestPrisma, truncateAll } from '../test/db';
import { CrossTenantAccessError } from '../tenancy/scope';
import {
  claimNextKeyword,
  recordKeywordSkipped,
  releaseKeyword,
} from '../services/pipeline-service';
import {
  listCalendar,
  moveEntry,
  planEntry,
  removeIdea,
  setAssetPosted,
  startEntry,
} from './calendar-service';

const db = getTestPrisma();
const ORG = 'org_default';
const SYSTEM_ACTOR = systemActorFor(ORG);
const JANUARY = { from: '2027-01-01', to: '2027-01-31' };

let admin: Actor;
let editor: Actor;
let viewer: Actor;
let brandId: string;
let siteId: string;

const post = (overrides: Record<string, unknown> = {}) => ({
  format: 'POST',
  brandId,
  title: 'Winter offer',
  date: '2027-01-12',
  notes: 'Mention free delivery',
  formatProfiles: ['instagram_feed'],
  ...overrides,
});
const article = (overrides: Record<string, unknown> = {}) => ({
  format: 'ARTICLE',
  siteId,
  title: 'how to store bikes',
  date: '2027-01-20',
  ...overrides,
});

beforeEach(async () => {
  await truncateAll(db);
  const brand = await createTestBrand(db, { name: 'Acme' });
  brandId = brand.id;
  const site = await db.site.create({
    data: { brandId, name: 'Blog', baseUrl: 'https://acme.example.com' },
  });
  siteId = site.id;
  const [a, e, v] = await Promise.all(
    (['ADMIN', 'EDITOR', 'VIEWER'] as const).map((role) =>
      createTestUser(db, { email: `${role.toLowerCase()}@example.com`, role }),
    ),
  );
  if (!a || !e || !v) throw new Error('test users were not created');
  admin = a.actor;
  editor = e.actor;
  viewer = v.actor;
});

afterAll(async () => {
  await db.$disconnect();
});

describe('planning', () => {
  it('puts social pieces and articles on their day without starting them', async () => {
    await planEntry(db, admin, post());
    await planEntry(db, admin, article());

    const { entries, unscheduled } = await listCalendar(db, viewer, JANUARY);
    expect(entries).toMatchObject([
      { type: 'article', date: '2027-01-20', stage: 'idea', channels: ['blog'], href: null },
      {
        type: 'asset',
        date: '2027-01-12',
        stage: 'idea',
        channels: ['instagram'],
        notes: 'Mention free delivery',
      },
    ]);
    expect(unscheduled).toEqual([]);
    expect(await db.usageRecord.count()).toBe(0);
    expect(await db.auditLog.count()).toBeGreaterThanOrEqual(2);
  });

  it('rejects impossible days, mismatched channels and viewers', async () => {
    await expect(planEntry(db, admin, post({ date: '2027-02-30' }))).rejects.toThrow(/day/);
    await expect(planEntry(db, admin, post({ formatProfiles: ['tiktok'] }))).rejects.toThrow(
      /channel/,
    );
    await expect(planEntry(db, viewer, post())).rejects.toThrow(/not permitted/);
    await expect(planEntry(db, viewer, article())).rejects.toThrow(/not permitted/);
  });

  it('dates a keyword that is already queued instead of duplicating it', async () => {
    const keyword = await db.keyword.create({ data: { siteId, term: 'how to store bikes' } });
    expect((await planEntry(db, admin, article())).id).toBe(keyword.id);
    expect(await db.keyword.count()).toBe(1);
  });

  it('keeps an idea out of reach of the editor and the pipeline', async () => {
    const { id } = await planEntry(db, admin, post());
    await expect(
      updateAssetSpec(db, admin, id, { spec: { headline: 'Too early' } }),
    ).rejects.toThrow(/still an idea/);
    await expect(approveAsset(db, admin, id)).rejects.toThrow(/Illegal/);
    await expect(startEntry(db, SYSTEM_ACTOR, { type: 'asset', id })).rejects.toThrow(/human/);
  });
});

describe('moving', () => {
  it('moves an entry, clears its day, and lists dateless work separately', async () => {
    const { id } = await planEntry(db, admin, post());
    await moveEntry(db, editor, { type: 'asset', id }, '2027-01-31');
    expect((await listCalendar(db, admin, JANUARY)).entries[0]?.date).toBe('2027-01-31');

    await moveEntry(db, editor, { type: 'asset', id }, null);
    const after = await listCalendar(db, admin, JANUARY);
    expect(after.entries).toEqual([]);
    expect(after.unscheduled[0]?.id).toBe(id);
    await expect(moveEntry(db, viewer, { type: 'asset', id }, null)).rejects.toThrow(
      /not permitted/,
    );
  });

  it("never shows or touches another client's work", async () => {
    const other = await createTestBrand(db, { name: 'Other' });
    const scope = { organizationId: other.organizationId, brandId: other.id };
    const asset = await planEntry(db, admin, post());
    const keyword = await planEntry(db, admin, article());

    expect((await listCalendar(db, admin, JANUARY, scope)).entries).toEqual([]);
    for (const ref of [
      { type: 'asset', id: asset.id },
      { type: 'article', id: keyword.id },
    ]) {
      await expect(moveEntry(db, admin, ref, null, scope)).rejects.toThrow(CrossTenantAccessError);
      await expect(startEntry(db, admin, ref, scope)).rejects.toThrow(CrossTenantAccessError);
      await expect(removeIdea(db, admin, ref, scope)).rejects.toThrow(CrossTenantAccessError);
    }
    await expect(setAssetPosted(db, admin, asset.id, true, scope)).rejects.toThrow(
      CrossTenantAccessError,
    );
  });

  it("never shows or touches another organisation's work", async () => {
    const { actor: outsider } = await createTestUser(db, {
      email: 'owner@other-agency.test',
      role: 'ADMIN',
      organizationId: 'org_other',
    });
    const asset = await planEntry(db, admin, post());
    const keyword = await planEntry(db, admin, article());
    await db.styleGuide.create({ data: { siteId, systemPrompt: 'Write well.' } });

    const calendar = await listCalendar(db, outsider, JANUARY);
    expect([...calendar.entries, ...calendar.unscheduled]).toEqual([]);
    // Planning onto another organisation's brand or site is refused.
    await expect(planEntry(db, outsider, post())).rejects.toThrow(CrossTenantAccessError);
    await expect(planEntry(db, outsider, article())).rejects.toThrow(CrossTenantAccessError);
    for (const ref of [asset, keyword]) {
      await expect(moveEntry(db, outsider, ref, '2027-01-02')).rejects.toThrow(
        CrossTenantAccessError,
      );
      await expect(startEntry(db, outsider, ref)).rejects.toThrow(CrossTenantAccessError);
      await expect(removeIdea(db, outsider, ref)).rejects.toThrow(CrossTenantAccessError);
    }
    await expect(setAssetPosted(db, outsider, asset.id, true)).rejects.toThrow(
      CrossTenantAccessError,
    );
    // A narrowing that names the owner's organisation is refused, not obeyed.
    await expect(listCalendar(db, outsider, JANUARY, { organizationId: ORG })).rejects.toThrow(
      CrossTenantAccessError,
    );

    const after = await listCalendar(db, admin, JANUARY);
    expect(after.entries.map((entry) => [entry.id, entry.stage, entry.date])).toEqual([
      [keyword.id, 'idea', '2027-01-20'],
      [asset.id, 'idea', '2027-01-12'],
    ]);
    expect(await db.mediaAsset.count({ where: { brand: { organizationId: 'org_other' } } })).toBe(
      0,
    );
  });
});

describe('starting', () => {
  it('queues a social idea for the worker', async () => {
    const { id } = await planEntry(db, admin, post());
    expect(await startEntry(db, editor, { type: 'asset', id })).toMatchObject({
      type: 'asset',
      assetId: id,
      mode: 'generate',
    });
    expect((await listCalendar(db, admin, JANUARY)).entries[0]?.stage).toBe('making');
  });

  it('claims an article once, so a click and the autopilot cannot both write it', async () => {
    const ref = await planEntry(db, admin, article());
    await expect(startEntry(db, admin, ref)).rejects.toThrow(/style guide/);
    await db.styleGuide.create({ data: { siteId, systemPrompt: 'Write well.' } });

    expect(await startEntry(db, admin, ref)).toMatchObject({
      type: 'article',
      keyword: { id: ref.id, term: 'how to store bikes' },
    });
    await expect(startEntry(db, admin, ref)).rejects.toThrow(/already being written/);
    expect(await claimNextKeyword(db, siteId, ORG)).toBeNull();
  });
});

describe('failing', () => {
  it('shows why an article stopped and lets a person try again', async () => {
    await db.styleGuide.create({ data: { siteId, systemPrompt: 'Write well.' } });
    const ref = await planEntry(db, admin, article());
    await startEntry(db, admin, ref);
    await releaseKeyword(db, ref.id, 'SKIPPED', ORG);
    await recordKeywordSkipped(db, SYSTEM_ACTOR, ref.id, 'first reason');
    await recordKeywordSkipped(db, SYSTEM_ACTOR, ref.id, 'latest reason');

    expect((await listCalendar(db, admin, JANUARY)).entries[0]).toMatchObject({
      stage: 'failed',
      problem: 'latest reason',
    });
    expect((await startEntry(db, admin, ref)).type).toBe('article');
    expect((await listCalendar(db, admin, JANUARY)).entries[0]).toMatchObject({
      stage: 'making',
      problem: null,
    });
  });
});

describe('finishing', () => {
  it('only lets an approved piece be marked as posted', async () => {
    const { id } = await planEntry(db, admin, post());
    await expect(setAssetPosted(db, editor, id, true)).rejects.toThrow(/Approve/);
    await db.mediaAsset.update({ where: { id }, data: { status: 'APPROVED' } });
    await setAssetPosted(db, editor, id, true);
    expect((await listCalendar(db, admin, JANUARY)).entries[0]?.stage).toBe('posted');
    await setAssetPosted(db, editor, id, false);
    expect((await listCalendar(db, admin, JANUARY)).entries[0]?.stage).toBe('approved');
  });

  it('removes ideas only, and returns a keyword to the queue', async () => {
    const asset = await planEntry(db, admin, post());
    const keyword = await planEntry(db, admin, article());
    await removeIdea(db, admin, keyword);
    await removeIdea(db, admin, asset);
    expect(await listCalendar(db, admin, JANUARY)).toEqual({ entries: [], unscheduled: [] });
    expect(await db.keyword.count({ where: { status: 'QUEUED' } })).toBe(1);

    const started = await planEntry(db, admin, post());
    await startEntry(db, admin, started);
    await expect(removeIdea(db, admin, started)).rejects.toThrow(/Only ideas/);
  });
});
