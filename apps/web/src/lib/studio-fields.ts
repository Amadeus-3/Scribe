/**
 * Which texts of a piece can be edited in the studio, and where each one lives in
 * the content. The keys are those of the schemas in packages/core/src/assets/specs.ts:
 * a key a layout does not have is dropped on save without a word. The fields shown
 * are those the chosen design really draws. Both are checked by the tests.
 *
 * Runs in the browser, so it must not import @scribe/core.
 */

export type StudioItem = Record<string, unknown>;
export type StudioKind = 'POST' | 'CAROUSEL' | 'STORY' | 'SLIDES' | 'REEL';

export interface StudioField {
  path: ReadonlyArray<string | number>;
  label: string;
  /** `lines` is a list, one entry per line. */
  input: 'line' | 'text' | 'lines' | 'number';
  maxLength?: number;
  /** Saving is refused without it. */
  required?: boolean;
  minLines?: number;
  maxLines?: number;
  hint?: string;
}

type FieldOptions = Omit<StudioField, 'path' | 'label' | 'input'>;

const line = (key: string, label: string, options: FieldOptions = {}): StudioField => ({
  path: [key],
  label,
  input: 'line',
  ...options,
});
const text = (key: string, label: string, options: FieldOptions = {}): StudioField => ({
  path: [key],
  label,
  input: 'text',
  ...options,
});

const ONE_PER_LINE = 'One per line.';
const ABOVE = 'Small line above the headline';
const WHO = 'Who said it';
const NUMBER_MEANS = 'What the number means';

const hasText = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';
/** Present counts even when blank, so a field does not vanish while it is retyped. */
const isPresent = (value: unknown): boolean =>
  typeof value === 'string' || (Array.isArray(value) && value.length > 0);

export function studioFields(
  kind: StudioKind,
  templateId: string,
  item: StudioItem,
): StudioField[] {
  switch (kind) {
    case 'POST':
      return postFields(templateId, item);
    case 'CAROUSEL':
      return carouselFields(item);
    case 'STORY':
      return storyFields(templateId);
    case 'SLIDES':
      return deckFields(item);
    case 'REEL':
      return [
        line('onScreenText', 'Text on screen', { required: true, maxLength: 180 }),
        text('voiceover', 'Voice-over', { maxLength: 400, hint: 'What the voice says.' }),
      ];
  }
}

/** For a post, the chosen design decides which texts are drawn, not the layout. */
function postFields(templateId: string, item: StudioItem): StudioField[] {
  const kicker = line('kicker', ABOVE, { maxLength: 80 });
  const headline = line('headline', 'Headline', { maxLength: 160 });
  const body = text('body', 'Text', { maxLength: 400 });
  const quote = text('quote', 'Quote', { maxLength: 320 });

  switch (templateId) {
    case 'post.quote.v1':
      // Draws the quote, or the headline when there is no quote.
      return [
        ...(isPresent(item.quote) ? [quote] : []),
        ...(hasText(item.quote) ? [] : [headline]),
        line('attribution', WHO, { maxLength: 100 }),
      ];
    case 'post.stat.v1':
      return [
        kicker,
        line('statValue', 'Number', { maxLength: 32 }),
        line('statLabel', NUMBER_MEANS, { maxLength: 100 }),
        ...(isPresent(item.headline) && !hasText(item.statLabel) ? [headline] : []),
        body,
      ];
    case 'post.tip.v1':
      return item.layout === 'myth_vs_fact'
        ? [
            kicker,
            { ...headline, label: 'Myth (the false statement)' },
            { ...body, label: 'Fact (the answer)' },
          ]
        : [kicker, headline, body];
    case 'post.photo-headline.v1':
      return [
        kicker,
        headline,
        ...(isPresent(item.quote) && !hasText(item.headline) ? [quote] : []),
        body,
      ];
    default:
      return [kicker, headline, body];
  }
}

function carouselFields(item: StudioItem): StudioField[] {
  switch (item.layout) {
    case 'hook':
      return [
        line('kicker', ABOVE, { maxLength: 80 }),
        line('headline', 'Headline', { required: true, maxLength: 160 }),
      ];
    case 'stat':
      return [
        line('value', 'Number', { required: true, maxLength: 32 }),
        line('label', NUMBER_MEANS, { required: true, maxLength: 140 }),
      ];
    case 'quote':
      return [
        text('quote', 'Quote', { required: true, maxLength: 320 }),
        line('attribution', WHO, { required: true, maxLength: 120 }),
      ];
    case 'list':
      return [
        line('heading', 'Heading', { required: true, maxLength: 140 }),
        {
          path: ['items'],
          label: 'List',
          input: 'lines',
          minLines: 2,
          maxLines: 5,
          hint: `${ONE_PER_LINE} From 2 to 5 lines.`,
        },
      ];
    case 'cta':
      return [
        line('headline', 'Headline', { required: true, maxLength: 140 }),
        line('action', 'Button text', { required: true, maxLength: 100 }),
      ];
    default:
      return [
        line('heading', 'Heading', { required: true, maxLength: 140 }),
        text('body', 'Text', { required: true, maxLength: 400 }),
      ];
  }
}

