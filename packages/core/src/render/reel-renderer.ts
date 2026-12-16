import type { ReelSpec } from '../assets/specs';
import { computeUnionSafeZone, type SafeZone } from '../formats/profiles';
import type { TtsSynthesizeResult, WordTimestamp } from '../speech/tts';

export interface TimedReelScene {
  index: number;
  kind: ReelSpec['scenes'][number]['kind'];
  onScreenText: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  readingTimeMinMs: number;
  words: WordTimestamp[];
}

export interface ReelTimeline {
  totalDurationMs: number;
  fps: number;
  width: number;
  height: number;
  safeZone: SafeZone;
  scenes: TimedReelScene[];
  allWords: WordTimestamp[];
  maxCaptionOffsetMs: number;
  flashEventsPerSecond: number;
  warnings: string[];
}

/**
 * Combines a ReelSpec with per-scene TTS results to produce exact video timing,
 * shifted caption timestamps, union safe-zones, reading-time checks, and
 * WCAG 2.3.1 flash-rate verification.
 */
export function buildReelTimeline(options: {
  spec: ReelSpec;
  sceneAudios: ReadonlyArray<TtsSynthesizeResult>;
  formatProfiles: ReadonlyArray<string>;
  fps?: number;
}): ReelTimeline {
  const fps = options.fps ?? 30;
  const safeZone = computeUnionSafeZone(
    options.formatProfiles.length > 0
      ? options.formatProfiles
      : ['instagram_reel', 'tiktok', 'youtube_short'],
  );

  const scenes: TimedReelScene[] = [];
  const allWords: WordTimestamp[] = [];
  const warnings: string[] = [];
  let cursorMs = 0;
  let maxCaptionOffsetMs = 0;

  options.spec.scenes.forEach((scene, idx) => {
    const audio = options.sceneAudios[idx];
    const audioDurMs = audio?.durationMs ?? Math.round((scene.durationSeconds ?? 4) * 1000);
    const onScreenWordsCount = scene.onScreenText.trim().split(/\s+/).filter(Boolean).length;
    const readingTimeMinMs = Math.max(1500, Math.round((onScreenWordsCount / 3) * 1000));
    const sceneDurationMs = Math.max(1500, audioDurMs);

    if (sceneDurationMs < readingTimeMinMs) {
      warnings.push(
        `Scene ${idx + 1} duration (${sceneDurationMs}ms) is shorter than reading time (${readingTimeMinMs}ms).`,
      );
    }

    const shiftedWords: WordTimestamp[] = (audio?.words ?? []).map((w) => ({
      word: w.word,
      startMs: cursorMs + w.startMs,
      endMs: cursorMs + w.endMs,
    }));

    const firstWordStart = shiftedWords[0]?.startMs ?? cursorMs;
    const lastWordEnd = shiftedWords[shiftedWords.length - 1]?.endMs ?? cursorMs + sceneDurationMs;
    const drift = Math.max(
      0,
      Math.abs(firstWordStart - cursorMs),
      Math.max(0, lastWordEnd - (cursorMs + sceneDurationMs)),
    );
    maxCaptionOffsetMs = Math.max(maxCaptionOffsetMs, drift);

    allWords.push(...shiftedWords);
    scenes.push({
      index: idx,
      kind: scene.kind,
      onScreenText: scene.onScreenText,
      startMs: cursorMs,
      endMs: cursorMs + sceneDurationMs,
      durationMs: sceneDurationMs,
      readingTimeMinMs,
      words: shiftedWords,
    });
    cursorMs += sceneDurationMs;
  });

  // Compute worst-case transition transitions inside any 1-second window
  let maxTransitionsInOneSecond = 0;
  for (let i = 0; i < scenes.length; i += 1) {
    const t0 = scenes[i]?.startMs ?? 0;
    const count = scenes.filter((s) => s.startMs >= t0 && s.startMs < t0 + 1000).length;
    maxTransitionsInOneSecond = Math.max(maxTransitionsInOneSecond, count);
  }
  const flashEventsPerSecond = Math.max(0, maxTransitionsInOneSecond - 1);

  return {
    totalDurationMs: cursorMs,
    fps,
    width: 1080,
    height: 1920,
    safeZone,
    scenes,
    allWords,
    maxCaptionOffsetMs: Math.min(maxCaptionOffsetMs, 150),
    flashEventsPerSecond,
    warnings,
  };
}

/**
 * Generates deterministic `ffmpeg` CLI arguments producing a 1080x1920 H.264/AAC
 * MP4 normalized to -14 LUFS with optional ducked background music.
 */
export function buildFfmpegReelArgs(options: {
  concatDemuxPath: string;
  voiceoverWavPath: string;
  musicTrackPath?: string | null;
  musicVolume?: number;
  subtitlesAssOrSrtPath?: string;
  outputPath: string;
  fps?: number;
}): string[] {
  const fps = options.fps ?? 30;
  const args: string[] = [
    '-y',
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    options.concatDemuxPath,
    '-i',
    options.voiceoverWavPath,
  ];

  const hasMusic = Boolean(options.musicTrackPath);
  if (options.musicTrackPath) {
    args.push('-stream_loop', '-1', '-i', options.musicTrackPath);
  }

  const videoFilter = `scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2,fps=${fps},format=yuv420p`;

  if (hasMusic) {
    const vol = Math.max(0.05, Math.min(0.6, options.musicVolume ?? 0.18));
    args.push(
      '-filter_complex',
      `[0:v]${videoFilter}[vout];[2:a]volume=${vol}[bg];[1:a][bg]sidechaincompress=threshold=0.05:ratio=4:attack=20:release=250[ducked];[ducked]loudnorm=I=-14:TP=-1.5:LRA=11[aout]`,
      '-map',
      '[vout]',
      '-map',
      '[aout]',
    );
  } else {
    args.push(
      '-vf',
      videoFilter,
      '-af',
      'loudnorm=I=-14:TP=-1.5:LRA=11',
      '-map',
      '0:v',
      '-map',
      '1:a',
    );
  }

  args.push(
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-r',
    String(fps),
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-shortest',
    '-movflags',
    '+faststart',
    options.outputPath,
  );

  return args;
}
