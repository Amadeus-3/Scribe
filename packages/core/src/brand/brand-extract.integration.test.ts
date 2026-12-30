import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '../auth/authorize';
import { createTestBrand, createTestUser, getTestPrisma, truncateAll } from '../test/db';
import { runBrandExtraction } from './brand-extract';
import {
  applyBrandKitSuggestion,
  createBrandKitSuggestion,
  getOrDefaultBrandKitSnapshot,
  saveBrandKit,
} from './brand-kit-service';

const db = getTestPrisma();
let admin: Actor;
let editor: Actor;
let brandId: string;

const llm = () =>
  vi.fn<typeof fetch>(
    async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"summary":"Acme repairs bikes."}' } }],
          usage: { prompt_tokens: 900, completion_tokens: 100, cost: 0.0123 },
        }),
      ),
  );

const site = (llmFetchFn: typeof fetch) => ({
  baseUrl: 'https://brand.example.com',
  openRouterApiKey: 'or-test-key',
  llmFetchFn,
  resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
  fetchFn: async () => ({
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: { get: (n: string) => (n === 'content-type' ? 'text/html' : null) },
    text: async () => '<meta name="theme-color" content="#0f766e"><p>Acme repairs bikes.</p>',
  }),
});

beforeEach(async () => {
  await truncateAll(db);
  admin = (await createTestUser(db, { email: 'admin@test.local', role: 'ADMIN' })).actor;
  editor = (await createTestUser(db, { email: 'editor@test.local', role: 'EDITOR' })).actor;
  brandId = (await createTestBrand(db, { name: 'Acme' })).id;
});

afterAll(async () => {
  await db.$disconnect();
});

