import type { ClientPiece } from '@scribe/core';
import { describe, expect, it } from 'vitest';
import { clientReviewStatus } from './client-review-status';

type Piece = Pick<ClientPiece, 'content' | 'answer'>;
const content: ClientPiece['content'] = {
  type: 'article',
  articleId: 'a1',
  metaDescription: null,
  markdown: 'Body',
  hasImage: false,
};
const waiting: Piece = { content, answer: null };
const approved: Piece = {
  content,
  answer: { decision: 'APPROVED', clientName: 'Sara', comment: null },
};
const changes: Piece = {
  content,
  answer: { decision: 'CHANGES_REQUESTED', clientName: 'Sara', comment: 'Shorter' },
};
const beingUpdated: Piece = { content: null, answer: null };

describe('what a client is told at the top of the page', () => {
  it('says everything is approved only when every piece is', () => {
    expect(clientReviewStatus([approved, approved])).toMatch(/approved everything/);
    for (const pieces of [
      [],
      [beingUpdated],
      [approved, beingUpdated],
      [approved, changes],
      [approved, waiting],
    ]) {
      expect(clientReviewStatus(pieces)).not.toMatch(/approved everything/);
    }
  });

  it('says what is still to do, and what we are working on', () => {
    expect(clientReviewStatus([waiting, waiting, approved])).toBe(
      '2 waiting for your answer, 1 approved.',
    );
    expect(clientReviewStatus([waiting, beingUpdated])).toBe(
      '1 waiting for your answer. We are working on 1 more.',
    );
    expect(clientReviewStatus([approved, changes, beingUpdated])).toBe(
      'Thank you! We are working on 2 pieces. The new versions will appear here. 1 approved.',
    );
    expect(clientReviewStatus([beingUpdated])).toBe(
      'We are working on 1 piece. The new version will appear here.',
    );
    expect(clientReviewStatus([])).toBe('There is nothing to look at here right now.');
  });
});
