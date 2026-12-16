import type { TemplateRenderData } from './types';

/**
 * One slide, frame, scene or post as stored in an asset spec. Typed loosely on
 * purpose: the specs live in @scribe/core, and this package must not import it.
 */
export type SpecItem = Record<string, unknown>;

/** The drawable items of a spec, in order. A post is its own single item. */
export function listSpecItems(spec: SpecItem): SpecItem[] {
  for (const key of ['slides', 'frames', 'scenes']) {
    const list = spec[key];
    if (Array.isArray(list)) return list as SpecItem[];
  }
  return [spec];
}

/**
 * Map a spec item to what templates draw. The dashboard preview and the final
 * render both go through here, so what a reviewer approves is what they get.
 */
export function specItemToRenderData(
  item: SpecItem,
  position: { index: number; count: number },
  resolveImage: (imageId: string) => string | null,
): TemplateRenderData {
  const text = (key: string): string | undefined => {
    const value = item[key];
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  };
  const list = <T>(key: string): T[] | undefined => {
    const value = item[key];
    return Array.isArray(value) && value.length > 0 ? (value as T[]) : undefined;
  };
  const imageId = text('imageId');

  return {
    layout: text('layout') ?? text('kind'),
    kicker: text('kicker'),
    headline: text('headline') ?? text('heading') ?? text('title') ?? text('onScreenText'),
    body: text('body') ?? text('subtitle'),
    quote: text('quote'),
    attribution: text('attribution'),
    statValue: text('statValue') ?? text('value'),
    statLabel: text('statLabel') ?? text('label'),
    items: list<string>('items') ?? list<string>('bullets'),
    columns: list('columns'),
    tableRows: list('tableRows'),
    chartBars: list('chartBars'),
    ctaText: text('action') ?? text('ctaText'),
    imageUrl: imageId ? resolveImage(imageId) : null,
    slideIndex: position.index,
    slideCount: position.count,
  };
}
