import { describe, expect, it } from 'vitest';
import { ArticleLintGateError, checkInlineImagePlacements, lintArticle } from './article-lint';

const DISCLAIMER =
  '**Disclaimer:** Example Site publishes educational content only. Consult a licensed professional.';

function article(body: string): string {
  return [
    'Index funds hold every stock in a list, so you never have to pick winners.',
    '',
    '## How index funds work',
    '',
    body,
    '',
    '## Your next step',
    '',
    'Check the expense ratio on every fund you own.',
    '',
    DISCLAIMER,
  ].join('\n');
}

function ids(markdown: string, extra: Parameters<typeof lintArticle>[0] = { contentMarkdown: '' }) {
  return lintArticle({
    ...extra,
    contentMarkdown: markdown,
    requiredDisclaimer: DISCLAIMER,
  }).issues.map((issue) => `${issue.severity}:${issue.id}`);
}

describe('lintArticle', () => {
  it('passes a clean article with a table, list, links and bold text', () => {
    const report = lintArticle({
      title: 'Index Funds Explained With Real Numbers',
      metaDescription: 'How index funds work, what they cost, and how to pick one.',
      requiredDisclaimer: DISCLAIMER,
      contentMarkdown: article(
        [
          'A **fund** pools money from many people. Read the [SEC guide to fees](https://www.investor.gov/fees).',
          '',
          '| Fee | Cost on $10,000 |',
          '|---|---|',
          '| 0.05 percent | $5 |',
          '',
          '- **Low cost.** Fees stay small.',
          '- **Broad.** You own hundreds of companies.',
        ].join('\n'),
      ),
    });
    expect(report.issues).toEqual([]);
    expect(report.errorCount).toBe(0);
  });

  it('flags high-confidence misspellings in the body, title and meta description', () => {
    const report = lintArticle({
      title: 'How to Pay Off a Morgage',
      metaDescription: 'You will recieve a clear plan.',
      contentMarkdown: article('Your retirment account is seperate from your checking account.'),
    });
    const messages = report.issues.filter((i) => i.id === 'misspelling');
    expect(messages.map((m) => [m.field, m.message])).toEqual([
      ['title', '"Morgage" is a misspelling of "mortgage".'],
      ['metaDescription', '"recieve" is a misspelling of "receive".'],
      ['content', '"retirment" is a misspelling of "retirement".'],
      ['content', '"seperate" is a misspelling of "separate".'],
    ]);
    expect(report.errorCount).toBe(4);
  });

  it('does not flag words inside URLs or inline code', () => {
    expect(
      ids(article('See [the guide](https://example.com/teh-recieve) or run `dont --alot`.')),
    ).toEqual([]);
  });

  it('treats "the the" as an error but "had had" only as a warning', () => {
    expect(ids(article('Pick the the cheapest fund. The plan had had a fee.'))).toEqual([
      'error:repeated-word',
      'warning:repeated-word',
    ]);
  });

  it('catches unclosed bold even when a paragraph wraps across lines', () => {
    expect(ids(article('This is **important and\nstill bold** across lines.'))).toEqual([]);
    expect(ids(article('This is **important and never closed.'))).toEqual([
      'error:unbalanced-bold',
    ]);
  });

  it('catches table rows and delimiter rows that do not match the header', () => {
    const table = ['| A | B | C |', '|---|---|', '| 1 | 2 | 3 |', '| 4 | 5 |'].join('\n');
    expect(ids(article(table))).toEqual([
      'error:table-column-mismatch',
      'error:table-row-mismatch',
    ]);
  });

  it('catches a table with no delimiter row', () => {
    expect(ids(article('| A | B |\n| 1 | 2 |'))).toEqual(['error:table-missing-delimiter']);
  });

  it('warns on tables wider than 4 columns', () => {
    const table = ['| A | B | C | D | E |', '|---|---|---|---|---|', '| 1 | 2 | 3 | 4 | 5 |'].join(
      '\n',
    );
    expect(ids(article(table))).toEqual(['warning:table-too-wide']);
  });

  it('catches "---" directly under text, which silently turns the text into a heading', () => {
    expect(ids(article('A normal paragraph.\n---'))).toEqual(['error:accidental-heading']);
    expect(ids(article('A normal paragraph.\n\n---'))).toEqual([]);
  });

  it('catches an H1 in the body and skipped heading levels', () => {
    expect(ids(article('# Another title\n\n#### Too deep'))).toEqual([
      'error:h1-in-content',
      'warning:heading-level-skip',
    ]);
  });

  it('catches broken link syntax', () => {
    expect(ids(article('Read [the guide] (https://example.com).'))).toEqual([
      'error:broken-link-space',
    ]);
    expect(ids(article('Read [the guide](https://example.com and more.'))).toEqual([
      'error:unclosed-link',
      'warning:unbalanced-parentheses',
    ]);
    expect(ids(article('Read [](https://example.com).'))).toEqual(['error:empty-link-text']);
  });

  it('warns on vague anchors, bare URLs, http links and raw HTML', () => {
    expect(ids(article('Go [here](https://example.com).'))).toEqual(['warning:vague-anchor-text']);
    expect(ids(article('Visit https://example.com today.'))).toEqual(['warning:bare-url']);
    expect(ids(article('An [old page](http://example.com).'))).toEqual(['warning:insecure-link']);
    expect(ids(article('<p>Some text</p>'))).toEqual(['warning:raw-html']);
  });

  it('flags leftover placeholder text as an error', () => {
    expect(ids(article('TODO: add the 2027 limit here.'))).toEqual(['error:placeholder-text']);
  });

  it('warns on long paragraphs and long or deeply nested lists', () => {
    expect(ids(article('One. Two. Three. Four. Five. Six.'))).toEqual(['warning:long-paragraph']);
    const longList = Array.from({ length: 7 }, (_, i) => `- Item ${i + 1}`).join('\n');
    expect(ids(article(longList))).toEqual(['warning:long-list']);
    expect(ids(article('- Top\n  - Nested\n    - Too deep'))).toEqual([
      'warning:deep-list-nesting',
    ]);
  });

  it('does not count decimals as sentence ends', () => {
    expect(ids(article('Rates were 22.36 percent. Fees were 0.05 percent. That is it.'))).toEqual(
      [],
    );
  });

  it('warns when text follows the disclaimer or it appears twice', () => {
    expect(ids(`${article('Body.')}\n\nOne more line.`)).toEqual([
      'warning:content-after-disclaimer',
    ]);
    expect(ids(`${article('Body.')}\n\n${DISCLAIMER}`)).toEqual(['warning:duplicate-disclaimer']);
  });

  it('ignores fenced code blocks', () => {
    expect(ids(article('```\n| broken | table\nteh **bold\n```'))).toEqual([]);
  });

  it('handles Windows line endings', () => {
    expect(ids(article('A **bold** word.').replace(/\n/g, '\r\n'))).toEqual([]);
  });
});

