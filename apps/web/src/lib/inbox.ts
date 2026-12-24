import type { ClientRequest } from '@scribe/core';

/** The tab to open: the one a link names, or else the one with something to do. */
export function firstInboxTab(
  kind: string | undefined,
  waiting: { articles: number; assets: number },
): 'articles' | 'media' {
  if (kind === 'ARTICLE') return 'articles';
  if (kind !== undefined && kind !== 'all') return 'media';
  return waiting.articles === 0 && waiting.assets > 0 ? 'media' : 'articles';
}

/**
 * Everything waiting for the team. Client requests come from every brand, while
 * `inReview` pieces are only those of the brand picked in the menu.
 */
export function inboxCount(
  waitingForReview: number,
  requests: ReadonlyArray<Pick<ClientRequest, 'brandId' | 'inReview'>>,
  activeBrandId: string | null,
): number {
  const alreadyCounted = (request: (typeof requests)[number]) =>
    request.inReview && (activeBrandId === null || request.brandId === activeBrandId);
  return waitingForReview + requests.filter((request) => !alreadyCounted(request)).length;
}
