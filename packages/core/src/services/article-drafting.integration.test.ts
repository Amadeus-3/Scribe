import type { Prisma, PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestBrand, createTestUser, getTestPrisma, truncateAll } from '../test/db';
import type { Actor } from '../auth/authorize';
import { AuthorizationError } from '../auth/authorize';
import { asMcpActor } from '../auth/mcp-actor';
import { systemActorFor } from '../auth/system-actor';
import { ArticleDraftError } from '../ai/article-drafter';
import { LOW_BALANCE_MESSAGE, NO_API_KEY_MESSAGE } from '../ai/openrouter-chat';
import { BudgetExceededError } from '../cost/usage';
import { setSetting } from '../domain/settings';
import { UserFacingError } from '../domain/user-facing-error';
import { CrossTenantAccessError } from '../tenancy/scope';
import {
  autoAssignArticleTaxonomy,
  claimArticleRequest,
  failArticleRegeneration,
  generateArticleDraft,
  getArticleRegeneration,
  regenerateArticleDraft,
  requestArticleRegeneration,
  submitExternalArticleDraft,
  updateArticleDraft,
  updateArticleKeyword,
  updateExternalArticleDraft,
} from './article-service';
import {
  claimNextKeyword,
  getAutopilotPause,
  holdKeywordClaim,
  listKeywordSkipReasons,
  loadSiteThroughput,
  planAutopilotTick,
  releaseKeyword,
  requeueKeyword,
  resumeAutopilot,
  settleFailedDraft,
} from './pipeline-service';
import { getOpenRouterApiKeyForArticles, setOpenRouterApiKey } from './provider-credential-service';
import { setSiteCredentials } from './site-service';
import { emptySuggestedFields, fillStyleGuide, upsertStyleGuide } from './style-guide-service';

const db = getTestPrisma();
const ORG = 'org_default';
const system = systemActorFor(ORG);
const DISCLAIMER = 'This is general information, not financial advice.';

let admin: Actor;
let editor: Actor;
let siteId: string;

beforeAll(() => db.$connect());
afterAll(() => db.$disconnect());
afterEach(() => vi.unstubAllEnvs());

beforeEach(async () => {
  vi.stubEnv('OPENROUTER_API_KEY', '');
  await truncateAll(db);
  ({ actor: admin } = await createTestUser(db, { email: 'admin@test.local', role: 'ADMIN' }));
  ({ actor: editor } = await createTestUser(db, { email: 'editor@test.local', role: 'EDITOR' }));
  const brand = await createTestBrand(db, { organizationId: ORG });
  const site = await db.site.create({
    data: {
      brandId: brand.id,
      name: 'Blog',
      baseUrl: 'https://blog.example.com',
      autopilotEnabled: true,
      styleGuide: { create: { systemPrompt: 'Write well.' } },
    },
  });
  siteId = site.id;
});

const draftJson = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    title: 'How to Save',
    slug: 'how-to-save',
    metaDescription: 'Practical steps to save.',
    contentMarkdown: `Intro.\n\n${'Useful guidance. '.repeat(80)}`,
    imagePrompt: 'Calm planning scene.',
    ...over,
  });

const provider = (content: string, finish_reason = 'stop') =>
  vi.fn(async (_url: string, _init?: { body?: string }) => ({
    ok: true,
    status: 200,
    statusText: 'OK',
    json: async (): Promise<unknown> => ({
      choices: [{ message: { content }, finish_reason }],
      usage: { prompt_tokens: 1000, completion_tokens: 500, cost: 0.5 },
    }),
    text: async () => '',
  }));

const addKeyword = (term: string, data: Record<string, unknown> = {}) =>
  db.keyword.create({ data: { siteId, term, ...data } });

const spend = async () => {
  const rows = await db.usageRecord.findMany();
  return rows.map((row) => ({
    purpose: row.purpose,
    articleId: row.articleId,
    cost: Number(row.costUsd),
  }));
};