function storyFields(templateId: string): StudioField[] {
  const headline = line('headline', 'Headline', { required: true, maxLength: 140 });
  // The quote design draws one line only.
  if (templateId === 'story.quote.v1') return [{ ...headline, label: 'Quote' }];
  return [
    line('kicker', ABOVE, { maxLength: 80 }),
    headline,
    text('body', 'Text', { maxLength: 240 }),
    line('ctaText', 'Button text', { maxLength: 80 }),
  ];
}

function deckFields(item: StudioItem): StudioField[] {
  const { layout } = item;
  const filled = (key: string) => isPresent(item[key]);
  const subtitle = line('subtitle', 'Subtitle', { maxLength: 240 });
  const fields: StudioField[] = [line('title', 'Title', { required: true, maxLength: 160 })];
  // The PowerPoint file shows a subtitle on every slide that has one.
  const showsSubtitle =
    ['title', 'section', 'big_number', 'cta', 'full_bleed_image'].includes(String(layout)) ||
    filled('subtitle');
  if (showsSubtitle) fields.push(subtitle);

  const bars = Array.isArray(item.chartBars) ? item.chartBars : [];
  if (layout === 'big_number') {
    fields.push(
      line('statValue', 'Number', { maxLength: 32 }),
      line('statLabel', NUMBER_MEANS, { maxLength: 140 }),
    );
  } else if (layout === 'chart' && bars.length > 0) {
    bars.forEach((_, i) => {
      fields.push(
        { path: ['chartBars', i, 'label'], label: `Bar ${i + 1} label`, input: 'line' },
        { path: ['chartBars', i, 'value'], label: `Bar ${i + 1} value`, input: 'number' },
      );
    });
  } else {
    if (layout === 'two_columns') {
      for (const i of [0, 1]) {
        fields.push(
          { path: ['columns', i, 'heading'], label: `Column ${i + 1} heading`, input: 'line' },
          {
            path: ['columns', i, 'bullets'],
            label: `Column ${i + 1} points`,
            input: 'lines',
            hint: ONE_PER_LINE,
          },
        );
      }
    }
    if (layout === 'table') {
      const rows = Array.isArray(item.tableRows) ? item.tableRows : [];
      rows.forEach((row: unknown, r) => {
        if (!Array.isArray(row)) return;
        row.forEach((_, c) => {
          fields.push({
            path: ['tableRows', r, c],
            label: `Table row ${r + 1}, column ${c + 1}`,
            input: 'line',
          });
        });
      });
    }
    // Without columns, the slide falls back to its bullets or its quote.
    const columnsDrawn = layout === 'two_columns' && filled('columns');
    const statementOnly = layout === 'title' || layout === 'section';
    if (layout === 'agenda' || layout === 'bullets' || (filled('bullets') && !columnsDrawn)) {
      fields.push({
        path: ['bullets'],
        label: 'Bullet points',
        input: 'lines',
        hint: ONE_PER_LINE,
      });
    }
    if (
      layout === 'quote' ||
      (filled('quote') && !filled('bullets') && !columnsDrawn && !statementOnly)
    ) {
      fields.push(
        text('quote', 'Quote', { maxLength: 320 }),
        line('attribution', WHO, { maxLength: 120 }),
      );
    }
  }
  fields.push(
    text('speakerNotes', 'Speaker notes', {
      maxLength: 1500,
      hint: 'Only in the PowerPoint file.',
    }),
  );
  return fields;
}

