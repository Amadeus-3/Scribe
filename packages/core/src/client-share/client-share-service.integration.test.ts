import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { recordAssetOutputs } from '../assets/asset-service';
import type { Actor } from '../auth/authorize';
import { systemActorFor } from '../auth/system-actor';
import { listCalendar } from '../calendar/calendar-service';
import { storeRenderedMediaFile } from '../media/media-service';
import { MemoryMediaStorage } from '../media/storage';
import { CrossTenantAccessError } from '../tenancy/scope';
import { createTestBrand, createTestUser, getTestPrisma, truncateAll } from '../test/db';
import {
  applyClientRequest,
  createClientShare,
  getClientShareArticleImage,
  getClientShareMedia,
  listClientShares,
  listOpenClientRequests,
  listShareCandidates,
  openClientShare,
  replaceClientShareToken,
  revokeClientShare,
  submitClientFeedback,
} from './client-share-service';

const db = getTestPrisma();
const storage = new MemoryMediaStorage();
const SYSTEM_ACTOR = systemActorFor('org_default');

let admin: Actor;
let viewer: Actor;
let brandId: string;
let assetId: string;
let articleId: string;
let fileId: string;

async function createAsset(
  brand: string,
  status: 'APPROVED' | 'PENDING_REVIEW' = 'APPROVED',
  actor: Actor = SYSTEM_ACTOR,
) {
  const asset = await db.mediaAsset.create({
    data: {
      brandId: brand,
      kind: 'POST',
      status,
      title: 'Winter offer',
      templateId: 'post.quote.v1',
      aspectRatio: '4:5',
      formatProfiles: ['instagram_feed'],
      spec: { headline: 'Winter' },
      copy: { instagram_feed: { caption: 'Stay warm', hashtags: ['#winter'] } },
      aiDisclosure: {},
      notes: 'INTERNAL NOTE',
      scheduledOn: new Date('2027-01-12T00:00:00Z'),
    },
  });
  const file = await storeRenderedMediaFile(db, storage, actor, {
    brandId: brand,
    bytes: Buffer.from(`png-${asset.id}`),
    mimeType: 'image/png',
    width: 1,
    height: 1,
    durationMs: null,
    provenance: {},
  });
  await recordAssetOutputs(db, asset.id, 1, [
    { role: 'cover', index: 0, mediaFileId: file.id, renderHash: 'h' },
  ]);
  return { assetId: asset.id, fileId: file.id };
}

async function share(overrides: Record<string, unknown> = {}) {
  return createClientShare(db, admin, {
    brandId,
    title: 'January',
    assetIds: [assetId],
    articleIds: [articleId],
    ...overrides,
  });
}

async function pieceOf(token: string, format: string) {
  const view = await openClientShare(db, token);
  const piece = view?.pieces.find((p) => p.format === format);
  if (!piece) throw new Error(`no ${format} on this link`);
  return piece;
}

const answer = (
  piece: { itemId: string; version: number },
  rest: Record<string, unknown> = {},
) => ({
  itemId: piece.itemId,
  version: piece.version,
  decision: 'CHANGES_REQUESTED',
  clientName: 'Sara',
  comment: 'Use our new slogan',
  ...rest,
});

beforeEach(async () => {
  await truncateAll(db);
  brandId = (await createTestBrand(db, { name: 'Acme' })).id;
  const [a, v] = await Promise.all(
    (['ADMIN', 'VIEWER'] as const).map((role) =>
      createTestUser(db, { email: `${role}@example.com`, role }),
    ),
  );
  if (!a || !v) throw new Error('test users were not created');
  admin = a.actor;
  viewer = v.actor;
  ({ assetId, fileId } = await createAsset(brandId));
  const site = await db.site.create({
    data: { brandId, name: 'Blog', baseUrl: 'https://acme.example.com' },
  });
  const keyword = await db.keyword.create({
    data: { siteId: site.id, term: 'store bikes', status: 'DONE' },
  });
  articleId = (
    await db.article.create({
      data: {
        siteId: site.id,
        keywordId: keyword.id,
        title: 'How to store bikes',
        contentMarkdown: 'Body',
        status: 'PENDING_REVIEW',
        currentVersion: 1,
        imageMimeType: 'image/png',
        imageDataBase64: Buffer.from('hero').toString('base64'),
      },
    })
  ).id;
});

afterAll(async () => {
  await db.$disconnect();
});