describe('paying for a draft', () => {
  it('records the cost of an answer that is thrown away, so the budget sees it', async () => {
    const run = generateArticleDraft(
      db,
      admin,
      { siteId, keyword: 'saving' },
      { apiKey: 'k', fetchFn: provider('Sorry, I cannot.') },
    );
    await expect(run).rejects.toBeInstanceOf(ArticleDraftError);
    expect(await spend()).toEqual([{ purpose: 'draft', articleId: null, cost: 0.5 }]);
  });

  it('ties the cost to the article once it is saved, counting it once', async () => {
    const article = await generateArticleDraft(
      db,
      admin,
      { siteId, keyword: 'saving' },
      { apiKey: 'k', fetchFn: provider(draftJson()) },
    );
    expect(await spend()).toEqual([{ purpose: 'draft', articleId: article.id, cost: 0.5 }]);
    const row = await db.article.findUniqueOrThrow({ where: { id: article.id } });
    expect(Number(row.costUsd)).toBe(0.5);
  });

  it('refuses a keyword that already has an article before paying', async () => {
    const keyword = await addKeyword('saving', { status: 'IN_PROGRESS' });
    await db.article.create({ data: { siteId, keywordId: keyword.id, status: 'PENDING_REVIEW' } });
    const fetchFn = provider(draftJson());
    for (const input of [
      { siteId, keyword: 'saving' },
      { siteId, keyword: 'saving', keywordId: keyword.id },
    ]) {
      const run = generateArticleDraft(db, admin, input, { apiKey: 'k', fetchFn });
      await expect(run).rejects.toBeInstanceOf(UserFacingError);
      await expect(run).rejects.toThrow('An article already exists');
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('writes about the whole keyword when it holds a comma', async () => {
    const fetchFn = provider(draftJson());
    await generateArticleDraft(
      db,
      admin,
      { siteId, keyword: 'best savings accounts, 2026' },
      { apiKey: 'k', fetchFn },
    );
    expect(fetchFn.mock.calls[0]?.[1]?.body).toContain('best savings accounts, 2026');
    expect(await db.keyword.findMany({ select: { term: true, status: true } })).toEqual([
      { term: 'best savings accounts, 2026', status: 'DONE' },
    ]);
  });

  it('records a rejected regeneration on the article and keeps the old text', async () => {
    const article = await generateArticleDraft(
      db,
      admin,
      { siteId, keyword: 'saving' },
      { apiKey: 'k', fetchFn: provider(draftJson()) },
    );
    await expect(
      regenerateArticleDraft(
        db,
        editor,
        article.id,
        {},
        { apiKey: 'k', fetchFn: provider('{"title":"cut', 'length') },
      ),
    ).rejects.toMatchObject({ failure: 'truncated' });
    expect(await spend()).toContainEqual({
      purpose: 'regenerate',
      articleId: article.id,
      cost: 0.5,
    });
    const row = await db.article.findUniqueOrThrow({ where: { id: article.id } });
    expect(row.contentMarkdown).toBe(article.contentMarkdown);
    expect(Number(row.costUsd)).toBe(1);
  });
});

describe('required disclaimer', () => {
  beforeEach(async () => {
    await db.styleGuide.update({ where: { siteId }, data: { requiredDisclaimer: DISCLAIMER } });
  });

  const count = (text: string | null) => (text ?? '').split(DISCLAIMER).length - 1;

  it('is asked for, and added when the model leaves it out', async () => {
    const fetchFn = provider(draftJson());
    const article = await generateArticleDraft(
      db,
      admin,
      { siteId, keyword: 'saving' },
      { apiKey: 'k', fetchFn },
    );
    expect(fetchFn.mock.calls[0]?.[1]?.body).toContain(DISCLAIMER);
    expect(count(article.contentMarkdown)).toBe(1);
    expect(article.seoReport?.checks).toContainEqual(
      expect.objectContaining({ id: 'disclaimer-present', status: 'pass' }),
    );

    const again = await regenerateArticleDraft(db, admin, article.id, {}, { apiKey: 'k', fetchFn });
    expect(count(again.contentMarkdown)).toBe(1);
  });

  it('is not added twice', async () => {
    const contentMarkdown = `${'Useful guidance. '.repeat(80)}\n\n*${DISCLAIMER}*`;
    const article = await generateArticleDraft(
      db,
      admin,
      { siteId, keyword: 'saving' },
      { apiKey: 'k', fetchFn: provider(draftJson({ contentMarkdown })) },
    );
    expect(count(article.contentMarkdown)).toBe(1);
  });
});

describe('autoAssignArticleTaxonomy', () => {
  const cmsThen = (answer: string) =>
    vi.fn(async (url: string) => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: new Headers(),
      json: async (): Promise<unknown> =>
        url.includes('openrouter.ai')
          ? { choices: [{ message: { content: answer } }], usage: { cost: 0.1 } }
          : {
              data: [
                { documentId: 'd1', name: 'Guides', slug: 'guides' },
                { documentId: 'd2', name: 'Saving', slug: 'saving' },
              ],
              meta: { pagination: { page: 1, pageCount: 1 } },
            },
      text: async () => '',
    }));

  async function chosenArticle(): Promise<string> {
    await db.site.update({ where: { id: siteId }, data: { cmsType: 'STRAPI' } });
    await setSiteCredentials(db, admin, siteId, {
      cmsType: 'STRAPI',
      apiToken: 'token',
      collectionApiId: 'articles',
      fieldMap: { title: 'title', slug: 'slug', content: 'content' },
      contentFormat: 'MARKDOWN',
      publicationStatus: 'DRAFT',
    });
    const keyword = await addKeyword('saving', { status: 'DONE' });
    const article = await db.article.create({
      data: {
        siteId,
        keywordId: keyword.id,
        status: 'PENDING_REVIEW',
        title: 'Saving',
        currentVersion: 1,
        contentMarkdown: 'Body',
        categorySlug: 'guides',
        tagSlugs: ['saving'],
      },
    });
    return article.id;
  }

  it('keeps the current choice when the AI finds nothing that fits', async () => {
    const id = await chosenArticle();
    const saved = await autoAssignArticleTaxonomy(db, editor, id, {
      apiKey: 'k',
      fetchFn: cmsThen('{"categorySlug":null,"tagSlugs":["made-up"]}'),
    });
    expect(saved).toMatchObject({ categorySlug: 'guides', tagSlugs: ['saving'] });
  });

  it('sends a signed article back to review, because the site receives the choice', async () => {
    const id = await chosenArticle();
    await db.article.update({ where: { id }, data: { status: 'APPROVED' } });
    const saved = await autoAssignArticleTaxonomy(db, editor, id, {
      apiKey: 'k',
      fetchFn: cmsThen('{"categorySlug":"saving","tagSlugs":[]}'),
    });
    expect(saved).toMatchObject({
      status: 'PENDING_REVIEW',
      currentVersion: 2,
      categorySlug: 'saving',
      tagSlugs: ['saving'],
    });
  });

  it('leaves the approval alone when nothing changes', async () => {
    const id = await chosenArticle();
    await db.article.update({ where: { id }, data: { status: 'APPROVED' } });
    const saved = await autoAssignArticleTaxonomy(db, editor, id, {
      apiKey: 'k',
      fetchFn: cmsThen('{"categorySlug":"guides","tagSlugs":["saving"]}'),
    });
    expect(saved).toMatchObject({ status: 'APPROVED', currentVersion: 1 });
  });

  it('records the cost of an unusable answer', async () => {
    const id = await chosenArticle();
    await expect(
      autoAssignArticleTaxonomy(db, editor, id, { apiKey: 'k', fetchFn: cmsThen('no idea') }),
    ).rejects.toBeInstanceOf(ArticleDraftError);
    expect(await spend()).toEqual([{ purpose: 'classify_taxonomy', articleId: id, cost: 0.1 }]);
  });
});

describe('changing an article while something else changes it', () => {
  const read = (id: string) => db.article.findUniqueOrThrow({ where: { id } });
  const draftArticle = async () =>
    (
      await generateArticleDraft(
        db,
        admin,
        { siteId, keyword: 'saving' },
        { apiKey: 'k', fetchFn: provider(draftJson()) },
      )
    ).id;

  /** Commits another change to the article only once `change` is waiting for it. */
  async function whileSaving<T>(
    id: string,
    data: Prisma.ArticleUpdateInput,
    change: () => Promise<T>,
  ): Promise<T> {
    let started = (): void => undefined;
    const locked = new Promise<void>((resolve) => {
      started = resolve;
    });
    const saving = db.$transaction(
      async (tx) => {
        await tx.article.update({ where: { id }, data });
        started();
        for (let waiting = 0n; waiting === 0n; ) {
          const rows = await db.$queryRaw<Array<{ count: bigint }>>`
            SELECT count(*) FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock'`;
          waiting = rows[0]?.count ?? 0n;
        }
      },
      { timeout: 20_000 },
    );
    await locked;
    const [result] = await Promise.all([change(), saving]);
    return result;
  }

  const picture = { currentVersion: { increment: 1 }, imageMimeType: 'image/png' };
  const fromChat = {
    title: 'From chat',
    contentMarkdown: 'Useful guidance. '.repeat(80),
    overrideReason: 'A short test text.',
  };

  it('never gives a regeneration the version of a picture saved meanwhile', async () => {
    const id = await draftArticle();
    // The picture lands right after the regeneration has looked at the article.
    let saving: Promise<unknown> | undefined;
    const client = db.$extends({
      query: {
        article: {
          async findUniqueOrThrow({ args, query }) {
            const row = await query(args);
            // Prisma starts a query only once something waits for it.
            saving ??= db.article.update({ where: { id }, data: picture }).then(() => undefined);
            await new Promise((resolve) => setTimeout(resolve, 300));
            return row;
          },
        },
      },
    }) as unknown as PrismaClient;
    const fetchFn = provider(draftJson({ title: 'Rewritten' }));
    const saved = await regenerateArticleDraft(client, editor, id, {}, { apiKey: 'k', fetchFn });
    expect(saved).toMatchObject({ title: 'Rewritten', currentVersion: 2 });
    expect(saving).toBeDefined();
    await saving;
    expect(await read(id)).toMatchObject({ currentVersion: 3, imageMimeType: 'image/png' });
  });

  it('never gives a chat client the version of a picture saved meanwhile', async () => {
    const id = await draftArticle();
    const { article } = await whileSaving(id, picture, () =>
      updateExternalArticleDraft(db, asMcpActor(editor), id, fromChat),
    );
    expect(article).toMatchObject({ title: 'From chat', currentVersion: 3 });
  });

  it('does not let a chat client reopen an article approved a moment ago', async () => {
    const id = await draftArticle();
    await expect(
      whileSaving(id, { status: 'APPROVED' }, () =>
        updateExternalArticleDraft(db, asMcpActor(editor), id, fromChat),
      ),
    ).rejects.toThrow(/allowReopenPublished/);
    expect(await read(id)).toMatchObject({ status: 'APPROVED', currentVersion: 1 });
  });

  it('keeps what a person wrote or decided during a regeneration', async () => {
    const id = await draftArticle();
    const edited = { title: 'Mine', contentMarkdown: '# Written by a person' };
    const changes = [
      () => updateArticleDraft(db, editor, id, edited),
      () => db.article.update({ where: { id }, data: { status: 'APPROVED' } }),
    ];
    for (const change of changes) {
      const answer = provider(draftJson());
      const fetchFn = vi.fn(async (url: string, init?: { body?: string }) => {
        await change();
        return answer(url, init);
      });
      await expect(
        regenerateArticleDraft(db, editor, id, {}, { apiKey: 'k', fetchFn }),
      ).rejects.toBeInstanceOf(UserFacingError);
    }
    expect(await read(id)).toMatchObject({ ...edited, status: 'APPROVED', currentVersion: 2 });
  });
});

describe('updateArticleKeyword', () => {
  it('explains a clash in plain words', async () => {
    const mine = await addKeyword('saving', { status: 'DONE' });
    await addKeyword('budgeting');
    const { id } = await db.article.create({
      data: { siteId, keywordId: mine.id, status: 'PENDING_REVIEW' },
    });
    await expect(updateArticleKeyword(db, editor, id, 'budgeting')).rejects.toBeInstanceOf(
      UserFacingError,
    );
    const saved = await updateArticleKeyword(db, editor, id, 'saving, step by step');
    expect(saved.keyword).toBe('saving, step by step');
  });
});

describe('claimArticleRequest', () => {
  beforeEach(() => setOpenRouterApiKey(db, admin, 'sk-or-test'));

  it('claims the keyword once, so a second click cannot pay again', async () => {
    const { id } = await addKeyword('savings, 2026');
    const claimed = await claimArticleRequest(db, admin, { siteId, keywordId: id });
    expect(claimed).toMatchObject({ id, term: 'savings, 2026', siteId });
    await expect(claimArticleRequest(db, admin, { siteId, keywordId: id })).rejects.toThrow(
      'already being written',
    );
    expect(await claimNextKeyword(db, siteId, ORG)).toBeNull();
    expect(await db.auditLog.count({ where: { action: 'article.requested' } })).toBe(1);
  });

  it('adds a typed topic as one keyword, or uses the one already there', async () => {
    const typed = await claimArticleRequest(db, admin, { siteId, keyword: ' Savings, 2026 ' });
    expect(typed.term).toBe('Savings, 2026');
    await expect(
      claimArticleRequest(db, admin, { siteId, keyword: 'savings, 2026' }),
    ).rejects.toThrow('already being written');
    expect(await db.keyword.count()).toBe(1);
  });

  it('refuses when the article exists', async () => {
    const { id } = await addKeyword('saving', { status: 'DONE' });
    await db.article.create({ data: { siteId, keywordId: id, status: 'PENDING_REVIEW' } });
    await expect(claimArticleRequest(db, admin, { siteId, keyword: 'Saving' })).rejects.toThrow(
      'An article already exists',
    );
  });

  it('says what is missing before claiming anything', async () => {
    const { id } = await addKeyword('saving');
    const request = () => claimArticleRequest(db, admin, { siteId, keywordId: id });

    await setSetting(db, 'monthly_budget_usd', 1, ORG);
    await db.usageRecord.create({
      data: { organizationId: ORG, model: 'm', purpose: 'draft', costUsd: 2 },
    });
    await expect(request()).rejects.toBeInstanceOf(BudgetExceededError);

    await db.providerCredential.deleteMany();
    await expect(request()).rejects.toThrow(NO_API_KEY_MESSAGE);

    await db.styleGuide.deleteMany();
    await expect(request()).rejects.toThrow('style guide');
    await expect(db.keyword.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({
      status: 'QUEUED',
    });
  });

  it('is refused to editors and to other organisations', async () => {
    const { id } = await addKeyword('saving');
    await expect(claimArticleRequest(db, editor, { siteId, keywordId: id })).rejects.toBeInstanceOf(
      AuthorizationError,
    );
    const { actor: stranger } = await createTestUser(db, {
      email: 'admin@b.test.local',
      role: 'ADMIN',
      organizationId: 'org_b',
    });
    await expect(
      claimArticleRequest(db, stranger, { siteId, keywordId: id }),
    ).rejects.toBeInstanceOf(CrossTenantAccessError);
  });
});

describe('requestArticleRegeneration', () => {
  let id: string;
  const state = () => getArticleRegeneration(db, editor, id);

  beforeEach(async () => {
    await setOpenRouterApiKey(db, admin, 'sk-or-test');
    const keyword = await addKeyword('saving', { status: 'DONE' });
    const article = await db.article.create({
      data: { siteId, keywordId: keyword.id, status: 'PENDING_REVIEW', contentMarkdown: 'Body' },
    });
    id = article.id;
  });

  it('starts once, however often the button is pressed, and ends with the new text', async () => {
    expect(await state()).toEqual({ state: 'idle' });
    const clicks = await Promise.allSettled(
      [1, 2, 3].map(() => requestArticleRegeneration(db, editor, id)),
    );
    expect(clicks.filter((click) => click.status === 'fulfilled')).toHaveLength(1);
    expect(await state()).toEqual({ state: 'running' });

    const fetchFn = provider(draftJson());
    await regenerateArticleDraft(db, system, id, {}, { apiKey: 'k', fetchFn });
    expect(await state()).toEqual({ state: 'idle' });
  });

  it('shows why a rewrite failed, and can then be asked for again', async () => {
    await requestArticleRegeneration(db, editor, id);
    await failArticleRegeneration(db, system, id, LOW_BALANCE_MESSAGE);
    await failArticleRegeneration(db, system, id, 'A later crash.');
    expect(await state()).toEqual({ state: 'failed', reason: LOW_BALANCE_MESSAGE });
    await requestArticleRegeneration(db, editor, id);
    expect(await state()).toEqual({ state: 'running' });
  });

  it('gives up on a rewrite that never came back', async () => {
    await requestArticleRegeneration(db, editor, id);
    const age = (minutes: number) =>
      db.auditLog.updateMany({
        where: { action: 'article.regenerateRequested' },
        data: { createdAt: new Date(Date.now() - minutes * 60_000) },
      });
    await age(16);
    expect(await state()).toMatchObject({ state: 'failed' });
    await age(25 * 60);
    expect(await state()).toEqual({ state: 'idle' });
  });

  it('brings a rejected article back to review in the name of the person asking', async () => {
    await db.article.update({ where: { id }, data: { status: 'REJECTED' } });
    await requestArticleRegeneration(db, editor, id);
    const reopened = await db.auditLog.findFirstOrThrow({
      where: { action: 'article.reopenedForReview' },
    });
    expect(reopened.actorId).toBe(editor.id);
    const saved = await regenerateArticleDraft(
      db,
      system,
      id,
      {},
      { apiKey: 'k', fetchFn: provider(draftJson()) },
    );
    expect(saved.status).toBe('PENDING_REVIEW');
  });

  it('says what is in the way before starting', async () => {
    await db.article.update({ where: { id }, data: { status: 'PUBLISHING' } });
    await expect(requestArticleRegeneration(db, editor, id)).rejects.toBeInstanceOf(
      UserFacingError,
    );
    await db.providerCredential.deleteMany();
    await expect(requestArticleRegeneration(db, editor, id)).rejects.toThrow(NO_API_KEY_MESSAGE);
    expect(await state()).toEqual({ state: 'idle' });
  });

  it('is refused to viewers and to other organisations', async () => {
    const { actor: viewer } = await createTestUser(db, { email: 'v@test.local', role: 'VIEWER' });
    await expect(requestArticleRegeneration(db, viewer, id)).rejects.toBeInstanceOf(
      AuthorizationError,
    );
    const { actor: stranger } = await createTestUser(db, {
      email: 's@test.local',
      role: 'ADMIN',
      organizationId: 'org_other',
    });
    for (const call of [
      () => requestArticleRegeneration(db, stranger, id),
      () => getArticleRegeneration(db, stranger, id),
      () => failArticleRegeneration(db, stranger, id, 'x'),
    ]) {
      await expect(call()).rejects.toBeInstanceOf(CrossTenantAccessError);
    }
  });
});

describe('settleFailedDraft', () => {
  async function claimed(term = 'saving'): Promise<string> {
    const { id } = await addKeyword(term, { status: 'IN_PROGRESS', claimedAt: new Date() });
    return id;
  }
  const status = async (id: string) =>
    (await db.keyword.findUniqueOrThrow({ where: { id } })).status;
  const lowBalance = new ArticleDraftError(LOW_BALANCE_MESSAGE, 'setup');

  beforeEach(async () => {
    await setOpenRouterApiKey(db, admin, 'sk-or-test');
    await setSetting(db, 'autopilot_enabled', true, ORG);
    await setSetting(db, 'monthly_budget_usd', 0, ORG);
  });

  it('keeps the queue when the setup is broken, and stops autopilot with the reason', async () => {
    await addKeyword('next');
    const id = await claimed();
    const outcome = await settleFailedDraft(db, system, {
      keywordId: id,
      error: lowBalance,
      attempt: 0,
    });
    expect(outcome).toEqual({ retry: false, reason: LOW_BALANCE_MESSAGE });
    expect(await status(id)).toBe('QUEUED');

    const plan = await planAutopilotTick(db, ORG);
    expect(plan).toMatchObject({
      skipped: 'waiting_after_failure',
      reason: LOW_BALANCE_MESSAGE,
      sites: [],
    });
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: 'autopilot.paused' } });
    expect(audit).toMatchObject({ organizationId: ORG, actorType: 'system' });
    expect(audit.metadata).toMatchObject({ reason: LOW_BALANCE_MESSAGE });
  });

  it('starts again after a new key, another model, a day, or a person asking', async () => {
    const pause = async () => {
      await settleFailedDraft(db, system, {
        keywordId: await claimed(`k${Math.random()}`),
        error: lowBalance,
        attempt: 0,
      });
      expect((await getAutopilotPause(db, ORG))?.reason).toBe(LOW_BALANCE_MESSAGE);
    };

    await pause();
    await setOpenRouterApiKey(db, admin, 'sk-or-new');
    expect(await getAutopilotPause(db, ORG)).toBeNull();

    await pause();
    await setSetting(db, 'models', { brief: 'a/b', draft: 'other/model', qa: 'a/b' }, ORG);
    expect(await getAutopilotPause(db, ORG)).toBeNull();

    await pause();
    const tomorrow = new Date(Date.now() + 25 * 60 * 60_000);
    expect(await getAutopilotPause(db, ORG, tomorrow)).toBeNull();

    await resumeAutopilot(db, admin);
    expect(await getAutopilotPause(db, ORG)).toBeNull();
    expect(await db.auditLog.count({ where: { action: 'autopilot.resumed' } })).toBe(1);
  });

  it('never lets an outage empty the queue', async () => {
    const id = await claimed();
    const outage = new ArticleDraftError('OpenRouter is busy.', 'temporary');
    const settle = (attempt: number) =>
      settleFailedDraft(db, system, { keywordId: id, error: outage, attempt });
    expect(await settle(0)).toEqual({ retry: true });
    expect(await status(id)).toBe('IN_PROGRESS');
    expect(await settle(2)).toMatchObject({ retry: false });
    expect(await status(id)).toBe('QUEUED');
    expect(await getAutopilotPause(db, ORG)).not.toBeNull();
  });

  it('pays at most twice for an unusable answer, then skips the keyword with the reason', async () => {
    const id = await claimed();
    const rejected = new ArticleDraftError('The AI answer was not usable.', 'rejected');
    const settle = (attempt: number) =>
      settleFailedDraft(db, system, { keywordId: id, error: rejected, attempt });
    expect(await settle(0)).toEqual({ retry: true });
    expect(await settle(1)).toMatchObject({ retry: false });
    expect(await status(id)).toBe('SKIPPED');
    expect(await listKeywordSkipReasons(db, admin, siteId)).toEqual(
      new Map([[id, 'The AI answer was not usable.']]),
    );
    // The same model would fail the next keyword too, so do not rush through the queue.
    expect(await getAutopilotPause(db, ORG)).not.toBeNull();
  });

  it('skips only the keyword when the problem is the keyword', async () => {
    const id = await claimed();
    const refused = new ArticleDraftError('Refused.', 'refused');
    await settleFailedDraft(db, system, { keywordId: id, error: refused, attempt: 0 });
    expect(await status(id)).toBe('SKIPPED');
    expect(await getAutopilotPause(db, ORG)).toBeNull();
  });

  it('never shows raw technical errors', async () => {
    const id = await claimed();
    const settle = (attempt: number) =>
      settleFailedDraft(db, system, {
        keywordId: id,
        error: new Error('connect ECONNREFUSED 10.0.0.5:5432'),
        attempt,
      });
    expect(await settle(0)).toEqual({ retry: true });
    await settle(2);
    expect((await listKeywordSkipReasons(db, admin, siteId)).get(id)).not.toContain('10.0.0.5');
  });

  it('says nothing about a keyword that is already written', async () => {
    const { id } = await addKeyword('saving', { status: 'DONE' });
    await settleFailedDraft(db, system, {
      keywordId: id,
      error: new UserFacingError('An article already exists for this keyword.'),
      attempt: 0,
    });
    expect(await status(id)).toBe('DONE');
    expect(await db.auditLog.count({ where: { action: 'keyword.autopilotFailed' } })).toBe(0);
  });
});

