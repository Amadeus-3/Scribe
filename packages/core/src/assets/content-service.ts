import { Buffer } from 'node:buffer';
import { Prisma, RevisionAuthorType, type PrismaClient } from '@prisma/client';
import { generateOpenRouterImage } from '../ai/openrouter-image';
import { recordAudit } from '../audit/audit-log';
import { authorize, type Actor } from '../auth/authorize';
import { auditActorFields } from '../auth/system-actor';
import { getOrDefaultBrandKitSnapshot } from '../brand/brand-kit-service';
import type { BrandKitSnapshot } from '../brand/schemas';
import { collectBrandFacts, generateCampaignBriefWithLlm } from '../campaign/brief-generator';
import { settleCampaignStatus } from '../campaign/campaign-service';
import { CampaignBriefSchema, type CampaignBrief } from '../campaign/schemas';
import { assertWithinBudget, computeTextCostUsd, recordUsage } from '../cost/usage';
import { getSettings, type Settings } from '../domain/settings';
import { uploadMediaFile } from '../media/media-service';
import type { MediaStorage } from '../media/storage';
import { logger } from '../observability/logger';
import {
  articleWhere,
  assertAssetInScope,
  assertCampaignInScope,
  campaignWhere,
  mediaFileWhere,
  resolveScope,
  type ScopeNarrowing,
  type TenantScope,
} from '../tenancy/scope';
import { transitionAsset } from './asset-transitions';
import { buildImagePoolPrompt } from './image-pool';
import { generateAssetSpecWithLlm, type GenerateAssetSpecInput } from './spec-generator';
import {
  AiDisclosureSchema,
  postFitsPhoto,
  templateIdForPost,
  type AnyAssetSpec,
  type CarouselSpec,
  type PostSpec,
  type ReelSpec,
} from './specs';

/** Tag on generated pictures, so later assets of the brand can reuse them. */
const IMAGE_POOL_TAG = 'image-pool';
const MAX_POOL_IMAGES = 20;

export interface ContentProviders {
  openRouterApiKey: string;
  textFetchFn?: GenerateAssetSpecInput['fetchFn'];
  imageFetchFn?: typeof fetch;
}

/**
 * Write the shared brief of a campaign that has none. A brief a person already
 * wrote or edited is never replaced.
 */
export async function ensureCampaignBrief(
  db: PrismaClient,
  actor: Actor,
  campaignId: string,
  providers: ContentProviders,
  scope?: ScopeNarrowing,
): Promise<{ written: boolean }> {
  const s = resolveScope(actor, scope);
  const scoped = await assertCampaignInScope(db, campaignId, s);
  authorize(actor, 'campaign.update', {
    organizationId: scoped.organizationId,
    brandId: scoped.brandId,
  });
  const campaign = await db.campaign.findUniqueOrThrow({
    where: { id: campaignId },
    include: { brand: true },
  });
  if (campaign.brief) return { written: false };

  const [settings, brandKit] = await Promise.all([
    getSettings(db, scoped.organizationId),
    getOrDefaultBrandKitSnapshot(db, actor, campaign.brandId, s),
  ]);
  const model = settings.models.brief;
  // The monthly budget is the organisation's; the brand only labels the spend.
  const budgetScope = { organizationId: scoped.organizationId, campaignId: campaign.id };
  const spendScope = { ...budgetScope, brandId: campaign.brandId };

  const brief = await generateCampaignBriefWithLlm({
    topic: campaign.title,
    // The notes of a suggested campaign are the model's idea, not a person's request.
    ...(campaign.source === 'SUGGESTION'
      ? { idea: campaign.notes ?? undefined }
      : { notes: campaign.notes ?? undefined }),
    language: firstPlanLanguage(campaign.plan) ?? campaign.brand.languages[0] ?? 'en',
    brandName: campaign.brand.name,
    brandKit,
    openRouterApiKey: providers.openRouterApiKey,
    model,
    fetchFn: providers.textFetchFn,
    beforeCall: () => assertWithinBudget(db, budgetScope),
    onUsage: (usage) =>
      recordUsage(db, {
        ...spendScope,
        provider: 'openrouter',
        model,
        purpose: 'campaign_brief',
        usage,
        costUsd: computeTextCostUsd(settings.pricing, model, usage),
      }),
  });

  return db.$transaction(async (tx) => {
    // Conditional on the brief still being empty: someone may have saved one by
    // hand while the model was writing.
    const saved = await tx.campaign.updateMany({
      where: { id: campaign.id, brief: { equals: Prisma.AnyNull } },
      data: { brief: brief as Prisma.InputJsonValue, status: 'BRIEFING' },
    });
    if (saved.count === 0) return { written: false };
    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'campaign.briefGenerated',
      entityType: 'Campaign',
      entityId: campaign.id,
      organizationId: scoped.organizationId,
      brandId: campaign.brandId,
      metadata: { model, keyPoints: brief.keyPoints.length },
    });
    return { written: true };
  });
}