describe('what a link shows', () => {
  it('shows the chosen pieces and nothing internal', async () => {
    const { token } = await share();
    const view = await openClientShare(db, token);
    expect(view).toMatchObject({ brandName: 'Acme', title: 'January' });
    expect(view?.pieces.map((p) => [p.format, p.date])).toEqual([
      ['POST', '2027-01-12'],
      ['ARTICLE', null],
    ]);
    expect(view?.pieces[0]?.content).toMatchObject({ type: 'asset', images: [fileId] });
    const everything = JSON.stringify(view);
    for (const secret of ['INTERNAL NOTE', 'cost', admin.id, brandId, 'qaReport']) {
      expect(everything).not.toContain(secret);
    }
  });

  it('hides a piece while the team reworks it', async () => {
    const { token } = await share();
    await db.mediaAsset.update({ where: { id: assetId }, data: { status: 'RENDERING' } });
    expect((await pieceOf(token, 'POST')).content).toBeNull();
    expect(await getClientShareMedia(db, storage, token, fileId)).toBeNull();
  });

  it('stores only a fingerprint of the secret', async () => {
    const { token } = await share();
    expect(JSON.stringify(await db.clientShare.findMany())).not.toContain(token);
    expect(JSON.stringify(await db.auditLog.findMany())).not.toContain(token);
  });
});

describe('who can open a link', () => {
  it('refuses wrong, expired, revoked and replaced links everywhere', async () => {
    const { id, token } = await share();
    const piece = await pieceOf(token, 'POST');
    const isDead = async (candidate: string, now?: Date) => {
      expect(await openClientShare(db, candidate, now)).toBeNull();
      expect(await getClientShareMedia(db, storage, candidate, fileId, now)).toBeNull();
      expect(await getClientShareArticleImage(db, candidate, articleId, now)).toBeNull();
      await expect(submitClientFeedback(db, candidate, answer(piece), now)).rejects.toThrow(
        /no longer active/,
      );
    };

    await isDead('x'.repeat(43));
    await isDead("' OR 1=1 --");
    await isDead(token, new Date(Date.now() + 31 * 24 * 60 * 60 * 1000));

    const { token: fresh } = await replaceClientShareToken(db, admin, id);
    await isDead(token);
    expect(await openClientShare(db, fresh)).not.toBeNull();

    await revokeClientShare(db, admin, id);
    await isDead(fresh);
    expect(await db.clientFeedback.count()).toBe(0);
  });

  it('serves only files of the pieces on that link', async () => {
    const other = await createAsset(brandId);
    const { token } = await share({ articleIds: [] });
    expect((await getClientShareMedia(db, storage, token, fileId))?.body.toString()).toContain(
      'png',
    );
    expect(await getClientShareMedia(db, storage, token, other.fileId)).toBeNull();
    expect(await getClientShareArticleImage(db, token, articleId)).toBeNull();

    // A new version makes the old file unreachable.
    await db.mediaAsset.update({ where: { id: assetId }, data: { currentVersion: 2 } });
    expect(await getClientShareMedia(db, storage, token, fileId)).toBeNull();
  });
});