describe('what the tick may claim', () => {
  beforeEach(async () => {
    await setSetting(db, 'autopilot_enabled', true, ORG);
    await setSetting(db, 'monthly_budget_usd', 0, ORG);
  });

  it('claims nothing without an API key', async () => {
    await addKeyword('saving');
    await expect(planAutopilotTick(db, ORG)).resolves.toMatchObject({
      skipped: 'no_api_key',
      sites: [],
    });
    await setOpenRouterApiKey(db, admin, 'sk-or-test');
    await expect(planAutopilotTick(db, ORG)).resolves.toMatchObject({
      skipped: null,
      sites: [{ slots: 1, reason: 'ok' }],
    });
  });

  it('waits while an article is being written', async () => {
    await setOpenRouterApiKey(db, admin, 'sk-or-test');
    await addKeyword('next');
    await addKeyword('saving', { status: 'IN_PROGRESS', claimedAt: new Date() });
    await expect(planAutopilotTick(db, ORG)).resolves.toMatchObject({
      sites: [{ slots: 0, reason: 'already_writing' }],
    });
  });

  it('leaves a planned article until its day', async () => {
    const day = (offset: number) => {
      const date = new Date(Date.now() + offset * 24 * 60 * 60_000);
      return new Date(date.toISOString().slice(0, 10));
    };
    await addKeyword('later', { scheduledOn: day(3), priority: 10 });
    const stats = async () => (await loadSiteThroughput(db, ORG, [siteId], day(-7))).get(siteId);
    expect((await stats())?.queuedKeywords).toBe(0);
    expect(await claimNextKeyword(db, siteId, ORG)).toBeNull();

    await addKeyword('today', { scheduledOn: day(0) });
    expect((await stats())?.queuedKeywords).toBe(1);
    expect((await claimNextKeyword(db, siteId, ORG))?.term).toBe('today');
  });
});