function firstPlanLanguage(plan: Prisma.JsonValue): string | undefined {
  if (!Array.isArray(plan)) return undefined;
  const first = plan[0];
  if (typeof first !== 'object' || first === null || Array.isArray(first)) return undefined;
  return typeof first.language === 'string' ? first.language : undefined;
}

export type GenerateAssetContentResult =
  | { status: 'generated'; version: number }
  /** The asset moved on (edited, archived, already generated): nothing was saved. */
  | { status: 'skipped'; reason: string };

/**
 * Write one asset's content with AI and hand it to rendering.
 *
 * Runs from the worker. It can only ever move an asset towards review; approval
 * stays a human action (see asset-transitions.ts).
 */
export async function generateAssetContent(
  db: PrismaClient,
  storage: MediaStorage,
  actor: Actor,
  assetId: string,
  providers: ContentProviders,
  scope?: ScopeNarrowing,
): Promise<GenerateAssetContentResult> {
  const s = resolveScope(actor, scope);
  const scoped = await assertAssetInScope(db, assetId, s);
  const resource = { organizationId: scoped.organizationId, brandId: scoped.brandId };
  authorize(actor, 'asset.edit', resource);

  let asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: assetId } });
  if (asset.status === 'QUEUED') {
    asset = await transitionAsset(db, asset, 'GENERATING', actor, {
      action: 'asset.generate.start',
      organizationId: scoped.organizationId,
      renderError: null,
    });
  } else if (asset.status !== 'GENERATING') {
    return { status: 'skipped', reason: `status_${asset.status.toLowerCase()}` };
  }

  const [brand, settings, brandKit, context, images, feedback] = await Promise.all([
    db.brand.findUniqueOrThrow({ where: { id: asset.brandId } }),
    getSettings(db, scoped.organizationId),
    getOrDefaultBrandKitSnapshot(db, actor, asset.brandId, s),
    loadCampaignContext(db, asset, resource),
    listPoolImages(db, resource),
    db.assetReview.findFirst({
      where: { assetId, decision: { in: ['CHANGES_REQUESTED', 'REJECTED'] } },
      orderBy: { createdAt: 'desc' },
    }),
  ]);

  const model = settings.models.draft;
  const spendScope = {
    ...resource,
    campaignId: asset.campaignId,
    assetId: asset.id,
  };
  const budgetScope = {
    organizationId: resource.organizationId,
    campaignId: asset.campaignId,
    assetId: asset.id,
  };
  const generated = await generateAssetSpecWithLlm({
    kind: asset.kind,
    title: asset.title,
    language: asset.language,
    formatProfiles: asset.formatProfiles,
    brandKit,
    brandName: brand.name,
    briefSummary: [
      context.brief ? describeBrief(context.brief) : `Topic: ${asset.title}`,
      asset.notes && !asset.campaignId ? `What the client team asked for: ${asset.notes}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
    focus: context.focus,
    facts: context.brief?.facts ?? collectBrandFacts(brandKit),
    doNotSay: context.brief?.doNotSay,
    imagePoolIds: images,
    canGenerateImage: supportsImage(asset),
    referenceText: context.referenceText,
    revision:
      feedback?.reason && feedback.version === asset.currentVersion
        ? { previousSpec: asset.spec, feedback: feedback.reason }
        : undefined,
    openRouterApiKey: providers.openRouterApiKey,
    model,
    fetchFn: providers.textFetchFn,
    beforeCall: () => assertWithinBudget(db, budgetScope),
    onUsage: (usage) =>
      recordUsage(db, {
        ...spendScope,
        provider: 'openrouter',
        model,
        purpose: 'asset_spec',
        usage,
        costUsd: computeTextCostUsd(settings.pricing, model, usage),
      }),
  });

  let spec = dropUnknownImages(generated.spec, new Set(images.map((image) => image.id)));
  let imageGenerated = false;
  const hasPlace = supportsImage(asset) && hasPlaceForImage(asset.kind, spec);
  if (asset.kind === 'POST' && !hasPlace) spec = { ...(spec as PostSpec), imageId: undefined };
  if (generated.imagePrompt && hasPlace) {
    // A missing picture is visible and recoverable in review; losing the whole
    // asset over it would not be.
    try {
      const mediaFileId = await generatePoolImage(db, storage, actor, {
        prompt: generated.imagePrompt,
        aspectRatio: asset.aspectRatio,
        brandKit,
        settings,
        spendScope,
        providers,
        scope: resource,
      });
      spec = withImage(spec, asset.kind, mediaFileId);
      imageGenerated = true;
    } catch (err) {
      logger.warn(
        { assetId, error: err instanceof Error ? err.message : 'unknown' },
        'asset image generation failed; continuing without a new image',
      );
    }
  }

  const templateId = asset.kind === 'POST' ? templateIdForPost(spec as PostSpec) : asset.templateId;
  const nextVersion = asset.currentVersion + 1;

  return db.$transaction(async (tx) => {
    const saved = await tx.mediaAsset.updateMany({
      // A person may have edited or archived the asset while the model was
      // writing. Their version wins.
      where: { id: assetId, status: 'GENERATING', currentVersion: asset.currentVersion },
      data: {
        spec: spec as unknown as Prisma.InputJsonValue,
        copy: generated.copy as Prisma.InputJsonValue,
        templateId,
        currentVersion: nextVersion,
        renderError: null,
        aiDisclosure: AiDisclosureSchema.parse({
          textGenerated: true,
          imagesGenerated: imageGenerated,
          recommendedPlatformLabel: imageGenerated ? 'made_with_ai' : 'ai_assisted',
        }) as Prisma.InputJsonValue,
      },
    });
    if (saved.count === 0) return { status: 'skipped', reason: 'changed_while_generating' };

    await tx.assetRevision.create({
      data: {
        assetId,
        version: nextVersion,
        spec: spec as unknown as Prisma.InputJsonValue,
        copy: generated.copy as Prisma.InputJsonValue,
        templateId,
        authorType: RevisionAuthorType.AI,
        editedById: actor.id,
        note: 'Written by AI',
      },
    });
    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'asset.generated',
      entityType: 'MediaAsset',
      entityId: assetId,
      ...resource,
      metadata: { version: nextVersion, model, attempts: generated.attempts, imageGenerated },
    });
    await transitionAsset(tx, { ...asset, status: 'GENERATING' }, 'RENDERING', actor, {
      action: 'asset.render.start',
      organizationId: scoped.organizationId,
      metadata: { version: nextVersion },
    });
    return { status: 'generated', version: nextVersion };
  });
}

/** Record why a run stopped, unless the asset has already moved on. */
export async function markAssetFailed(
  db: PrismaClient,
  actor: Actor,
  assetId: string,
  message: string,
  scope?: ScopeNarrowing,
): Promise<void> {
  const scoped = await assertAssetInScope(db, assetId, resolveScope(actor, scope));
  const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: assetId } });
  const to =
    asset.status === 'QUEUED' || asset.status === 'GENERATING'
      ? 'GENERATION_FAILED'
      : asset.status === 'RENDERING'
        ? 'RENDER_FAILED'
        : null;
  if (to) {
    await transitionAsset(db, asset, to, actor, {
      action: to === 'GENERATION_FAILED' ? 'asset.generate.failed' : 'asset.render.failed',
      organizationId: scoped.organizationId,
      renderError: message.slice(0, 500),
    });
  }
  // This may have been the last piece its campaign was waiting for.
  if (asset.campaignId) await settleCampaignStatus(db, actor, asset.campaignId, scope);
}

function supportsImage({ kind, templateId }: { kind: string; templateId: string }): boolean {
  // Only these templates have a picture slot.
  if (kind === 'CAROUSEL') return templateId === 'carousel.bold-split.v1';
  return kind === 'POST' || kind === 'REEL';
}

/** A picture nobody would see is not worth paying for, nor is one that hides text. */
function hasPlaceForImage(kind: string, spec: AnyAssetSpec): boolean {
  if (kind === 'POST') return postFitsPhoto(spec as PostSpec);
  if (kind === 'CAROUSEL') return (spec as CarouselSpec).slides[0]?.layout === 'hook';
  return true;
}

function describeBrief(brief: CampaignBrief): string {
  return [
    `Topic: ${brief.topic}`,
    `Angle: ${brief.angle}`,
    `Audience: ${brief.audience}`,
    `Core message: ${brief.coreMessage}`,
    `Key points:\n${brief.keyPoints.map((point) => `- ${point}`).join('\n')}`,
    `Call to action: ${brief.cta.text}${brief.cta.url ? ` (${brief.cta.url})` : ''}`,
  ].join('\n');
}

/**
 * The campaign brief and source article feed the model, so both are read
 * inside the asset's own tenant: nothing from another organisation can end up
 * in its prompt.
 */
async function loadCampaignContext(
  db: PrismaClient,
  asset: { id: string; campaignId: string | null; notes: string | null },
  scope: TenantScope,
): Promise<{ brief: CampaignBrief | null; focus?: string; referenceText?: string }> {
  if (!asset.campaignId) return { brief: null };
  const campaign = await db.campaign.findFirstOrThrow({
    where: { id: asset.campaignId, ...campaignWhere(scope) },
    select: {
      brief: true,
      sourceArticleId: true,
      assets: { select: { id: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
    },
  });
  const brief = campaign.brief ? CampaignBriefSchema.parse(campaign.brief) : null;

  // Siblings share one brief, so without this three posts come out near-identical.
  const position = campaign.assets.findIndex((sibling) => sibling.id === asset.id);
  const sharedPoint =
    brief && campaign.assets.length > 1 && position >= 0
      ? brief.keyPoints[position % brief.keyPoints.length]
      : undefined;
  const focus = asset.notes || sharedPoint;

  const article = campaign.sourceArticleId
    ? await db.article.findFirst({
        where: { id: campaign.sourceArticleId, ...articleWhere(scope) },
        select: { contentMarkdown: true },
      })
    : null;

  return { brief, focus, referenceText: article?.contentMarkdown ?? undefined };
}

/** Pictures an asset may use: the client's own uploads and earlier generated ones. */
async function listPoolImages(
  db: PrismaClient,
  scope: TenantScope & { brandId: string },
): Promise<Array<{ id: string; description: string }>> {
  const rows = await db.mediaFile.findMany({
    where: {
      ...mediaFileWhere(scope),
      mimeType: { in: ['image/png', 'image/jpeg', 'image/webp'] },
      // Undescribed files are left out: the model would be choosing blind.
      description: { not: null },
      OR: [
        { source: { in: ['UPLOAD', 'LIBRARY'] } },
        { source: 'GENERATED', tags: { has: IMAGE_POOL_TAG } },
      ],
      NOT: { tags: { hasSome: ['logo', 'logo-raster'] } },
    },
    orderBy: { createdAt: 'desc' },
    take: MAX_POOL_IMAGES,
    select: { id: true, description: true },
  });
  return rows.flatMap((row) =>
    row.description?.trim()
      ? [{ id: row.id, description: row.description.trim().slice(0, 160) }]
      : [],
  );
}

async function generatePoolImage(
  db: PrismaClient,
  storage: MediaStorage,
  actor: Actor,
  args: {
    prompt: string;
    aspectRatio: string;
    brandKit: BrandKitSnapshot;
    settings: Settings;
    spendScope: {
      organizationId: string;
      brandId: string;
      campaignId: string | null;
      assetId: string;
    };
    providers: ContentProviders;
    scope: TenantScope;
  },
): Promise<string> {
  const { settings, spendScope } = args;
  const { model, quality } = settings.media_models.image;
  const prompt = `${buildImagePoolPrompt(args.prompt, args.brandKit)}. Composition for a ${args.aspectRatio} frame.`;

  await assertWithinBudget(db, {
    organizationId: spendScope.organizationId,
    campaignId: spendScope.campaignId,
    assetId: spendScope.assetId,
  });
  const { image, usage, costUsd } = await generateOpenRouterImage({
    apiKey: args.providers.openRouterApiKey,
    model,
    quality,
    prompt,
    aspectRatio: args.aspectRatio,
    fetchFn: args.providers.imageFetchFn,
  });
  await recordUsage(db, {
    ...spendScope,
    provider: 'openrouter',
    model,
    purpose: 'asset_image',
    unit: 'image',
    quantity: 1,
    usage,
    costUsd,
  });

  const { file } = await uploadMediaFile(
    db,
    storage,
    actor,
    {
      brandId: spendScope.brandId,
      bytes: Buffer.from(image.dataBase64, 'base64'),
      source: 'GENERATED',
      tags: [IMAGE_POOL_TAG],
      description: args.prompt.slice(0, 500),
      provenance: { provider: 'openrouter', model, prompt, costUsd },
      allowedMimes: ['image/png', 'image/jpeg', 'image/webp'],
    },
    args.scope,
  );
  return file.id;
}

/** Remove image ids the model made up: they would fail the render. */
function dropUnknownImages(spec: AnyAssetSpec, known: ReadonlySet<string>): AnyAssetSpec {
  const clean = <T extends object>(item: T): T => {
    const imageId = 'imageId' in item ? item.imageId : undefined;
    return typeof imageId === 'string' && !known.has(imageId)
      ? { ...item, imageId: undefined }
      : item;
  };
  if ('scenes' in spec) return { ...spec, scenes: spec.scenes.map(clean) };
  if ('frames' in spec) return { ...spec, frames: spec.frames.map(clean) };
  if ('slides' in spec) {
    return { ...spec, slides: (spec.slides as object[]).map(clean) } as AnyAssetSpec;
  }
  return clean(spec);
}

/** Put a freshly generated picture where this kind of asset shows one. */
function withImage(spec: AnyAssetSpec, kind: string, mediaFileId: string): AnyAssetSpec {
  if (kind === 'POST') {
    const post = spec as PostSpec;
    return {
      ...post,
      layout: 'photo_headline',
      headline: post.headline ?? post.quote,
      imageId: mediaFileId,
    };
  }
  if (kind === 'CAROUSEL') {
    const carousel = spec as CarouselSpec;
    return {
      ...carousel,
      slides: carousel.slides.map((slide, index) =>
        index === 0 && slide.layout === 'hook' ? { ...slide, imageId: mediaFileId } : slide,
      ),
    };
  }
  const reel = spec as ReelSpec;
  const target = Math.max(
    0,
    reel.scenes.findIndex((scene) => scene.kind === 'image'),
  );
  return {
    ...reel,
    scenes: reel.scenes.map((scene, index) =>
      index === target ? { ...scene, imageId: mediaFileId } : scene,
    ),
  };
}
