import type { AssetStatus, PrismaClient } from '@prisma/client';
import { authorize, type Actor } from '../auth/authorize';
import { auditActorFields } from '../auth/system-actor';
import { recordAudit } from '../audit/audit-log';
import { getAsset, verifyAssetExportGrant } from '../assets/asset-service';
import type { AnyAssetSpec, CarouselSpec, PostSpec, SlidesSpec } from '../assets/specs';
import { getFormatProfile, platformsOf } from '../formats/profiles';
import { getOrDefaultBrandKitSnapshot } from '../brand/brand-kit-service';
import { getMediaFileBytes } from '../media/media-service';
import { buildPdfFromImages } from '../render/renderer';
import { buildSlideDeckPptx } from '../slides/pptx-builder';
import type { MediaStorage } from '../media/storage';
import { CrossTenantAccessError, resolveScope, type ScopeNarrowing } from '../tenancy/scope';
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
  const slug = raw
    .normalize('NFC')
    .toLowerCase()
    // Letters of every alphabet are kept (with their marks), or an Arabic title
    // would leave nothing to tell files apart.
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-');
  // Short enough for file systems that count bytes, at up to four per letter.
  const short = [...slug].slice(0, 50).join('');
  return short.replace(/^-+|-+$/g, '') || 'asset';
}

/**
 * The header that names a download. Headers only carry ASCII, so the real name is
 * encoded, next to a plain one for clients that cannot read it.
 */