describe('claims that got stuck', () => {
  it('can be requeued by a person, but not while the article is being written', async () => {
    const now = Date.now();
    const fresh = await addKeyword('fresh', { status: 'IN_PROGRESS', claimedAt: new Date(now) });
    const stuck = await addKeyword('stuck', {
      status: 'IN_PROGRESS',
      claimedAt: new Date(now - 45 * 60_000),
    });
    await expect(requeueKeyword(db, admin, fresh.id)).resolves.toBe(false);
    await expect(requeueKeyword(db, admin, stuck.id)).resolves.toBe(true);
  });

  it('keeps or takes back the claim when the writing starts', async () => {
    const old = new Date(Date.now() - 50 * 60_000);
    const { id } = await addKeyword('waited', { status: 'IN_PROGRESS', claimedAt: old });
    await expect(holdKeywordClaim(db, id, ORG)).resolves.toBe(true);
    const held = await db.keyword.findUniqueOrThrow({ where: { id } });
    expect(held.claimedAt?.getTime()).toBeGreaterThan(old.getTime());

    await releaseKeyword(db, id, 'QUEUED', ORG);
    await expect(holdKeywordClaim(db, id, ORG)).resolves.toBe(true);
    await releaseKeyword(db, id, 'SKIPPED', ORG);
    await expect(holdKeywordClaim(db, id, ORG)).resolves.toBe(false);
    await expect(holdKeywordClaim(db, id, 'org_b')).resolves.toBe(false);
  });
});