describe('checkInlineImagePlacements', () => {
  const body = [
    'Intro paragraph about fees.',
    '',
    '## Worked Example: 3 Percent vs 6 Percent',
    '',
    '| You | Match |',
    '|---|---|',
    '| 3 percent | $825 |',
    '',
    'At 3 percent, you leave $825 a year on the table.',
    '',
    DISCLAIMER,
  ].join('\n');

  it('reports a quoted paragraph match and where the image lands', () => {
    const [check] = checkInlineImagePlacements(body, [
      {
        placement:
          "Immediately before the paragraph starting 'At 3 percent, you leave' in Worked Example",
      },
    ]);
    expect(check?.matchedBy).toBe('paragraph');
    expect(check?.landsBefore).toBe('At 3 percent, you leave $825 a year on the table.');
  });

  it('reports a heading match', () => {
    const [check] = checkInlineImagePlacements(body, [{ placement: 'Worked Example' }]);
    expect(check?.matchedBy).toBe('heading');
    expect(check?.landsAfter).toBe('## Worked Example: 3 Percent vs 6 Percent');
  });

  it('reports placements that match nothing, and warns about them in the lint report', () => {
    const placement = "Before the paragraph starting 'Don't copy his picks'";
    const [check] = checkInlineImagePlacements(body, [{ placement }]);
    expect(check?.matchedBy).toBe('fallback');
    expect(check?.landsBefore).toMatch(/^\*\*Disclaimer:\*\* Example Site/);

    const report = lintArticle({
      contentMarkdown: body,
      inlineImages: [{ placement, alt: 'Chart' }],
    });
    expect(report.issues.map((i) => i.id)).toEqual(['inline-image-unmatched']);
  });
});

describe('ArticleLintGateError', () => {
  it('summarizes errors with line numbers', () => {
    const report = lintArticle({ contentMarkdown: article('This is **never closed.') });
    const err = new ArticleLintGateError(report);
    expect(err.message).toMatch(/1 typo\/format error\(s\): line 5: Unclosed \*\* bold marker/);
    expect(err.lintReport).toBe(report);
  });
});
