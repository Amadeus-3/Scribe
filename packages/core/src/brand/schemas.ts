import { z } from 'zod';
import { DerivedPaletteSchema, HexColorSchema, deriveBrandPalette } from './palette';

export const FontConfigSchema = z.object({
  family: z.string().trim().min(1).max(80).default('Inter'),
  weights: z.array(z.number().int().min(100).max(900)).min(1).default([400, 600, 700]),
  source: z.enum(['google', 'uploaded', 'system']).default('google'),
  mediaFileId: z.string().min(1).optional(),
});

export const TypographySchema = z.object({
  heading: FontConfigSchema.default({ family: 'Inter', weights: [600, 700], source: 'google' }),
  body: FontConfigSchema.default({ family: 'Inter', weights: [400, 500], source: 'google' }),
  fallbacks: z
    .object({
      latin: z.string().default('Inter, system-ui, sans-serif'),
      arabic: z.string().default('Cairo, Noto Sans Arabic, Tahoma, sans-serif'),
      cyrillic: z.string().default('Inter, Arial, sans-serif'),
      cjk: z.string().default('Noto Sans SC, sans-serif'),
    })
    .default({}),
});
export type TypographyConfig = z.infer<typeof TypographySchema>;

export const LogoSetSchema = z.object({
  primaryMediaFileId: z.string().min(1).nullable().default(null),
  onDarkMediaFileId: z.string().min(1).nullable().default(null),
  onLightMediaFileId: z.string().min(1).nullable().default(null),
  markMediaFileId: z.string().min(1).nullable().default(null),
});
export type LogoSet = z.infer<typeof LogoSetSchema>;

export const VoiceSchema = z.object({
  tone: z.string().trim().max(400).default('Clear, authoritative, practical'),
  audience: z.string().trim().max(400).default('Professionals and decision-makers'),
  readingLevel: z.string().trim().max(60).default('Grade 8'),
  bannedPhrases: z.array(z.string().trim().min(1)).default([]),
  emojiPolicy: z.enum(['none', 'sparing', 'expressive']).default('sparing'),
  defaultCta: z.string().trim().max(160).default('Learn more'),
  hashtagSets: z.array(z.string().trim().min(1)).default([]),
  requiredDisclaimer: z.string().trim().max(1000).nullable().default(null),
});
export type BrandVoice = z.infer<typeof VoiceSchema>;

export const BrandContextSchema = z.object({
  summary: z.string().max(800).default(''),
  offerings: z
    .array(
      z.object({
        name: z.string().min(1),
        description: z.string(),
        url: z.string().url().optional(),
      }),
    )
    .default([]),
  audiences: z
    .array(
      z.object({
        segment: z.string().min(1),
        needs: z.array(z.string()).default([]),
        objections: z.array(z.string()).default([]),
      }),
    )
    .default([]),
  differentiators: z.array(z.string()).default([]),
  proofPoints: z
    .array(
      z.object({
        claim: z.string().min(1),
        sourceUrl: z.union([z.string().url(), z.literal('user_provided')]),
      }),
    )
    .default([]),
  faqs: z.array(z.object({ q: z.string(), a: z.string() })).default([]),
  terminology: z
    .object({
      preferred: z.array(z.string()).default([]),
      productNames: z.array(z.string()).default([]),
      avoid: z.array(z.string()).default([]),
    })
    .default({}),
  restrictedClaims: z.array(z.string()).default([]),
  ctaDestinations: z.array(z.object({ label: z.string(), url: z.string().url() })).default([]),
  markets: z.array(z.string()).default([]),
});
export type BrandContext = z.infer<typeof BrandContextSchema>;

export const VisualStyleSchema = z.object({
  imageryStyle: z.enum(['photo', 'illustration', '3d', 'flat', 'abstract']).default('photo'),
  promptSuffix: z.string().max(300).default('clean modern editorial lighting'),
  doList: z.array(z.string()).default([]),
  dontList: z.array(z.string()).default(['text inside image', 'watermarks', 'fake logos']),
  cornerRadiusPx: z.number().int().min(0).max(48).default(16),
  strokeWeightPx: z.number().int().min(0).max(8).default(2),
  motionIntensity: z.enum(['calm', 'balanced', 'energetic']).default('balanced'),
  logoPlacement: z.enum(['top-left', 'top-right', 'bottom-left', 'bottom-right']).default('bottom-left'),
  watermarkEnabled: z.boolean().default(true),
});
export type VisualStyle = z.infer<typeof VisualStyleSchema>;

export const HandlesSchema = z.object({
  instagram: z.string().trim().max(80).optional(),
  linkedin: z.string().trim().max(80).optional(),
  tiktok: z.string().trim().max(80).optional(),
  youtube: z.string().trim().max(80).optional(),
  x: z.string().trim().max(80).optional(),
  linkInBioPolicy: z.string().trim().max(120).default('Link in bio'),
});
export type BrandHandles = z.infer<typeof HandlesSchema>;

export const TemplateDefaultsSchema = z
  .record(
    z.string(),
    z.object({
      templateId: z.string().min(1),
      colorScheme: z.enum(['light', 'dark', 'brand']).default('light'),
    }),
  )
  .default({});
export type TemplateDefaults = z.infer<typeof TemplateDefaultsSchema>;

export const BrandKitSnapshotSchema = z.object({
  version: z.number().int().positive().default(1),
  palette: DerivedPaletteSchema,
  typography: TypographySchema,
  logos: LogoSetSchema,
  voice: VoiceSchema,
  context: BrandContextSchema,
  visualStyle: VisualStyleSchema,
  handles: HandlesSchema,
  templateDefaults: TemplateDefaultsSchema,
});
export type BrandKitSnapshot = z.infer<typeof BrandKitSnapshotSchema>;

export const BrandKitSaveInputSchema = z.object({
  paletteColors: z.array(HexColorSchema).min(1).max(6).default(['#2563eb', '#0f172a', '#f59e0b']),
  typography: TypographySchema.optional(),
  logos: LogoSetSchema.optional(),
  voice: VoiceSchema.optional(),
  context: BrandContextSchema.optional(),
  visualStyle: VisualStyleSchema.optional(),
  handles: HandlesSchema.optional(),
  templateDefaults: TemplateDefaultsSchema.optional(),
});
export type BrandKitSaveInput = z.infer<typeof BrandKitSaveInputSchema>;

export const BrandKitSuggestionPayloadSchema = z.object({
  sourceUrl: z.string().url(),
  extractedAt: z.string().datetime(),
  logoCandidates: z
    .array(
      z.object({
        url: z.string().url(),
        source: z.string(),
        score: z.number(),
      }),
    )
    .default([]),
  paletteColors: z.array(HexColorSchema).default([]),
  fontFamilies: z.array(z.string()).default([]),
  handles: HandlesSchema.partial().default({}),
  voice: VoiceSchema.partial().default({}),
  context: BrandContextSchema.partial().default({}),
  warnings: z.array(z.string()).default([]),
});
export type BrandKitSuggestionPayload = z.infer<typeof BrandKitSuggestionPayloadSchema>;

export function defaultBrandKitSnapshot(paletteColors = ['#2563eb', '#0f172a', '#f59e0b']): BrandKitSnapshot {
  return {
    version: 1,
    palette: deriveBrandPalette(paletteColors),
    typography: TypographySchema.parse({}),
    logos: LogoSetSchema.parse({}),
    voice: VoiceSchema.parse({}),
    context: BrandContextSchema.parse({}),
    visualStyle: VisualStyleSchema.parse({}),
    handles: HandlesSchema.parse({}),
    templateDefaults: {},
  };
}
