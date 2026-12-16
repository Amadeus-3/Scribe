import type { TemplateSlotSpec } from './types';

export interface TextFitResult {
  fittedFontPx: number;
  estimatedLines: number;
  overflow: boolean;
  charCount: number;
}

/**
 * Estimate wrapped line count for a given font size and box width. Uses a
 * conservative average glyph width (~0.56em for Latin, ~0.52em for Arabic) so
 * deterministic QA catches overflows before Chromium layout.
 */
export function estimateWrappedLines(
  text: string,
  fontPx: number,
  boxWidthPx: number,
): number {
  const clean = text.trim();
  if (!clean) return 0;
  const avgGlyphPx = Math.max(4, fontPx * 0.56);
  const charsPerLine = Math.max(4, Math.floor(boxWidthPx / avgGlyphPx));

  let lines = 0;
  for (const paragraph of clean.split(/\r?\n/)) {
    const words = paragraph.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines += 1;
      continue;
    }
    let currentLen = 0;
    let paraLines = 1;
    for (const word of words) {
      if (currentLen === 0) {
        if (word.length > charsPerLine) {
          paraLines += Math.ceil(word.length / charsPerLine) - 1;
          currentLen = word.length % charsPerLine || charsPerLine;
        } else {
          currentLen = word.length;
        }
      } else if (currentLen + 1 + word.length <= charsPerLine) {
        currentLen += 1 + word.length;
      } else {
        paraLines += 1;
        currentLen = word.length > charsPerLine ? (word.length % charsPerLine || charsPerLine) : word.length;
      }
    }
    lines += paraLines;
  }

  return lines;
}

/**
 * Deterministic slot fitter: shrinks fontPx down to `minFontPx` until text
 * fits within `maxLines` and flags `overflow: true` if it still exceeds limits.
 */
export function fitTextSlot(text: string, slot: TemplateSlotSpec): TextFitResult {
  const trimmed = text.trim();
  const charCount = trimmed.length;

  for (let fontPx = slot.maxFontPx; fontPx >= slot.minFontPx; fontPx -= 2) {
    const estimatedLines = estimateWrappedLines(trimmed, fontPx, slot.boxWidthPx);
    if (estimatedLines <= slot.maxLines && charCount <= slot.maxChars) {
      return {
        fittedFontPx: fontPx,
        estimatedLines,
        overflow: false,
        charCount,
      };
    }
  }

  const minLines = estimateWrappedLines(trimmed, slot.minFontPx, slot.boxWidthPx);
  return {
    fittedFontPx: slot.minFontPx,
    estimatedLines: minLines,
    overflow: charCount > slot.maxChars || minLines > slot.maxLines,
    charCount,
  };
}
