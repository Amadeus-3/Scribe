import { AssetKind } from '@prisma/client';
import { z } from 'zod';

export const AssetKindSchema = z.nativeEnum(AssetKind);

export const CanvasSizeSchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});

export const SafeZoneSchema = z.object({
  top: z.number().int().nonnegative(),
  bottom: z.number().int().nonnegative(),
  left: z.number().int().nonnegative(),
  right: z.number().int().nonnegative(),
});
export type SafeZone = z.infer<typeof SafeZoneSchema>;

export const FormatProfileSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  platform: z.string().min(1),
  kinds: z.array(AssetKindSchema).min(1),
  canvas: CanvasSizeSchema,
  alternateCanvases: z.array(CanvasSizeSchema).default([]),
  video: z
    .object({
      minSeconds: z.number().positive(),
      maxSeconds: z.number().positive(),
      fps: z.number().int().positive(),
      codec: z.string().min(1),
      container: z.string().min(1),
      maxBytes: z.number().int().positive(),
    })
    .optional(),
  document: z
    .object({
      type: z.literal('pdf'),
      maxPages: z.number().int().positive(),
      maxBytes: z.number().int().positive(),
    })
    .optional(),
  maxItems: z.number().int().positive().optional(),
  safeZone: SafeZoneSchema,
  copy: z.object({
    captionMaxChars: z.number().int().positive(),
    hashtagsMax: z.number().int().nonnegative().optional(),
    firstCommentMaxChars: z.number().int().positive().optional(),
    titleMaxChars: z.number().int().positive().optional(),
    descriptionMaxChars: z.number().int().positive().optional(),
  }),
  verifiedAt: z.string().date(),
});
export type FormatProfile = z.infer<typeof FormatProfileSchema>;

