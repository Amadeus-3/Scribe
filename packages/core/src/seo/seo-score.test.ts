import { describe, it, expect } from 'vitest';
import { scoreArticleSeo, type ScoreArticleSeoInput } from './seo-score';
import { openReviewFlags, parseSeoReport, SeoReportSchema, type SeoReport } from './seo-report';

const KEYWORD = 'best coffee grinder';

function find(report: SeoReport, id: string) {
  const check = report.checks.find((c) => c.id === id);
  if (!check) throw new Error(`check ${id} not found`);
  return check;
}

/** A well-optimized article that should satisfy the deterministic rules. */
function goodArticle(): ScoreArticleSeoInput {
  const para =
    'A quality grinder changes how your morning cup tastes because consistent ' +
    'particle size controls extraction across brew methods. The right model ' +
    'depends on your brew style, your budget, and the counter space you have at home.';
  const block = Array(7).fill(para).join('\n\n');
  const contentMarkdown = [
    'The best coffee grinder gives you a consistent grind so your pour-over and ' +
      'espresso taste the way they should. Here is how to choose one for your home setup.',
    '## Why a good grinder matters',
    block,
    '## What to look for in the best coffee grinder',
    '- Burr type: conical or flat',
    '- Grind range from espresso to French press',
    '- Solid build quality and a real warranty',
    block,
    '## Burr vs blade grinders',
    block,
    'See our [pour-over brewing guide](/guides/pour-over) and the standards from [the SCA](https://example.com).',
    '## Conclusion',
    'A solid grinder is the upgrade that improves every cup. Pick the model that ' +
      'fits your brew method and budget, then dial in your grind.',
  ].join('\n\n');

  return {
    title: 'The Best Coffee Grinder for Pour-Over and Espresso at Home',
    slug: 'best-coffee-grinder',
    metaDescription:
      'Find the best coffee grinder for home brewing, with clear picks for ' +
      'pour-over and espresso and the key things to check before you buy a model.',
    contentMarkdown,
    imagePrompt:
      'Hero image of a modern conical burr coffee grinder on a wooden kitchen ' +
      'counter, warm morning light, shallow depth of field, photorealistic, ' +
      '16:9 aspect ratio. Avoid visible brand logos and any text.',
    primaryKeyword: KEYWORD,
  };
}

describe('scoreArticleSeo — well-optimized article', () => {
  const report = scoreArticleSeo(goodArticle());

  it('returns a schema-valid report', () => {
    expect(() => SeoReportSchema.parse(report)).not.toThrow();
  });

  it('passes with a high score and no flags', () => {
    expect(report.verdict).toBe('pass');
    expect(report.score).toBeGreaterThanOrEqual(80);
    expect(report.flags).toHaveLength(0);
  });

  it('passes every critical check', () => {
    const failedCritical = report.checks.filter((c) => c.critical && c.status === 'fail');
    expect(failedCritical).toHaveLength(0);
  });

  it('detects keyword placement in title, intro, and a heading', () => {
    expect(find(report, 'title-keyword').status).toBe('pass');
    expect(find(report, 'keyword-intro').status).toBe('pass');
    expect(find(report, 'keyword-heading').status).toBe('pass');
  });

  it('counts words from stripped markdown', () => {
    expect(report.wordCount).toBeGreaterThan(800);
  });
});

describe('scoreArticleSeo — weak article', () => {
  const report = scoreArticleSeo({
    title: 'Coffee',
    slug: 'Best_Coffee_Grinder!!',
    metaDescription: '',
    contentMarkdown: "In today's fast-paced world, coffee is great. Let us delve into coffee.",
    imagePrompt: '',
    primaryKeyword: KEYWORD,
  });

  it('fails overall with a low score and flags', () => {
    expect(report.verdict).toBe('fail');
    expect(report.score).toBeLessThan(60);
    expect(report.flags.length).toBeGreaterThan(0);
  });

  it('flags the expected critical problems', () => {
    expect(find(report, 'title-keyword').status).toBe('fail');
    expect(find(report, 'meta-present').status).toBe('fail');
    expect(find(report, 'headings-present').status).toBe('fail');
    expect(find(report, 'word-count').status).toBe('fail');
    expect(find(report, 'generic-opener').status).toBe('fail');
  });

  it('rejects a non-hyphenated, mixed-case slug', () => {
    expect(find(report, 'slug-format').status).toBe('fail');
  });
});

