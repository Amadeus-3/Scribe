import { describe, expect, it } from 'vitest';
import {
  KeywordImportInputSchema,
  KeywordUpdateInputSchema,
  parseKeywordSeedList,
} from './keyword';

describe('parseKeywordSeedList', () => {
  it('splits on newlines and commas and de-duplicates case-insensitively', () => {
    expect(parseKeywordSeedList('Roth IRA, roth ira\nHSA\n\n')).toEqual(['Roth IRA', 'HSA']);
  });
});

describe('KeywordImportInputSchema', () => {
  it('accepts terms with research metadata', () => {
    const parsed = KeywordImportInputSchema.parse({
      siteId: 's1',
      keywords: [{ term: ' cd ladder ', intent: 'INFORMATIONAL', priority: 5, searchVolume: 1200 }],
    });
    expect(parsed.keywords[0]).toEqual({
      term: 'cd ladder',
      intent: 'INFORMATIONAL',
      priority: 5,
      searchVolume: 1200,
    });
  });

  it('rejects out-of-range difficulty and unknown intents', () => {
    expect(() =>
      KeywordImportInputSchema.parse({ siteId: 's1', keywords: [{ term: 'x', difficulty: 101 }] }),
    ).toThrow();
    expect(() =>
      KeywordImportInputSchema.parse({ siteId: 's1', keywords: [{ term: 'x', intent: 'VIRAL' }] }),
    ).toThrow();
  });
});

describe('KeywordUpdateInputSchema', () => {
  it('allows only QUEUED and SKIPPED status changes', () => {
    expect(KeywordUpdateInputSchema.parse({ status: 'SKIPPED' })).toEqual({ status: 'SKIPPED' });
    expect(() => KeywordUpdateInputSchema.parse({ status: 'DONE' })).toThrow();
    expect(() => KeywordUpdateInputSchema.parse({ status: 'IN_PROGRESS' })).toThrow();
  });

  it('allows clearing metadata with null', () => {
    expect(KeywordUpdateInputSchema.parse({ intent: null, searchVolume: null })).toEqual({
      intent: null,
      searchVolume: null,
    });
  });

  it('requires at least one field', () => {
    expect(() => KeywordUpdateInputSchema.parse({})).toThrow(/at least one field/);
  });
});
