import type { ClientPiece } from '@scribe/core';

/** The one line a client reads first: what we still need from them, or what we are doing. */
export function clientReviewStatus(
  pieces: ReadonlyArray<Pick<ClientPiece, 'content' | 'answer'>>,
): string {
  if (pieces.length === 0) return 'There is nothing to look at here right now.';
  const approved = pieces.filter((piece) => piece.answer?.decision === 'APPROVED').length;
  if (approved === pieces.length) return 'You have approved everything. Thank you!';

  // A piece without content is hidden while the team changes it.
  const waiting = pieces.filter((piece) => piece.content && !piece.answer).length;
  const working = pieces.length - approved - waiting;
  const approvedText = approved > 0 ? `${approved} approved` : '';
  if (waiting > 0) {
    const todo = [`${waiting} waiting for your answer`, approvedText].filter(Boolean).join(', ');
    return working > 0 ? `${todo}. We are working on ${working} more.` : `${todo}.`;
  }
  const answered = pieces.some((piece) => piece.answer);
  return [
    `${answered ? 'Thank you! ' : ''}We are working on ${working} ${working === 1 ? 'piece' : 'pieces'}.`,
    `The new ${working === 1 ? 'version' : 'versions'} will appear here.`,
    approvedText && `${approvedText}.`,
  ]
    .filter(Boolean)
    .join(' ');
}
