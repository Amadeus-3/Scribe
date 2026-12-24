import type { AssetKind } from '@prisma/client';
import { z } from 'zod';

export const ColorSchemeChoiceSchema = z.enum(['light', 'dark', 'brand']).default('light');

export const PostSpecSchema = z.object({
  layout: z
    .enum([
      'quote',
      'stat',
      'tip',
      'announcement',
      'event',
      'product_spotlight',
      'photo_headline',
      'testimonial',
      'myth_vs_fact',
    ])
    .default('quote'),
  kicker: z.string().max(80).optional(),
  headline: z.string().max(160).optional(),
  body: z.string().max(400).optional(),
  quote: z.string().max(320).optional(),
  attribution: z.string().max(100).optional(),
  statValue: z.string().max(32).optional(),
  statLabel: z.string().max(100).optional(),
  imageId: z.string().min(1).optional(),
  factIds: z.array(z.string().min(1)).default([]),
  colorScheme: ColorSchemeChoiceSchema,
  altText: z.string().max(400).default(''),
});
export type PostSpec = z.infer<typeof PostSpecSchema>;

export const CarouselSlideSchema = z.discriminatedUnion('layout', [
  z.object({
    layout: z.literal('hook'),
    headline: z.string().min(1).max(160),
    kicker: z.string().max(80).optional(),
    imageId: z.string().min(1).optional(),
    factIds: z.array(z.string().min(1)).default([]),
  }),
  z.object({
    layout: z.literal('point'),
    heading: z.string().min(1).max(140),
    body: z.string().min(1).max(400),
    imageId: z.string().min(1).optional(),
    factIds: z.array(z.string().min(1)).default([]),
  }),
  z.object({
    layout: z.literal('stat'),
    value: z.string().min(1).max(32),
    label: z.string().min(1).max(140),
    factId: z.string().min(1),
  }),
  z.object({
    layout: z.literal('quote'),
    quote: z.string().min(1).max(320),
    attribution: z.string().min(1).max(120),
    factId: z.string().min(1),
  }),
  z.object({
    layout: z.literal('list'),
    heading: z.string().min(1).max(140),
    items: z.array(z.string().min(1)).min(2).max(5),
    factIds: z.array(z.string().min(1)).default([]),
  }),
  z.object({
    layout: z.literal('cta'),
    headline: z.string().min(1).max(140),
    action: z.string().min(1).max(100),
  }),
]);
export type CarouselSlide = z.infer<typeof CarouselSlideSchema>;

export const CarouselSpecSchema = z.object({
  slides: z.array(CarouselSlideSchema).min(3).max(10),
  colorScheme: ColorSchemeChoiceSchema,
  altTexts: z.array(z.string()).default([]),
});
export type CarouselSpec = z.infer<typeof CarouselSpecSchema>;

export const StoryFrameSchema = z.object({
  layout: z.enum(['announcement', 'poll', 'countdown', 'link', 'quote']).default('announcement'),
  kicker: z.string().max(80).optional(),
  headline: z.string().min(1).max(140),
  body: z.string().max(240).optional(),
  ctaText: z.string().max(80).optional(),
  imageId: z.string().min(1).optional(),
  factIds: z.array(z.string().min(1)).default([]),
  durationSeconds: z.number().min(1.5).max(15).default(4),
});

export const StorySpecSchema = z.object({
  frames: z.array(StoryFrameSchema).min(1).max(5),
  colorScheme: ColorSchemeChoiceSchema,
  altTexts: z.array(z.string()).default([]),
});
export type StorySpec = z.infer<typeof StorySpecSchema>;

