import { describe, expect, it } from 'vitest';
import { defaultBrandKitSnapshot } from '../brand/schemas';
import { evaluateAssetQa, findStatisticLikeNumbers } from './asset-qa';
import type { PostSpec } from './specs';

describe('assets/asset-qa', () => {
  it('passes clean carousel matching profile rules and facts traceability', () => {
    const kit = defaultBrandKitSnapshot();
    const report = evaluateAssetQa({
      kind: 'CAROUSEL',
      formatProfiles: ['instagram_carousel'],
      brandKit: kit,
      briefFacts: [{ id: 'f1', claim: '42% faster onboarding' }],
      spec: {
        colorScheme: 'light',
        slides: [
          { layout: 'hook', headline: 'How to price SaaS cleanly', kicker: 'Guide', factIds: [] },
          { layout: 'stat', value: '42%', label: 'Faster onboarding', factId: 'f1' },
          { layout: 'cta', headline: 'Try the calculator', action: 'Download template' },
        ],
        altTexts: ['Hook cover', '42% onboarding improvement stat', 'CTA slide'],
      },
      copy: {
        instagram_carousel: {
          caption: 'A concise SaaS pricing breakdown.',
          hashtags: ['#saas', '#pricing'],
        },
      },
      renderedFiles: [
        { role: 'slide', width: 1080, height: 1350, bytes: 120_000, logoRendered: true },
      ],
    });
    expect(report.overall).toBe('pass');
    expect(report.issues).toHaveLength(0);
  });

  it('flags restricted claims, misspellings, unreferenced numbers, safe zone, and flashing fixtures', () => {
    const kit = defaultBrandKitSnapshot();
    kit.context.restrictedClaims = ['guaranteed cure'];
    kit.voice.requiredDisclaimer = 'Results vary';

    const report = evaluateAssetQa({
      kind: 'REEL',
      formatProfiles: ['instagram_reel', 'tiktok'],
      brandKit: kit,
      briefFacts: [{ id: 'f1', claim: '10 customers surveyed' }],
      spec: {
        targetSeconds: 30,
        voice: { provider: 'mock', voiceId: 'default', speed: 1 },
        music: { trackId: null, volume: 0.2 },
        captionsStyle: 'word_highlight',
        colorScheme: 'dark',
        scenes: [
          { kind: 'headline', onScreenText: 'Our guaranteed cure grew 99%', voiceover: 'Recieve 99% faster growth.', factIds: [], transition: 'cut' },
          { kind: 'list', onScreenText: 'Two steps', voiceover: 'Step one.', factIds: [], transition: 'cut' },
          { kind: 'end_card', onScreenText: 'Done', voiceover: 'Follow.', factIds: [], transition: 'cut' },
        ],
      },
      copy: {
        instagram_reel: { caption: 'Hello', hashtags: [] },
        tiktok: { caption: 'Hello', hashtags: [] },
      },
      renderedFiles: [
        {
          role: 'final_video',
          width: 1080,
          height: 1920,
          bytes: 1_000_000,
          durationSeconds: 30,
          flashEventsPerSecond: 5,
          loudnessLufs: -9,
          maxCaptionOffsetMs: 250,
          placementBoxes: [{ top: 20, left: 10, width: 400, height: 100 }],
        },
      ],
    });

    expect(report.overall).toBe('fail');
    const codes = new Set(report.issues.map((i) => i.code));
    expect(codes).toEqual(
      expect.objectContaining(new Set([
        'restricted_claim',
        'spelling',
        'missing_disclaimer',
        'unreferenced_fact',
        'flashing_wcag',
        'loudness',
        'caption_sync',
        'safe_zone_violation',
      ])),
    );
  });

  describe('unsourced numbers when the brand has no approved facts', () => {
    function postQa(
      spec: Partial<PostSpec>,
      options: {
        caption?: string;
        hashtags?: string[];
        briefFacts?: Array<{ id: string; claim: string }>;
      } = {},
    ) {
      return evaluateAssetQa({
        kind: 'POST',
        formatProfiles: ['instagram_feed'],
        brandKit: defaultBrandKitSnapshot(),
        briefFacts: options.briefFacts,
        spec: {
          layout: 'tip',
          factIds: [],
          colorScheme: 'light',
          altText: 'Post image',
          ...spec,
        },
        copy: {
          instagram_feed: {
            caption: options.caption ?? 'Plan your holidays with us.',
            hashtags: options.hashtags ?? [],
          },
        },
      });
    }

    const unsourced = (report: ReturnType<typeof evaluateAssetQa>) =>
      report.issues.filter((i) => i.code === 'unsourced_number');

    it('warns on the money arithmetic that passed QA in real output', () => {
      const report = postQa({
        headline: 'Holiday budget made simple',
        body: 'A $150 holiday budget is $15 a week for 10 weeks.',
      });
      const issues = unsourced(report);
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatchObject({ severity: 'warn', field: 'post' });
      expect(issues[0]?.message).toContain('"$150", "$15"');
      expect(issues[0]?.message).not.toContain('10 weeks');
      expect(report.overall).toBe('warn');
    });

    it.each([
      ['a percentage', '94% of people never check their credit report.', '94%'],
      ['a spelled-out percentage', 'Rates rose 12.5 percent this year.', '12.5 percent'],
      ['an "x out of y" ratio', '3 out of 5 savers skip an emergency fund.', '3 out of 5'],
      ['an "x in y" ratio', '1 in 4 adults has no savings at all.', '1 in 4'],
      ['a ratio in words', 'Nine in ten households overspend in December.', 'Nine in ten'],
      ['a multiplier', 'Budgeters are 10x more likely to retire early.', '10x'],
      ['a scaled figure', '2.5 million families rent their homes.', '2.5 million'],
      ['grouped thousands', 'Over 10,000 readers already use this plan.', '10,000'],
      ['a currency word', 'Most people waste 500 dollars on fees.', '500 dollars'],
      ['a euro amount', 'That is €1,200 a year.', '€1,200'],
      ['a bare large number', 'We surveyed 1500 freelancers.', '1500'],
    ])('warns on %s', (_label, body, expected) => {
      const issues = unsourced(postQa({ body }));
      expect(issues).toHaveLength(1);
      expect(issues[0]?.message).toContain(`"${expected}"`);
    });

    it('warns on a statistic that appears only in the platform caption', () => {
      const issues = unsourced(
        postQa(
          { body: 'Small habits add up.' },
          { caption: 'Did you know 68% of us skip budgeting?' },
        ),
      );
      expect(issues).toHaveLength(1);
      expect(issues[0]?.field).toBe('copy.instagram_feed');
    });

    it('checks each carousel slide and reel scene on its own', () => {
      const report = evaluateAssetQa({
        kind: 'CAROUSEL',
        formatProfiles: ['instagram_carousel'],
        brandKit: defaultBrandKitSnapshot(),
        spec: {
          colorScheme: 'light',
          slides: [
            { layout: 'hook', headline: '5 money myths', factIds: [] },
            { layout: 'stat', value: '73%', label: 'live paycheck to paycheck', factId: 'f1' },
            { layout: 'cta', headline: 'Save this post', action: 'Follow for more' },
          ],
          altTexts: ['Hook', 'Stat', 'CTA'],
        },
        copy: { instagram_carousel: { caption: 'Swipe through.', hashtags: [] } },
      });
      expect(unsourced(report).map((i) => i.field)).toEqual(['slides[1]']);
    });

    it.each([
      ['list counts', '3 tips to save more this month.'],
      ['step counters', 'Step 1 of 5: open a savings account.'],
      ['numbered lines', '1. Track spending\n2. Cut one subscription\n3. Automate savings'],
      ['years', 'In 2026, plan your budget before December.'],
      ['slide counters', 'Slide 2/7: build the habit.'],
      ['top lists', 'Top 10 mistakes new savers make.'],
      ['durations', 'Set it up in 5 minutes, review it every 30 days.'],
      ['retirement account names', 'Max out your 401k before you invest elsewhere.'],
      ['dimensions', 'Use a 3x3 grid to plan the week.'],
      ['times of day', 'Check your balance at 9:30 every Monday.'],
    ])('does not warn on %s', (_label, body) => {
      const report = postQa({ headline: 'Money basics', body });
      expect(unsourced(report)).toEqual([]);
      expect(report.overall).toBe('pass');
    });

    it('ignores hashtags', () => {
      const report = postQa(
        { body: 'Start small.' },
        { hashtags: ['#2026goals', '#401k', '#100days'] },
      );
      expect(unsourced(report)).toEqual([]);
    });

    it('shortens the message when a piece has many numbers', () => {
      const issues = unsourced(postQa({ body: '10% of $500 is $50, and 20% is $100.' }));
      expect(issues[0]?.message).toContain('"10%", "$500", "$50" and 2 more');
    });

    it('treats an empty facts list the same as no facts', () => {
      expect(unsourced(postQa({ body: '94% of people agree.' }, { briefFacts: [] }))).toHaveLength(
        1,
      );
    });

    it('keeps the fact-traceability check unchanged when facts exist', () => {
      const facts = [{ id: 'f1', claim: '94% of members met their goal' }];
      const sourced = postQa(
        { body: '94% of members met their goal.', factIds: ['f1'] },
        { briefFacts: facts },
      );
      expect(sourced.issues).toEqual([]);

      const unsourcedWithFacts = postQa(
        { body: '94% of members met their goal.' },
        { briefFacts: facts },
      );
      expect(unsourcedWithFacts.issues.map((i) => i.code)).toEqual(['unreferenced_fact']);
    });
  });

  describe('findStatisticLikeNumbers', () => {
    it('reports one figure once even when several rules match it', () => {
      expect(findStatisticLikeNumbers('$10,000 saved, then another $10,000.')).toEqual(['$10,000']);
    });

    it('does not read a year as the denominator of a ratio', () => {
      expect(findStatisticLikeNumbers('We launched 1 in 2026.')).toEqual([]);
    });
  });
});
