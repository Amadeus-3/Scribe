import type { PrismaClient } from '@prisma/client';
import { sendEmail, type TransportFactory } from '../notify/mailer';
import { escapeHtml } from '../notify/review-digest';
import { resolveDigestRecipients } from '../services/pipeline-service';

/**
 * How long to wait after an answer before writing to the team. A client goes
 * through several pieces in one sitting, and that should be one email.
 */
export const CLIENT_FEEDBACK_QUIET_MS = 60_000;
/** Answers this close to each other belong together, even if a check ran a little late. */
const SAME_ROUND_MS = CLIENT_FEEDBACK_QUIET_MS + 15_000;
const MAX_ROUND = 200;

/**
 * Email the team what a client just said. Call it CLIENT_FEEDBACK_QUIET_MS after
 * each answer: only the call for the last answer of a round sends something.
 */
export async function notifyTeamOfClientFeedback(
  db: PrismaClient,
  { shareId, feedbackId }: { shareId: string; feedbackId: string },
  options: { appBaseUrl: string; createTransport?: TransportFactory },
): Promise<'sent' | 'superseded' | 'not_configured'> {
  const recent = await db.clientFeedback.findMany({
    where: { item: { shareId } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: MAX_ROUND,
    include: {
      item: {
        select: {
          asset: { select: { id: true, title: true } },
          article: { select: { id: true, title: true, keyword: { select: { term: true } } } },
        },
      },
    },
  });
  if (recent[0]?.id !== feedbackId) return 'superseded';

  const endOfRound = recent.findIndex((feedback, index) => {
    const newer = recent[index - 1];
    return newer && newer.createdAt.getTime() - feedback.createdAt.getTime() > SAME_ROUND_MS;
  });
  const round = endOfRound === -1 ? recent : recent.slice(0, endOfRound);

  // Newest first, so the first answer seen for a piece is the client's last word.
  const lastWords = [
    ...new Map([...round].reverse().map((feedback) => [feedback.itemId, feedback])).values(),
  ];
  const lines = lastWords.flatMap(({ item, decision, clientName, comment }) => {
    const piece = item.asset
      ? { path: `/assets/${item.asset.id}`, title: item.asset.title }
      : item.article && {
          path: `/articles/${item.article.id}`,
          title: item.article.title ?? item.article.keyword.term,
        };
    if (!piece) return [];
    const wantsChanges = decision === 'CHANGES_REQUESTED';
    return [
      {
        wantsChanges,
        title: piece.title,
        url: new URL(piece.path, options.appBaseUrl).toString(),
        said: `${clientName} ${wantsChanges ? 'asked for changes' : 'approved it'}${comment ? `: ${comment}` : '.'}`,
      },
    ];
  });

  const { brand } = await db.clientShare.findUniqueOrThrow({
    where: { id: shareId },
    select: { brand: { select: { name: true, organizationId: true } } },
  });
  const heading = lines.some((line) => line.wantsChanges)
    ? 'your client asked for changes'
    : `your client approved ${lines.length} ${lines.length === 1 ? 'piece' : 'pieces'}`;
  const inboxUrl = new URL('/inbox', options.appBaseUrl).toString();
  const closing = 'Nothing was changed or published. You decide what happens next.';

  const sent = await sendEmail(
    db,
    brand.organizationId,
    {
      to: await resolveDigestRecipients(db, brand.organizationId, []),
      subject: `${brand.name}: ${heading}`,
      text: [
        `${brand.name}: ${heading}.`,
        '',
        ...lines.map((line) => `- ${line.title}\n  ${line.said}\n  ${line.url}`),
        '',
        closing,
        inboxUrl,
      ].join('\n'),
      // The client's words come from outside the team: always escaped.
      html: [
        `<p>${escapeHtml(brand.name)}: ${heading}.</p>`,
        '<ul>',
        ...lines.map(
          (line) =>
            `<li><a href="${escapeHtml(line.url)}">${escapeHtml(line.title)}</a><br>` +
            `${escapeHtml(line.said).replace(/\n/g, '<br>')}</li>`,
        ),
        '</ul>',
        `<p>${closing} <a href="${escapeHtml(inboxUrl)}">Open the inbox</a></p>`,
      ].join('\n'),
    },
    options.createTransport,
  );
  return sent ? 'sent' : 'not_configured';
}