export const DeckSlideSchema = z.object({
  layout: z
    .enum([
      'title',
      'agenda',
      'section',
      'bullets',
      'two_columns',
      'big_number',
      'quote',
      'full_bleed_image',
      'table',
      'chart',
      'cta',
    ])
    .default('bullets'),
  title: z.string().min(1).max(160),
  subtitle: z.string().max(240).optional(),
  bullets: z.array(z.string()).default([]),
  columns: z
    .array(z.object({ heading: z.string(), bullets: z.array(z.string()) }))
    .max(2)
    .default([]),
  statValue: z.string().max(32).optional(),
  statLabel: z.string().max(140).optional(),
  quote: z.string().max(320).optional(),
  attribution: z.string().max(120).optional(),
  tableRows: z.array(z.array(z.string())).default([]),
  chartBars: z.array(z.object({ label: z.string(), value: z.number() })).default([]),
  imageId: z.string().min(1).optional(),
  speakerNotes: z.string().max(1500).default(''),
  factIds: z.array(z.string().min(1)).default([]),
});
export type DeckSlide = z.infer<typeof DeckSlideSchema>;

export const SlidesSpecSchema = z.object({
  slides: z.array(DeckSlideSchema).min(5).max(20),
  colorScheme: ColorSchemeChoiceSchema,
  altTexts: z.array(z.string()).default([]),
});
export type SlidesSpec = z.infer<typeof SlidesSpecSchema>;

export const ReelSceneSchema = z.object({
  kind: z.enum(['headline', 'image', 'stat', 'list', 'quote', 'split', 'end_card']),
  onScreenText: z.string().min(1).max(180),
  voiceover: z.string().max(400),
  imageId: z.string().min(1).optional(),
  factIds: z.array(z.string().min(1)).default([]),
  transition: z.enum(['cut', 'fade', 'slide', 'zoom']).default('cut'),
  durationSeconds: z.number().min(1.5).max(20).optional(),
});
export type ReelScene = z.infer<typeof ReelSceneSchema>;

export const ReelSpecSchema = z.object({
  targetSeconds: z.number().int().min(15).max(60).default(30),
  voice: z
    .object({
      provider: z.string().default('mock'),
      voiceId: z.string().default('default'),
      speed: z.number().min(0.8).max(1.25).default(1.0),
    })
    .default({}),
  music: z
    .object({
      trackId: z.string().nullable().default(null),
      volume: z.number().min(0).max(1).default(0.18),
    })
    .default({}),
  captionsStyle: z.enum(['word_highlight', 'line', 'none']).default('word_highlight'),
  colorScheme: ColorSchemeChoiceSchema,
  scenes: z.array(ReelSceneSchema).min(3).max(9),
});
export type ReelSpec = z.infer<typeof ReelSpecSchema>;

export type AnyAssetSpec = PostSpec | CarouselSpec | StorySpec | SlidesSpec | ReelSpec;

export function parseAssetSpec(kind: AssetKind, raw: unknown): AnyAssetSpec {
  switch (kind) {
    case 'POST':
      return PostSpecSchema.parse(raw);
    case 'CAROUSEL':
      return CarouselSpecSchema.parse(raw);
    case 'STORY':
      return StorySpecSchema.parse(raw);
    case 'SLIDES':
      return SlidesSpecSchema.parse(raw);
    case 'REEL':
      return ReelSpecSchema.parse(raw);
  }
}

export const PlatformCopyEntrySchema = z.object({
  caption: z.string().default(''),
  hashtags: z.array(z.string()).default([]),
  firstComment: z.string().optional(),
  altText: z.string().optional(),
  title: z.string().optional(),
  description: z.string().optional(),
});

export const PlatformCopySchema = z.record(z.string(), PlatformCopyEntrySchema).default({});
export type PlatformCopy = z.infer<typeof PlatformCopySchema>;

export const AiDisclosureSchema = z.object({
  textGenerated: z.boolean().default(true),
  imagesGenerated: z.boolean().default(false),
  voiceGenerated: z.boolean().default(false),
  videoGenerated: z.boolean().default(false),
  recommendedPlatformLabel: z.enum(['none', 'ai_assisted', 'made_with_ai']).default('made_with_ai'),
});
export type AiDisclosure = z.infer<typeof AiDisclosureSchema>;

export const QaIssueSchema = z.object({
  code: z.string(),
  severity: z.enum(['info', 'warn', 'fail']),
  message: z.string(),
  field: z.string().optional(),
});