describe('scoreArticleSeo — keyword density', () => {
  it('flags keyword stuffing as a critical failure', () => {
    const stuffed = `${`${KEYWORD} `.repeat(40)}\n\n## ${KEYWORD}\n\n${`${KEYWORD} `.repeat(40)}`;
    const report = scoreArticleSeo({
      title: `The ${KEYWORD} guide for your home kitchen setup`,
      slug: 'best-coffee-grinder',
      metaDescription: 'x'.repeat(150),
      contentMarkdown: stuffed,
      primaryKeyword: KEYWORD,
    });
    const density = find(report, 'keyword-density');
    expect(density.status).toBe('fail');
    expect(density.critical).toBe(true);
  });

  it('matches punctuation variants like 50/30/20 and 50-30-20 identically', () => {
    const filler =
      'A clear monthly spending plan separates housing, groceries, utilities, savings, ' +
      'and flexible discretionary categories so households avoid paycheck stress. ';
    const body = [
      'The 50/30/20 budget rule gives households a simple starting framework.',
      '## How the 50/30/20 budget rule works',
      filler.repeat(18),
      'Applying the 50-30-20 budget rule consistently keeps fixed bills predictable.',
      filler.repeat(18),
    ].join('\n\n');

    const report = scoreArticleSeo({
      title: 'How the 50/30/20 Budget Rule Works in Real Life',
      slug: '50-30-20-budget-rule',
      metaDescription: 'x'.repeat(150),
      contentMarkdown: body,
      primaryKeyword: '50 30 20 budget rule',
    });

    const density = find(report, 'keyword-density');
    expect(density.status).toBe('pass');
    expect(density.detail).not.toContain('0.0%');
  });

  it('flags keyword stuffing across separator variants', () => {
    const stuffed = `${'50/30/20 budget rule '.repeat(40)}\n\n## 50/30/20 budget rule\n\n${'50-30-20 budget rule '.repeat(40)}`;
    const report = scoreArticleSeo({
      title: 'The 50/30/20 budget rule guide for households',
      slug: '50-30-20-budget-rule',
      metaDescription: 'x'.repeat(150),
      contentMarkdown: stuffed,
      primaryKeyword: '50 30 20 budget rule',
    });
    const density = find(report, 'keyword-density');
    expect(density.status).toBe('fail');
    expect(density.critical).toBe(true);
  });

  it('does not count partial-word substrings toward keyword density', () => {
    const body =
      'Practical budgeting principles and household spending rules help families track expenses. '.repeat(
        20,
      );
    const report = scoreArticleSeo({
      title: 'Budgeting principles and spending rules',
      slug: 'budgeting-rules',
      metaDescription: 'x'.repeat(150),
      contentMarkdown: body,
      primaryKeyword: 'budget rule',
    });
    const density = find(report, 'keyword-density');
    expect(density.status).toBe('warn');
    expect(density.detail).toContain('0.0%');
  });
});

describe('scoreArticleSeo — banned phrases', () => {
  it('only adds the check when phrases are configured', () => {
    const report = scoreArticleSeo({ ...goodArticle(), bannedPhrases: [] });
    expect(report.checks.some((c) => c.id === 'banned-phrases')).toBe(false);
  });

  it('fails when a banned phrase appears in the body', () => {
    const article = goodArticle();
    const report = scoreArticleSeo({
      ...article,
      contentMarkdown: `${article.contentMarkdown}\n\nThis is a game-changer for sure.`,
      bannedPhrases: ['game-changer'],
    });
    const check = find(report, 'banned-phrases');
    expect(check.status).toBe('fail');
    expect(check.critical).toBe(true);
    expect(report.verdict).toBe('fail');
  });
});

