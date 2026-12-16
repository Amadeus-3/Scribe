import { describe, expect, it } from 'vitest';
import { parseInline, parseMarkdownBlocks, type Inline } from './markdown-blocks';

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
        items: [[text('c')], [text('d wrapped')]],
      },
      { type: 'paragraph', children: [text('After')] },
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
