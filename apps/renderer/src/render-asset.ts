import { Buffer } from 'node:buffer';
import {
  AssetRenderRequestedDataSchema,
  resolveEventTenant,
  systemActorFor,
  buildReelTimeline,
  computeRenderHash,
  formatSrt,
  formatVtt,
  getMediaFileBytes,
  loadRenderContext,
  logger,
  saveRenderedOutputs,
  type AssetRenderedData,
  type AssetRenderRequestedData,
  type MediaStorage,
  type PrismaClient,
  type ReelSpec,
  type RenderContext,
  type RenderedFile,
  type RenderedOutputInput,
  type Renderer,
  type SystemActor,
} from '@scribe/core';
import { buildReelFrames, buildStillFrames } from './frames';
import { loadBrandFontCss } from './fonts';
import { encodeReelVideo, type ReelEncoder } from './reel-video';

export interface RenderDeps {
  db: PrismaClient;
  storage: MediaStorage;
  renderer: Renderer;
  loadFontCss?: typeof loadBrandFontCss;
  encodeVideo?: ReelEncoder;
}

type RenderedOutputFile = AssetRenderedData['files'][number];

/** Who the render runs as and where: always the asset's organisation, read from the database. */
interface RenderTenant {
  actor: SystemActor;
  scope: { organizationId: string; brandId: string };
}

function toOutput(file: RenderedFile): RenderedOutputInput {
  if (file.mimeType !== 'image/png' && file.mimeType !== 'application/pdf') {
    throw new Error(`Unexpected rendered file type ${file.mimeType}.`);
  }
  return { ...file, mimeType: file.mimeType };
}

async function renderStillAsset(
  context: RenderContext,
  fontCss: string,
  renderer: Renderer,
): Promise<{ outputs: RenderedOutputInput[]; files: RenderedOutputFile[] }> {
  const { asset } = context;
  const frames = buildStillFrames(context, fontCss);
  const rendered = await renderer.renderStills({
    assetId: asset.id,
    version: asset.currentVersion,
    frames,
    producePdf: asset.kind === 'CAROUSEL' || asset.kind === 'SLIDES',
    pdfTitle: asset.title,
  });
  return {
    outputs: rendered.map(toOutput),
    files: rendered.map((file) => ({
      role: file.role,
      bytes: file.bytes.byteLength,
      width: file.width,
      height: file.height,
      ...(file.role === 'pdf' ? { pages: frames.length } : {}),
    })),
  };
}

async function renderReelAsset(
  context: RenderContext,
  fontCss: string,
  payload: AssetRenderRequestedData,
  deps: RenderDeps,
  { actor, scope }: RenderTenant,
): Promise<{ outputs: RenderedOutputInput[]; files: RenderedOutputFile[] }> {
  const { asset } = context;
  const spec = asset.spec as ReelSpec;
  const tracks = new Map((payload.voiceover ?? []).map((track) => [track.sceneIndex, track]));
  const audios = await Promise.all(
    spec.scenes.map(async (_, index) => {
      const mediaFileId = tracks.get(index)?.mediaFileId;
      if (!mediaFileId) return null;
      return (await getMediaFileBytes(deps.db, deps.storage, actor, mediaFileId, scope)).body;
    }),
  );

  const loadFile = async (id: string) =>
    (await getMediaFileBytes(deps.db, deps.storage, actor, id, scope)).body;
  const music = payload.musicFileId ? await loadFile(payload.musicFileId) : null;
  const clipFiles = await Promise.all(
    (payload.clips ?? []).map(async ({ sceneIndex, mediaFileId }) => ({
      sceneIndex,
      video: await loadFile(mediaFileId),
    })),
  );

  const timeline = buildReelTimeline({
    spec,
    formatProfiles: asset.formatProfiles,
    sceneAudios: spec.scenes.map((scene, index) => {
      const track = tracks.get(index);
      return {
        provider: 'voiceover',
        voiceId: '',
        cacheKey: '',
        mimeType: '',
        audioBytes: Buffer.alloc(0),
        durationMs: track?.durationMs ?? Math.round((scene.durationSeconds ?? 4) * 1000),
        words: track?.words ?? [],
        nativeTimestamps: false,
      };
    }),
  });

  const clips = clipFiles.flatMap(({ sceneIndex, video }) => {
    const scene = timeline.scenes[sceneIndex];
    return scene
      ? [{ sceneIndex, video, startMs: scene.startMs, durationMs: scene.durationMs }]
      : [];
  });
  const frames = buildReelFrames(
    context,
    timeline,
    fontCss,
    new Set(clips.map(({ sceneIndex }) => sceneIndex)),
  );
  // Drawn last and kept out of the video: a frame made for a clip has no
  // background of its own, so it cannot be the cover.
  const coverFrame = buildStillFrames(context, fontCss)[0];
  const pictures = await deps.renderer.renderStills({
    assetId: asset.id,
    version: asset.currentVersion,
    frames: coverFrame ? [...frames, { ...coverFrame, index: frames.length }] : frames,
  });
  const video = await (deps.encodeVideo ?? encodeReelVideo)({
    frames: pictures.slice(0, frames.length).map((picture, i) => ({
      png: picture.bytes,
      durationMs: frames[i]?.durationMs ?? 0,
    })),
    music: music ? { audio: music, volume: spec.music.volume } : null,
    clips,
    scenes: timeline.scenes.map((scene, i) => ({
      audio: audios[i] ?? null,
      durationMs: scene.durationMs,
    })),
  });

  const renderHash = computeRenderHash({
    templateId: asset.templateId,
    brandKitVersion: context.brandKit.version,
    language: asset.language,
    aspectRatio: asset.aspectRatio,
    colorScheme: spec.colorScheme,
    slotSpec: {
      frames: frames.map((frame) => [frame.renderHash, frame.durationMs]),
      music: payload.musicFileId ?? null,
      clips: payload.clips ?? [],
    },
  });
  const size = { width: timeline.width, height: timeline.height };
  const cover = pictures[frames.length] ?? pictures[0];
  const outputs: RenderedOutputInput[] = [
    {
      role: 'final_video',
      index: 0,
      renderHash,
      mimeType: 'video/mp4',
      bytes: video,
      ...size,
      durationMs: timeline.totalDurationMs,
    },
  ];
  if (cover) {
    outputs.push({
      role: 'cover',
      index: 0,
      renderHash,
      mimeType: 'image/png',
      bytes: cover.bytes,
      ...size,
    });
  }
  if (timeline.allWords.length > 0) {
    outputs.push(
      {
        role: 'subtitles_srt',
        index: 0,
        renderHash,
        mimeType: 'application/x-subrip',
        bytes: Buffer.from(formatSrt(timeline.allWords), 'utf8'),
      },
      {
        role: 'subtitles_vtt',
        index: 0,
        renderHash,
        mimeType: 'text/vtt',
        bytes: Buffer.from(formatVtt(timeline.allWords), 'utf8'),
      },
    );
  }
  return {
    outputs,
    files: [
      {
        role: 'final_video',
        bytes: video.byteLength,
        ...size,
        durationSeconds: Number((timeline.totalDurationMs / 1000).toFixed(1)),
        hasVoiceover: audios.some((audio) => audio !== null),
      },
    ],
  };
}

