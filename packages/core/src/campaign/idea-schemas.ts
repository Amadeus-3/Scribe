import { z } from 'zod';
import { KeywordTermSchema } from '../domain/keyword';
import { listFormatProfiles } from '../formats/profiles';
import { MAX_TITLE_CHARS, defaultTemplateForKind } from './schemas';

/** What a suggested campaign can be made of. Decks are only made by hand. */
export const IDEA_PIECE_KINDS = ['ARTICLE', 'POST', 'CAROUSEL', 'STORY', 'REEL'] as const;
export const IdeaPieceKindSchema = z.enum(IDEA_PIECE_KINDS);
export type IdeaPieceKind = z.infer<typeof IdeaPieceKindSchema>;

/** The most pieces one campaign idea may have. */
export const MAX_IDEA_PIECES = 12;
const MAX_ANGLE_CHARS = 1000;

export const IdeaPieceSchema = z.object({
  kind: IdeaPieceKindSchema,
  title: z.string().trim().min(1, 'Give every piece a title.').max(MAX_TITLE_CHARS),
  /** What the piece shows or says. */
  angle: z.string().trim().max(MAX_ANGLE_CHARS).default(''),
  /** Format profile ids. An article has none: it goes to the brand's site. */
  channels: z.array(z.string()).default([]),
  /** Articles only: what people type into a search engine. */
  searchPhrase: KeywordTermSchema.optional(),
});
export type IdeaPiece = z.infer<typeof IdeaPieceSchema>;

export const CampaignIdeaSchema = z.object({
  title: z.string().trim().min(1, 'Give the campaign a title.').max(MAX_TITLE_CHARS),
  goal: z.string().trim().max(300).default(''),
  why: z.string().trim().max(1000).default(''),
  idea: z.string().trim().max(1000).default(''),
  language: z.string().trim().min(2).max(16),
  /** Whether enough is left to make a campaign is checked with hasSocialPiece. */
  pieces: z.array(IdeaPieceSchema).max(MAX_IDEA_PIECES),
});
export type CampaignIdea = z.infer<typeof CampaignIdeaSchema>;

/** The channels each format can go to. */
export function channelsForKind(kind: IdeaPieceKind): string[] {
  if (kind === 'ARTICLE') return [];
  return listFormatProfiles()
    .filter((profile) => profile.kinds.includes(kind))
    .map((profile) => profile.id);
}

const clip = (max: number) =>
  z
    .string()
    .trim()
    .transform((text) => (text.length > max ? text.slice(0, max).trimEnd() : text));

const AnsweredPieceSchema = z.object({
  kind: IdeaPieceKindSchema,
  title: clip(MAX_TITLE_CHARS).pipe(z.string().min(1)),
  angle: clip(MAX_ANGLE_CHARS).catch(''),
  channels: z.array(z.string()).catch([]),
  searchPhrase: KeywordTermSchema.optional().catch(undefined),
});

const AnsweredIdeaSchema = z.object({
  title: clip(MAX_TITLE_CHARS).pipe(z.string().min(1)),
  goal: clip(300).catch(''),
  why: clip(1000).catch(''),
  idea: clip(1000).catch(''),
  pieces: z.array(z.unknown()),
});

function readPiece(raw: unknown, allowArticles: boolean): IdeaPiece[] {
  const parsed = AnsweredPieceSchema.safeParse(raw);
  if (!parsed.success) return [];
  const { kind, title, angle, channels, searchPhrase } = parsed.data;
  if (kind === 'ARTICLE') {
    return allowArticles
      ? [{ kind, title, angle, channels: [], searchPhrase: searchPhrase ?? title }]
      : [];
  }
  const possible = channelsForKind(kind);
  const chosen = [...new Set(channels)].filter((channel) => possible.includes(channel));
  return [
    {
      kind,
      title,
      angle,
      channels: chosen.length > 0 ? chosen : defaultTemplateForKind(kind).formatProfiles,
    },
  ];
}

/**
 * Reads a model's answer. One bad piece or idea is dropped instead of costing
 * the person the whole answer; only an answer with nothing usable is refused.
 */
export function ideasAnswerSchema(options: { language: string; allowArticles: boolean }) {
  return z.object({ campaigns: z.array(z.unknown()) }).transform(({ campaigns }, ctx) => {
    const ideas = campaigns.flatMap((raw): CampaignIdea[] => {
      const parsed = AnsweredIdeaSchema.safeParse(raw);
      if (!parsed.success) return [];
      const pieces = parsed.data.pieces
        .flatMap((piece) => readPiece(piece, options.allowArticles))
        .slice(0, MAX_IDEA_PIECES);
      return hasSocialPiece(pieces) ? [{ ...parsed.data, pieces, language: options.language }] : [];
    });
    if (ideas.length === 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'No usable campaign in the answer.' });
      return z.NEVER;
    }
    return ideas;
  });
}

/** A campaign is its social pieces; an article alone belongs to the site's own page. */
export function hasSocialPiece(pieces: ReadonlyArray<{ kind: IdeaPieceKind }>): boolean {
  return pieces.some(({ kind }) => kind !== 'ARTICLE');
}
