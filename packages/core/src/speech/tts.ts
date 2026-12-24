import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { VoiceModel } from '../ai/media-models';
import { openRouterMediaRequest } from '../ai/openrouter-http';

export const WordTimestampSchema = z.object({
  word: z.string(),
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().nonnegative(),
});
export type WordTimestamp = z.infer<typeof WordTimestampSchema>;

export interface TtsSynthesizeInput {
  text: string;
  voiceId: string;
  speed?: number;
  language?: string;
}

export interface TtsSynthesizeResult {
  provider: string;
  voiceId: string;
  cacheKey: string;
  mimeType: string;
  audioBytes: Buffer;
  durationMs: number;
  words: WordTimestamp[];
  nativeTimestamps: boolean;
}

export interface TtsProvider {
  readonly id: string;
  synthesize(input: TtsSynthesizeInput): Promise<TtsSynthesizeResult>;
}

/**
 * Deterministic per-scene cache key: editing one reel scene's voiceover
 * changes only that scene's hash so unaffected scenes reuse cached audio.
 */
export function hashVoiceoverCacheKey(args: {
  provider: string;
  model?: string;
  voiceId: string;
  text: string;
  speed: number;
}): string {
  const normalized = JSON.stringify({
    provider: args.provider,
    model: args.model,
    voiceId: args.voiceId,
    text: args.text.trim(),
    speed: Number(args.speed.toFixed(2)),
  });
  return createHash('sha256').update(normalized).digest('hex');
}

export function buildSilentWavHeader(durationMs: number, sampleRate = 16000): Buffer {
  const safeMs = Math.max(200, Math.round(durationMs));
  const numSamples = Math.round((safeMs / 1000) * sampleRate);
  const dataSize = numSamples * 2;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataSize, 40);
  // Keep buffer compact (header + 32 bytes sample tail for tests if needed, or exact silent PCM)
  return Buffer.concat([header, Buffer.alloc(Math.min(dataSize, 4096))]);
}

const MP3_KBPS = {
  v1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  v2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
} as const;
const MP3_SAMPLE_RATES = [44100, 48000, 32000] as const;

/** Real length of an MP3, read frame by frame, or null if it is not one. */
export function mp3DurationMs(bytes: Buffer): number | null {
  let offset = 0;
  if (bytes.byteLength >= 10 && bytes.toString('latin1', 0, 3) === 'ID3') {
    // The tag's size is stored in 7-bit bytes.
    const size = [6, 7, 8, 9].reduce((sum, at) => sum * 128 + (bytes.readUInt8(at) & 0x7f), 0);
    offset = 10 + size;
  }
  let seconds = 0;
  while (offset + 4 <= bytes.byteLength) {
    const header = bytes.readUInt32BE(offset);
    const version = (header >>> 19) & 3; // 3 = MPEG 1, 2 = MPEG 2, 0 = MPEG 2.5
    const isLayer3 = header >>> 21 === 0x7ff && ((header >>> 17) & 3) === 1 && version !== 1;
    const kbps = MP3_KBPS[version === 3 ? 'v1' : 'v2'][(header >>> 12) & 15];
    const baseRate = MP3_SAMPLE_RATES[(header >>> 10) & 3];
    if (!isLayer3 || !kbps || !baseRate) {
      offset += 1;
      continue;
    }
    const sampleRate = baseRate / (version === 3 ? 1 : version === 2 ? 2 : 4);
    const samples = version === 3 ? 1152 : 576;
    seconds += samples / sampleRate;
    offset += Math.floor((samples * kbps * 125) / sampleRate) + ((header >>> 9) & 1);
  }
  return seconds > 0 ? Math.round(seconds * 1000) : null;
}

export function estimateProportionalWordTimestamps(
  text: string,
  durationMs: number,
): WordTimestamp[] {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  const totalWeight = tokens.reduce((sum, tok) => sum + Math.max(2, tok.length), 0);
  let cursor = 0;

  return tokens.map((word, idx) => {
    const weight = Math.max(2, word.length);
    const slice =
      idx === tokens.length - 1
        ? Math.max(50, durationMs - cursor)
        : Math.max(50, Math.round((weight / totalWeight) * durationMs));
    const startMs = cursor;
    const endMs = Math.min(durationMs, startMs + slice);
    cursor = endMs;
    return { word, startMs, endMs: Math.max(startMs + 1, endMs) };
  });
}

/** Deterministic offline TTS provider for tests and sandboxed previews. */
export class MockTtsProvider implements TtsProvider {
  readonly id = 'mock';

  async synthesize(input: TtsSynthesizeInput): Promise<TtsSynthesizeResult> {
    const speed = input.speed ?? 1;
    const wordsList = input.text.trim().split(/\s+/).filter(Boolean);
    const wordsPerSec = 2.5 * speed;
    const durationMs = Math.max(1500, Math.round((wordsList.length / wordsPerSec) * 1000));
    const words = estimateProportionalWordTimestamps(input.text, durationMs);
    return {
      provider: this.id,
      voiceId: input.voiceId,
      cacheKey: hashVoiceoverCacheKey({
        provider: this.id,
        voiceId: input.voiceId,
        text: input.text,
        speed,
      }),
      mimeType: 'audio/wav',
      audioBytes: buildSilentWavHeader(durationMs),
      durationMs,
      words,
      nativeTimestamps: true,
    };
  }
}