describe('fillStyleGuide', () => {
  const suggestion = {
    systemPrompt: 'AI prompt',
    businessContext: 'AI business',
    audienceNotes: 'AI audience',
    seoGuidance: 'AI SEO',
    imagePromptInstructions: 'AI images',
    toneNotes: 'AI tone',
    formattingRules: 'AI format',
    readingLevel: 'Grade 8',
    bannedPhrases: ['delve'],
  };

  it("fills what is empty and never touches a person's text", async () => {
    const mine = {
      systemPrompt: 'My own prompt',
      toneNotes: 'My tone',
      requiredDisclaimer: DISCLAIMER,
      topicPillars: ['saving'],
      topicClusters: ['emergency fund'],
      excludedTopics: ['crypto'],
      geo: 'MA',
    };
    const before = await upsertStyleGuide(db, admin, siteId, { ...mine, bannedPhrases: [] });
    expect(emptySuggestedFields(before)).toEqual([
      'businessContext',
      'audienceNotes',
      'seoGuidance',
      'imagePromptInstructions',
      'formattingRules',
      'readingLevel',
      'bannedPhrases',
    ]);

    const filled = await fillStyleGuide(db, admin, siteId, suggestion);
    expect(filled).toMatchObject({ ...suggestion, ...mine });
    expect(emptySuggestedFields(filled)).toEqual([]);
  });

  it('writes a whole guide for a site that has none', async () => {
    await db.styleGuide.deleteMany();
    await expect(fillStyleGuide(db, admin, siteId, suggestion)).resolves.toMatchObject(suggestion);
  });
});