describe('who can create and manage links', () => {
  it("keeps one client's work off another client's link", async () => {
    const otherBrand = await createTestBrand(db, { name: 'Other' });
    const foreign = await createAsset(otherBrand.id);
    await expect(share({ assetIds: [assetId, foreign.assetId] })).rejects.toThrow(
      /no longer ready/,
    );

    const { id } = await share();
    const scope = { organizationId: otherBrand.organizationId, brandId: otherBrand.id };
    expect(await listClientShares(db, admin, scope)).toEqual([]);
    expect(await listOpenClientRequests(db, admin, scope)).toEqual([]);
    await expect(revokeClientShare(db, admin, id, scope)).rejects.toThrow(CrossTenantAccessError);
    await expect(replaceClientShareToken(db, admin, id, scope)).rejects.toThrow(
      CrossTenantAccessError,
    );
  });

  it("keeps another organisation out of this one's links", async () => {
    const { actor: outsider } = await createTestUser(db, {
      email: 'owner@other-agency.test',
      role: 'ADMIN',
      organizationId: 'org_other',
    });
    const outsiderBrand = await createTestBrand(db, {
      name: 'Other agency client',
      organizationId: 'org_other',
    });
    const { id, token } = await share();
    await submitClientFeedback(db, token, answer(await pieceOf(token, 'POST')));

    expect(await listClientShares(db, outsider)).toEqual([]);
    expect(await listOpenClientRequests(db, outsider)).toEqual([]);
    await expect(listShareCandidates(db, outsider, brandId)).rejects.toThrow(
      CrossTenantAccessError,
    );
    await expect(
      createClientShare(db, outsider, { brandId, title: 'Stolen', assetIds: [assetId] }),
    ).rejects.toThrow(CrossTenantAccessError);
    // Its own brand cannot carry this organisation's pieces either.
    await expect(
      createClientShare(db, outsider, {
        brandId: outsiderBrand.id,
        title: 'Stolen',
        assetIds: [assetId],
        articleIds: [articleId],
      }),
    ).rejects.toThrow(/no longer ready/);
    await expect(revokeClientShare(db, outsider, id)).rejects.toThrow(CrossTenantAccessError);
    await expect(replaceClientShareToken(db, outsider, id)).rejects.toThrow(CrossTenantAccessError);
    await expect(applyClientRequest(db, outsider, assetId)).rejects.toThrow(CrossTenantAccessError);
    // Naming this organisation in the narrowing is refused, not obeyed.
    await expect(
      listClientShares(db, outsider, { organizationId: admin.organizationId }),
    ).rejects.toThrow(CrossTenantAccessError);

    // The link itself still works for the client, with no actor at all.
    expect(await openClientShare(db, token)).not.toBeNull();
    expect((await getClientShareMedia(db, storage, token, fileId))?.body.toString()).toContain(
      'png',
    );
    expect(await getClientShareArticleImage(db, token, articleId)).not.toBeNull();
    const after = await db.clientShare.findUniqueOrThrow({ where: { id } });
    expect(after.revokedAt).toBeNull();
    expect(await db.clientShare.count({ where: { title: 'Stolen' } })).toBe(0);
    expect((await db.mediaAsset.findUniqueOrThrow({ where: { id: assetId } })).status).toBe(
      'APPROVED',
    );
  });

  it('only shares social pieces the team approved, and never lets a viewer share', async () => {
    const draft = await createAsset(brandId, 'PENDING_REVIEW');
    await expect(share({ assetIds: [draft.assetId] })).rejects.toThrow(/no longer ready/);
    expect((await listShareCandidates(db, admin, brandId)).map((c) => c.id)).not.toContain(
      draft.assetId,
    );
    await expect(share({ assetIds: [], articleIds: [] })).rejects.toThrow(/at least one/);
    await expect(
      createClientShare(db, viewer, { brandId, title: 'x', assetIds: [assetId] }),
    ).rejects.toThrow(/not permitted/);
  });
});

