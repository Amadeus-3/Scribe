import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  CarouselSlideSchema,
  DeckSlideSchema,
  PostSpecSchema,
  ReelSceneSchema,
  StoryFrameSchema,
  defaultBrandKitSnapshot,
  parseAssetSpec,
} from '@scribe/core';
import {
  getTemplate,
  listSpecItems,
  listTemplates,
  specItemToRenderData,
  type SpecItem,
  type TemplateKind,
} from '@scribe/templates';
import {
  cleanStudioSpec,
  findStudioProblem,
  readField,
  studioFields,
  writeField,
  type StudioField,
} from './studio-fields';

/**
 * The studio once wrote keys the schema silently drops, and said "Saved". These
 * tests read the layouts from the real schemas and draw with the real designs,
 * so a new layout or text cannot be forgotten.
 */

interface Case {
  name: string;
  kind: TemplateKind;
  templateId: string;
  item: SpecItem;
}

/** Schema keys that are not words on the artwork. */
const NOT_TEXT = new Set([
  'layout',
  'kind',
  'imageId',
  'factId',
  'factIds',
  'colorScheme',
  'altText',
  'transition',
  'durationSeconds',
]);

const FILLED: Record<string, unknown> = {
  items: ['mark-item1', 'mark-item2'],
  bullets: ['mark-bullet1', 'mark-bullet2'],
  columns: [
    { heading: 'mark-left', bullets: ['mark-left1'] },
    { heading: 'mark-right', bullets: ['mark-right1'] },
  ],
  tableRows: [
    ['mark-r1c1', 'mark-r1c2'],
    ['mark-r2c1', 'mark-r2c2'],
  ],
  chartBars: [
    { label: 'mark-bar1', value: 7001 },
    { label: 'mark-bar2', value: 7002 },
  ],
};
const mark = (key: string): unknown => FILLED[key] ?? `mark-${key}`;

/** An item with everything, one with only what the schema demands, and that plus each extra. */
function variants(base: SpecItem, required: string[], optional: string[]): SpecItem[] {
  const fill = (keys: string[]) => ({
    ...base,
    ...Object.fromEntries(keys.map((key) => [key, mark(key)])),
  });
  return [
    fill([...required, ...optional]),
    fill(required),
    ...optional.map((key) => fill([...required, key])),
  ];
}

function textKeys(shape: Record<string, { isOptional: () => boolean }>) {
  const keys = Object.keys(shape).filter((key) => !NOT_TEXT.has(key));
  return {
    required: keys.filter((key) => !shape[key]?.isOptional()),
    optional: keys.filter((key) => shape[key]?.isOptional()),
  };
}

function cases(): Case[] {
  const out: Case[] = [];
  const add = (
    kind: TemplateKind,
    base: SpecItem,
    shape: Record<string, { isOptional: () => boolean }>,
  ) => {
    const { required, optional } = textKeys(shape);
    for (const { id } of listTemplates({ kind })) {
      variants(base, required, optional).forEach((item) => {
        const keys = Object.keys(item).filter((key) => !NOT_TEXT.has(key));
        const name = `${id} ${String(base.layout ?? base.kind)} [${keys.join(' ')}]`;
        out.push({ name, kind, templateId: id, item });
      });
    }
  };

  for (const layout of PostSpecSchema.shape.layout.removeDefault().options) {
    add('POST', { layout }, PostSpecSchema.shape);
  }
  for (const option of CarouselSlideSchema.options) {
    const layout = option.shape.layout.value;
    const factId = 'factId' in option.shape ? { factId: 'f1' } : {};
    add('CAROUSEL', { layout, ...factId }, option.shape);
  }
  for (const layout of StoryFrameSchema.shape.layout.removeDefault().options) {
    add('STORY', { layout }, StoryFrameSchema.shape);
  }
  for (const layout of DeckSlideSchema.shape.layout.removeDefault().options) {
    add('SLIDES', { layout }, DeckSlideSchema.shape);
  }
  for (const kind of ReelSceneSchema.shape.kind.options) {
    add('REEL', { kind }, ReelSceneSchema.shape);
  }
  return out;
}

const COPIES: Record<TemplateKind, number> = { POST: 1, CAROUSEL: 3, STORY: 1, SLIDES: 5, REEL: 3 };
const LIST_KEY = { CAROUSEL: 'slides', STORY: 'frames', SLIDES: 'slides', REEL: 'scenes' } as const;

function specOf(kind: TemplateKind, item: SpecItem): SpecItem {
  if (kind === 'POST') return item;
  return { [LIST_KEY[kind]]: Array.from({ length: COPIES[kind] }, () => item) };
}

/** What the server would store for this item. */
function save(kind: TemplateKind, item: SpecItem): SpecItem {
  const parsed = parseAssetSpec(kind, cleanStudioSpec(kind, specOf(kind, item)));
  return listSpecItems(parsed as unknown as SpecItem)[0] ?? {};
}

function draw(templateId: string, item: SpecItem): string {
  const template = getTemplate(templateId);
  if (!template) throw new Error(`No template ${templateId}`);
  const kit = defaultBrandKitSnapshot();
  return renderToStaticMarkup(
    createElement(template.component, {
      brand: {
        brandName: 'Acme',
        schemes: kit.palette.schemes,
        headingFont: 'Inter',
        bodyFont: 'Inter',
        cornerRadiusPx: 8,
      },
      scheme: 'light',
      aspectRatio: template.aspectRatios[0] ?? '4:5',
      language: 'en',
      data: specItemToRenderData(item, { index: 0, count: 3 }, () => null),
    }),
  );
}

