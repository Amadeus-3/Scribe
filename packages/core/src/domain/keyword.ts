import { z } from 'zod';
import { SearchIntentSchema } from '../keyword-sources/types';

/** A single seed keyword (manual sourcing, Decision §18.1). */
export const KeywordTermSchema = z.string().trim().min(1).max(200);

/**
 * Parse a pasted seed list into unique, trimmed terms. Split on BOTH newlines
 * and commas so a pasted "a, b, c" cluster becomes three keywords (not one).
 * De-duplication is case-insensitive; the first-seen casing is kept.
 */
export function parseKeywordSeedList(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of raw.split(/[\n,]/)) {
    const term = line.trim();
    if (!term) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(term);
  }
  return out;
}

export const KeywordSeedInputSchema = z.object({
  siteId: z.string().min(1),
  terms: z.array(KeywordTermSchema).min(1, 'Add at least one keyword'),
});
export type KeywordSeedInput = z.infer<typeof KeywordSeedInputSchema>;

const KeywordPrioritySchema = z.number().int().min(-1000).max(1000);
const KeywordSearchVolumeSchema = z.number().int().min(0);
const KeywordDifficultySchema = z.number().int().min(0).max(100);

/** One keyword with optional research metadata, for bulk import over MCP. */
export const KeywordImportItemSchema = z.object({
  term: KeywordTermSchema,
  intent: SearchIntentSchema.optional(),
  priority: KeywordPrioritySchema.optional(),
  searchVolume: KeywordSearchVolumeSchema.optional(),
  difficulty: KeywordDifficultySchema.optional(),
});

export const KeywordImportInputSchema = z.object({
  siteId: z.string().min(1),
  keywords: z.array(KeywordImportItemSchema).min(1, 'Add at least one keyword').max(100),
});
export type KeywordImportInput = z.infer<typeof KeywordImportInputSchema>;

/**
 * Editable keyword fields. Status can only move between QUEUED and SKIPPED
 * (QUEUED also releases an IN_PROGRESS claim); IN_PROGRESS and DONE are set by
 * the pipeline when a keyword is claimed or drafted. `null` clears a field.
 */
export const KeywordUpdateInputSchema = z
  .object({
    status: z.enum(['QUEUED', 'SKIPPED']).optional(),
    intent: SearchIntentSchema.nullable().optional(),
    priority: KeywordPrioritySchema.optional(),
    searchVolume: KeywordSearchVolumeSchema.nullable().optional(),
    difficulty: KeywordDifficultySchema.nullable().optional(),
  })
  .refine((input) => Object.values(input).some((value) => value !== undefined), {
    message: 'Provide at least one field to update.',
  });
export type KeywordUpdateInput = z.infer<typeof KeywordUpdateInputSchema>;