/**
 * Music and clips are extras. One that was deleted meanwhile, or that ffmpeg
 * cannot read, would fail every try the same way, so the reel is made without
 * them instead. The frames are drawn again: those made for a clip are see-through.
 */
async function renderReelWithExtras(
  ...[context, fontCss, payload, deps, tenant]: Parameters<typeof renderReelAsset>
): ReturnType<typeof renderReelAsset> {
  try {
    return await renderReelAsset(context, fontCss, payload, deps, tenant);
  } catch (e) {
    if (!payload.musicFileId && !payload.clips?.length) throw e;
    logger.warn(
      { assetId: payload.assetId, error: e instanceof Error ? e.message : 'unknown' },
      'reel failed with its music and clips; making it without them',
    );
    const plain = { ...payload, musicFileId: null, clips: [] };
    return renderReelAsset(context, fontCss, plain, deps, tenant);
  }
}

/**
 * Draw one exact version of an asset and store the files. Returns null when the
 * asset is gone or has moved on since the request, so a stale job never
 * overwrites newer work.
 *
 * The organisation and brand are the asset's, read from the database, and the
 * render runs as that organisation's system actor. A payload naming another
 * organisation or brand throws `EventTenantMismatchError` before anything is
 * drawn or stored.
 */
export async function renderAsset(
  rawData: unknown,
  deps: RenderDeps,
): Promise<AssetRenderedData | null> {
  const payload = AssetRenderRequestedDataSchema.parse(rawData);
  const startedAt = Date.now();
  const tenant = await resolveEventTenant(
    deps.db,
    { kind: 'asset', id: payload.assetId },
    { organizationId: payload.organizationId, brandId: payload.brandId },
  );
  if (!tenant) return null;
  const scope = { organizationId: tenant.organizationId, brandId: tenant.brandId };
  const actor = systemActorFor(tenant.organizationId);

  const context = await loadRenderContext(deps.db, deps.storage, actor, {
    assetId: payload.assetId,
    version: payload.version,
    scope,
  });
  if (!context) return null;

  const fontCss = await (deps.loadFontCss ?? loadBrandFontCss)(
    context.brandKit.typography,
    context.asset.language,
  );
  const { outputs, files } =
    context.asset.kind === 'REEL'
      ? await renderReelWithExtras(context, fontCss, payload, deps, { actor, scope })
      : await renderStillAsset(context, fontCss, deps.renderer);

  await saveRenderedOutputs(deps.db, deps.storage, actor, {
    assetId: payload.assetId,
    brandId: scope.brandId,
    version: payload.version,
    outputs,
    scope,
  });

  return {
    ...scope,
    assetId: payload.assetId,
    version: payload.version,
    outputCount: outputs.length,
    renderSeconds: Number(((Date.now() - startedAt) / 1000).toFixed(3)),
    files,
  };
}
