import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestUser, getTestPrisma, truncateAll } from '../test/db';
import type { Actor } from '../auth/authorize';
import { uploadArticleImage, uploadArticleInlineImage } from './article-service';
import { articleImageVersion, getArticleImageFile } from './article-image-file';
import { createSite } from './site-service';

const db = getTestPrisma();
const HERO = Buffer.from('hero bytes').toString('base64');
const INLINE = Buffer.from('inline bytes').toString('base64');

let admin: Actor;
let viewer: Actor;
let siteId: string;

async function createArticle(term: string) {
  return db.article.create({
    data: {
      site: { connect: { id: siteId } },
      keyword: { create: { term, siteId } },
      images: { create: { position: 0, prompt: 'A chart' } },
    },
    include: { images: true },
  });
}

beforeAll(() => db.$connect());
afterAll(() => db.$disconnect());
beforeEach(async () => {
  await truncateAll(db);
  const a = (await createTestUser(db, { email: 'admin@test.local', role: 'ADMIN' })).user;
  const v = (await createTestUser(db, { email: 'viewer@test.local', role: 'VIEWER' })).user;
  admin = { id: a.id, role: 'ADMIN', organizationId: a.organizationId };
  viewer = { id: v.id, role: 'VIEWER', organizationId: v.organizationId };
  siteId = (await createSite(db, admin, { name: 'Blog', baseUrl: 'https://blog.example.com' })).id;
});

describe('getArticleImageFile', () => {
  it('returns the hero and in-body images to anyone who can read the article', async () => {
    const article = await createArticle('budgeting');
    const imageId = article.images[0]?.id ?? '';
    await uploadArticleImage(db, admin, article.id, { mimeType: 'image/png', dataBase64: HERO });
    await uploadArticleInlineImage(db, admin, imageId, {
      mimeType: 'image/webp',
      dataBase64: INLINE,
    });

    const hero = await getArticleImageFile(db, viewer, article.id);
    expect(hero?.mimeType).toBe('image/png');
    expect(hero?.body.toString()).toBe('hero bytes');
    expect(hero?.version).toBe(articleImageVersion(HERO));

    const inline = await getArticleImageFile(db, viewer, article.id, imageId);
    expect(inline?.mimeType).toBe('image/webp');
    expect(inline?.body.toString()).toBe('inline bytes');
    expect(inline?.version).not.toBe(hero?.version);
  });

  it('returns null for images that are missing or belong to another article', async () => {
    const article = await createArticle('budgeting');
    const other = await createArticle('investing');
    const imageId = article.images[0]?.id ?? '';
    expect(await getArticleImageFile(db, viewer, article.id)).toBeNull();
    expect(await getArticleImageFile(db, viewer, article.id, imageId)).toBeNull();
    expect(await getArticleImageFile(db, viewer, 'nope')).toBeNull();

    await uploadArticleInlineImage(db, admin, imageId, {
      mimeType: 'image/png',
      dataBase64: INLINE,
    });
    expect(await getArticleImageFile(db, viewer, other.id, imageId)).toBeNull();
  });

  it('never serves a stored type that is not an accepted image', async () => {
    const article = await createArticle('budgeting');
    await db.article.update({
      where: { id: article.id },
      data: { imageMimeType: 'text/html', imageDataBase64: HERO },
    });
    expect(await getArticleImageFile(db, viewer, article.id)).toBeNull();
  });
});
