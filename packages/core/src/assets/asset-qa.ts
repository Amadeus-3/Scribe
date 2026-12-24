import type { AssetKind } from '@prisma/client';
import { COMMON_MISSPELLINGS } from '../seo/common-misspellings';
import { getFormatProfile, computeUnionSafeZone } from '../formats/profiles';
import type { BrandKitSnapshot } from '../brand/schemas';
import { contrastRatio } from '../brand/palette';
import {
  AssetQaReportSchema,
  type AnyAssetSpec,
  type AssetQaReport,
  type CarouselSpec,
  type PlatformCopy,
  type PostSpec,
  type ReelSpec,
  type SlidesSpec,
  type StorySpec,
} from './specs';

export interface RenderedFileInspection {
  role: 'slide' | 'cover' | 'pdf' | 'final_video' | 'preview';
  width?: number;
  height?: number;
  bytes: number;
  durationSeconds?: number;
  fps?: number;
  codec?: string;
  pages?: number;
  loudnessLufs?: number;
  maxCaptionOffsetMs?: number;
  flashEventsPerSecond?: number;
  placementBoxes?: Array<{ top: number; left: number; width: number; height: number }>;
  logoRendered?: boolean;
  hasVoiceover?: boolean;
}

export interface EvaluateAssetQaInput {
  kind: AssetKind;
  spec: AnyAssetSpec;
  copy: PlatformCopy;
  formatProfiles: string[];
  brandKit: BrandKitSnapshot;
  briefFacts?: ReadonlyArray<{ id: string; claim: string }>;
  doNotSay?: ReadonlyArray<string>;
  renderedFiles?: ReadonlyArray<RenderedFileInspection>;
  maxCharsPerSlot?: number;
}

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

