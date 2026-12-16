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
        message: `${entry.field} text length (${entry.text.length}) exceeds recommended slot budget (${maxSlotChars}).`,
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
      message: `Scheme "${schemeName}" text/background contrast fails WCAG AA 4.5:1.`,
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
          message: `Frame ${idx + 1} duration (${frame.durationSeconds}s) is shorter than minimum reading time (${minDur.toFixed(1)}s for ${words} words).`,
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
            message: `Scene ${idx + 1} duration (${scene.durationSeconds}s) is below reading time (${minDur.toFixed(1)}s).`,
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
        message: `${isRestrictedClaim ? 'Restricted claim' : 'Banned phrase'} detected: "${term}".`,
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
        message: `Possible misspelling "${w}" -> "${suggestion}".`,
      });
    }
  }

  // 5. Required disclaimer
  const disclaimer = input.brandKit.voice.requiredDisclaimer?.trim();
  if (disclaimer && !lowerCorpus.includes(disclaimer.toLowerCase())) {
    issues.push({
      code: 'missing_disclaimer',
      severity: 'warn',
      message: `Required brand disclaimer not found in copy or slides.`,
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
            message: `${entry.field} references unknown factId "${fid}".`,
          });
        }
      }
      if (entry.hasNumericClaim && entry.factIds.length === 0) {
        issues.push({
          code: 'unreferenced_fact',
          severity: 'warn',
          field: entry.field,
          message: `${entry.field} contains a number or quote without referencing a campaign brief factId.`,
        });
      }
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
        message: 'Post is missing alt text.',
      });
    }
  } else if (input.kind === 'CAROUSEL') {
    const car = input.spec as CarouselSpec;
    if (car.altTexts.length < car.slides.length || car.altTexts.some((a) => !a.trim())) {
      issues.push({
        code: 'missing_alt_text',
        severity: 'warn',
        message: `Carousel needs alt text for all ${car.slides.length} slides.`,
      });
    }
  } else if (input.kind === 'SLIDES') {
    const deck = input.spec as SlidesSpec;
    if (deck.altTexts.length < deck.slides.length || deck.altTexts.some((a) => !a.trim())) {
      issues.push({
        code: 'missing_alt_text',
        severity: 'warn',
        message: `Slide deck needs alt text for all ${deck.slides.length} slides.`,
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
        message: `No platform copy written yet for ${profile.label}.`,
      });
      continue;
    }
    if (entry.caption.length > profile.copy.captionMaxChars) {
      issues.push({
        code: 'copy_limit_caption',
        severity: 'fail',
        field: `copy.${profileId}.caption`,
        message: `${profile.label} caption (${entry.caption.length}) exceeds ${profile.copy.captionMaxChars} characters.`,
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
        message: `${profile.label} hashtag count (${entry.hashtags.length}) exceeds ${profile.copy.hashtagsMax}.`,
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
        message: `${profile.label} title exceeds ${profile.copy.titleMaxChars} characters.`,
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
        message: 'Brand logo was omitted from rendered output.',
      });
    }

    if (file.hasVoiceover === false) {
      issues.push({
        code: 'silent_reel',
        severity: 'warn',
        message:
          'This reel has no voice-over. Add a voice provider in Settings, then render it again.',
      });
    }

    if (file.flashEventsPerSecond !== undefined && file.flashEventsPerSecond > 3) {
      issues.push({
        code: 'flashing_wcag',
        severity: 'fail',
        message: `Flash rate (${file.flashEventsPerSecond}/s) exceeds WCAG 2.3.1 maximum (3/s).`,
      });
    }

    if (file.loudnessLufs !== undefined && (file.loudnessLufs < -15 || file.loudnessLufs > -13)) {
      issues.push({
        code: 'loudness',
        severity: 'warn',
        message: `Audio loudness (${file.loudnessLufs.toFixed(1)} LUFS) outside -14 +/- 1 LUFS target.`,
      });
    }

    if (file.maxCaptionOffsetMs !== undefined && file.maxCaptionOffsetMs > 150) {
      issues.push({
        code: 'caption_sync',
        severity: 'warn',
        message: `Caption word timing offset (${file.maxCaptionOffsetMs} ms) exceeds 150 ms tolerance.`,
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
            message: `Text/logo placement infringes platform safe zone (${JSON.stringify(unionSafeZone)}).`,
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
            message: `Video ${file.width}x${file.height} does not match ${profile.label} (${profile.canvas.width}x${profile.canvas.height}).`,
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
            message: `Video duration (${file.durationSeconds}s) out of range for ${profile.label} (${profile.video.minSeconds}-${profile.video.maxSeconds}s).`,
          });
        }
        if (file.bytes > profile.video.maxBytes) {
          issues.push({
            code: 'profile_filesize',
            severity: 'fail',
            message: `Video exceeds ${profile.label} byte limit.`,
          });
        }
      } else if ((file.role === 'slide' || file.role === 'cover') && file.width && file.height) {
        const allowed = [profile.canvas, ...profile.alternateCanvases];
        const okDim = allowed.some((c) => c.width === file.width && c.height === file.height);
        if (!okDim) {
          issues.push({
            code: 'profile_dimensions',
            severity: 'warn',
            message: `Image ${file.width}x${file.height} does not match ${profile.label} canvases.`,
          });
        }
      } else if (file.role === 'pdf' && profile.document) {
        if (file.pages !== undefined && file.pages > profile.document.maxPages) {
          issues.push({
            code: 'profile_pdf_pages',
            severity: 'fail',
            message: `PDF page count (${file.pages}) exceeds ${profile.document.maxPages}.`,
          });
        }
        if (file.bytes > profile.document.maxBytes) {
          issues.push({
            code: 'profile_pdf_size',
            severity: 'fail',
            message: `PDF exceeds ${profile.label} max file size.`,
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