const TimedSpeechSchema = z.object({
  audio: z.string().min(1),
  words: z.array(z.object({ text: z.string(), start: z.number(), end: z.number() })).default([]),
});
const SPEECH_TIMEOUT_MS = 120_000;

/** Any voice model on OpenRouter; `model` says what it can do. */
export class OpenRouterTtsProvider implements TtsProvider {
  readonly id = 'openrouter';

  constructor(
    private readonly apiKey: string,
    private readonly model: VoiceModel,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  /** The speed this model will really speak at. */
  speedFor(requested = 1): number {
    const range = this.model.speed;
    return range ? Math.min(range.max, Math.max(range.min, requested)) : 1;
  }

  async synthesize(input: TtsSynthesizeInput): Promise<TtsSynthesizeResult> {
    const { id: model, voices, wordTimings } = this.model;
    const speed = this.speedFor(input.speed);
    const voice = input.voiceId === 'default' ? voices[0] : input.voiceId;
    const response = await openRouterMediaRequest({
      apiKey: this.apiKey,
      path: '/audio/speech',
      model,
      body: {
        model,
        input: input.text,
        response_format: 'mp3',
        ...(voice ? { voice } : {}),
        ...(speed !== 1 ? { speed } : {}),
        ...(wordTimings ? { timestamp_granularities: ['word'] } : {}),
      },
      timeoutMs: SPEECH_TIMEOUT_MS,
      fetchFn: this.fetchFn,
    });

    // With timings the reply is JSON; without, it is the audio itself.
    const timed = wordTimings ? TimedSpeechSchema.parse(await response.json()) : null;
    const audioBytes = timed
      ? Buffer.from(timed.audio, 'base64')
      : Buffer.from(await response.arrayBuffer());
    const nativeWords = (timed?.words ?? []).flatMap(({ text, start, end }) => {
      const word = text.trim();
      const startMs = Math.max(0, Math.round(start * 1000));
      return word ? [{ word, startMs, endMs: Math.max(startMs + 1, Math.round(end * 1000)) }] : [];
    });
    const audioMs = mp3DurationMs(audioBytes);
    if (audioMs === null) throw new Error(`${model} returned audio that is not an MP3.`);
    const durationMs = Math.max(audioMs, nativeWords.at(-1)?.endMs ?? 0);

    return {
      provider: this.id,
      voiceId: input.voiceId,
      cacheKey: hashVoiceoverCacheKey({
        provider: this.id,
        model,
        voiceId: input.voiceId,
        text: input.text,
        speed,
      }),
      mimeType: 'audio/mpeg',
      audioBytes,
      durationMs,
      words:
        nativeWords.length > 0
          ? nativeWords
          : estimateProportionalWordTimestamps(input.text, durationMs),
      nativeTimestamps: nativeWords.length > 0,
    };
  }
}

export function enforceReelDurationGate(
  totalSeconds: number,
  minSeconds = 15,
  maxSeconds = 60,
): { ok: boolean; reason?: string; recommendedWords: { min: number; max: number } } {
  const recommendedWords = {
    min: Math.round(minSeconds * 2.5),
    max: Math.round(maxSeconds * 2.5),
  };
  if (totalSeconds < minSeconds) {
    return {
      ok: false,
      reason: `Total reel duration (${totalSeconds.toFixed(1)}s) is shorter than ${minSeconds}s minimum.`,
      recommendedWords,
    };
  }
  if (totalSeconds > maxSeconds) {
    return {
      ok: false,
      reason: `Total reel duration (${totalSeconds.toFixed(1)}s) exceeds ${maxSeconds}s ceiling.`,
      recommendedWords,
    };
  }
  return { ok: true, recommendedWords };
}

function formatSubtitleTime(ms: number, decimalSep: ',' | '.'): string {
  const totalMs = Math.max(0, Math.round(ms));
  const hrs = Math.floor(totalMs / 3_600_000);
  const mins = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const millis = totalMs % 1000;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}${decimalSep}${String(millis).padStart(3, '0')}`;
}

function groupWordsIntoCues(
  words: ReadonlyArray<WordTimestamp>,
  maxWordsPerCue = 5,
): Array<{ startMs: number; endMs: number; text: string }> {
  const cues: Array<{ startMs: number; endMs: number; text: string }> = [];
  for (let i = 0; i < words.length; i += maxWordsPerCue) {
    const slice = words.slice(i, i + maxWordsPerCue);
    const first = slice[0];
    const last = slice[slice.length - 1];
    if (!first || !last) continue;
    cues.push({
      startMs: first.startMs,
      endMs: Math.max(first.startMs + 1, last.endMs),
      text: slice.map((w) => w.word).join(' '),
    });
  }
  return cues;
}

export function formatSrt(words: ReadonlyArray<WordTimestamp>): string {
  const cues = groupWordsIntoCues(words);
  return cues
    .map(
      (cue, idx) =>
        `${idx + 1}\n${formatSubtitleTime(cue.startMs, ',')} --> ${formatSubtitleTime(cue.endMs, ',')}\n${cue.text}\n`,
    )
    .join('\n');
}

export function formatVtt(words: ReadonlyArray<WordTimestamp>): string {
  const cues = groupWordsIntoCues(words);
  const body = cues
    .map(
      (cue) =>
        `${formatSubtitleTime(cue.startMs, '.')} --> ${formatSubtitleTime(cue.endMs, '.')}\n${cue.text}\n`,
    )
    .join('\n');
  return `WEBVTT\n\n${body}`;
}
