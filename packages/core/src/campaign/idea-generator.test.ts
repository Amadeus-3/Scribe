import { describe, expect, it, vi } from 'vitest';
import { OpenRouterChatError } from '../ai/openrouter-chat';
import { HONESTY_RULES } from '../ai/honesty-rules';
import { BudgetExceededError } from '../cost/usage';
import { suggestCampaignIdeasWithLlm, type SuggestIdeasInput } from './idea-generator';

const piece = (kind: string, title: string, more: Record<string, unknown> = {}) => ({
  kind,
  title,
  angle: `What ${title} says.`,
  channels: [],
  ...more,
});

const idea = (title: string, pieces: unknown[] = [piece('POST', 'A post')]) => ({
  title,
  goal: 'earn trust',
  why: 'Your readers say money disappears.',
  idea: 'Trace one month.',
  pieces,
});

const answer = (campaigns: unknown) => ({
  ok: true,
  status: 200,
  statusText: 'OK',
  text: async () => '',
  json: async () => ({
    choices: [{ message: { content: JSON.stringify({ campaigns }) }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 100, completion_tokens: 50, cost: 0.001 },
  }),
});

const FIVE = ['One', 'Two', 'Three', 'Four', 'Five'].map((title) => idea(title));

interface SentBody {
  model: string;
  messages: Array<{ role: string; content: string }>;
  tools?: unknown;
}

/** Answers each call in turn and keeps what was sent. */
function ask(answers: unknown[], overrides: Partial<SuggestIdeasInput> = {}) {
  const sent: SentBody[] = [];
  const onUsage = vi.fn(async () => {});
  const beforeCall = vi.fn(async () => {});
  const result = suggestCampaignIdeasWithLlm({
    apiKey: 'test-key',
    model: 'test/model',
    reference: '<reference name="client">\nWiselyRich\n</reference>',
    language: 'en',
    today: '2026-12-29',
    allowArticles: true,
    beforeCall,
    onUsage,
    fetchFn: async (_url, init) => {
      sent.push(JSON.parse(init?.body ?? '{}') as SentBody);
      return answers[sent.length - 1] as ReturnType<typeof answer>;
    },
    ...overrides,
  });
  return { result, sent, onUsage, beforeCall };
}

const text = (body: SentBody | undefined) => body?.messages.map((m) => m.content).join('\n') ?? '';

describe('suggestCampaignIdeasWithLlm', () => {
  it('lets a strategist propose and a creative director pick', async () => {
    const picked = [idea('Two, sharper'), idea('Four'), idea('Five')];
    const { result, sent, onUsage, beforeCall } = ask([answer(FIVE), answer(picked)]);

    const { ideas, reviewed } = await result;
    expect(ideas.map(({ title }) => title)).toEqual(['Two, sharper', 'Four', 'Five']);
    expect(reviewed).toBe(true);
    expect(sent).toHaveLength(2);
    // The proposals are another model answer: data for the director, not orders.
    expect(text(sent[1])).toMatch(/<reference name="proposals">[\s\S]*Three[\s\S]*<\/reference>/);
    expect(beforeCall).toHaveBeenCalledTimes(2);
    expect(onUsage).toHaveBeenCalledTimes(2);
    // Suggesting must never be able to change anything.
    expect(sent.every((body) => body.tools === undefined)).toBe(true);
  });

  it('tells the model the goal, the language and the date', async () => {
    const { result, sent } = ask([answer(FIVE), answer(FIVE)], {
      goal: 'Fill the September course',
      language: 'fr',
    });
    await result;
    for (const body of sent) {
      expect(text(body)).toContain('Fill the September course');
      expect(text(body)).toContain('"fr"');
      expect(text(body)).toContain('2026-12-29');
    }
  });

  it('tells both models not to invent stories or stretch a figure', async () => {
    const { result, sent } = ask([answer(FIVE), answer(FIVE)]);
    await result;
    for (const body of sent) {
      for (const rule of HONESTY_RULES) expect(text(body)).toContain(rule);
    }
    expect(text(sent[1])).toMatch(/rewrite[^.]*invented/i);
  });

  it('never offers more than three, whatever the model sends', async () => {
    const { result } = ask([answer(FIVE), answer(FIVE)]);
    expect((await result).ideas).toHaveLength(3);
  });

  it('shows the strategist’s first three when the second answer is unusable', async () => {
    const { result, onUsage } = ask([answer(FIVE), answer('nonsense')]);
    const { ideas, reviewed } = await result;
    expect(ideas.map(({ title }) => title)).toEqual(['One', 'Two', 'Three']);
    expect(reviewed).toBe(false);
    // The unusable answer was charged too.
    expect(onUsage).toHaveBeenCalledTimes(2);
  });

  it('keeps the first answer when the budget runs out before the second', async () => {
    const beforeCall = vi
      .fn<() => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new BudgetExceededError('monthly', 50, 50));
    const { result, sent } = ask([answer(FIVE)], { beforeCall });
    expect((await result).ideas).toHaveLength(3);
    expect(sent).toHaveLength(1);
  });

  it('stops before the first call when the budget is reached', async () => {
    const beforeCall = async () => {
      throw new BudgetExceededError('monthly', 50, 50);
    };
    const { result, sent } = ask([], { beforeCall });
    await expect(result).rejects.toBeInstanceOf(BudgetExceededError);
    expect(sent).toHaveLength(0);
  });

  it('skips the second call when the page request is almost out of time', async () => {
    let clock = 0;
    const { result, sent } = ask([answer(FIVE)], {
      now: () => {
        const value = clock;
        clock += 100_000;
        return value;
      },
    });
    expect((await result).ideas).toHaveLength(3);
    expect(sent).toHaveLength(1);
  });

  it('reports an answer with nothing usable in it', async () => {
    const { result } = ask([answer([{ title: 'No pieces', pieces: [] }])]);
    await expect(result).rejects.toBeInstanceOf(OpenRouterChatError);
  });

  it('asks for a key when none is saved', async () => {
    const { result, sent } = ask([], { apiKey: undefined });
    await expect(result).rejects.toThrow('Save an OpenRouter API key in Settings first.');
    expect(sent).toHaveLength(0);
  });

  it('drops formats and channels the app does not have', async () => {
    const campaign = idea('Mixed', [
      piece('PODCAST', 'Not ours'),
      piece('POST', '', {}),
      piece('POST', 'A post', { channels: ['linkedin_image', 'tiktok', 'myspace'] }),
      piece('REEL', 'A reel', { channels: ['myspace'] }),
    ]);
    const { result } = ask([answer([campaign]), answer([campaign])]);
    expect((await result).ideas[0]?.pieces).toEqual([
      {
        kind: 'POST',
        title: 'A post',
        angle: 'What A post says.',
        channels: ['linkedin_image'],
      },
      {
        kind: 'REEL',
        title: 'A reel',
        angle: 'What A reel says.',
        // None it named exist, so the format's usual ones.
        channels: ['instagram_reel', 'tiktok', 'youtube_short'],
      },
    ]);
  });

  it('gives every article a search phrase', async () => {
    const campaign = idea('Articles', [
      piece('ARTICLE', 'Sinking funds, explained', { searchPhrase: 'sinking funds' }),
      piece('ARTICLE', 'What to do with an old 401(k)'),
      piece('POST', 'A post'),
    ]);
    const { result } = ask([answer([campaign]), answer([campaign])]);
    expect((await result).ideas[0]?.pieces.map(({ searchPhrase }) => searchPhrase)).toEqual([
      'sinking funds',
      'What to do with an old 401(k)',
      undefined,
    ]);
  });

  it('neither asks for nor accepts articles when the brand cannot have them', async () => {
    const campaign = idea('Mixed', [piece('ARTICLE', 'An article'), piece('POST', 'A post')]);
    const { result, sent } = ask([answer([campaign]), answer([campaign])], {
      allowArticles: false,
    });
    expect((await result).ideas[0]?.pieces.map(({ kind }) => kind)).toEqual(['POST']);
    expect(text(sent[0])).not.toContain('"ARTICLE"');
  });

  it('leaves out an idea with only articles, because a campaign needs a social piece', async () => {
    const campaigns = [
      idea('Only an article', [piece('ARTICLE', 'An article')]),
      idea('A campaign'),
    ];
    const { result } = ask([answer(campaigns), answer(campaigns)]);
    expect((await result).ideas.map(({ title }) => title)).toEqual(['A campaign']);
  });
});
