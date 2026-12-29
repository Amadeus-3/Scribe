import { MAX_IDEA_PIECES } from '@scribe/core';

/**
 * Read an idea card back as the person left it, unticked pieces left out. Only
 * reads: createCampaignFromIdea checks every value.
 */
export function ideaFromForm(formData: FormData) {
  const text = (name: string) => String(formData.get(name) ?? '').trim();
  const line = (name: string) => text(name).replace(/\s+/g, ' ');
  const count = Math.min(Number(text('pieceCount')) || 0, MAX_IDEA_PIECES);
  const pieces = Array.from({ length: count }, (_, index) => `pieces.${index}`)
    .filter((piece) => formData.get(`${piece}.keep`) === 'on')
    .map((piece) => ({
      kind: text(`${piece}.kind`),
      title: line(`${piece}.title`),
      angle: text(`${piece}.angle`),
      channels: formData.getAll(`${piece}.channels`).map(String),
      searchPhrase: text(`${piece}.searchPhrase`) || undefined,
    }));
  return {
    suggestionId: text('suggestionId'),
    siteId: text('siteId') || undefined,
    idea: {
      title: line('title'),
      goal: text('goal'),
      why: text('why'),
      idea: text('idea'),
      language: text('language'),
      pieces,
    },
  };
}
