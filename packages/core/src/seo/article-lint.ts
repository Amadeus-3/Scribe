import { embedInlineImagesIntoMarkdown } from '../cms/strapi-publisher';
import { COMMON_MISSPELLINGS } from './common-misspellings';

/**
 * Deterministic typo and Markdown-format linter for article drafts.
 *
 * The SEO scorer (seo-score.ts) grades on-page SEO. This linter catches the
 * mechanical problems that make a published page look broken or careless:
 * unclosed bold markers, tables whose rows don't match the header, a paragraph
 * accidentally turned into a heading by a `---` under it, broken link syntax,
 * high-confidence misspellings, and inline images whose placement text matches
 * nothing (so the publisher would drop them before the disclaimer).
 *
 * `error` issues break rendering or are near-certain typos; external MCP drafts
 * are refused on errors unless an override reason is given. `warning` issues
 * are advisory. Pure function: no I/O, safe to unit test.
 */

export type ArticleLintSeverity = 'error' | 'warning';

export interface ArticleLintIssue {
  /** Stable rule id, e.g. "unbalanced-bold". */
  id: string;
  severity: ArticleLintSeverity;
  /** Where the issue is: the body (with a 1-based line) or the title/meta. */
  field: 'content' | 'title' | 'metaDescription' | 'inlineImages';
  line: number | null;
  message: string;
  /** Short excerpt of the offending text, for locating it. */
  excerpt?: string;
}

export type InlineImageMatch = 'paragraph' | 'heading' | 'fallback';

export interface InlineImagePlacementCheck {
  position: number;
  placement: string | null;
  alt: string | null;
  /** How the publisher will place it; "fallback" means the placement matched nothing. */
  matchedBy: InlineImageMatch;
  /** Nearest non-empty line above the image once embedded. */
  landsAfter: string | null;
  /** Nearest non-empty line below the image once embedded. */
  landsBefore: string | null;
}

export interface ArticleLintReport {
  errorCount: number;
  warningCount: number;
  issues: ArticleLintIssue[];
  imagePlacements: InlineImagePlacementCheck[];
}

export interface ArticleLintInput {
  contentMarkdown: string;
  title?: string | null;
  metaDescription?: string | null;
  inlineImages?: ReadonlyArray<{
    position?: number;
    placement?: string | null;
    alt?: string | null;
  }>;
  /** The site's exact required disclaimer, used to check it comes last. */
  requiredDisclaimer?: string | null;
}

/** Thrown by external draft saves when the lint finds errors and no override is given. */
export class ArticleLintGateError extends Error {
  readonly lintReport: ArticleLintReport;

  constructor(lintReport: ArticleLintReport) {
    const errors = lintReport.issues.filter((issue) => issue.severity === 'error');
    const preview = errors
      .slice(0, 5)
      .map((issue) => (issue.line ? `line ${issue.line}: ${issue.message}` : issue.message))
      .join(' | ');
    super(
      `Draft has ${errors.length} typo/format error(s): ${preview}${errors.length > 5 ? ' | ...' : ''}. Fix them (lint_article lists them all) or pass overrideReason.`,
    );
    this.name = 'ArticleLintGateError';
    this.lintReport = lintReport;
  }
}

// Repeating these words is almost always a typo ("the the", "to to"). Other
// repeats ("had had", "that that") can be correct English, so they only warn.
const SURE_REPEAT_TYPOS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'for',
  'from',
  'in',
  'is',
  'it',
  'of',
  'on',
  'or',
  'the',
  'to',
  'with',
  'you',
  'your',
]);

const VAGUE_ANCHORS = new Set(['click here', 'here', 'read more', 'this link', 'link', 'this']);

const MAX_TABLE_COLUMNS = 4;
const MAX_LIST_ITEMS = 6;
const MAX_PARAGRAPH_SENTENCES = 5;
const EXCERPT_LENGTH = 80;

function excerpt(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > EXCERPT_LENGTH ? `${flat.slice(0, EXCERPT_LENGTH - 1)}…` : flat;
}