describe('website extraction', () => {
  it('records what the AI call cost, with the model from Settings', async () => {
    await db.setting.create({
      data: {
        organizationId: 'org_default',
        key: 'models',
        value: { brief: 'test/brief', draft: 'test/draft', qa: 'test/qa' },
      },
    });
    const fetchFn = llm();
    const { payload } = await runBrandExtraction(db, admin, brandId, site(fetchFn));
    expect(payload.context.summary).toBe('Acme repairs bikes.');
    expect(JSON.parse(String(fetchFn.mock.calls[0]?.[1]?.body))).toMatchObject({
      model: 'test/brief',
    });
    const usage = await db.usageRecord.findMany();
    expect(usage).toMatchObject([
      { organizationId: 'org_default', brandId, model: 'test/brief', purpose: 'brand_extract' },
    ]);
    expect(Number(usage[0]?.costUsd)).toBeCloseTo(0.0123);
  });

  it('tells the AI which facts and forbidden claims the brand kit already holds', async () => {
    await saveBrandKit(db, admin, brandId, {
      paletteColors: ['#0f766e'],
      context: {
        proofPoints: [{ claim: '4,000 repairs', sourceUrl: 'user_provided' }],
        restrictedClaims: ['Guaranteed for life'],
      },
    });
    const fetchFn = llm();
    await runBrandExtraction(db, admin, brandId, site(fetchFn));
    const asked = String(fetchFn.mock.calls[0]?.[1]?.body);
    expect(asked).toContain('- 4,000 repairs');
    expect(asked).toContain('- Guaranteed for life');
  });

  it('spends nothing once the budget is used up, and says why the summary is missing', async () => {
    await db.setting.create({
      data: { organizationId: 'org_default', key: 'monthly_budget_usd', value: 1 },
    });
    await db.usageRecord.create({
      data: {
        organizationId: 'org_default',
        provider: 'openrouter',
        model: 'x',
        purpose: 'draft',
        costUsd: 1,
      },
    });
    const fetchFn = llm();
    const { payload } = await runBrandExtraction(db, admin, brandId, site(fetchFn));
    expect(fetchFn).not.toHaveBeenCalled();
    expect(payload.warnings.join(' ')).toMatch(/Monthly AI budget reached/);
    expect(payload.paletteColors).toEqual(['#0f766e']);
  });

  it('does not let someone who cannot change the kit spend money on it', async () => {
    const fetchFn = llm();
    await expect(runBrandExtraction(db, editor, brandId, site(fetchFn))).rejects.toThrow(
      /not permitted/,
    );
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe('applying a suggestion', () => {
  const kit = {
    paletteColors: ['#0f766e'],
    voice: { tone: 'Warm', audience: 'Cyclists', bannedPhrases: ['cheap'] },
    context: {
      summary: 'Ours.',
      offerings: [{ name: 'Repair', description: 'Our words' }],
      differentiators: ['Same-day repair'],
      proofPoints: [{ claim: '4,000 repairs', sourceUrl: 'user_provided' }],
      terminology: { preferred: ['servicing'], productNames: ['Acme Care'], avoid: ['fixing'] },
      restrictedClaims: ['Guaranteed for life'],
      markets: ['Paris'],
    },
    handles: { instagram: '@ours' },
  };
  const suggest = (rest: Record<string, unknown>) =>
    createBrandKitSuggestion(db, admin, brandId, {
      sourceUrl: 'https://brand.example.com',
      extractedAt: '2026-12-13T18:00:00.000Z',
      ...rest,
    });

  it('never empties what the owner wrote', async () => {
    await saveBrandKit(db, admin, brandId, kit);
    const before = await getOrDefaultBrandKitSnapshot(db, admin, brandId);
    const { id } = await suggest({
      voice: { tone: '', audience: '' },
      handles: { instagram: '' },
      context: {
        summary: '',
        offerings: [],
        differentiators: [],
        proofPoints: [],
        terminology: { preferred: [], productNames: [], avoid: [] },
        restrictedClaims: [],
      },
    });
    const { snapshot } = await applyBrandKitSuggestion(db, admin, id);
    expect({ ...snapshot, version: before.version }).toEqual(before);
  });

  it('adds new facts next to the owner’s and fills in what was found', async () => {
    await saveBrandKit(db, admin, brandId, kit);
    const { id } = await suggest({
      voice: { tone: 'Direct' },
      context: {
        summary: 'Found.',
        offerings: [
          { name: 'repair ', description: 'Site words' },
          { name: 'Rental', description: 'By the day' },
        ],
        differentiators: ['Mobile workshop'],
        restrictedClaims: ['Fastest in France'],
        terminology: { preferred: ['Servicing', 'tune-up'], productNames: [], avoid: [] },
      },
    });
    const { snapshot } = await applyBrandKitSuggestion(db, admin, id);
    expect(snapshot.voice).toMatchObject({
      tone: 'Direct',
      audience: 'Cyclists',
      bannedPhrases: ['cheap'],
    });
    expect(snapshot.context).toMatchObject({
      summary: 'Found.',
      offerings: [
        { name: 'Repair', description: 'Our words' },
        { name: 'Rental', description: 'By the day' },
      ],
      differentiators: ['Same-day repair', 'Mobile workshop'],
      proofPoints: [{ claim: '4,000 repairs', sourceUrl: 'user_provided' }],
      terminology: {
        preferred: ['servicing', 'tune-up'],
        productNames: ['Acme Care'],
        avoid: ['fixing'],
      },
      restrictedClaims: ['Guaranteed for life', 'Fastest in France'],
      markets: ['Paris'],
    });
  });

  /** The brand's facts once each of these readings was used, in order. */
  const contextAfter = async (...readings: Array<Record<string, unknown>>) => {
    for (const reading of readings) {
      const { sourceUrl = 'https://brand.example.com', ...context } = reading;
      const { id } = await suggest({ sourceUrl, context });
      await applyBrandKitSuggestion(db, admin, id);
    }
    return (await getOrDefaultBrandKitSnapshot(db, admin, brandId)).context;
  };

  it('refreshes what an earlier reading found instead of listing it twice', async () => {
    await saveBrandKit(db, admin, brandId, kit);
    const { differentiators } = await contextAfter(
      { differentiators: ['Sourced with primary citations', 'Real numbers and timelines'] },
      { differentiators: ['Sourced, with citations and trade-offs', 'Real numbers in dollars'] },
    );
    expect(differentiators).toEqual([
      'Same-day repair',
      'Sourced, with citations and trade-offs',
      'Real numbers in dollars',
    ]);
  });

  it('keeps earlier lines that a new reading says nothing about', async () => {
    await saveBrandKit(db, admin, brandId, kit);
    const { differentiators } = await contextAfter(
      { differentiators: ['Open on Sundays'] },
      { differentiators: [] },
      { sourceUrl: 'https://brand.example.com/about', differentiators: ['Founded by a racer'] },
    );
    expect(differentiators).toEqual(['Same-day repair', 'Open on Sundays', 'Founded by a racer']);
  });

  it('lists a fact once when only the order of its words changed, and never drops a different one', async () => {
    await saveBrandKit(db, admin, brandId, kit);
    const facts = (...claims: string[]) => ({
      proofPoints: claims.map((claim) => ({ claim, sourceUrl: 'https://brand.example.com' })),
    });
    const { proofPoints } = await contextAfter(
      facts('49% average score on the U.S. money index (P-Fin 2025)', 'Free delivery in France'),
      facts(
        'The average score on the U.S. money index is 49% (P-Fin 2025).',
        'The average score on the U.S. money index is 51% (P-Fin 2026)',
        'Free delivery in Morocco',
        'No free delivery in France',
      ),
    );
    expect(proofPoints.map(({ claim }) => claim)).toEqual([
      '4,000 repairs',
      '49% average score on the U.S. money index (P-Fin 2025)',
      'Free delivery in France',
      'The average score on the U.S. money index is 51% (P-Fin 2026)',
      'Free delivery in Morocco',
      'No free delivery in France',
    ]);
  });

  it('lists a forbidden claim once however it is worded, and never drops a different one', async () => {
    await saveBrandKit(db, admin, brandId, kit);
    const { restrictedClaims } = await contextAfter(
      { restrictedClaims: ['No get-rich-quick claims', 'No "income in 7 days" style promises'] },
      {
        restrictedClaims: [
          'No get-rich-quick promises.',
          'No “income in 7 days” promises',
          'No "income in 30 days" promises',
          'Do not say it is not safe',
          'Do not say it is safe',
        ],
      },
    );
    expect(restrictedClaims).toEqual([
      'Guaranteed for life',
      'No get-rich-quick claims',
      'No "income in 7 days" style promises',
      'No "income in 30 days" promises',
      'Do not say it is not safe',
      'Do not say it is safe',
    ]);
  });
});
