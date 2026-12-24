import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildFfmpegReelArgs, toRgbaPng } from '@scribe/core';

const FFMPEG_TIMEOUT_MS = 5 * 60_000;

export interface ReelVideoInput {
  frames: ReadonlyArray<{ png: Buffer; durationMs: number }>;
  /** One per scene, in order. Null audio is silence of that length. */
  scenes: ReadonlyArray<{ audio: Buffer | null; durationMs: number }>;
  music?: { audio: Buffer; volume: number } | null;
  /** Videos that play behind the frames of a scene. */
  clips?: ReadonlyArray<{ video: Buffer; startMs: number; durationMs: number }>;
}

export type ReelEncoder = (input: ReelVideoInput) => Promise<Buffer>;

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.env.FFMPEG_PATH?.trim() || 'ffmpeg',
      ['-hide_banner', '-loglevel', 'error', ...args],
      {
        stdio: ['ignore', 'ignore', 'pipe'],
        timeout: FFMPEG_TIMEOUT_MS,
        killSignal: 'SIGKILL',
      },
    );
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-2000);
    });
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`ffmpeg exited with ${code}: ${stderr.trim()}`)),
    );
  });
}

/**
 * Join the scenes' audio into one track. Each scene is padded or cut to its
 * exact length, otherwise the voice drifts away from the pictures.
 */
export function buildVoiceTrackArgs(
  scenes: ReadonlyArray<{ path: string | null; durationMs: number }>,
  outputPath: string,
): string[] {
  const inputs = scenes.flatMap(({ path }) =>
    path ? ['-i', path] : ['-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo'],
  );
  const trims = scenes.map(
    ({ durationMs }, i) =>
      `[${i}:a]aresample=44100,aformat=channel_layouts=stereo,apad,atrim=0:${(durationMs / 1000).toFixed(3)},asetpts=N/SR/TB[a${i}]`,
  );
  const joined = `${scenes.map((_, i) => `[a${i}]`).join('')}concat=n=${scenes.length}:v=0:a=1[out]`;
  return [
    '-y',
    ...inputs,
    '-filter_complex',
    [...trims, joined].join(';'),
    '-map',
    '[out]',
    outputPath,
  ];
}

/** Playlist for ffmpeg's concat demuxer. */
export function buildFramePlaylist(
  frames: ReadonlyArray<{ path: string; durationMs: number }>,
): string {
  const lines = frames.flatMap(({ path, durationMs }) => [
    `file '${path}'`,
    `duration ${(durationMs / 1000).toFixed(3)}`,
  ]);
  // The demuxer ignores the last duration unless the file is listed once more.
  const last = frames[frames.length - 1];
  return ['ffconcat version 1.0', ...lines, ...(last ? [`file '${last.path}'`] : [])].join('\n');
}

export const encodeReelVideo: ReelEncoder = async ({ frames, scenes, music, clips = [] }) => {
  const dir = await mkdtemp(join(tmpdir(), 'scribe-reel-'));
  try {
    const framePaths: Array<{ path: string; durationMs: number }> = [];
    // One at a time: a long reel has 150 frames, and converting them all at once
    // needs more memory than the renderer is given.
    for (const [i, frame] of frames.entries()) {
      const path = join(dir, `frame-${i}.png`);
      // Mixing pictures with and without transparency would restart ffmpeg's
      // filters halfway, and the clips with them.
      await writeFile(path, clips.length > 0 ? await toRgbaPng(frame.png) : frame.png);
      framePaths.push({ path, durationMs: frame.durationMs });
    }
    const scenePaths = await Promise.all(
      scenes.map(async (scene, i) => {
        if (!scene.audio) return { path: null, durationMs: scene.durationMs };
        const path = join(dir, `voice-${i}`);
        await writeFile(path, scene.audio);
        return { path, durationMs: scene.durationMs };
      }),
    );
    const clipPaths = await Promise.all(
      clips.map(async ({ video, startMs, durationMs }, i) => {
        const path = join(dir, `clip-${i}.mp4`);
        await writeFile(path, video);
        return { path, startMs, durationMs };
      }),
    );
    const musicPath = music ? join(dir, 'music') : null;
    if (music && musicPath) await writeFile(musicPath, music.audio);
    const playlist = join(dir, 'frames.ffconcat');
    const voice = join(dir, 'voice.wav');
    const output = join(dir, 'reel.mp4');
    await writeFile(playlist, buildFramePlaylist(framePaths));
    await runFfmpeg(buildVoiceTrackArgs(scenePaths, voice));
    await runFfmpeg(
      buildFfmpegReelArgs({
        concatDemuxPath: playlist,
        voiceoverWavPath: voice,
        musicTrackPath: musicPath,
        musicVolume: music?.volume,
        clips: clipPaths,
        totalDurationMs: scenes.reduce((sum, scene) => sum + scene.durationMs, 0),
        outputPath: output,
      }),
    );
    return await readFile(output);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};
