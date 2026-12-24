/**
 * The one Markdown parser for articles. The review screen renders its output as
 * React elements and the publisher renders it as HTML, so a reviewer signs the
 * structure the site receives.
 *
 * It covers what articles use, never lets raw HTML through, and has no
 * dependencies because the browser loads it too.
 */

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong' | 'em'; children: Inline[] }
  | { type: 'link'; href: string; children: Inline[] }
  | { type: 'image'; src: string; alt: string };

export interface ListBlock {
  type: 'list';
  ordered: boolean;
  start: number;
  /** Each item's text, then any lists indented under it. */
  items: Array<{ children: Inline[]; lists: ListBlock[] }>;
}

export type Block =
  | { type: 'heading'; level: number; children: Inline[] }
  | { type: 'paragraph' | 'quote'; children: Inline[] }
  | ListBlock
  | { type: 'code'; text: string }
  | { type: 'table'; header: Inline[][]; rows: Inline[][][] }
  | { type: 'rule' };

const ESCAPED = String.raw`\\([\\\`*_{}\[\]()#+\-.!$|<>~])`;
/** Link or image text: escaped characters and one level of [brackets] allowed. */
const LABEL = String.raw`(?:\\.|\[[^\[\]]*\]|[^\[\]\\])`;
/** `<any address>`, or an address that may hold escapes and (balanced) parentheses. */
const ADDRESS = String.raw`\(\s*(<[^<>\n]+>|(?:\\.|\([^()\s]*\)|[^()\s\\])+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)`;

const INLINE_RE = new RegExp(
  [
    ESCAPED, // 1: escaped character
    '`([^`]+)`', // 2: code
    String.raw`!\[(${LABEL}*)\]${ADDRESS}`, // 3, 4: image
    String.raw`\[(${LABEL}+)\]${ADDRESS}`, // 5, 6: link
    String.raw`\*\*(.+?)\*\*(?!\*)`, // 7: strong
    String.raw`(?<!\w)__(?!\s)(.+?)(?<!\s)__(?!\w)`, // 8: strong
    String.raw`\*(?![\s*])([^*\n]*[^*\s])\*(?!\*)`, // 9: emphasis
    String.raw`(?<!\w)_(?!\s)([^_\n]*[^_\s])_(?!\w)`, // 10: emphasis
  ].join('|'),
  'g',
);

const unescapeText = (value: string): string => value.replace(new RegExp(ESCAPED, 'g'), '$1');

/** The address, or null unless it is a web, mail or in-site one (no javascript:, data:). */
function safeAddress(raw: string): string | null {
  const url = unescapeText(raw.replace(/^<|>$/g, '').trim()).replace(/\s/g, '%20');
  return /^(?:https?:\/\/|mailto:|\/(?![/\\])|#)/i.test(url) ? url : null;
}

export function parseInline(source: string, insideLink = false): Inline[] {
  const out: Inline[] = [];
  const pushText = (text: string) => {
    if (!text) return;
    const last = out.at(-1);
    if (last?.type === 'text') last.text += text;
    else out.push({ type: 'text', text });
  };

  let cursor = 0;
  for (const match of source.matchAll(INLINE_RE)) {
    const [full, escaped, code, alt, src, label, href, strong, strongAlt, em, emAlt] = match;
    pushText(source.slice(cursor, match.index));
    cursor = match.index + full.length;

    if (escaped !== undefined) pushText(escaped);
    else if (code !== undefined) out.push({ type: 'code', text: code });
    else if (src !== undefined) {
      const url = safeAddress(src);
      if (url) out.push({ type: 'image', src: url, alt: unescapeText(alt ?? '') });
      else pushText(full);
    } else if (label !== undefined && href !== undefined) {
      const url = safeAddress(href);
      if (!url) {
        pushText(full);
      } else if (insideLink) {
        // Links cannot nest: keep the inner one's words only.
        for (const node of parseInline(label, true)) {
          if (node.type === 'text') pushText(node.text);
          else out.push(node);
        }
      } else {
        out.push({ type: 'link', href: url, children: parseInline(label, true) });
      }
    } else if (strong !== undefined || strongAlt !== undefined) {
      out.push({ type: 'strong', children: parseInline(strong ?? strongAlt ?? '', insideLink) });
    } else {
      out.push({ type: 'em', children: parseInline(em ?? emAlt ?? '', insideLink) });
    }
  }
  pushText(source.slice(cursor));
  return out;
}

const HEADING_RE = /^(#{1,6})\s+(.+?)(?:\s+#+)?$/;
const RULE_RE = /^(?:-{3,}|\*{3,}|_{3,})$/;
const LIST_ITEM_RE = /^(?:[-*+]|(\d+)[.)])\s+(.+)$/;
const QUOTE_RE = /^>\s?/;
const FENCE_RE = /^(`{3,}|~{3,})[^`]*$/;

function splitRow(line: string): string[] {
  return line
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, '|'));
}

const parseRow = (line: string): Inline[][] => splitRow(line).map((cell) => parseInline(cell));

function isTableSeparator(line: string): boolean {
  return line.includes('-') && splitRow(line).every((cell) => /^:?-+:?$/.test(cell));
}

