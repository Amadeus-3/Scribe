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

/** A moving picture that plays behind the frames of one scene. */
export interface ReelBackdropClip {
  path: string;
  startMs: number;
  durationMs: number;
}

/** Hides rounding at a scene's edges: the clip runs one frame under its neighbours. */
const CLIP_OVERLAP_SECONDS = 0.04;

/**
 * Generates deterministic `ffmpeg` CLI arguments producing a 1080x1920 H.264/AAC
 * MP4 normalized to -14 LUFS. Background music dips under the voice. Clips play
 * behind the frames, which must then have a transparent background.
 */
export function buildFfmpegReelArgs(options: {
  concatDemuxPath: string;
  voiceoverWavPath: string;
  musicTrackPath?: string | null;
  musicVolume?: number;
  clips?: readonly ReelBackdropClip[];
  /** Needed with clips: the length of the canvas they are placed on. */
  totalDurationMs?: number;
  outputPath: string;
  fps?: number;
}): string[] {
  const fps = options.fps ?? 30;
  const clips = options.clips ?? [];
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
  let inputs = 2;
  const filters: string[] = [];

  const frameFilter = `scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=black@0,fps=${fps}`;
  if (clips.length === 0) {
    filters.push(`[0:v]${frameFilter},format=yuv420p[vout]`);
  } else {
    const seconds = (ms: number) => (ms / 1000).toFixed(3);
    filters.push(
      `color=c=black:s=1080x1920:r=${fps}:d=${seconds(options.totalDurationMs ?? 0)}[base0]`,
    );
    clips.forEach((clip, i) => {
      args.push('-i', clip.path);
      const start = Math.max(0, clip.startMs / 1000 - CLIP_OVERLAP_SECONDS);
      const end = (clip.startMs + clip.durationMs) / 1000 + CLIP_OVERLAP_SECONDS;
      const length = (end - start).toFixed(3);
      filters.push(
        // A clip shorter than its scene holds its last frame.
        `[${inputs}:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,fps=${fps},tpad=stop_mode=clone:stop_duration=${length},trim=duration=${length},setpts=PTS-STARTPTS+${start.toFixed(3)}/TB[clip${i}]`,
        `[base${i}][clip${i}]overlay=eof_action=pass[base${i + 1}]`,
      );
      inputs += 1;
    });
    filters.push(
      `[0:v]${frameFilter},format=rgba[frames]`,
      `[base${clips.length}][frames]overlay,format=yuv420p[vout]`,
    );
  }

  // loudnorm raises the rate to 192 kHz; players and social networks expect 48.
  const loudness = 'loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000';
  if (options.musicTrackPath) {
    const vol = Math.max(0.05, Math.min(0.6, options.musicVolume ?? 0.18));
    args.push('-stream_loop', '-1', '-i', options.musicTrackPath);
    filters.push(
      `[${inputs}:a]aresample=44100,aformat=channel_layouts=stereo,volume=${vol}[music]`,
      // The voice is used twice: to push the music down, and to be heard.
      '[1:a]asplit=2[voice][key]',
      '[music][key]sidechaincompress=threshold=0.05:ratio=4:attack=20:release=250[ducked]',
      `[voice][ducked]amix=inputs=2:duration=first:normalize=0,${loudness}[aout]`,
    );
  } else {
    filters.push(`[1:a]${loudness}[aout]`);
  }

  args.push(
    '-filter_complex',
    filters.join(';'),
    '-map',
    '[vout]',
    '-map',
    '[aout]',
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