const sample = (field: StudioField): string => {
  if (field.input === 'number') return '12.5';
  if (field.input === 'lines') return 'First line\nSecond line';
  return 'New words';
};

describe('studio fields', () => {
  const all = cases();

  it('covers every kind and layout', () => {
    expect(new Set(all.map(({ kind }) => kind)).size).toBe(5);
    for (const { name, kind, templateId, item } of all) {
      expect(studioFields(kind, templateId, item).length, name).toBeGreaterThan(0);
    }
  });

  it('keeps every edit when it is saved', () => {
    for (const { name, kind, templateId, item } of all) {
      for (const field of studioFields(kind, templateId, item)) {
        const saved = save(kind, writeField(item, field, sample(field)));
        expect(readField(saved, field), `${name}: ${field.label}`).toBe(sample(field));
      }
    }
  });

  it('lets the person change every text drawn on the artwork', () => {
    for (const { name, kind, templateId, item } of all) {
      const saved = save(kind, item);
      const drawn = draw(templateId, saved).match(/mark-\w+|700[12]/g) ?? [];
      const editable = studioFields(kind, templateId, saved)
        .map((field) => readField(saved, field))
        .join('\n');
      for (const text of new Set(drawn)) {
        expect(editable.split('\n'), `${name}: "${text}" cannot be edited`).toContain(text);
      }
    }
  });

  it('shows no input that changes nothing', () => {
    // Voice-over is heard, not drawn. The PowerPoint file has notes and tables, and
    // shows some texts of a slide that the picture of that slide has no room for.
    const inPowerPointOnly = ({ layout, bullets }: SpecItem, key: string) =>
      ['speakerNotes', 'title', 'subtitle', 'tableRows'].includes(key) ||
      (key === 'bullets' && (layout === 'title' || layout === 'section')) ||
      ((key === 'quote' || key === 'attribution') && Array.isArray(bullets));
    for (const { name, kind, templateId, item } of all) {
      for (const field of studioFields(kind, templateId, item)) {
        const key = String(field.path[0]);
        // A name needs its quote, which is the input just above it.
        if (kind === 'SLIDES' && key === 'attribution' && !item.quote) continue;
        if (key === 'voiceover' || (kind === 'SLIDES' && inPowerPointOnly(item, key))) continue;
        const saved = save(kind, writeField(item, field, sample(field)));
        const shown = sample(field).split('\n')[0] ?? '';
        expect(draw(templateId, saved), `${name}: ${field.label}`).toContain(shown);
      }
    }
  });

  it('allows exactly as many characters as the schema does', () => {
    for (const { name, kind, templateId, item } of all) {
      for (const field of studioFields(kind, templateId, item)) {
        if (!field.maxLength) continue;
        const write = (length: number) => () =>
          save(kind, writeField(item, field, 'x'.repeat(length)));
        expect(write(field.maxLength), `${name}: ${field.label}`).not.toThrow();
        expect(write(field.maxLength + 1), `${name}: ${field.label}`).toThrow();
      }
    }
  });

  it('tells myth and fact apart', () => {
    const labels = studioFields('POST', 'post.tip.v1', { layout: 'myth_vs_fact' }).map(
      (field) => field.label,
    );
    expect(labels.join()).toMatch(/Myth/);
    expect(labels.join()).toMatch(/Fact/);
  });

  it('keeps a field on screen while its text is being retyped', () => {
    const slide = { layout: 'bullets', title: 'T', bullets: ['a'], subtitle: 'Sub' };
    const subtitle = studioFields('SLIDES', 'slides.executive.v1', slide).find(
      ({ path }) => path[0] === 'subtitle',
    );
    if (!subtitle) throw new Error('subtitle should be editable');
    const cleared = writeField(slide, subtitle, '');
    expect(studioFields('SLIDES', 'slides.executive.v1', cleared)).toContainEqual(subtitle);
  });

  it('lets a new line be typed in a list but does not save blank ones', () => {
    const slide = { layout: 'list', heading: 'H', items: ['a', 'b'] };
    const field = studioFields('CAROUSEL', 'carousel.bold-split.v1', slide).find(
      ({ input }) => input === 'lines',
    );
    if (!field) throw new Error('the list should be editable');
    const typing = writeField(slide, field, 'a\nb\n');
    expect(readField(typing, field)).toBe('a\nb\n');
    expect(save('CAROUSEL', typing).items).toEqual(['a', 'b']);
  });

  it('says in plain words what stops a save', () => {
    const problem = (kind: TemplateKind, item: SpecItem) =>
      findStudioProblem(kind, listTemplates({ kind })[0]?.id ?? '', {
        slides: [{ layout: 'hook', headline: 'Fine' }, item],
      });
    expect(problem('CAROUSEL', { layout: 'point', heading: ' ', body: 'B' })).toEqual({
      index: 1,
      message: 'Slide 2: “Heading” is empty.',
    });
    expect(problem('CAROUSEL', { layout: 'list', heading: 'H', items: ['one', ''] })).toEqual({
      index: 1,
      message: 'Slide 2: “List” needs at least 2 lines.',
    });
    expect(problem('CAROUSEL', { layout: 'point', heading: 'H', body: 'B' })).toBeNull();
  });
});