/** Replace inline code spans with a neutral token so their contents are never linted. */
function stripInlineCode(text: string): string {
  return text.replace(/`[^`]*`/g, 'code');
}

/** Drop Markdown link/image URLs (keeping the link text) and replace bare URLs with a token. */
function stripUrls(text: string): string {
  return text
    .replace(/\]\([^)]*\)/g, ']')
    .replace(/<https?:\/\/[^>]*>/g, 'url')
    .replace(/https?:\/\/\S+/g, 'url');
}

type LineKind =
  | 'blank'
  | 'code'
  | 'heading'
  | 'hr'
  | 'setext-underline'
  | 'table'
  | 'list'
  | 'quote'
  | 'image'
  | 'html'
  | 'text';

const HEADING_RE = /^ {0,3}(#{1,6})\s+(.*)$/;
const HR_RE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const SETEXT_RE = /^ {0,3}(?:=+|-+)\s*$/;
const LIST_RE = /^(\s*)(?:[-*+]|\d{1,9}[.)])\s+/;
const TABLE_RE = /^\s*\|.*\|\s*$/;
const TABLE_DELIMITER_CELL_RE = /^\s*:?-{1,}:?\s*$/;
const IMAGE_LINE_RE = /^\s*!\[[^\]]*\]\([^)]*\)\s*$/;
const HTML_LINE_RE = /^\s*<\/?[a-z][a-z0-9-]*(?:\s[^>]*)?>/i;

function classifyLines(lines: string[]): LineKind[] {
  const kinds: LineKind[] = [];
  let inFence = false;
  let fenceMarker = '';
  for (const line of lines) {
    const fence = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fence) {
      const marker = fence[1] ?? '';
      if (!inFence) {
        inFence = true;
        fenceMarker = marker[0] ?? '`';
      } else if (marker.startsWith(fenceMarker)) {
        inFence = false;
      }
      kinds.push('code');
      continue;
    }
    if (inFence) {
      kinds.push('code');
      continue;
    }
    if (line.trim() === '') kinds.push('blank');
    else if (HEADING_RE.test(line)) kinds.push('heading');
    else if (HR_RE.test(line)) kinds.push('hr');
    else if (TABLE_RE.test(line)) kinds.push('table');
    else if (LIST_RE.test(line)) kinds.push('list');
    else if (/^\s*>/.test(line)) kinds.push('quote');
    else if (IMAGE_LINE_RE.test(line)) kinds.push('image');
    else if (HTML_LINE_RE.test(line)) kinds.push('html');
    else if (SETEXT_RE.test(line)) kinds.push('setext-underline');
    else kinds.push('text');
  }
  return kinds;
}

function splitTableCells(row: string): string[] {
  let inner = row.trim();
  if (inner.startsWith('|')) inner = inner.slice(1);
  if (inner.endsWith('|') && !inner.endsWith('\\|')) inner = inner.slice(0, -1);
  // Split on pipes that are not escaped and not inside inline code.
  const cells: string[] = [];
  let current = '';
  let inCode = false;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '`') inCode = !inCode;
    if (ch === '|' && !inCode && inner[i - 1] !== '\\') {
      cells.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current);
  return cells;
}