describe('scoreArticleSeo — meta description length bands', () => {
  const base = {
    title: 'The Best Coffee Grinder for Home Pour-Over Brewing Today',
    slug: 'best-coffee-grinder',
    contentMarkdown: goodArticle().contentMarkdown,
    primaryKeyword: KEYWORD,
  };
  const metaOf = (len: number) => `${KEYWORD} ${'a'.repeat(Math.max(0, len - KEYWORD.length - 1))}`;

  it('passes at 150 characters', () => {
    expect(
      find(scoreArticleSeo({ ...base, metaDescription: metaOf(150) }), 'meta-length').status,
    ).toBe('pass');
  });
  it('warns at 100 characters', () => {
    expect(
      find(scoreArticleSeo({ ...base, metaDescription: metaOf(100) }), 'meta-length').status,
    ).toBe('warn');
  });
  it('fails at 80 characters', () => {
    expect(
      find(scoreArticleSeo({ ...base, metaDescription: metaOf(80) }), 'meta-length').status,
    ).toBe('fail');
  });
});

describe('scoreArticleSeo — in-body images', () => {
  const longBase = {
    title: 'The Best Coffee Grinder for Pour-Over and Espresso at Home',
    slug: 'best-coffee-grinder',
    metaDescription: 'x'.repeat(150),
    contentMarkdown: `The best coffee grinder intro paragraph.\n\n## Section\n\n${'word '.repeat(1300)}`,
    primaryKeyword: KEYWORD,
  };

  it('warns when a long article has no in-body images', () => {
    expect(
      find(scoreArticleSeo({ ...longBase, inlineImageCount: 0 }), 'inline-images').status,
    ).toBe('warn');
  });

  it('passes when a long article plans in-body images', () => {
    expect(
      find(scoreArticleSeo({ ...longBase, inlineImageCount: 2 }), 'inline-images').status,
    ).toBe('pass');
  });

  it('passes a short article with only a hero image', () => {
    const report = scoreArticleSeo({ ...goodArticle(), inlineImageCount: 0 });
    expect(find(report, 'inline-images').status).toBe('pass');
  });
});

describe('scoreArticleSeo — internal links (context-aware)', () => {
  // goodArticle() links internally; strip that to get a no-internal-links variant.
  function noInternalLinks(): ScoreArticleSeoInput {
    const base = goodArticle();
    return {
      ...base,
      contentMarkdown: base.contentMarkdown.replace(
        'See our [pour-over brewing guide](/guides/pour-over) and the standards from [the SCA](https://example.com).',
        'The standards here are widely documented across the specialty coffee industry.',
      ),
    };
  }

  it('passes (not applicable) when there are no other published posts to link to', () => {
    const report = scoreArticleSeo({ ...noInternalLinks(), internalLinkCandidates: 0 });
    expect(find(report, 'internal-links').status).toBe('pass');
  });

  it('does not pass when posts exist to link to but the article links to none', () => {
    const report = scoreArticleSeo({ ...noInternalLinks(), internalLinkCandidates: 5 });
    expect(find(report, 'internal-links').status).not.toBe('pass');
  });

  it('passes when the article links internally and posts exist', () => {
    const report = scoreArticleSeo({ ...goodArticle(), internalLinkCandidates: 5 });
    expect(find(report, 'internal-links').status).toBe('pass');
  });

  it('counts a same-host ABSOLUTE url as an internal link when siteUrl is given', () => {
    // The drafter writes internal links as full {baseUrl}/{slug} URLs. Without a
    // site host the scorer used to treat any https:// link as external, so a real
    // internal link never counted and the check failed forever (the reported bug).
    const base = goodArticle();
    const md = base.contentMarkdown.replace(
      'See our [pour-over brewing guide](/guides/pour-over) and the standards from [the SCA](https://example.com).',
      'See our [pour-over brewing guide](https://example.com/blog/pour-over) for more.',
    );

    const withoutHost = scoreArticleSeo({
      ...base,
      contentMarkdown: md,
      internalLinkCandidates: 5,
    });
    expect(find(withoutHost, 'internal-links').status).not.toBe('pass'); // mis-counted as external

    const withHost = scoreArticleSeo({
      ...base,
      contentMarkdown: md,
      internalLinkCandidates: 5,
      siteUrl: 'https://example.com',
    });
    expect(find(withHost, 'internal-links').status).toBe('pass'); // now correctly internal
  });
});