describe('getOpenRouterApiKeyForArticles', () => {
  it('lets an editor use the key for articles, and nobody below', async () => {
    await setOpenRouterApiKey(db, admin, 'sk-or-test');
    await expect(getOpenRouterApiKeyForArticles(db, editor)).resolves.toBe('sk-or-test');
    await expect(
      getOpenRouterApiKeyForArticles(db, { ...editor, role: 'VIEWER' }),
    ).rejects.toBeInstanceOf(AuthorizationError);
  });
});

describe('an article asked for in a campaign', () => {
  const inCampaign = async (term: string) => {
    const site = await db.site.findUniqueOrThrow({ where: { id: siteId } });
    const campaign = await db.campaign.create({
      data: {
        brandId: site.brandId,
        title: 'Where did the money go?',
        plan: [{ kind: 'POST', count: 1 }],
      },
    });
    const keyword = await addKeyword(term, {
      status: 'IN_PROGRESS',
      campaignId: campaign.id,
      notes: 'What it should say: set a little aside each month.',
    });
    return { campaign, keyword };
  };

  it('is written about what the campaign wants and belongs to it', async () => {
    const { campaign, keyword } = await inCampaign('sinking funds');
    const fetchFn = provider(draftJson());
    const article = await generateArticleDraft(
      db,
      system,
      {
        siteId,
        keyword: keyword.term,
        keywordId: keyword.id,
        instructions: 'Keep it short.',
      },
      { apiKey: 'k', fetchFn },
    );
    const sent = String(fetchFn.mock.calls[0]?.[1]?.body);
    expect(sent).toContain('set a little aside each month');
    expect(sent).toContain('Keep it short.');
    expect(await db.article.findUniqueOrThrow({ where: { id: article.id } })).toMatchObject({
      campaignId: campaign.id,
      status: 'PENDING_REVIEW',
    });
  });

  it('belongs to it when it was written outside the app too', async () => {
    const { campaign, keyword } = await inCampaign('sinking funds');
    const { article } = await submitExternalArticleDraft(db, asMcpActor(admin), {
      siteId,
      keyword: keyword.term,
      title: 'Sinking funds, explained simply',
      slug: 'sinking-funds',
      metaDescription: 'What a sinking fund is and how to start one this month.',
      contentMarkdown: `Intro.\n\n${'Useful guidance. '.repeat(80)}`,
      imagePrompt: 'Calm planning scene.',
      overrideReason: 'A short body is enough for this test.',
    });
    const row = await db.article.findUniqueOrThrow({ where: { id: article.id } });
    expect(row.campaignId).toBe(campaign.id);
  });
});