function collectSpecTexts(
  kind: AssetKind,
  spec: AnyAssetSpec,
): Array<{ field: string; text: string; factIds: string[]; hasNumericClaim: boolean }> {
  const out: Array<{ field: string; text: string; factIds: string[]; hasNumericClaim: boolean }> =
    [];
  const hasNum = (s: string) => /\d/.test(s) || /["“”]/.test(s);

  if (kind === 'POST') {
    const s = spec as PostSpec;
    const text = [s.kicker, s.headline, s.body, s.quote, s.attribution, s.statValue, s.statLabel]
      .filter(Boolean)
      .join(' ');
    out.push({
      field: 'post',
      text,
      factIds: s.factIds,
      hasNumericClaim: hasNum(text) || s.layout === 'stat',
    });
    return out;
  }

  if (kind === 'CAROUSEL') {
    const s = spec as CarouselSpec;
    s.slides.forEach((slide, idx) => {
      let text = '';
      let factIds: string[] = [];
      if (slide.layout === 'hook') {
        text = `${slide.kicker ?? ''} ${slide.headline}`;
        factIds = slide.factIds;
      } else if (slide.layout === 'point') {
        text = `${slide.heading} ${slide.body}`;
        factIds = slide.factIds;
      } else if (slide.layout === 'stat') {
        text = `${slide.value} ${slide.label}`;
        factIds = [slide.factId];
      } else if (slide.layout === 'quote') {
        text = `${slide.quote} ${slide.attribution}`;
        factIds = [slide.factId];
      } else if (slide.layout === 'list') {
        text = `${slide.heading} ${slide.items.join(' ')}`;
        factIds = slide.factIds;
      } else {
        text = `${slide.headline} ${slide.action}`;
      }
      out.push({
        field: `slides[${idx}]`,
        text,
        factIds,
        hasNumericClaim: hasNum(text),
      });
    });
    return out;
  }

  if (kind === 'STORY') {
    const s = spec as StorySpec;
    s.frames.forEach((frame, idx) => {
      const text = [frame.kicker, frame.headline, frame.body, frame.ctaText]
        .filter(Boolean)
        .join(' ');
      out.push({
        field: `frames[${idx}]`,
        text,
        factIds: frame.factIds,
        hasNumericClaim: hasNum(text),
      });
    });
    return out;
  }

  if (kind === 'SLIDES') {
    const s = spec as SlidesSpec;
    s.slides.forEach((slide, idx) => {
      const text = [
        slide.title,
        slide.subtitle,
        ...slide.bullets,
        slide.statValue,
        slide.statLabel,
        slide.quote,
        slide.attribution,
        slide.speakerNotes,
      ]
        .filter(Boolean)
        .join(' ');
      out.push({
        field: `slides[${idx}]`,
        text,
        factIds: slide.factIds,
        hasNumericClaim: hasNum(text),
      });
    });
    return out;
  }

  const s = spec as ReelSpec;
  s.scenes.forEach((scene, idx) => {
    const text = `${scene.onScreenText} ${scene.voiceover}`;
    out.push({
      field: `scenes[${idx}]`,
      text,
      factIds: scene.factIds,
      hasNumericClaim: hasNum(text),
    });
  });
  return out;
}

// Statistic-like claims, used only when the brand has no approved facts to trace numbers to.
// The rules are deliberately narrow: plain small integers ("3 tips", "Step 1 of 5", "1."),
// slide counters ("2/7") and years never match, so the warning keeps its signal.
const SMALL_NUMBER_WORDS = 'one|two|three|four|five|six|seven|eight|nine|ten';
const AMOUNT = String.raw`\d+(?:[.,]\d+)*`;
const SCALE = String.raw`(?:k|thousand|million|billion|trillion|bn)`;
const YEAR = /^(?:19|20)\d{2}$/;

const STATISTIC_RULES: ReadonlyArray<{ re: RegExp; keep?: (match: string) => boolean }> = [
  // Money with a currency sign: "$150", "€1,200", "£2.5m"
  { re: new RegExp(String.raw`[$€£¥₹]\s?${AMOUNT}(?:\s?(?:${SCALE}|m)\b)?`, 'gi') },
  // Money with a currency word: "500 dollars", "1,200 EUR", "300 dirhams"
  {
    re: new RegExp(
      String.raw`\b${AMOUNT}\s?(?:${SCALE}\s?)?(?:usd|eur|gbp|dollars?|euros?|pounds|dirhams?)\b`,
      'gi',
    ),
  },
  // Percentages: "94%", "12.5 percent"
  { re: /\b\d+(?:[.,]\d+)?\s?(?:%|percent\b|per\s?cent\b)/gi },
  // Ratios of people or things: "3 out of 5", "1 in 4", "nine in ten", "1 in every 3"
  {
    re: new RegExp(
      String.raw`\b(?:\d+|${SMALL_NUMBER_WORDS})\s+(?:out\s+of|in)\s+(?:every\s+)?(?:\d+|two|three|four|five|six|seven|eight|nine|ten|a\s+hundred|hundred|a\s+thousand|thousand)\b(?!\s+(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?|steps?)\b)`,
      'gi',
    ),
    // "launched 1 in 2026" is a date, not a ratio
    keep: (m) => !YEAR.test(m.split(/\s+/).pop() ?? ''),
  },
  // Multipliers: "10x more likely", "3× faster" (but not dimensions like "3x3")
  { re: /\b\d+(?:\.\d+)?\s?[x×](?![a-z0-9])/gi },
  // Large numbers with a scale word: "2.5 million", "40k"
  {
    re: new RegExp(String.raw`\b\d+(?:[.,]\d+)?\s?${SCALE}\b`, 'gi'),
    // Retirement account names, not quantities
    keep: (m) => !/^(?:401|403|457)\s?k$/i.test(m),
  },
  // Grouped thousands: "10,000"
  { re: /\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g },
  // Bare numbers of four or more digits, other than years: "1500 users"
  { re: /(?<![#:/.,\d-])\b\d{4,}(?:\.\d+)?\b/g, keep: (m) => !YEAR.test(m) },
];

/** Returns the statistic-like numbers in `text` (percentages, money, ratios, large figures). */
export function findStatisticLikeNumbers(text: string): string[] {
  const hits: Array<{ start: number; end: number; text: string }> = [];
  for (const rule of STATISTIC_RULES) {
    for (const m of text.matchAll(rule.re)) {
      const matched = m[0].trim();
      if (rule.keep && !rule.keep(matched)) continue;
      const start = m.index ?? 0;
      hits.push({ start, end: start + m[0].length, text: matched });
    }
  }
  // Several rules can match the same figure ("$10,000"): keep the earliest, longest span.
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: string[] = [];
  let lastEnd = -1;
  for (const hit of hits) {
    if (hit.start < lastEnd) continue;
    kept.push(hit.text);
    lastEnd = hit.end;
  }
  return [...new Set(kept)];
}

function describeNumbers(numbers: string[]): string {
  const shown = numbers.slice(0, 3).map((n) => `"${n}"`);
  const more = numbers.length - shown.length;
  return more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(', ');
}

const PLACE_NAMES: Record<string, string> = { slides: 'Slide', frames: 'Frame', scenes: 'Scene' };

/** "slides[0]" as the reviewer knows it: "Slide 1". */
function describePlace(field: string): string {
  const item = /^(\w+)\[(\d+)\]$/.exec(field);
  if (item) return `${PLACE_NAMES[item[1] ?? ''] ?? 'Item'} ${Number(item[2]) + 1}`;
  if (field.startsWith('copy.')) {
    const profile = getFormatProfile(field.slice('copy.'.length));
    return profile ? `The caption for ${profile.label}` : 'The caption';
  }
  return 'The post';
}

export function evaluateAssetQa(input: EvaluateAssetQaInput): AssetQaReport {
  const issues: Array<{
    code: string;
    severity: 'info' | 'warn' | 'fail';
    message: string;
    field?: string;
  }> = [];
  const textEntries = collectSpecTexts(input.kind, input.spec);
  const allCopyText = Object.values(input.copy)
    .map((c) =>
      [c.title, c.caption, c.description, c.firstComment, ...(c.hashtags ?? [])]
        .filter(Boolean)
        .join(' '),
    )
    .join(' ');

  // 1. Text overflow heuristic against template slot capacity
  const maxSlotChars = input.maxCharsPerSlot ?? 450;
  for (const entry of textEntries) {
    if (entry.text.length > maxSlotChars) {
      issues.push({
        code: 'text_overflow',
        severity: 'warn',
        field: entry.field,
        message: `${describePlace(entry.field)} has a lot of text (${entry.text.length} characters). Keep it under ${maxSlotChars}, or it may not fit.`,
      });
    }
  }

  // 2. Contrast verification on active color scheme
  const schemeName = 'colorScheme' in input.spec ? input.spec.colorScheme : 'light';
  const activeScheme = input.brandKit.palette.schemes[schemeName];
  if (contrastRatio(activeScheme.text, activeScheme.background) < 4.5) {
    issues.push({
      code: 'contrast_aa',
      severity: 'fail',
      message: `The text is hard to read on its background in the "${schemeName}" colors. Change them in the brand kit.`,
    });
  }

  // 3. Reading time for Story / Reel
  if (input.kind === 'STORY') {
    const story = input.spec as StorySpec;
    story.frames.forEach((frame, idx) => {
      const words = wordCount([frame.headline, frame.body].filter(Boolean).join(' '));
      const minDur = Math.max(1.5, words / 3);
      if (frame.durationSeconds < minDur) {
        issues.push({
          code: 'reading_time',
          severity: 'warn',
          field: `frames[${idx}]`,
          message: `Frame ${idx + 1} is shown for ${frame.durationSeconds}s, but reading it takes about ${minDur.toFixed(1)}s.`,
        });
      }
    });
  } else if (input.kind === 'REEL') {
    const reel = input.spec as ReelSpec;
    reel.scenes.forEach((scene, idx) => {
      if (scene.durationSeconds !== undefined) {
        const words = wordCount(scene.onScreenText);
        const minDur = Math.max(1.5, words / 3);
        if (scene.durationSeconds < minDur) {
          issues.push({
            code: 'reading_time',
            severity: 'warn',
            field: `scenes[${idx}]`,
            message: `Scene ${idx + 1} is shown for ${scene.durationSeconds}s, but reading it takes about ${minDur.toFixed(1)}s.`,
          });
        }
      }
    });
  }

  // 4. Banned phrases, restricted claims, spelling
  const restricted = [
    ...input.brandKit.context.restrictedClaims,
    ...input.brandKit.voice.bannedPhrases,
    ...(input.doNotSay ?? []),
  ].filter((s) => s.trim().length > 0);

  const combinedCorpus = `${textEntries.map((t) => t.text).join('\n')}\n${allCopyText}`;
  const lowerCorpus = combinedCorpus.toLowerCase();

  for (const term of restricted) {
    if (lowerCorpus.includes(term.toLowerCase())) {
      const isRestrictedClaim = input.brandKit.context.restrictedClaims.some(
        (r) => r.toLowerCase() === term.toLowerCase(),
      );
      issues.push({
        code: isRestrictedClaim ? 'restricted_claim' : 'banned_phrase',
        severity: isRestrictedClaim ? 'fail' : 'warn',
        message: `Contains a ${isRestrictedClaim ? 'claim' : 'phrase'} this brand must not use: "${term}".`,
      });
    }
  }

  const wordsInCorpus = lowerCorpus.match(/[a-z']+/g) ?? [];
  for (const w of wordsInCorpus) {
    if (Object.prototype.hasOwnProperty.call(COMMON_MISSPELLINGS, w)) {
      const suggestion = COMMON_MISSPELLINGS[w];
      issues.push({
        code: 'spelling',
        severity: 'warn',
        message: `Possible spelling mistake: "${w}". Did you mean "${suggestion}"?`,
      });
    }
  }

  // 5. Required disclaimer
  const disclaimer = input.brandKit.voice.requiredDisclaimer?.trim();
  if (disclaimer && !lowerCorpus.includes(disclaimer.toLowerCase())) {
    issues.push({
      code: 'missing_disclaimer',
      severity: 'warn',
      message: `The disclaimer this brand requires is missing.`,
    });
  }

  // 6. Facts traceability (Plan §8.2 & §8.8)
  if (input.briefFacts && input.briefFacts.length > 0) {
    const validIds = new Set(input.briefFacts.map((f) => f.id));
    for (const entry of textEntries) {
      for (const fid of entry.factIds) {
        if (!validIds.has(fid)) {
          issues.push({
            code: 'unknown_fact_id',
            severity: 'warn',
            field: entry.field,
            message: `${describePlace(entry.field)} relies on a fact that is not in the campaign brief. Check it.`,
          });
        }
      }
      if (entry.hasNumericClaim && entry.factIds.length === 0) {
        issues.push({
          code: 'unreferenced_fact',
          severity: 'warn',
          field: entry.field,
          message: `${describePlace(entry.field)} has a number or quote that is not linked to a fact in the campaign brief. Check it is correct.`,
        });
      }
    }
  } else {
    // No approved facts (the normal case for a new client): models still invent figures,
    // so any statistic-like number must reach the reviewer as something to check.
    const sources: Array<{ field: string; text: string }> = [
      ...textEntries.map((e) => ({ field: e.field, text: e.text })),
      ...Object.entries(input.copy).map(([profileId, c]) => ({
        field: `copy.${profileId}`,
        // Hashtags are left out: "#2026goals" or "#401k" are not claims.
        text: [c.title, c.caption, c.description, c.firstComment].filter(Boolean).join('\n'),
      })),
    ];
    for (const source of sources) {
      const numbers = findStatisticLikeNumbers(source.text);
      if (numbers.length === 0) continue;
      issues.push({
        code: 'unsourced_number',
        severity: 'warn',
        field: source.field,
        message: `${describePlace(source.field)} states ${describeNumbers(numbers)}, but this brand has no approved facts to back it. Check each number is correct and sourced, or remove it.`,
      });
    }
  }

  // 7. Alt text checks (Post, Carousel, Slides)
  if (input.kind === 'POST') {
    const post = input.spec as PostSpec;
    const hasAlt =
      post.altText.trim().length > 0 ||
      Object.values(input.copy).some((c) => Boolean(c.altText?.trim()));
    if (!hasAlt) {
      issues.push({
        code: 'missing_alt_text',
        severity: 'warn',
        message: 'The post has no description for people who cannot see it (alt text).',
      });
    }
  } else if (input.kind === 'CAROUSEL') {
    const car = input.spec as CarouselSpec;
    if (car.altTexts.length < car.slides.length || car.altTexts.some((a) => !a.trim())) {
      issues.push({
        code: 'missing_alt_text',
        severity: 'warn',
        message: `Some of the ${car.slides.length} slides have no description for people who cannot see them (alt text).`,
      });
    }
  } else if (input.kind === 'SLIDES') {
    const deck = input.spec as SlidesSpec;
    if (deck.altTexts.length < deck.slides.length || deck.altTexts.some((a) => !a.trim())) {
      issues.push({
        code: 'missing_alt_text',
        severity: 'warn',
        message: `Some of the ${deck.slides.length} slides have no description for people who cannot see them (alt text).`,
      });
    }
  }

  // 8. Platform copy limits per target format profile
  for (const profileId of input.formatProfiles) {
    const profile = getFormatProfile(profileId);
    if (!profile) continue;
    const entry = input.copy[profileId];
    if (!entry) {
      issues.push({
        code: 'missing_platform_copy',
        severity: 'info',
        field: `copy.${profileId}`,
        message: `There is no caption yet for ${profile.label}.`,
      });
      continue;
    }
    if (entry.caption.length > profile.copy.captionMaxChars) {
      issues.push({
        code: 'copy_limit_caption',
        severity: 'fail',
        field: `copy.${profileId}.caption`,
        message: `The caption for ${profile.label} has ${entry.caption.length} characters. The limit is ${profile.copy.captionMaxChars}.`,
      });
    }
    if (
      profile.copy.hashtagsMax !== undefined &&
      entry.hashtags.length > profile.copy.hashtagsMax
    ) {
      issues.push({
        code: 'copy_limit_hashtags',
        severity: 'warn',
        field: `copy.${profileId}.hashtags`,
        message: `${profile.label} has ${entry.hashtags.length} hashtags. The limit is ${profile.copy.hashtagsMax}.`,
      });
    }
    if (
      profile.copy.titleMaxChars !== undefined &&
      entry.title &&
      entry.title.length > profile.copy.titleMaxChars
    ) {
      issues.push({
        code: 'copy_limit_title',
        severity: 'fail',
        field: `copy.${profileId}.title`,
        message: `The title for ${profile.label} is longer than ${profile.copy.titleMaxChars} characters.`,
      });
    }
  }

  // 9. Rendered output inspections (file size, dimensions, safe zones, loudness, caption sync, flashing)
  const unionSafeZone = computeUnionSafeZone(input.formatProfiles);
  for (const file of input.renderedFiles ?? []) {
    if (file.logoRendered === false) {
      issues.push({
        code: 'logo_missing',
        severity: 'warn',
        message: 'The brand logo is not on the finished files.',
      });
    }

    if (file.hasVoiceover === false) {
      issues.push({
        code: 'silent_reel',
        severity: 'warn',
        message: 'This reel has no voice-over. Choose a voice in Settings, then draw it again.',
      });
    }

    if (file.flashEventsPerSecond !== undefined && file.flashEventsPerSecond > 3) {
      issues.push({
        code: 'flashing_wcag',
        severity: 'fail',
        message: `This flashes ${file.flashEventsPerSecond} times a second. More than 3 can cause seizures.`,
      });
    }

    if (file.loudnessLufs !== undefined && (file.loudnessLufs < -15 || file.loudnessLufs > -13)) {
      issues.push({
        code: 'loudness',
        severity: 'warn',
        message: `The sound is too ${file.loudnessLufs < -15 ? 'quiet' : 'loud'} (${file.loudnessLufs.toFixed(1)} LUFS, platforms expect about -14).`,
      });
    }

    if (file.maxCaptionOffsetMs !== undefined && file.maxCaptionOffsetMs > 150) {
      issues.push({
        code: 'caption_sync',
        severity: 'warn',
        message: `The captions are out of step with the voice by up to ${file.maxCaptionOffsetMs} ms.`,
      });
    }

    if (
      (input.kind === 'STORY' || input.kind === 'REEL') &&
      file.placementBoxes &&
      file.width &&
      file.height
    ) {
      for (const box of file.placementBoxes) {
        const rightGap = file.width - (box.left + box.width);
        const bottomGap = file.height - (box.top + box.height);
        if (
          box.top < unionSafeZone.top ||
          box.left < unionSafeZone.left ||
          rightGap < unionSafeZone.right ||
          bottomGap < unionSafeZone.bottom
        ) {
          issues.push({
            code: 'safe_zone_violation',
            severity: 'warn',
            message: `Some text or the logo sits where the app’s own buttons will cover it.`,
          });
        }
      }
    }

    for (const profileId of input.formatProfiles) {
      const profile = getFormatProfile(profileId);
      if (!profile) continue;

      if (file.role === 'final_video' && profile.video) {
        if (file.width !== profile.canvas.width || file.height !== profile.canvas.height) {
          issues.push({
            code: 'profile_dimensions',
            severity: 'fail',
            message: `The video is ${file.width}x${file.height}, but ${profile.label} needs ${profile.canvas.width}x${profile.canvas.height}.`,
          });
        }
        if (
          file.durationSeconds !== undefined &&
          (file.durationSeconds < profile.video.minSeconds ||
            file.durationSeconds > profile.video.maxSeconds)
        ) {
          issues.push({
            code: 'profile_duration',
            severity: 'fail',
            message: `The video lasts ${file.durationSeconds}s. ${profile.label} accepts ${profile.video.minSeconds} to ${profile.video.maxSeconds}s.`,
          });
        }
        if (file.bytes > profile.video.maxBytes) {
          issues.push({
            code: 'profile_filesize',
            severity: 'fail',
            message: `The video file is too big for ${profile.label}.`,
          });
        }
      } else if ((file.role === 'slide' || file.role === 'cover') && file.width && file.height) {
        const allowed = [profile.canvas, ...profile.alternateCanvases];
        const okDim = allowed.some((c) => c.width === file.width && c.height === file.height);
        if (!okDim) {
          issues.push({
            code: 'profile_dimensions',
            severity: 'warn',
            message: `The image is ${file.width}x${file.height}, which is not a usual size for ${profile.label}.`,
          });
        }
      } else if (file.role === 'pdf' && profile.document) {
        if (file.pages !== undefined && file.pages > profile.document.maxPages) {
          issues.push({
            code: 'profile_pdf_pages',
            severity: 'fail',
            message: `The PDF has ${file.pages} pages. The limit is ${profile.document.maxPages}.`,
          });
        }
        if (file.bytes > profile.document.maxBytes) {
          issues.push({
            code: 'profile_pdf_size',
            severity: 'fail',
            message: `The PDF file is too big for ${profile.label}.`,
          });
        }
      }
    }
  }

  const hasFail = issues.some((i) => i.severity === 'fail');
  const hasWarn = issues.some((i) => i.severity === 'warn');

  return AssetQaReportSchema.parse({
    checkedAt: new Date().toISOString(),
    overall: hasFail ? 'fail' : hasWarn ? 'warn' : 'pass',
    issues,
  });
}