/** Text-level checks shared by the body, title and meta description. */
function lintProse(
  rawText: string,
  field: ArticleLintIssue['field'],
  line: number | null,
  push: (issue: ArticleLintIssue) => void,
): void {
  const text = stripUrls(stripInlineCode(rawText));

  for (const match of text.matchAll(/[A-Za-z][A-Za-z']*/g)) {
    const word = match[0].replace(/'+$/, '');
    const fix = COMMON_MISSPELLINGS[word.toLowerCase()];
    if (fix) {
      push({
        id: 'misspelling',
        severity: 'error',
        field,
        line,
        message: `"${word}" is a misspelling of "${fix}".`,
        excerpt: excerpt(rawText),
      });
    }
  }

  for (const match of text.matchAll(/\b([A-Za-z]+)\s+\1\b/gi)) {
    const word = (match[1] ?? '').toLowerCase();
    const sure = SURE_REPEAT_TYPOS.has(word);
    push({
      id: 'repeated-word',
      severity: sure ? 'error' : 'warning',
      field,
      line,
      message: sure
        ? `Repeated word "${match[0]}".`
        : `Repeated word "${match[0]}". Fine if intended ("had had"), otherwise remove one.`,
      excerpt: excerpt(rawText),
    });
  }

  // Two spaces mid-line (trailing double spaces are a Markdown line break).
  if (/\S {2,}\S/.test(text.replace(/^\s+/, ''))) {
    push({
      id: 'double-space',
      severity: 'warning',
      field,
      line,
      message: 'Double space between words.',
      excerpt: excerpt(rawText),
    });
  }

  if (/[A-Za-z0-9)\]"”]\s+[,;:!?](?=\s|$)/.test(text) || /[A-Za-z)]\s+\.(?=\s|$)/.test(text)) {
    push({
      id: 'space-before-punctuation',
      severity: 'warning',
      field,
      line,
      message: 'Space before punctuation.',
      excerpt: excerpt(rawText),
    });
  }

  // "word.Next" — a sentence that runs into the next one with no space.
  if (/[a-z]{2,}[.!?][A-Z][a-z]/.test(text)) {
    push({
      id: 'missing-space-after-punctuation',
      severity: 'warning',
      field,
      line,
      message: 'Missing space after a period, question mark or exclamation mark.',
      excerpt: excerpt(rawText),
    });
  }

  if (/lorem ipsum|\bTODO\b|\bTBD\b|\bFIXME\b|\[insert\b|\{\{[^}]*\}\}|\bXXX\b/i.test(text)) {
    push({
      id: 'placeholder-text',
      severity: 'error',
      field,
      line,
      message: 'Leftover placeholder text (TODO, TBD, lorem ipsum, [insert ...], {{...}}).',
      excerpt: excerpt(rawText),
    });
  }
}

/** Markdown inline-syntax checks for one body line. */
function lintInlineMarkdown(
  rawLine: string,
  lineNumber: number,
  push: (issue: ArticleLintIssue) => void,
): void {
  const code = stripInlineCode(rawLine);

  if (/\]\s+\((?:https?:\/\/|\/)/.test(code)) {
    push({
      id: 'broken-link-space',
      severity: 'error',
      field: 'content',
      line: lineNumber,
      message: 'Space between "]" and "(" breaks the link: it will render as plain text.',
      excerpt: excerpt(rawLine),
    });
  }

  for (const match of code.matchAll(/(!?)\[([^\]]*)\]\(([^)]*)\)/g)) {
    const isImage = match[1] === '!';
    const label = (match[2] ?? '').trim();
    const target = (match[3] ?? '').trim();
    if (!isImage && label === '') {
      push({
        id: 'empty-link-text',
        severity: 'error',
        field: 'content',
        line: lineNumber,
        message: 'Link has no anchor text.',
        excerpt: excerpt(rawLine),
      });
    }
    if (target === '') {
      push({
        id: 'empty-link-url',
        severity: 'error',
        field: 'content',
        line: lineNumber,
        message: `${isImage ? 'Image' : 'Link'} "${label}" has no URL.`,
        excerpt: excerpt(rawLine),
      });
    } else if (/\s/.test(target) && !/^\S+\s+"[^"]*"$/.test(target)) {
      push({
        id: 'link-url-has-space',
        severity: 'error',
        field: 'content',
        line: lineNumber,
        message: 'Link URL contains a space, which breaks the link.',
        excerpt: excerpt(rawLine),
      });
    }
    if (!isImage && VAGUE_ANCHORS.has(label.toLowerCase())) {
      push({
        id: 'vague-anchor-text',
        severity: 'warning',
        field: 'content',
        line: lineNumber,
        message: `Anchor text "${label}" says nothing about the target; describe the page instead.`,
        excerpt: excerpt(rawLine),
      });
    }
    if (/^http:\/\//i.test(target)) {
      push({
        id: 'insecure-link',
        severity: 'warning',
        field: 'content',
        line: lineNumber,
        message: 'Link uses http://; use https:// if the site supports it.',
        excerpt: excerpt(rawLine),
      });
    }
  }

  const withoutLinks = code
    .replace(/!?\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/<https?:\/\/[^>]*>/g, ' ');
  if (/(?:^|\s)https?:\/\/\S+/.test(withoutLinks)) {
    push({
      id: 'bare-url',
      severity: 'warning',
      field: 'content',
      line: lineNumber,
      message: 'Bare URL in the text; wrap it in a link with descriptive anchor text.',
      excerpt: excerpt(rawLine),
    });
  }

  if (/<\/?(?:p|h[1-6]|br|div|span|ul|ol|li|strong|em|table|tr|td|th)\b[^>]*>/i.test(code)) {
    push({
      id: 'raw-html',
      severity: 'warning',
      field: 'content',
      line: lineNumber,
      message:
        'Raw HTML tag in Markdown. Use Markdown instead: some sites render the tag as literal text.',
      excerpt: excerpt(rawLine),
    });
  }
}