export function contentDisposition(filename: string): string {
  const plain = filename.replace(/[^\x20-\x7e]|["\\%]/g, '_');
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${plain}"; filename*=UTF-8''${encoded}`;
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

function formatPlatformCopy(entry: {
  caption?: string;
  hashtags?: string[];
  firstComment?: string;
}): string {
  const tags = entry.hashtags && entry.hashtags.length > 0 ? `\n\n${entry.hashtags.join(' ')}` : '';
  const comment = entry.firstComment ? `\n\n--- First comment ---\n${entry.firstComment}` : '';
  return `${entry.caption ?? ''}${tags}${comment}`.trim();
}

export async function buildAssetExportBundle(
  db: PrismaClient,
  storage: MediaStorage,
  actor: Actor,
  assetId: string,
  options: { profileId?: string; scope?: ScopeNarrowing } = {},
): Promise<AssetExportBundleResult> {
  const s = resolveScope(actor, options.scope);
  const asset = await getAsset(db, actor, assetId, s);
  if (!asset) {
    // Missing and another organisation's asset look the same (404).
    throw new CrossTenantAccessError('Asset not found.');
  }
  const grant = await verifyAssetExportGrant(db, assetId, s);
  authorize(actor, 'asset.export', { organizationId: s.organizationId, brandId: asset.brandId });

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
  const draftPages: Array<{ imageBytes: Buffer; width: number; height: number }> = [];
  let hasPdf = false;

  for (const output of currentOutputs) {
    // A draft bundle carries nothing that could be posted as it is. Images get a
    // watermark; a video cannot be marked here, so it stays in the dashboard.
    if (!isClean && output.role === 'final_video') continue;
    if (!isClean && output.role === 'pdf') {
      hasPdf = true;
      continue;
    }
    try {
      const { file, body } = await getMediaFileBytes(
        db,
        storage,
        actor,
        output.mediaFileId,
        // Outputs are read from the asset's own brand only.
        { organizationId: s.organizationId, brandId: asset.brandId },
      );
      const processedBytes =
        !isClean && file.mimeType.startsWith('image/') && !file.mimeType.includes('svg')
          ? await applyDraftWatermark(body)
          : body;
      if (!isClean && output.role === 'slide') {
        draftPages.push({
          imageBytes: processedBytes,
          width: file.width ?? 1080,
          height: file.height ?? 1350,
        });
      }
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

  if (hasPdf && draftPages.length > 0) {
    loadedOutputs.push({
      role: 'pdf',
      index: 0,
      mimeType: 'application/pdf',
      bytes: await buildPdfFromImages(draftPages, `${asset.title} (DRAFT)`),
    });
  }
  if (isClean && asset.kind === 'SLIDES') {
    const brandKit = await getOrDefaultBrandKitSnapshot(db, actor, asset.brandId, s);
    loadedOutputs.push({
      role: 'pptx',
      index: 0,
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      bytes: buildSlideDeckPptx({
        title: asset.title,
        spec: asset.spec as SlidesSpec,
        brandKit,
        language: asset.language,
      }),
    });
  }

  for (const out of loadedOutputs) {
    if (out.role === 'subtitles_srt') {
      entries.push({ path: `${rootDir}/subtitles.srt`, content: out.bytes });
    } else if (out.role === 'subtitles_vtt') {
      entries.push({ path: `${rootDir}/subtitles.vtt`, content: out.bytes });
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
      } else if (
        out.role === 'pdf' &&
        (profileMeta?.document || profileId === 'default' || profileId === 'slides_16x9')
      ) {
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
    organizationId: s.organizationId,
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

export interface PostingPlanRow {
  date: string | null;
  channels: string[];
  assetId: string;
  title: string;
  kind: string;
  status: string;
  isClean: boolean;
  bundleFile: string;
}

/** What to post where, in posting order. Pieces without a date come last. */
export function buildPostingPlanCsv(rows: readonly PostingPlanRow[]): string {
  const sorted = [...rows].sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999'));
  return [
    // The mark at the start tells Excel this is UTF-8.
    '\uFEFFdate,channels,asset_id,title,kind,status,is_clean,bundle_file',
    ...sorted.map((row) =>
      [
        row.date ?? '',
        row.channels.join(' '),
        row.assetId,
        `"${row.title.replaceAll('"', '""')}"`,
        row.kind,
        row.status,
        String(row.isClean),
        row.bundleFile,
      ].join(','),
    ),
  ].join('\n');
}

/** Nothing of these will be posted: turned down, put away, or never finished. */
const NOT_EXPORTED: ReadonlySet<AssetStatus> = new Set([
  'PLANNED',
  'GENERATION_FAILED',
  'RENDER_FAILED',
  'REJECTED',
  'ARCHIVED',
]);

export async function buildCampaignExportBundle(
  db: PrismaClient,
  storage: MediaStorage,
  actor: Actor,
  campaignTitle: string,
  assetIds: ReadonlyArray<string>,
  scope?: ScopeNarrowing,
): Promise<{ filename: string; bytes: Buffer; cleanAssetCount: number }> {
  const s = resolveScope(actor, scope);
  const planRows: PostingPlanRow[] = [];
  const archiveEntries: ZipEntryInput[] = [];
  let cleanAssetCount = 0;

  for (const assetId of assetIds) {
    const detail = await getAsset(db, actor, assetId, s);
    if (detail && NOT_EXPORTED.has(detail.status)) continue;
    const bundle = await buildAssetExportBundle(db, storage, actor, assetId, { scope: s });
    if (bundle.isClean) cleanAssetCount += 1;
    const bundleFile = `${String(archiveEntries.length + 1).padStart(2, '0')}-${bundle.filename}`;
    archiveEntries.push({ path: `assets/${bundleFile}`, content: bundle.bytes });
    if (detail) {
      planRows.push({
        date: detail.scheduledOn,
        channels: platformsOf(detail.formatProfiles),
        assetId: detail.id,
        title: detail.title,
        kind: detail.kind,
        status: detail.status,
        isClean: bundle.isClean,
        bundleFile,
      });
    }
  }

  archiveEntries.push({
    path: 'posting-plan.csv',
    content: buildPostingPlanCsv(planRows),
  });

  const campaignSlug = slugifyName(campaignTitle);
  return {
    filename: `${campaignSlug}-campaign-bundle.zip`,
    bytes: buildZipArchive(archiveEntries),
    cleanAssetCount,
  };
}
