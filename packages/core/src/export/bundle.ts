import type { PrismaClient } from '@prisma/client';
import { authorize, type Actor } from '../auth/authorize';
import { auditActorFields } from '../auth/system-actor';
import { recordAudit } from '../audit/audit-log';
import { getAsset, verifyAssetExportGrant } from '../assets/asset-service';
import type { AnyAssetSpec, CarouselSpec, PostSpec, SlidesSpec } from '../assets/specs';
import { getFormatProfile } from '../formats/profiles';
import { getMediaFileBytes } from '../media/media-service';
import type { MediaStorage } from '../media/storage';
import type { TenantScope } from '../tenancy/scope';
import { applyDraftWatermark } from './watermark';
import { buildZipArchive, type ZipEntryInput } from './zip';

export interface AssetExportBundleResult {
  filename: string;
  mimeType: 'application/zip';
  bytes: Buffer;
  isClean: boolean;
  entryPaths: string[];
}

function slugifyName(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '') || 'asset'
  );
}

function collectAltTexts(kind: string, spec: AnyAssetSpec): string[] {
  if (kind === 'POST') {
    const s = spec as PostSpec;
    return s.altText ? [s.altText] : [];
  }
  if (kind === 'CAROUSEL') {
    return (spec as CarouselSpec).altTexts;
  }
  if (kind === 'SLIDES') {
    return (spec as SlidesSpec).altTexts;
  }
  return [];
}

function formatPlatformCopy(
  entry: { caption?: string; hashtags?: string[]; firstComment?: string },
): string {
  const tags = entry.hashtags && entry.hashtags.length > 0 ? `\n\n${entry.hashtags.join(' ')}` : '';
  const comment = entry.firstComment ? `\n\n--- First comment ---\n${entry.firstComment}` : '';
  return `${entry.caption ?? ''}${tags}${comment}`.trim();
}

