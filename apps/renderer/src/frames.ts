import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildStandaloneHtmlDocument,
  computeRenderHash,
  type ReelTimeline,
  type RenderContext,
  type StillFrameInput,
  type WordTimestamp,
} from '@scribe/core';
import {
  getCanvasDimensions,
  getTemplate,
  listSpecItems,
  listTemplates,
  specItemToRenderData,
  type AspectRatio,
  type ColorSchemeName,
  type SpecItem,
  type TemplateBrandKit,
  type TemplateRenderData,
} from '@scribe/templates';

const ASPECT_RATIOS: readonly AspectRatio[] = ['4:5', '1:1', '9:16', '16:9'];
const WORDS_PER_CAPTION = 5;

export interface TimedFrame extends StillFrameInput {
  durationMs: number;
}

function toTemplateBrand(context: RenderContext): TemplateBrandKit {
  const { brandKit } = context;
  return {
    brandName: context.brandName,
    handle: brandKit.handles.instagram ?? brandKit.handles.linkedin ?? brandKit.handles.x,
    logoUrl: context.logoDataUri,
    schemes: brandKit.palette.schemes,
    headingFont: brandKit.typography.heading.family,
    bodyFont: brandKit.typography.body.family,
    cornerRadiusPx: brandKit.visualStyle.cornerRadiusPx,
    logoPlacement: brandKit.visualStyle.logoPlacement,
    watermarkEnabled: brandKit.visualStyle.watermarkEnabled,
  };
}

/** Builds the function that turns one frame's data into a standalone page. */
function createFramePainter(context: RenderContext, fontFaceCss: string) {
  const { asset, brandKit } = context;
  const template = getTemplate(asset.templateId) ?? listTemplates({ kind: asset.kind })[0];
  if (!template) throw new Error(`No template can draw a ${asset.kind}.`);

  const aspectRatio = ASPECT_RATIOS.find((ratio) => ratio === asset.aspectRatio) ?? '4:5';
  const { width, height } = getCanvasDimensions(aspectRatio);
  const scheme: ColorSchemeName = 'colorScheme' in asset.spec ? asset.spec.colorScheme : 'light';
  const brand = toTemplateBrand(context);

  return (data: TemplateRenderData, index: number): StillFrameInput => {
    const bodyHtml = renderToStaticMarkup(
      createElement(template.component, {
        brand,
        scheme,
        aspectRatio,
        language: asset.language,
        data,
      }),
    );
    return {
      index,
      width,
      height,
      html: buildStandaloneHtmlDocument({
        bodyHtml,
        width,
        height,
        fontFaceCss,
        title: asset.title,
      }),
      renderHash: computeRenderHash({
        templateId: template.id,
        brandKitVersion: brandKit.version,
        language: asset.language,
        aspectRatio,
        colorScheme: scheme,
        slotSpec: data,
      }),
      ...(data.clipBackdrop ? { transparent: true } : {}),
    };
  };
}

export function buildStillFrames(context: RenderContext, fontFaceCss: string): StillFrameInput[] {
  const paint = createFramePainter(context, fontFaceCss);
  const items = listSpecItems(context.asset.spec as unknown as SpecItem);
  return items.map((item, index) =>
    paint(
      specItemToRenderData(
        item,
        { index, count: items.length },
        (id) => context.images[id] ?? null,
      ),
      index,
    ),
  );
}

/**
 * Frames of a reel: one picture per spoken word, so the caption highlight moves
 * with the voice. Durations always add up to exactly the timeline's length.
 */
export function buildReelFrames(
  context: RenderContext,
  timeline: ReelTimeline,
  fontFaceCss: string,
  /** Scenes with a clip playing behind them. */
  clipScenes: ReadonlySet<number> = new Set(),
): TimedFrame[] {
  const paint = createFramePainter(context, fontFaceCss);
  const items = listSpecItems(context.asset.spec as unknown as SpecItem);
  const captions =
    'captionsStyle' in context.asset.spec ? context.asset.spec.captionsStyle : 'none';
  const frames: TimedFrame[] = [];

  timeline.scenes.forEach((scene, sceneIndex) => {
    const base = specItemToRenderData(
      items[sceneIndex] ?? {},
      { index: sceneIndex, count: timeline.scenes.length },
      (id) => context.images[id] ?? null,
    );
    for (const segment of captionSegments(scene.words, scene.startMs, scene.endMs, captions)) {
      frames.push({
        ...paint(
          {
            ...base,
            ...(clipScenes.has(sceneIndex) ? { clipBackdrop: true } : {}),
            progressPct: Math.round((segment.startMs / timeline.totalDurationMs) * 100),
            captionWords: segment.words,
          },
          frames.length,
        ),
        durationMs: segment.endMs - segment.startMs,
      });
    }
  });
  return frames;
}

interface CaptionSegment {
  startMs: number;
  endMs: number;
  words?: Array<{ word: string; active: boolean }>;
}

export function captionSegments(
  words: readonly WordTimestamp[],
  sceneStartMs: number,
  sceneEndMs: number,
  style: 'word_highlight' | 'line' | 'none',
): CaptionSegment[] {
  if (style === 'none' || words.length === 0) return [{ startMs: sceneStartMs, endMs: sceneEndMs }];

  const step = style === 'line' ? WORDS_PER_CAPTION : 1;
  const segments: CaptionSegment[] = [];
  for (let i = 0; i < words.length; i += step) {
    const startMs = i === 0 ? sceneStartMs : (words[i]?.startMs ?? sceneStartMs);
    const endMs = Math.min(words[i + step]?.startMs ?? sceneEndMs, sceneEndMs);
    if (endMs <= startMs) continue;
    const lineStart = Math.floor(i / WORDS_PER_CAPTION) * WORDS_PER_CAPTION;
    segments.push({
      startMs,
      endMs,
      words: words.slice(lineStart, lineStart + WORDS_PER_CAPTION).map(({ word }, offset) => ({
        word,
        active: style === 'word_highlight' && lineStart + offset === i,
      })),
    });
  }
  return segments;
}