/**
 * Balance checks that must see a whole block (a paragraph can wrap across
 * lines): bold markers, link closing parens, parentheses and quotes.
 */
function lintSpanBalance(
  rawText: string,
  lineNumber: number,
  push: (issue: ArticleLintIssue) => void,
): void {
  const code = stripInlineCode(rawText);

  const boldMarkers = code.match(/\*\*/g)?.length ?? 0;
  if (boldMarkers % 2 !== 0) {
    push({
      id: 'unbalanced-bold',
      severity: 'error',
      field: 'content',
      line: lineNumber,
      message: 'Unclosed ** bold marker: the asterisks will show as literal text.',
      excerpt: excerpt(rawText),
    });
  }

  for (const match of code.matchAll(/\]\(/g)) {
    const rest = code.slice((match.index ?? 0) + 2);
    if (!rest.includes(')')) {
      push({
        id: 'unclosed-link',
        severity: 'error',
        field: 'content',
        line: lineNumber,
        message: 'Link is missing its closing ")".',
        excerpt: excerpt(rawText),
      });
      break;
    }
  }

  const withoutLinks = code
    .replace(/!?\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/<https?:\/\/[^>]*>/g, ' ');
  const opens = (withoutLinks.match(/\(/g) ?? []).length;
  const closes = (withoutLinks.match(/\)/g) ?? []).length;
  if (opens !== closes) {
    push({
      id: 'unbalanced-parentheses',
      severity: 'warning',
      field: 'content',
      line: lineNumber,
      message: 'Parentheses are not balanced.',
      excerpt: excerpt(rawText),
    });
  }

  const straightQuotes = (withoutLinks.match(/"/g) ?? []).length;
  const curlyOpen = (withoutLinks.match(/“/g) ?? []).length;
  const curlyClose = (withoutLinks.match(/”/g) ?? []).length;
  if (straightQuotes % 2 !== 0 || curlyOpen !== curlyClose) {
    push({
      id: 'unbalanced-quotes',
      severity: 'warning',
      field: 'content',
      line: lineNumber,
      message: 'Quotation marks are not balanced.',
      excerpt: excerpt(rawText),
    });
  }
}

function countSentences(paragraph: string): number {
  const text = stripUrls(stripInlineCode(paragraph)).replace(/\d+\.\d+/g, '0');
  const ends = text.match(/[.!?]+(?=["”')\]*_]*(?:\s|$))/g);
  return ends ? ends.length : 0;
}

const IMAGE_SENTINEL = 'scribe-lint://inline-image';

function nearestText(lines: string[], from: number, step: 1 | -1): string | null {
  for (let i = from + step; i >= 0 && i < lines.length; i += step) {
    const value = (lines[i] ?? '').trim();
    if (value && !value.startsWith(`![](${IMAGE_SENTINEL}`)) {
      return excerpt(value);
    }
  }
  return null;
}

/**
 * Simulate the publisher's placement for each inline image, one at a time, so
 * every image's landing spot can be reported and unmatched placements caught
 * before anything is published.
 */
export function checkInlineImagePlacements(
  markdown: string,
  images: NonNullable<ArticleLintInput['inlineImages']>,
): InlineImagePlacementCheck[] {
  const normalized = markdown.replace(/\r\n?/g, '\n');
  const fallbackOut = embedInlineImagesIntoMarkdown(normalized, [
    { placement: null, alt: '', url: IMAGE_SENTINEL },
  ]).split('\n');
  const fallbackIdx = fallbackOut.findIndex((l) => l.includes(IMAGE_SENTINEL));

  return images.map((image, index) => {
    const placement = image.placement?.trim() || null;
    const out = embedInlineImagesIntoMarkdown(normalized, [
      { placement, alt: '', url: IMAGE_SENTINEL },
    ]).split('\n');
    const idx = out.findIndex((l) => l.includes(IMAGE_SENTINEL));
    const above = nearestText(out, idx, -1);
    let matchedBy: InlineImageMatch;
    if (!placement || (idx === fallbackIdx && out.length === fallbackOut.length)) {
      matchedBy = 'fallback';
    } else {
      matchedBy = above !== null && /^#{1,6}\s/.test(above) ? 'heading' : 'paragraph';
    }
    return {
      position: image.position ?? index,
      placement,
      alt: image.alt ?? null,
      matchedBy,
      landsAfter: above,
      landsBefore: nearestText(out, idx, 1),
    };
  });
}

export function lintArticle(input: ArticleLintInput): ArticleLintReport {
  const issues: ArticleLintIssue[] = [];
  const push = (issue: ArticleLintIssue): void => {
    issues.push(issue);
  };

  if (input.title) lintProse(input.title, 'title', null, push);
  if (input.metaDescription) lintProse(input.metaDescription, 'metaDescription', null, push);

  const lines = input.contentMarkdown.replace(/\r\n?/g, '\n').split('\n');
  const kinds = classifyLines(lines);

  let previousHeadingLevel = 1; // the article title is the H1
  let paragraph: { start: number; text: string[] } | null = null;
  const flushParagraph = (): void => {
    if (!paragraph) return;
    const text = paragraph.text.join(' ');
    lintSpanBalance(text, paragraph.start, push);
    const sentences = countSentences(text);
    if (sentences > MAX_PARAGRAPH_SENTENCES) {
      push({
        id: 'long-paragraph',
        severity: 'warning',
        field: 'content',
        line: paragraph.start,
        message: `Paragraph has ${sentences} sentences; split it so it reads well on a phone.`,
        excerpt: excerpt(text),
      });
    }
    paragraph = null;
  };

  let list: { start: number; items: number; indents: Set<number>; warnedDepth: boolean } | null =
    null;
  const flushList = (): void => {
    if (list && list.items > MAX_LIST_ITEMS) {
      push({
        id: 'long-list',
        severity: 'warning',
        field: 'content',
        line: list.start,
        message: `List has ${list.items} items; keep lists to ${MAX_LIST_ITEMS} or split them.`,
      });
    }
    list = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const kind = kinds[i] ?? 'text';
    const lineNumber = i + 1;

    if (kind !== 'text') flushParagraph();
    if (kind !== 'list' && kind !== 'blank') flushList();
    if (kind === 'blank' && list && kinds[i + 1] !== 'list') flushList();

    if (kind === 'hr') {
      // "---" (no inner spaces) under a text line is a setext H2, not a divider.
      if (
        /^ {0,3}-+\s*$/.test(line) &&
        i > 0 &&
        (kinds[i - 1] === 'text' || kinds[i - 1] === 'list')
      ) {
        push({
          id: 'accidental-heading',
          severity: 'error',
          field: 'content',
          line: lineNumber,
          message:
            'A line of "---" or "===" right under text turns that text into a heading. Put a blank line above it.',
          excerpt: excerpt(lines[i - 1] ?? ''),
        });
      }
      continue;
    }

    if (kind === 'code' || kind === 'blank') continue;

    if (kind === 'heading') {
      const match = line.match(HEADING_RE);
      const level = match?.[1]?.length ?? 2;
      const headingText = match?.[2] ?? '';
      if (level === 1) {
        push({
          id: 'h1-in-content',
          severity: 'error',
          field: 'content',
          line: lineNumber,
          message: 'Body uses an H1 (#). The title is the only H1; use ## for sections.',
          excerpt: excerpt(line),
        });
      } else if (level > previousHeadingLevel + 1) {
        push({
          id: 'heading-level-skip',
          severity: 'warning',
          field: 'content',
          line: lineNumber,
          message: `Heading jumps from H${previousHeadingLevel} to H${level}; don't skip levels.`,
          excerpt: excerpt(line),
        });
      }
      previousHeadingLevel = level;
      const prev = i > 0 ? kinds[i - 1] : 'blank';
      if (prev !== 'blank' && prev !== 'hr') {
        push({
          id: 'heading-needs-blank-line',
          severity: 'warning',
          field: 'content',
          line: lineNumber,
          message: 'Add a blank line before this heading.',
          excerpt: excerpt(line),
        });
      }
      lintProse(headingText, 'content', lineNumber, push);
      lintInlineMarkdown(headingText, lineNumber, push);
      lintSpanBalance(headingText, lineNumber, push);
      continue;
    }

    if (kind === 'table') {
      if (i > 0 && kinds[i - 1] === 'table') continue; // handled with its table block
      let end = i;
      while (end + 1 < lines.length && kinds[end + 1] === 'table') end++;
      const rows = lines.slice(i, end + 1);
      const header = splitTableCells(rows[0] ?? '');
      const delimiter = rows[1] ? splitTableCells(rows[1]) : [];
      const hasDelimiter =
        delimiter.length > 0 && delimiter.every((cell) => TABLE_DELIMITER_CELL_RE.test(cell));

      if (i > 0 && kinds[i - 1] === 'text') {
        push({
          id: 'table-needs-blank-line',
          severity: 'warning',
          field: 'content',
          line: lineNumber,
          message: 'Add a blank line before the table so every renderer treats it as a table.',
          excerpt: excerpt(rows[0] ?? ''),
        });
      }
      if (!hasDelimiter) {
        push({
          id: 'table-missing-delimiter',
          severity: 'error',
          field: 'content',
          line: lineNumber,
          message:
            'Table has no |---|---| row under its header, so it will render as plain text with pipes.',
          excerpt: excerpt(rows[0] ?? ''),
        });
      } else if (delimiter.length !== header.length) {
        push({
          id: 'table-column-mismatch',
          severity: 'error',
          field: 'content',
          line: i + 2,
          message: `Table header has ${header.length} columns but the |---| row has ${delimiter.length}.`,
          excerpt: excerpt(rows[1] ?? ''),
        });
      }
      if (header.length > MAX_TABLE_COLUMNS) {
        push({
          id: 'table-too-wide',
          severity: 'warning',
          field: 'content',
          line: lineNumber,
          message: `Table has ${header.length} columns; ${MAX_TABLE_COLUMNS} or fewer survive on a phone.`,
          excerpt: excerpt(rows[0] ?? ''),
        });
      }
      rows.forEach((row, offset) => {
        const rowNumber = i + offset + 1;
        if (hasDelimiter && offset >= 2) {
          const cells = splitTableCells(row);
          if (cells.length !== header.length) {
            push({
              id: 'table-row-mismatch',
              severity: 'error',
              field: 'content',
              line: rowNumber,
              message: `Table row has ${cells.length} cells but the header has ${header.length}; cells will be lost or blank.`,
              excerpt: excerpt(row),
            });
          }
        }
        if (offset !== 1) {
          for (const cell of splitTableCells(row)) {
            const value = cell.trim();
            lintProse(value, 'content', rowNumber, push);
            lintInlineMarkdown(value, rowNumber, push);
            lintSpanBalance(value, rowNumber, push);
          }
        }
      });
      continue;
    }

    if (kind === 'setext-underline') {
      if (i > 0 && (kinds[i - 1] === 'text' || kinds[i - 1] === 'list')) {
        push({
          id: 'accidental-heading',
          severity: 'error',
          field: 'content',
          line: lineNumber,
          message:
            'A line of "---" or "===" right under text turns that text into a heading. Put a blank line above it.',
          excerpt: excerpt(lines[i - 1] ?? ''),
        });
      }
      continue;
    }

    if (kind === 'list') {
      const indent = (line.match(LIST_RE)?.[1] ?? '').replace(/\t/g, '    ').length;
      if (!list)
        list = { start: lineNumber, items: 0, indents: new Set<number>(), warnedDepth: false };
      if (indent === 0) list.items++;
      list.indents.add(indent);
      // Top level plus one nested level is fine; a third distinct indent is too deep.
      if (list.indents.size > 2 && !list.warnedDepth) {
        list.warnedDepth = true;
        push({
          id: 'deep-list-nesting',
          severity: 'warning',
          field: 'content',
          line: lineNumber,
          message: 'List is nested more than one level deep; flatten it.',
          excerpt: excerpt(line),
        });
      }
      const itemText = line.replace(LIST_RE, '');
      lintProse(itemText, 'content', lineNumber, push);
      lintInlineMarkdown(itemText, lineNumber, push);
      lintSpanBalance(itemText, lineNumber, push);
      continue;
    }

    if (kind === 'text' || kind === 'quote') {
      const text = kind === 'quote' ? line.replace(/^\s*>\s?/, '') : line;
      if (kind === 'text') {
        if (!paragraph) paragraph = { start: lineNumber, text: [] };
        paragraph.text.push(text);
      }
      lintProse(text, 'content', lineNumber, push);
      lintInlineMarkdown(text, lineNumber, push);
      if (kind === 'quote') lintSpanBalance(text, lineNumber, push);
      continue;
    }

    if (kind === 'html') {
      lintInlineMarkdown(line, lineNumber, push);
    }
  }
  flushParagraph();
  flushList();

  const disclaimer = input.requiredDisclaimer?.trim();
  if (disclaimer) {
    const probe = disclaimer.replace(/\*\*/g, '').replace(/\s+/g, ' ').slice(0, 40).toLowerCase();
    const flat = lines.map((l) => l.replace(/\*\*/g, '').replace(/\s+/g, ' ').toLowerCase());
    const hits = flat.reduce<number[]>(
      (acc, l, idx) => (l.includes(probe) ? [...acc, idx] : acc),
      [],
    );
    if (hits.length > 1) {
      push({
        id: 'duplicate-disclaimer',
        severity: 'warning',
        field: 'content',
        line: (hits[1] ?? 0) + 1,
        message: 'The disclaimer appears more than once.',
      });
    }
    const lastHit = hits[hits.length - 1];
    if (lastHit !== undefined && lines.slice(lastHit + 1).some((l) => l.trim() !== '')) {
      push({
        id: 'content-after-disclaimer',
        severity: 'warning',
        field: 'content',
        line: lastHit + 1,
        message:
          'Text follows the disclaimer; the disclaimer should be the last thing in the article.',
      });
    }
  }

  const imagePlacements = input.inlineImages?.length
    ? checkInlineImagePlacements(input.contentMarkdown, input.inlineImages)
    : [];
  for (const check of imagePlacements) {
    if (check.matchedBy === 'fallback') {
      push({
        id: 'inline-image-unmatched',
        severity: 'warning',
        field: 'inlineImages',
        line: null,
        message: `Inline image ${check.position + 1}${check.alt ? ` ("${excerpt(check.alt)}")` : ''} matches no paragraph or heading, so it will be placed ${check.landsBefore ? `before "${check.landsBefore}"` : 'at the end'}. Quote the start of the target paragraph, e.g. Immediately before the paragraph starting 'At 3 percent, you leave'. Quoted text can't contain an apostrophe.`,
      });
    }
  }
  const adjacent = imagePlacements.filter(
    (a, idx) =>
      imagePlacements.findIndex(
        (b, j) => j !== idx && b.matchedBy === a.matchedBy && b.landsBefore === a.landsBefore,
      ) !== -1,
  );
  if (adjacent.length > 1) {
    push({
      id: 'inline-images-adjacent',
      severity: 'warning',
      field: 'inlineImages',
      line: null,
      message: 'Two or more inline images land in the same spot; give each its own paragraph.',
    });
  }

  return {
    errorCount: issues.filter((issue) => issue.severity === 'error').length,
    warningCount: issues.filter((issue) => issue.severity === 'warning').length,
    issues,
    imagePlacements,
  };
}
