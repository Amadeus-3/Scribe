import { describe, expect, it } from 'vitest';
import { parseInline, parseMarkdownBlocks, type Inline } from './markdown';

const text = (value: string): Inline => ({ type: 'text', text: value });

describe('parseInline', () => {
  it('reads links, bold, emphasis and code', () => {
    expect(
      parseInline('See the [IRS **page**](https://irs.gov/x), *now* or _later_, with `x`.'),
    ).toEqual([
      text('See the '),
      {
        type: 'link',
        href: 'https://irs.gov/x',
        children: [text('IRS '), { type: 'strong', children: [text('page')] }],
      },
      text(', '),
      { type: 'em', children: [text('now')] },
      text(' or '),
      { type: 'em', children: [text('later')] },
      text(', with '),
      { type: 'code', text: 'x' },
      text('.'),
    ]);
  });

  it('never turns an unsafe address into a link or image', () => {
    for (const source of [
      '[click](javascript:alert%281%29)',
      '![x](data:text/html;base64,AAAA)',
      '[click](//evil.example)',
    ]) {
      expect(parseInline(source)).toEqual([text(source)]);
    }
  });

  it('keeps raw HTML as visible text', () => {
    expect(parseInline('<img src=x onerror=alert(1)>')).toEqual([
      text('<img src=x onerror=alert(1)>'),
    ]);
  });

  it('leaves money, maths and snake_case alone', () => {
    const source = '$2,000 * 0.5 * 3 and field_name_here cost $9,500';
    expect(parseInline(source)).toEqual([text(source)]);
  });

  it('reads __bold__, bold italic, titled, mail and in-page links', () => {
    expect(parseInline('__a__ ***b***')).toEqual([
      { type: 'strong', children: [text('a')] },
      text(' '),
      { type: 'strong', children: [{ type: 'em', children: [text('b')] }] },
    ]);
    for (const [source, href] of [
      ['[x](https://a.test/p "Title")', 'https://a.test/p'],
      ["[x](https://a.test/p 'Title')", 'https://a.test/p'],
      ['[x](mailto:hi@a.test)', 'mailto:hi@a.test'],
      ['[x](#costs)', '#costs'],
      ['[x](https://a.test/Foo_(bar))', 'https://a.test/Foo_(bar)'],
      ['[x](<https://a.test/a b>)', 'https://a.test/a%20b'],
    ]) {
      expect(parseInline(source ?? '')).toEqual([{ type: 'link', href, children: [text('x')] }]);
    }
  });

  it('reads brackets inside image descriptions and link labels', () => {
    expect(parseInline('![Chart \\[2026\\]](https://a.test/c.png)')).toEqual([
      { type: 'image', src: 'https://a.test/c.png', alt: 'Chart [2026]' },
    ]);
    // A link cannot hold another link.
    expect(parseInline('[see [1](https://a.test) now](https://b.test)')).toEqual([
      { type: 'link', href: 'https://b.test', children: [text('see 1 now')] },
    ]);
  });

  it('shows escaped characters literally', () => {
    expect(parseInline('\\$5 and \\*not bold\\*')).toEqual([text('$5 and *not bold*')]);
  });
});

describe('parseMarkdownBlocks', () => {
  const types = (markdown: string) => parseMarkdownBlocks(markdown).map((block) => block.type);

  it('splits headings, paragraphs, rules and quotes', () => {
    expect(types('Intro.\n\n---\n\n## Why\n\nBody.\n\n> Quote')).toEqual([
      'paragraph',
      'rule',
      'heading',
      'paragraph',
      'quote',
    ]);
  });

  it('reads the same with Windows line endings', () => {
    const markdown = '## Why\n\nOne.\n\n- a\n- b\n\nTwo.';
    expect(parseMarkdownBlocks(markdown.replace(/\n/g, '\r\n'))).toEqual(
      parseMarkdownBlocks(markdown),
    );
  });

  it('joins wrapped lines into one paragraph', () => {
    expect(parseMarkdownBlocks('One\ntwo')).toEqual([
      { type: 'paragraph', children: [text('One two')] },
    ]);
  });

  it('keeps a numbered list together across blank lines, with its numbering', () => {
    expect(parseMarkdownBlocks('3. c\n\n4. d\nwrapped\n\nAfter')).toEqual([
      {
        type: 'list',
        ordered: true,
        start: 3,
        items: [
          { children: [text('c')], lists: [] },
          { children: [text('d wrapped')], lists: [] },
        ],
      },
      { type: 'paragraph', children: [text('After')] },
    ]);
  });

  it('keeps nested bullets inside the numbered item they belong to', () => {
    const bullets = (...items: string[]) => ({
      type: 'list',
      ordered: false,
      start: 1,
      items: items.map((item) => ({ children: [text(item)], lists: [] })),
    });
    const expected = [
      {
        type: 'list',
        ordered: true,
        start: 1,
        items: [
          { children: [text('a')], lists: [bullets('x', 'y')] },
          { children: [text('b')], lists: [] },
        ],
      },
    ];
    expect(parseMarkdownBlocks('1. a\n   - x\n   - y\n2. b')).toEqual(expected);
    expect(parseMarkdownBlocks('1. a\n\n   - x\n   - y\n\n2. b')).toEqual(expected);
  });

  it('keeps code fences verbatim, closed or not', () => {
    expect(parseMarkdownBlocks('```sh\n# not a heading\n\n  - *x*\n```\nAfter')).toEqual([
      { type: 'code', text: '# not a heading\n\n  - *x*' },
      { type: 'paragraph', children: [text('After')] },
    ]);
    expect(parseMarkdownBlocks('~~~\nopen')).toEqual([{ type: 'code', text: 'open' }]);
  });

  it('keeps an escaped pipe inside its table cell', () => {
    expect(parseMarkdownBlocks('| A | B |\n|---|---|\n| x \\| y | `p \\| q` |')).toEqual([
      {
        type: 'table',
        header: [[text('A')], [text('B')]],
        rows: [[[text('x | y')], [{ type: 'code', text: 'p | q' }]]],
      },
    ]);
  });

  it('does not merge a bullet list into a numbered one', () => {
    expect(types('1. a\n- b')).toEqual(['list', 'list']);
  });

  it('reads tables, and treats a lone pipe line as text', () => {
    expect(parseMarkdownBlocks('| A | B |\n|---|:-:|\n| 1 | **2** |\nAfter')).toEqual([
      {
        type: 'table',
        header: [[text('A')], [text('B')]],
        rows: [[[text('1')], [{ type: 'strong', children: [text('2')] }]]],
      },
      { type: 'paragraph', children: [text('After')] },
    ]);
    expect(types('| not a table')).toEqual(['paragraph']);
  });

  it('handles empty and unfinished input', () => {
    expect(parseMarkdownBlocks('')).toEqual([]);
    expect(types('**open\n\n[link](')).toEqual(['paragraph', 'paragraph']);
  });
});