const RAW_PROFILES: FormatProfile[] = [
  {
    id: 'instagram_feed',
    label: 'Instagram Feed Post',
    platform: 'instagram',
    kinds: ['POST'],
    canvas: { width: 1080, height: 1350 },
    alternateCanvases: [{ width: 1080, height: 1080 }],
    safeZone: { top: 40, bottom: 40, left: 40, right: 40 },
    copy: {
      captionMaxChars: 2200,
      hashtagsMax: 30,
      firstCommentMaxChars: 2200,
    },
    verifiedAt: '2026-12-13',
  },
  {
    id: 'instagram_carousel',
    label: 'Instagram Carousel',
    platform: 'instagram',
    kinds: ['CAROUSEL'],
    canvas: { width: 1080, height: 1350 },
    alternateCanvases: [{ width: 1080, height: 1080 }],
    maxItems: 10,
    safeZone: { top: 48, bottom: 80, left: 48, right: 48 },
    copy: {
      captionMaxChars: 2200,
      hashtagsMax: 30,
      firstCommentMaxChars: 2200,
    },
    verifiedAt: '2026-12-13',
  },
  {
    id: 'instagram_story',
    label: 'Instagram Story',
    platform: 'instagram',
    kinds: ['STORY'],
    canvas: { width: 1080, height: 1920 },
    alternateCanvases: [],
    maxItems: 5,
    safeZone: { top: 250, bottom: 250, left: 60, right: 60 },
    copy: {
      captionMaxChars: 250,
    },
    verifiedAt: '2026-12-13',
  },
  {
    id: 'instagram_reel',
    label: 'Instagram Reel',
    platform: 'instagram',
    kinds: ['REEL'],
    canvas: { width: 1080, height: 1920 },
    alternateCanvases: [],
    video: {
      minSeconds: 3,
      maxSeconds: 90,
      fps: 30,
      codec: 'h264',
      container: 'mp4',
      maxBytes: 100 * 1024 * 1024,
    },
    safeZone: { top: 220, bottom: 380, left: 60, right: 120 },
    copy: {
      captionMaxChars: 2200,
      hashtagsMax: 30,
      firstCommentMaxChars: 2200,
    },
    verifiedAt: '2026-12-13',
  },
  {
    id: 'tiktok',
    label: 'TikTok Vertical Video',
    platform: 'tiktok',
    kinds: ['REEL'],
    canvas: { width: 1080, height: 1920 },
    alternateCanvases: [],
    video: {
      minSeconds: 3,
      maxSeconds: 180,
      fps: 30,
      codec: 'h264',
      container: 'mp4',
      maxBytes: 287 * 1024 * 1024,
    },
    safeZone: { top: 150, bottom: 420, left: 60, right: 140 },
    copy: {
      captionMaxChars: 2200,
      hashtagsMax: 15,
    },
    verifiedAt: '2026-12-13',
  },
  {
    id: 'youtube_short',
    label: 'YouTube Short',
    platform: 'youtube',
    kinds: ['REEL'],
    canvas: { width: 1080, height: 1920 },
    alternateCanvases: [],
    video: {
      minSeconds: 1,
      maxSeconds: 60,
      fps: 30,
      codec: 'h264',
      container: 'mp4',
      maxBytes: 256 * 1024 * 1024,
    },
    safeZone: { top: 140, bottom: 340, left: 60, right: 120 },
    copy: {
      captionMaxChars: 5000,
      hashtagsMax: 15,
      titleMaxChars: 100,
      descriptionMaxChars: 5000,
    },
    verifiedAt: '2026-12-13',
  },
  {
    id: 'linkedin_document',
    label: 'LinkedIn Document Carousel',
    platform: 'linkedin',
    kinds: ['CAROUSEL', 'SLIDES'],
    canvas: { width: 1080, height: 1350 },
    alternateCanvases: [{ width: 1920, height: 1080 }],
    document: {
      type: 'pdf',
      maxPages: 300,
      maxBytes: 100 * 1024 * 1024,
    },
    maxItems: 20,
    safeZone: { top: 48, bottom: 64, left: 48, right: 48 },
    copy: {
      captionMaxChars: 3000,
      hashtagsMax: 10,
      titleMaxChars: 255,
    },
    verifiedAt: '2026-12-13',
  },
  {
    id: 'linkedin_image',
    label: 'LinkedIn Single Image',
    platform: 'linkedin',
    kinds: ['POST'],
    canvas: { width: 1200, height: 627 },
    alternateCanvases: [
      { width: 1080, height: 1350 },
      { width: 1080, height: 1080 },
    ],
    safeZone: { top: 32, bottom: 32, left: 32, right: 32 },
    copy: {
      captionMaxChars: 3000,
      hashtagsMax: 10,
    },
    verifiedAt: '2026-12-13',
  },
  {
    id: 'facebook_feed',
    label: 'Facebook Feed Post',
    platform: 'facebook',
    kinds: ['POST', 'CAROUSEL'],
    canvas: { width: 1080, height: 1350 },
    alternateCanvases: [{ width: 1080, height: 1080 }],
    safeZone: { top: 40, bottom: 40, left: 40, right: 40 },
    copy: {
      captionMaxChars: 63206,
      hashtagsMax: 15,
    },
    verifiedAt: '2026-12-13',
  },
  {
    id: 'x_image',
    label: 'X Post Image',
    platform: 'x',
    kinds: ['POST'],
    canvas: { width: 1200, height: 675 },
    alternateCanvases: [
      { width: 1080, height: 1350 },
      { width: 1080, height: 1080 },
    ],
    safeZone: { top: 24, bottom: 24, left: 24, right: 24 },
    copy: {
      captionMaxChars: 280,
      hashtagsMax: 4,
    },
    verifiedAt: '2026-12-13',
  },
  {
    id: 'slides_16x9',
    label: 'Presentation Deck (16:9)',
    platform: 'slides',
    kinds: ['SLIDES'],
    canvas: { width: 1920, height: 1080 },
    alternateCanvases: [],
    document: {
      type: 'pdf',
      maxPages: 50,
      maxBytes: 100 * 1024 * 1024,
    },
    maxItems: 20,
    safeZone: { top: 48, bottom: 48, left: 64, right: 64 },
    copy: {
      captionMaxChars: 3000,
      titleMaxChars: 200,
    },
    verifiedAt: '2026-12-13',
  },
];