export function parseMarkdownBlocks(markdown: string): Block[] {
  const raw = markdown.split(/\r\n?|\n/);
  const lines = raw.map((line) => line.trim());
  const lineAt = (index: number) => lines[index] ?? '';
  const indentAt = (index: number) => (raw[index] ?? '').replace(/\t/g, '    ').search(/\S|$/);
  const startsTable = (index: number) =>
    lineAt(index).startsWith('|') && isTableSeparator(lineAt(index + 1));
  const startsBlock = (index: number) => {
    const line = lineAt(index);
    return (
      HEADING_RE.test(line) ||
      RULE_RE.test(line) ||
      LIST_ITEM_RE.test(line) ||
      QUOTE_RE.test(line) ||
      FENCE_RE.test(line) ||
      startsTable(index)
    );
  };

  /** Reads the list starting at `at`, and says which line comes after it. */
  const parseList = (at: number): { list: ListBlock; next: number } => {
    const marker = lineAt(at).match(LIST_ITEM_RE)?.[1];
    const ordered = marker !== undefined;
    const indent = indentAt(at);
    const items: Array<{ text: string; lists: ListBlock[] }> = [];
    /** What the item on a line is to this list: its own, one level deeper, or neither. */
    const relation = (index: number): 'own' | 'nested' | null => {
      const item = lineAt(index).match(LIST_ITEM_RE);
      if (!item) return null;
      const deeper = indentAt(index) - indent;
      if (deeper >= 2) return items.length > 0 ? 'nested' : 'own';
      return deeper > -2 && (item[1] !== undefined) === ordered ? 'own' : null;
    };

    let i = at;
    while (i < lines.length) {
      const last = items.at(-1);
      const kind = relation(i);
      if (kind === 'nested' && last) {
        const nested = parseList(i);
        last.lists.push(nested.list);
        i = nested.next;
      } else if (kind) {
        items.push({ text: lineAt(i).match(LIST_ITEM_RE)?.[2] ?? '', lists: [] });
        i += 1;
      } else if (last && lineAt(i) && !startsBlock(i)) {
        // A wrapped line belongs to the item above it.
        last.text += ` ${lineAt(i)}`;
        i += 1;
      } else if (!lineAt(i)) {
        // Items may be separated by blank lines; anything else ends the list.
        let next = i;
        while (next < lines.length && !lineAt(next)) next += 1;
        if (!relation(next)) break;
        i = next;
      } else {
        break;
      }
    }
    return {
      list: {
        type: 'list',
        ordered,
        start: Number(marker ?? 1),
        items: items.map(({ text, lists }) => ({ children: parseInline(text), lists })),
      },
      next: i,
    };
  };

  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lineAt(i);
    if (!line) {
      i += 1;
      continue;
    }

    const fence = line.match(FENCE_RE)?.[1];
    if (fence) {
      const code: string[] = [];
      i += 1;
      const closes = (text: string) =>
        text.startsWith(fence) && text.replaceAll(fence.charAt(0), '') === '';
      while (i < lines.length && !closes(lineAt(i))) {
        code.push(raw[i] ?? '');
        i += 1;
      }
      blocks.push({ type: 'code', text: code.join('\n') });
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
      const header = parseRow(line);
      const rows: Inline[][][] = [];
      i += 2;
      while (lineAt(i).startsWith('|')) {
        rows.push(parseRow(lineAt(i)));
        i += 1;
      }
      blocks.push({ type: 'table', header, rows });
      continue;
    }

    if (LIST_ITEM_RE.test(line)) {
      const { list, next } = parseList(i);
      blocks.push(list);
      i = next;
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

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function inlineHtml(nodes: Inline[]): string {
  return nodes
    .map((node) => {
      switch (node.type) {
        case 'text':
          return escapeHtml(node.text);
        case 'code':
          return `<code>${escapeHtml(node.text)}</code>`;
        case 'strong':
        case 'em':
          return `<${node.type}>${inlineHtml(node.children)}</${node.type}>`;
        case 'link':
          return `<a href="${escapeHtml(node.href)}">${inlineHtml(node.children)}</a>`;
        case 'image':
          return `<img src="${escapeHtml(node.src)}" alt="${escapeHtml(node.alt)}" />`;
      }
    })
    .join('');
}

function blockHtml(block: Block): string {
  switch (block.type) {
    case 'heading':
      return `<h${block.level}>${inlineHtml(block.children)}</h${block.level}>`;
    case 'paragraph':
      return `<p>${inlineHtml(block.children)}</p>`;
    case 'quote':
      return `<blockquote><p>${inlineHtml(block.children)}</p></blockquote>`;
    case 'code':
      return `<pre><code>${escapeHtml(block.text)}</code></pre>`;
    case 'rule':
      return '<hr />';
    case 'list': {
      const tag = block.ordered ? 'ol' : 'ul';
      const start = block.ordered && block.start !== 1 ? ` start="${block.start}"` : '';
      const items = block.items.map(
        ({ children, lists }) =>
          `<li>${[inlineHtml(children), ...lists.map(blockHtml)].join('\n')}</li>`,
      );
      return [`<${tag}${start}>`, ...items, `</${tag}>`].join('\n');
    }
    case 'table': {
      const row = (cells: Inline[][], tag: 'th' | 'td') =>
        `<tr>${cells.map((cell) => `<${tag}>${inlineHtml(cell)}</${tag}>`).join('')}</tr>`;
      return [
        '<table>',
        `<thead>${row(block.header, 'th')}</thead>`,
        ...(block.rows.length > 0
          ? [`<tbody>${block.rows.map((cells) => row(cells, 'td')).join('')}</tbody>`]
          : []),
        '</table>',
      ].join('\n');
    }
  }
}

/** Article Markdown as HTML for CMS targets set to the `HTML` content format. */
export function renderBasicMarkdownToHtml(markdown: string): string {
  return parseMarkdownBlocks(markdown).map(blockHtml).join('\n');
}
