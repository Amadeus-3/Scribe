import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { authorize, type Actor } from '../auth/authorize';
import { articleWhere, scopeFor } from '../tenancy/scope';
import { isArticleImageMimeType } from './article-service';

export interface ArticleImageFile {
  mimeType: string;
  body: Buffer;
  version: string;
}

/**
 * Fingerprint of a stored image. It goes in the image's URL, so browsers can
 * cache it for good and still fetch a replacement straight away.
 */
export function articleImageVersion(dataBase64: string): string {
  return createHash('sha256').update(dataBase64).digest('hex').slice(0, 16);
}

/**
 * The bytes of an article's hero image, or of one in-body image when `imageId`
 * is given. Null when there is no such image, or when its stored type is not
 * one the dashboard accepts, so nothing else is ever served from our origin.
 */
export async function getArticleImageFile(
  db: PrismaClient,
  actor: Actor,
  articleId: string,
  imageId?: string,
): Promise<ArticleImageFile | null> {
  const scope = scopeFor(actor);
  authorize(actor, 'article.read', scope);
  // The org filter sits in each where, so another organisation's image reads as
  // missing (null) rather than revealing that it exists.
  let mimeType: string | null | undefined;
  let dataBase64: string | null | undefined;
  if (imageId) {
    const image = await db.articleImage.findFirst({
      where: { id: imageId, articleId, article: articleWhere(scope) },
      select: { mimeType: true, dataBase64: true },
    });
    ({ mimeType, dataBase64 } = image ?? {});
  } else {
    const article = await db.article.findFirst({
      where: { id: articleId, ...articleWhere(scope) },
      select: { imageMimeType: true, imageDataBase64: true },
    });
    mimeType = article?.imageMimeType;
    dataBase64 = article?.imageDataBase64;
  }
  if (!mimeType || !dataBase64 || !isArticleImageMimeType(mimeType)) return null;
  return {
    mimeType,
    body: Buffer.from(dataBase64, 'base64'),
    version: articleImageVersion(dataBase64),
  };
}