export const FORMAT_PROFILES: ReadonlyMap<string, FormatProfile> = new Map(
  RAW_PROFILES.map((p) => {
    const parsed = FormatProfileSchema.parse(p);
    return [parsed.id, parsed];
  }),
);

export function getFormatProfile(id: string): FormatProfile | undefined {
  return FORMAT_PROFILES.get(id);
}

export function listFormatProfiles(kind?: AssetKind): FormatProfile[] {
  const all = [...FORMAT_PROFILES.values()];
  if (!kind) return all;
  return all.filter((p) => p.kinds.includes(kind));
}

/** The distinct platforms a set of format profiles targets, e.g. ["instagram"]. */
export function platformsOf(profileIds: ReadonlyArray<string>): string[] {
  const platforms = profileIds.flatMap((id) => FORMAT_PROFILES.get(id)?.platform ?? []);
  return [...new Set(platforms)];
}

export function getStaleFormatProfiles(now: Date = new Date(), maxAgeDays = 180): FormatProfile[] {
  const cutoffMs = maxAgeDays * 24 * 60 * 60 * 1000;
  return [...FORMAT_PROFILES.values()].filter((profile) => {
    const verifiedTime = new Date(`${profile.verifiedAt}T00:00:00Z`).getTime();
    return now.getTime() - verifiedTime > cutoffMs;
  });
}

export function computeUnionSafeZone(profileIds: ReadonlyArray<string>): SafeZone {
  const safe: SafeZone = { top: 0, bottom: 0, left: 0, right: 0 };
  for (const id of profileIds) {
    const profile = FORMAT_PROFILES.get(id);
    if (!profile) continue;
    safe.top = Math.max(safe.top, profile.safeZone.top);
    safe.bottom = Math.max(safe.bottom, profile.safeZone.bottom);
    safe.left = Math.max(safe.left, profile.safeZone.left);
    safe.right = Math.max(safe.right, profile.safeZone.right);
  }
  return safe;
}

export function getTightestCopyLimits(profileIds: ReadonlyArray<string>): {
  captionMaxChars: number;
  hashtagsMax: number;
  titleMaxChars: number | null;
  descriptionMaxChars: number | null;
  maxVideoSeconds: number | null;
} {
  let captionMaxChars = Number.POSITIVE_INFINITY;
  let hashtagsMax = Number.POSITIVE_INFINITY;
  let titleMaxChars: number | null = null;
  let descriptionMaxChars: number | null = null;
  let maxVideoSeconds: number | null = null;

  for (const id of profileIds) {
    const profile = FORMAT_PROFILES.get(id);
    if (!profile) continue;
    captionMaxChars = Math.min(captionMaxChars, profile.copy.captionMaxChars);
    if (profile.copy.hashtagsMax !== undefined) {
      hashtagsMax = Math.min(hashtagsMax, profile.copy.hashtagsMax);
    }
    if (profile.copy.titleMaxChars !== undefined) {
      titleMaxChars =
        titleMaxChars === null
          ? profile.copy.titleMaxChars
          : Math.min(titleMaxChars, profile.copy.titleMaxChars);
    }
    if (profile.copy.descriptionMaxChars !== undefined) {
      descriptionMaxChars =
        descriptionMaxChars === null
          ? profile.copy.descriptionMaxChars
          : Math.min(descriptionMaxChars, profile.copy.descriptionMaxChars);
    }
    if (profile.video) {
      maxVideoSeconds =
        maxVideoSeconds === null
          ? profile.video.maxSeconds
          : Math.min(maxVideoSeconds, profile.video.maxSeconds);
    }
  }

  return {
    captionMaxChars: Number.isFinite(captionMaxChars) ? captionMaxChars : 2200,
    hashtagsMax: Number.isFinite(hashtagsMax) ? hashtagsMax : 15,
    titleMaxChars,
    descriptionMaxChars,
    maxVideoSeconds,
  };
}