describe('scoreArticleSeo — long / headline keyword', () => {
  // Mirrors a real case where the stored "keyword" is actually the headline.
  const para =
    'A starter emergency fund protects your budget when an unexpected bill lands, so you ' +
    'do not reach for a credit card. Building it on a tight paycheck means automating small, ' +
    'consistent transfers you will not miss.';
  const block = Array(9).fill(para).join('\n\n');
  const report = scoreArticleSeo({
    title: 'How to Build a $1,000 Emergency Fund Paycheck to Paycheck',
    slug: 'build-1000-emergency-fund-paycheck-to-paycheck',
    metaDescription:
      'Build a $1,000 emergency fund even on a paycheck-to-paycheck budget with simple ' +
      'automatic transfers and a quick subscription audit you can start today.',
    contentMarkdown: [
      'Building a $1,000 emergency fund on a paycheck-to-paycheck budget is doable when you ' +
        'automate small transfers and trim a few recurring costs. Here is the plan.',
      '## Why $1,000 is the right first goal',
      block,
      '## How to find money in a paycheck-to-paycheck budget',
      '- Audit subscriptions',
      '- Trim one recurring bill',
      '- Automate a small weekly transfer',
      block,
      '## Where to keep your emergency fund',
      block,
      'See our [budgeting guide](/guides/budgeting) for more.',
      '## Conclusion',
      'Start your emergency fund this week with one automatic transfer, then build from there.',
    ].join('\n\n'),
    imagePrompt:
      'Hero image of a calm home desk with a notebook budget and a small savings jar, warm ' +
      'light, photorealistic, 16:9 aspect ratio. Avoid logos and any text.',
    primaryKeyword: 'How to Build a $1,000 Emergency Fund (Even If You Live Paycheck to Paycheck)',
  });

  it('does not demand the whole headline in the title', () => {
    expect(find(report, 'title-keyword').status).toBe('pass');
  });

  it('skips exact density for a long-form keyword', () => {
    const density = find(report, 'keyword-density');
    expect(density.status).toBe('pass');
    expect(density.detail).toMatch(/long-form/i);
  });

  it('matches a heading on topic terms', () => {
    expect(find(report, 'keyword-heading').status).toBe('pass');
  });

  it('is not falsely failed by the keyword checks', () => {
    expect(report.verdict).not.toBe('fail');
    expect(report.flags.some((flag) => /missing from the title/i.test(flag))).toBe(false);
  });
});

describe('parseSeoReport', () => {
  it('returns null for nullish or invalid values', () => {
    expect(parseSeoReport(null)).toBeNull();
    expect(parseSeoReport(undefined)).toBeNull();
    expect(parseSeoReport({})).toBeNull();
    expect(parseSeoReport({ score: 50 })).toBeNull();
  });

  it('round-trips a generated report', () => {
    const report = scoreArticleSeo(goodArticle());
    expect(parseSeoReport(JSON.parse(JSON.stringify(report)))).toEqual(report);
  });
});

