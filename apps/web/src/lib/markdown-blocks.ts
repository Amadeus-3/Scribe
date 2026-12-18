/**
 * Parses article Markdown into plain data for the review screen's Read view.
 *
 * The output is rendered as React elements, never as an HTML string, so text a
 * model or a website wrote cannot inject markup. It covers what articles use:
 * headings, paragraphs, lists, tables, quotes, rules, links and emphasis.
 */

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong' | 'em'; children: Inline[] }
  | { type: 'link'; href: string; children: Inline[] }
  | { type: 'image'; src: string; alt: string };

export type Block =
  | { type: 'heading'; level: number; children: Inline[] }
  | { type: 'paragraph' | 'quote'; children: Inline[] }
  | { type: 'list'; ordered: boolean; start: number; items: Inline[][] }
  | { type: 'table'; header: Inline[][]; rows: Inline[][][] }
  | { type: 'rule' };

const INLINE_RE = new RegExp(
  [
    String.raw`\\([\\\`*_{}\[\]()#+\-.!$|>~])`, // 1: escaped character
    '`([^`]+)`', // 2: code
    String.raw`!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)`, // 3, 4: image
    String.raw`\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)`, // 5, 6: link
    String.raw`\*\*(.+?)\*\*`, // 7: strong
    String.raw`\*(?![\s*])([^*\n]*[^*\s])\*(?!\*)`, // 8: emphasis
    String.raw`(?<!\w)_(?!\s)([^_\n]*[^_\s])_(?!\w)`, // 9: emphasis
  ].join('|'),
  'g',
);

/** Only web and in-site addresses; anything else (javascript:, data:) stays text. */
function isSafeUrl(url: string): boolean {
  return /^(?:https?:\/\/|mailto:|\/(?!\/)|#)/i.test(url);
}

export function parseInline(source: string): Inline[] {
  const out: Inline[] = [];
  const pushText = (text: string) => {
    if (!text) return;
    const last = out.at(-1);
    if (last?.type === 'text') last.text += text;
    else out.push({ type: 'text', text });
  };

  let cursor = 0;
  for (const match of source.matchAll(INLINE_RE)) {
    const [full, escaped, code, alt, src, label, href, strong, em, emAlt] = match;
    pushText(source.slice(cursor, match.index));
    cursor = match.index + full.length;

    if (escaped !== undefined) pushText(escaped);
    else if (code !== undefined) out.push({ type: 'code', text: code });
    else if (src !== undefined) {
      if (isSafeUrl(src)) out.push({ type: 'image', src, alt: alt ?? '' });
      else pushText(full);
    } else if (label !== undefined && href !== undefined) {
      if (isSafeUrl(href)) out.push({ type: 'link', href, children: parseInline(label) });
      else pushText(full);
    } else if (strong !== undefined) {
      out.push({ type: 'strong', children: parseInline(strong) });
    } else {
      out.push({ type: 'em', children: parseInline(em ?? emAlt ?? '') });
    }
  }
  pushText(source.slice(cursor));
  return out;
}

const HEADING_RE = /^(#{1,6})\s+(.+?)(?:\s+#+)?$/;
const RULE_RE = /^(?:-{3,}|\*{3,}|_{3,})$/;
const LIST_ITEM_RE = /^(?:[-*+]|(\d+)[.)])\s+(.+)$/;
const QUOTE_RE = /^>\s?/;

function splitRow(line: string): string[] {
  return line
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  return line.includes('-') && splitRow(line).every((cell) => /^:?-+:?$/.test(cell));
}

export function parseMarkdownBlocks(markdown: string): Block[] {
  const lines = markdown.split(/\r\n?|\n/).map((line) => line.trim());
  const lineAt = (index: number) => lines[index] ?? '';
  const startsTable = (index: number) =>
    lineAt(index).startsWith('|') && isTableSeparator(lineAt(index + 1));
  const startsBlock = (index: number) => {
    const line = lineAt(index);
    return (
      HEADING_RE.test(line) ||
      RULE_RE.test(line) ||
      LIST_ITEM_RE.test(line) ||
      QUOTE_RE.test(line) ||
      startsTable(index)
    );
  };

  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lineAt(i);
    if (!line) {
      i += 1;
      continue;
    }

    const heading = line.match(HEADING_RE);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading[1]?.length ?? 2,
        children: parseInline(heading[2] ?? ''),
      });
      i += 1;
      continue;
    }

    if (RULE_RE.test(line)) {
      blocks.push({ type: 'rule' });
      i += 1;
      continue;
    }

    if (startsTable(i)) {
      const header = splitRow(line).map(parseInline);
      const rows: Inline[][][] = [];
      i += 2;
      while (lineAt(i).startsWith('|')) {
        rows.push(splitRow(lineAt(i)).map(parseInline));
        i += 1;
      }
      blocks.push({ type: 'table', header, rows });
      continue;
    }

    const firstItem = line.match(LIST_ITEM_RE);
    if (firstItem) {
      const ordered = firstItem[1] !== undefined;
      const items: string[] = [];
      while (i < lines.length) {
        const item = lineAt(i).match(LIST_ITEM_RE);
        if (item && (item[1] !== undefined) === ordered) {
          items.push(item[2] ?? '');
          i += 1;
        } else if (lineAt(i) && !startsBlock(i)) {
          // A wrapped line belongs to the item above it.
          items[items.length - 1] += ` ${lineAt(i)}`;
          i += 1;
        } else if (!lineAt(i)) {
          // Items may be separated by blank lines; anything else ends the list.
          let next = i;
          while (next < lines.length && !lineAt(next)) next += 1;
          const following = lineAt(next).match(LIST_ITEM_RE);
          if (!following || (following[1] !== undefined) !== ordered) break;
          i = next;
        } else {
          break;
        }
      }
      blocks.push({
        type: 'list',
        ordered,
        start: Number(firstItem[1] ?? 1),
        items: items.map(parseInline),
      });
      continue;
    }

    if (QUOTE_RE.test(line)) {
      const quoted: string[] = [];
      while (QUOTE_RE.test(lineAt(i))) {
        quoted.push(lineAt(i).replace(QUOTE_RE, ''));
        i += 1;
      }
      blocks.push({ type: 'quote', children: parseInline(quoted.join(' ').trim()) });
      continue;
    }

    const paragraph = [line];
    i += 1;
    while (lineAt(i) && !startsBlock(i)) {
      paragraph.push(lineAt(i));
      i += 1;
    }
    blocks.push({ type: 'paragraph', children: parseInline(paragraph.join(' ')) });
  }
  return blocks;
}