describe('answers', () => {
  it('records an answer without approving or publishing anything', async () => {
    const { token } = await share();
    const article = await pieceOf(token, 'ARTICLE');
    await submitClientFeedback(db, token, answer(article, { decision: 'APPROVED', comment: '' }));

    expect((await pieceOf(token, 'ARTICLE')).answer).toMatchObject({ decision: 'APPROVED' });
    expect((await db.article.findUniqueOrThrow({ where: { id: articleId } })).status).toBe(
      'PENDING_REVIEW',
    );
    expect(await db.review.count()).toBe(0);
    expect(await db.auditLog.findFirst({ where: { actorType: 'client' } })).toMatchObject({
      actorId: null,
      entityId: articleId,
    });
  });

  it('needs a name, a reason for changes, and the version on screen', async () => {
    const { token } = await share();
    const piece = await pieceOf(token, 'POST');
    await expect(
      submitClientFeedback(db, token, answer(piece, { clientName: ' ' })),
    ).rejects.toThrow(/name/);
    await expect(submitClientFeedback(db, token, answer(piece, { comment: '' }))).rejects.toThrow(
      /change/,
    );
    await expect(submitClientFeedback(db, token, answer(piece, { version: 9 }))).rejects.toThrow(
      /updated/,
    );
    await expect(
      submitClientFeedback(db, token, answer(piece, { itemId: 'nope' })),
    ).rejects.toThrow(/updated/);
    await expect(
      submitClientFeedback(db, token, answer(piece, { decision: 'REJECTED' })),
    ).rejects.toThrow();
  });

  it('stops counting an answer once the piece has a new version', async () => {
    const { token } = await share();
    await submitClientFeedback(
      db,
      token,
      answer(await pieceOf(token, 'POST'), { decision: 'APPROVED' }),
    );
    await db.mediaAsset.update({ where: { id: assetId }, data: { currentVersion: 2 } });
    expect((await pieceOf(token, 'POST')).answer).toBeNull();
  });

  it('caps how much one link can write', async () => {
    const { token } = await share();
    const piece = await pieceOf(token, 'POST');
    for (let i = 0; i < 50; i += 1) await submitClientFeedback(db, token, answer(piece));
    await expect(submitClientFeedback(db, token, answer(piece))).rejects.toThrow(/many answers/);
  });

  it('brings a change request to the team and into the normal rewrite path', async () => {
    const { token } = await share();
    await submitClientFeedback(db, token, answer(await pieceOf(token, 'POST')));

    expect(await listOpenClientRequests(db, viewer)).toMatchObject([
      { pieceId: assetId, clientName: 'Sara', comment: 'Use our new slogan' },
    ]);
    const { entries } = await listCalendar(db, viewer, { from: '2027-01-01', to: '2027-01-31' });
    expect(entries[0]?.client).toBe('CHANGES_REQUESTED');

    await expect(applyClientRequest(db, viewer, assetId)).rejects.toThrow(/not permitted/);
    await expect(applyClientRequest(db, SYSTEM_ACTOR, assetId)).rejects.toThrow();
    const { mode, asset } = await applyClientRequest(db, admin, assetId);
    expect([mode, asset.status]).toEqual(['generate', 'QUEUED']);
    expect(await db.assetReview.findFirst({ where: { assetId } })).toMatchObject({
      decision: 'CHANGES_REQUESTED',
      reviewerId: admin.id,
      reason: 'Sara (client): Use our new slogan',
    });
    expect(await listOpenClientRequests(db, admin)).toEqual([]);
  });
});

describe('requests the team still has to handle', () => {
  const askAbout = async (token: string, format: string, comment = 'Use our new slogan') =>
    submitClientFeedback(db, token, answer(await pieceOf(token, format), { comment }));

  it('lists every brand of the organisation and names it', async () => {
    const other = await createTestBrand(db, { name: 'Other client' });
    const foreign = await createAsset(other.id);
    const { token } = await share();
    const { token: otherToken } = await share({
      brandId: other.id,
      assetIds: [foreign.assetId],
      articleIds: [],
    });
    await askAbout(token, 'POST');
    await askAbout(otherToken, 'POST');

    const requests = await listOpenClientRequests(db, admin);
    expect(requests.map((r) => [r.pieceId, r.brandId, r.brandName, r.inReview])).toEqual([
      [assetId, brandId, 'Acme', false],
      [foreign.assetId, other.id, 'Other client', false],
    ]);
  });

  it.each(['APPROVED', 'PUBLISH_FAILED', 'PUBLISHED'] as const)(
    'also lists an article that is already %s',
    async (status) => {
      const { token } = await share();
      await askAbout(token, 'ARTICLE');
      expect(await listOpenClientRequests(db, admin)).toMatchObject([{ inReview: true }]);
      await db.article.update({ where: { id: articleId }, data: { status } });
      expect(await listOpenClientRequests(db, admin)).toMatchObject([
        { pieceId: articleId, inReview: false },
      ]);
      // Sent back or rewritten: somebody has dealt with it.
      await db.article.update({ where: { id: articleId }, data: { status: 'CHANGES_REQUESTED' } });
      expect(await listOpenClientRequests(db, admin)).toEqual([]);
      await db.article.update({ where: { id: articleId }, data: { status, currentVersion: 2 } });
      expect(await listOpenClientRequests(db, admin)).toEqual([]);
    },
  );

  it('closes a request when the team approved the article after reading it', async () => {
    const { token } = await share();
    await askAbout(token, 'ARTICLE');
    await db.review.create({ data: { articleId, reviewerId: admin.id, decision: 'APPROVED' } });
    await db.article.update({ where: { id: articleId }, data: { status: 'PUBLISHED' } });
    expect(await listOpenClientRequests(db, admin)).toEqual([]);

    // A new remark, after that approval, is open again.
    await askAbout(token, 'ARTICLE', 'The price is wrong');
    expect(await listOpenClientRequests(db, admin)).toMatchObject([
      { comment: 'The price is wrong' },
    ]);
  });
});