export function readField(item: StudioItem, field: StudioField): string {
  let value: unknown = item;
  for (const key of field.path) {
    value =
      typeof value === 'object' && value !== null
        ? (value as Record<string | number, unknown>)[key]
        : undefined;
  }
  if (Array.isArray(value)) return value.join('\n');
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

/** Keeps the text exactly as typed; `cleanStudioSpec` tidies it for saving. */
export function writeField(item: StudioItem, field: StudioField, value: string): StudioItem {
  const next = field.input === 'lines' ? value.split('\n') : value;
  return setIn(item, field.path, next) as StudioItem;
}

function setIn(target: unknown, path: ReadonlyArray<string | number>, value: unknown): unknown {
  const [key, ...rest] = path;
  if (key === undefined) return value;
  if (typeof key === 'number') {
    const list: unknown[] = Array.isArray(target) ? [...target] : [];
    list[key] = setIn(list[key], rest, value);
    return list;
  }
  const record = typeof target === 'object' && target !== null ? target : {};
  return { ...record, [key]: setIn((record as StudioItem)[key], rest, value) };
}

const LIST_KEYS: Record<StudioKind, string | null> = {
  POST: null,
  CAROUSEL: 'slides',
  STORY: 'frames',
  SLIDES: 'slides',
  REEL: 'scenes',
};

/** The slides, frames or scenes of a spec. A post is its own single item. */
export function studioItems(kind: StudioKind, spec: StudioItem): StudioItem[] {
  const key = LIST_KEYS[kind];
  if (!key) return [spec];
  const list = spec[key];
  return Array.isArray(list) ? (list as StudioItem[]) : [];
}

export function withStudioItem(
  kind: StudioKind,
  spec: StudioItem,
  index: number,
  item: StudioItem,
): StudioItem {
  const key = LIST_KEYS[kind];
  if (!key) return item;
  return { ...spec, [key]: studioItems(kind, spec).map((old, i) => (i === index ? item : old)) };
}

/** What is saved and previewed: no blank lines, and nothing left as an empty text. */
export function cleanStudioSpec(kind: StudioKind, spec: StudioItem): StudioItem {
  const key = LIST_KEYS[kind];
  if (!key) return cleanItem(spec);
  return { ...spec, [key]: studioItems(kind, spec).map(cleanItem) };
}

const cleanLines = (value: unknown): string[] =>
  Array.isArray(value) ? value.map((entry) => String(entry ?? '').trim()).filter(Boolean) : [];

function cleanItem(item: StudioItem): StudioItem {
  const out: StudioItem = {};
  for (const [key, value] of Object.entries(item)) {
    if (key === 'items' || key === 'bullets') {
      out[key] = cleanLines(value);
    } else if (key === 'columns') {
      out[key] = cleanColumns(value);
    } else if (key === 'chartBars' && Array.isArray(value)) {
      out[key] = value.map((bar: StudioItem) => ({ ...bar, value: toNumber(bar.value) }));
    } else if (typeof value !== 'string' || value.trim() !== '' || key === 'voiceover') {
      // A scene may be silent, but it always has a voice-over, even an empty one.
      out[key] = value;
    }
  }
  return out;
}

function cleanColumns(value: unknown): Array<{ heading: string; bullets: string[] }> {
  const columns = Array.from(Array.isArray(value) ? value : [], (raw: unknown) => {
    const column = (typeof raw === 'object' && raw !== null ? raw : {}) as StudioItem;
    return {
      heading: typeof column.heading === 'string' ? column.heading : '',
      bullets: cleanLines(column.bullets),
    };
  });
  // An empty first column stays, or the second would change sides.
  const used = columns.map(({ heading, bullets }) => hasText(heading) || bullets.length > 0);
  return columns.slice(0, used.lastIndexOf(true) + 1);
}

/** Left as typed when it is not a number, so that it is refused and not guessed. */
function toNumber(value: unknown): unknown {
  return typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))
    ? Number(value)
    : value;
}

const ITEM_NAMES: Record<StudioKind, string> = {
  POST: 'Post',
  CAROUSEL: 'Slide',
  STORY: 'Frame',
  SLIDES: 'Slide',
  REEL: 'Scene',
};

export function studioItemName(kind: StudioKind, index: number): string {
  return kind === 'POST' ? ITEM_NAMES.POST : `${ITEM_NAMES[kind]} ${index + 1}`;
}

/** The first thing that would make the server refuse the save, in plain words. */
export function findStudioProblem(
  kind: StudioKind,
  templateId: string,
  spec: StudioItem,
): { index: number; message: string } | null {
  const items = studioItems(kind, spec);
  for (const [index, item] of items.entries()) {
    for (const field of studioFields(kind, templateId, item)) {
      const problem = fieldProblem(field, readField(item, field));
      if (problem) {
        return {
          index,
          message: `${studioItemName(kind, index)}: “${field.label}” ${problem}.`,
        };
      }
    }
  }
  return null;
}

function fieldProblem(field: StudioField, value: string): string | null {
  if (field.required && !hasText(value)) return 'is empty';
  if (field.input === 'number' && (!hasText(value) || !Number.isFinite(Number(value)))) {
    return 'must be a number';
  }
  if (field.input === 'lines') {
    const count = cleanLines(value.split('\n')).length;
    if (field.minLines && count < field.minLines) return `needs at least ${field.minLines} lines`;
    if (field.maxLines && count > field.maxLines) return `can have ${field.maxLines} lines at most`;
  }
  return null;
}