export async function buildAssetExportBundle(
  db: PrismaClient,
  storage: MediaStorage,
  actor: Actor,
  assetId: string,
  options: { profileId?: string; scope?: TenantScope } = {},
): Promise<AssetExportBundleResult> {
  const asset = await getAsset(db, actor, assetId, options.scope);
  if (!asset) {
    throw new Error('Asset not found.');
  }
  const grant = await verifyAssetExportGrant(db, assetId, options.scope);
  authorize(actor, 'asset.export', { brandId: asset.brandId, ...(options.scope?.organizationId ? { organizationId: options.scope.organizationId } : {}) });

  const isClean = grant !== null;
  const suffix = isClean ? '' : '-DRAFT';
  const slug = slugifyName(asset.title);
  const rootDir = `${slug}${suffix}`;
  const entries: ZipEntryInput[] = [];

  const targetProfiles = options.profileId
    ? asset.formatProfiles.filter((p) => p === options.profileId)
    : asset.formatProfiles;
  const activeProfiles = targetProfiles.length > 0 ? targetProfiles : ['default'];

  const currentOutputs = asset.outputs.filter((o) => o.version === asset.currentVersion);
  const loadedOutputs: Array<{ role: string; index: number; mimeType: string; bytes: Buffer }> = [];

  for (const output of currentOutputs) {
    try {
      const { file, body } = await getMediaFileBytes(db, storage, actor, output.mediaFileId, options.scope);
      const processedBytes =
        !isClean && file.mimeType.startsWith('image/') && !file.mimeType.includes('svg')
          ? await applyDraftWatermark(body)
          : body;
      loadedOutputs.push({
        role: output.role,
        index: output.index,
        mimeType: file.mimeType,
        bytes: processedBytes,
      });
    } catch {
      // Missing rendered artifact skipped gracefully so copy/manifest still exports
    }
  }

  for (const profileId of activeProfiles) {
    const profileFolder = `${rootDir}/${profileId.replaceAll('_', '-')}`;
    const copy = asset.copy[profileId];
    if (copy) {
      entries.push({
        path: `${profileFolder}/caption.txt`,
        content: formatPlatformCopy(copy),
      });
      if (copy.title) {
        entries.push({ path: `${profileFolder}/title.txt`, content: copy.title });
      }
      if (copy.description) {
        entries.push({ path: `${profileFolder}/description.txt`, content: copy.description });
      }
    }

    const profileMeta = getFormatProfile(profileId);
    for (const out of loadedOutputs) {
      if (out.role === 'slide' || out.role === 'cover') {
        const num = String(out.index + 1).padStart(2, '0');
        entries.push({
          path: `${profileFolder}/${out.role}-${num}.png`,
          content: out.bytes,
        });
      } else if (out.role === 'pdf' && (profileMeta?.document || profileId === 'default' || profileId === 'slides_16x9')) {
        entries.push({
          path: `${profileFolder}/${slug}.pdf`,
          content: out.bytes,
        });
      } else if (out.role === 'pptx') {
        entries.push({
          path: `${profileFolder}/${slug}.pptx`,
          content: out.bytes,
        });
      } else if (out.role === 'final_video') {
        entries.push({
          path: `${profileFolder}/reel.mp4`,
          content: out.bytes,
        });
      } else if (out.role === 'subtitles_srt') {
        entries.push({ path: `${rootDir}/subtitles.srt`, content: out.bytes });
      } else if (out.role === 'subtitles_vtt') {
        entries.push({ path: `${rootDir}/subtitles.vtt`, content: out.bytes });
      }
    }
  }

  const altTexts = collectAltTexts(asset.kind, asset.spec);
  if (altTexts.length > 0) {
    entries.push({
      path: `${rootDir}/alt-text.txt`,
      content: altTexts.map((t, i) => `Slide ${i + 1}: ${t}`).join('\n'),
    });
  }

  const manifest = {
    assetId: asset.id,
    kind: asset.kind,
    title: asset.title,
    version: asset.currentVersion,
    isClean,
    watermarkNotice: isClean
      ? null
      : 'DRAFT PREVIEW ONLY — This asset has not been approved for final posting.',
    approvedBy: grant ? { id: grant.reviewerId, email: grant.reviewerEmail } : null,
    approvedAt: grant ? grant.approvedAt.toISOString() : null,
    aiDisclosure: asset.aiDisclosure,
  };

  entries.push({
    path: `${rootDir}/manifest.json`,
    content: JSON.stringify(manifest, null, 2),
  });

  const zipBytes = buildZipArchive(entries);
  const entryPaths = entries.map((e) => e.path);

  await recordAudit(db, {
    ...auditActorFields(actor),
    action: 'asset.exported',
    entityType: 'MediaAsset',
    entityId: asset.id,
    brandId: asset.brandId,
    organizationId: options.scope?.organizationId,
    metadata: {
      version: asset.currentVersion,
      isClean,
      profileId: options.profileId ?? 'all',
    },
  });

  return {
    filename: `${rootDir}.zip`,
    mimeType: 'application/zip',
    bytes: zipBytes,
    isClean,
    entryPaths,
  };
}

export async function buildCampaignExportBundle(
  db: PrismaClient,
  storage: MediaStorage,
  actor: Actor,
  campaignTitle: string,
  assetIds: ReadonlyArray<string>,
  scope?: TenantScope,
): Promise<{ filename: string; bytes: Buffer; cleanAssetCount: number }> {
  const planRows: string[] = ['asset_id,title,kind,status,is_clean,bundle_file'];
  const archiveEntries: ZipEntryInput[] = [];
  let cleanAssetCount = 0;

  for (let i = 0; i < assetIds.length; i += 1) {
    const assetId = assetIds[i];
    if (!assetId) continue;
    const bundle = await buildAssetExportBundle(db, storage, actor, assetId, { scope });
    if (bundle.isClean) cleanAssetCount += 1;
    archiveEntries.push({
      path: `assets/${String(i + 1).padStart(2, '0')}-${bundle.filename}`,
      content: bundle.bytes,
    });
    const detail = await getAsset(db, actor, assetId, scope);
    if (detail) {
      planRows.push(
        [
          detail.id,
          `"${detail.title.replaceAll('"', '""')}"`,
          detail.kind,
          detail.status,
          String(bundle.isClean),
          bundle.filename,
        ].join(','),
      );
    }
  }

  archiveEntries.push({
    path: 'posting-plan.csv',
    content: planRows.join('\n'),
  });

  const campaignSlug = slugifyName(campaignTitle);
  return {
    filename: `${campaignSlug}-campaign-bundle.zip`,
    bytes: buildZipArchive(archiveEntries),
    cleanAssetCount,
  };
}
