import { articleImageVersion } from '@scribe/core';

/**
 * Address of a stored article image, or null when there is none. Linking to it,
 * rather than embedding the bytes, lets the article's text show first.
 */
export function articleImageUrl(
  articleId: string,
  dataBase64: string | null,
  imageId?: string,
): string | null {
  if (!dataBase64) return null;
  const query = new URLSearchParams({ v: articleImageVersion(dataBase64) });
  if (imageId) query.set('image', imageId);
  return `/api/articles/${articleId}/image?${query}`;
}