describe('scoreArticleSeo — MCP safety and quality checks', () => {
  it('flags invented internal links as a critical failure and excludes them from internal-links credit', () => {
    const base = goodArticle();
    const report = scoreArticleSeo({
      ...base,
      contentMarkdown: base.contentMarkdown.replace(
        '/guides/pour-over',
        'https://coffee.example.com/guides/made-up-post',
      ),
      siteUrl: 'https://coffee.example.com',
      allowedInternalUrls: ['https://coffee.example.com/guides/real-post'],
      internalLinkCandidates: 1,
    });

    const validCheck = find(report, 'valid-internal-links');
    expect(validCheck.status).toBe('fail');
    expect(validCheck.critical).toBe(true);
    expect(validCheck.detail).toContain('made-up-post');
    expect(find(report, 'internal-links').status).toBe('warn');
    expect(report.verdict).toBe('fail');
  });

  it('counts [VERIFY] markers as open flags, because they block approval', () => {
    const base = goodArticle();
    const clean = scoreArticleSeo(base);
    const marked = scoreArticleSeo({
      ...base,
      contentMarkdown: `${base.contentMarkdown}\n\nCheck this [VERIFY: source].`,
    });
    expect(openReviewFlags(marked)).toHaveLength(openReviewFlags(clean).length + 1);
    expect(openReviewFlags(marked).join()).toContain('[VERIFY: source]');
  });

  it('warns on unresolved [VERIFY] markers and undated quantitative figures', () => {
    const base = goodArticle();
    const report = scoreArticleSeo({
      ...base,
      contentMarkdown: `${base.contentMarkdown}\n\nAverage savings rates sit at 4.5% [VERIFY: FDIC current rate].`,
    });

    expect(find(report, 'unresolved-verify-markers').status).toBe('warn');
    expect(find(report, 'dated-figures').status).toBe('warn');

    const datedReport = scoreArticleSeo({
      ...base,
      contentMarkdown: `${base.contentMarkdown}\n\nAverage savings rates sit at 4.5% as of November 2026.`,
    });
    expect(find(datedReport, 'dated-figures').status).toBe('pass');
    expect(find(datedReport, 'unresolved-verify-markers').status).toBe('pass');
  });

  it('requires a disclaimer when requireDisclaimer is enabled', () => {
    const base = goodArticle();
    const missing = scoreArticleSeo({ ...base, requireDisclaimer: true });
    expect(find(missing, 'disclaimer-present').status).toBe('fail');
    expect(find(missing, 'disclaimer-present').critical).toBe(true);
    expect(missing.verdict).toBe('fail');

    const present = scoreArticleSeo({
      ...base,
      requireDisclaimer: true,
      contentMarkdown: `${base.contentMarkdown}\n\n*Disclaimer: This article is for informational purposes only and is not financial advice.*`,
    });
    expect(find(present, 'disclaimer-present').status).toBe('pass');
  });

  it('requires the exact verbatim requiredDisclaimer block when configured', () => {
    const base = goodArticle();
    const required =
      'WiselyRich publishes educational personal-finance content only and does not provide personalized investment, tax, or legal advice.';

    const genericOnly = scoreArticleSeo({
      ...base,
      requiredDisclaimer: required,
      contentMarkdown: `${base.contentMarkdown}\n\n*Disclaimer: Not financial advice.*`,
    });
    expect(find(genericOnly, 'disclaimer-present').status).toBe('fail');
    expect(find(genericOnly, 'disclaimer-present').critical).toBe(true);
    expect(genericOnly.verdict).toBe('fail');

    const exact = scoreArticleSeo({
      ...base,
      requiredDisclaimer: required,
      contentMarkdown: `${base.contentMarkdown}\n\n> *WiselyRich publishes educational personal-finance content only\n> and does not provide personalized investment, tax, or legal advice.*`,
    });
    expect(find(exact, 'disclaimer-present').status).toBe('pass');
  });
});