export const AssetQaReportSchema = z.object({
  checkedAt: z.string().datetime(),
  overall: z.enum(['pass', 'warn', 'fail']),
  issues: z.array(QaIssueSchema),
});
export type AssetQaReport = z.infer<typeof AssetQaReportSchema>;

export function defaultAssetSpec(kind: AssetKind, fullTitle: string): AnyAssetSpec {
  // Titles may be longer than any headline. This is only a placeholder.
  const title = fullTitle.slice(0, 140);
  switch (kind) {
    case 'POST':
      return PostSpecSchema.parse({
        layout: 'quote',
        headline: title,
        body: title,
        altText: title,
      });
    case 'CAROUSEL':
      return CarouselSpecSchema.parse({
        slides: [
          { layout: 'hook', headline: title, kicker: 'Guide' },
          { layout: 'point', heading: 'Key insight', body: 'Practical breakdown for your team.' },
          { layout: 'cta', headline: 'Ready to start?', action: 'Save and share' },
        ],
        altTexts: [title, 'Key insight slide', 'Call to action slide'],
      });
    case 'STORY':
      return StorySpecSchema.parse({
        frames: [{ layout: 'announcement', headline: title, body: 'New update available.' }],
        altTexts: [title],
      });
    case 'SLIDES':
      return SlidesSpecSchema.parse({
        slides: [
          { layout: 'title', title, subtitle: 'Overview', speakerNotes: title },
          {
            layout: 'agenda',
            title: 'Agenda',
            bullets: ['Context', 'Approach', 'Next steps'],
            speakerNotes: '',
          },
          {
            layout: 'bullets',
            title: 'Key Takeaways',
            bullets: ['First point', 'Second point'],
            speakerNotes: '',
          },
          {
            layout: 'big_number',
            title: 'Impact',
            statValue: '3x',
            statLabel: 'Faster workflow',
            speakerNotes: '',
          },
          {
            layout: 'cta',
            title: 'Next Steps',
            subtitle: 'Start your pilot today',
            speakerNotes: '',
          },
        ],
        altTexts: ['Title slide', 'Agenda', 'Key Takeaways', 'Impact', 'Next Steps'],
      });
    case 'REEL':
      return ReelSpecSchema.parse({
        scenes: [
          { kind: 'headline', onScreenText: title, voiceover: `Here is how to master ${title}.` },
          {
            kind: 'list',
            onScreenText: 'Three quick wins',
            voiceover: 'Focus on clarity, speed, and proof.',
          },
          {
            kind: 'end_card',
            onScreenText: 'Follow for more',
            voiceover: 'Save this guide and share it with your team.',
          },
        ],
      });
  }
}

/**
 * Whether the photo design would still show everything this post says. It has no
 * place for a big number, for myth and fact labels, or for who said a quote.
 */
export function postFitsPhoto(spec: PostSpec): boolean {
  if (spec.layout === 'photo_headline') return true;
  if (spec.layout === 'stat' || spec.layout === 'myth_vs_fact') return false;
  return !spec.attribution && !(spec.quote && spec.headline);
}

/**
 * The template that can actually draw a post layout. Layouts built around a
 * picture fall back to a text design when the post has no image.
 */
export function templateIdForPost(spec: PostSpec): string {
  switch (spec.layout) {
    case 'stat':
      return 'post.stat.v1';
    case 'tip':
    case 'myth_vs_fact':
      return 'post.tip.v1';
    case 'announcement':
    case 'event':
    case 'product_spotlight':
      return 'post.announcement.v1';
    case 'photo_headline':
      return spec.imageId ? 'post.photo-headline.v1' : 'post.announcement.v1';
    case 'testimonial':
      return spec.imageId && postFitsPhoto(spec) ? 'post.photo-headline.v1' : 'post.quote.v1';
    case 'quote':
      // The quote design draws one line only, so a post with more to say would
      // silently lose its text.
      return spec.body && !spec.quote ? 'post.announcement.v1' : 'post.quote.v1';
  }
}
