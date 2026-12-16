import { createHash } from 'node:crypto';
import { z } from 'zod';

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
  voiceId: string;
  text: string;
  speed: number;
}): string {
  const normalized = JSON.stringify({
    provider: args.provider,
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

/** Real length of a PCM WAV, or null if it is not one. */
export function wavDurationMs(bytes: Buffer): number | null {
  if (bytes.byteLength < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF') return null;
  let offset = 12;
  let byteRate = 0;
  while (offset + 8 <= bytes.byteLength) {
    const id = bytes.toString('ascii', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    if (id === 'fmt ' && offset + 20 <= bytes.byteLength)
      byteRate = bytes.readUInt32LE(offset + 16);
    if (id === 'data') {
      if (byteRate === 0) return null;
      // Streamed WAVs declare a placeholder size, so trust the bytes we have.
      const available = Math.min(size, bytes.byteLength - offset - 8);
      return Math.round((available / byteRate) * 1000);
    }
    offset += 8 + size + (size % 2);
  }
  return null;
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

/** ElevenLabs TTS with native `/with-timestamps` word alignment (M0 decision D5). */
export class ElevenLabsTtsProvider implements TtsProvider {
  readonly id = 'elevenlabs';

  constructor(
    private readonly apiKey: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async synthesize(input: TtsSynthesizeInput): Promise<TtsSynthesizeResult> {
    const speed = input.speed ?? 1;
    const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(input.voiceId)}/with-timestamps`;
    const res = await this.fetchFn(url, {
      method: 'POST',
      headers: {
        'xi-api-key': this.apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        text: input.text,
        model_id: 'eleven_multilingual_v2',
        voice_settings: { stability: 0.5, similarity_boost: 0.75, speed },
      }),
    });

    if (!res.ok) {
      throw new Error(`ElevenLabs TTS failed with HTTP ${res.status}`);
    }

    const json = (await res.json()) as {
      audio_base64: string;
      alignment?: {
        characters: string[];
        character_start_times_seconds: number[];
        character_end_times_seconds: number[];
      };
    };

    const audioBytes = Buffer.from(json.audio_base64, 'base64');
    const words: WordTimestamp[] = [];

    if (json.alignment && json.alignment.characters.length > 0) {
      const chars = json.alignment.characters;
      const starts = json.alignment.character_start_times_seconds;
      const ends = json.alignment.character_end_times_seconds;
      let buf = '';
      let wordStart = 0;
      let wordEnd = 0;

      for (let i = 0; i < chars.length; i += 1) {
        const ch = chars[i] ?? '';
        const s = Math.round((starts[i] ?? 0) * 1000);
        const e = Math.round((ends[i] ?? 0) * 1000);
        if (/\s/.test(ch)) {
          if (buf.length > 0) {
            words.push({ word: buf, startMs: wordStart, endMs: Math.max(wordStart + 1, wordEnd) });
            buf = '';
          }
        } else {
          if (buf.length === 0) wordStart = s;
          wordEnd = e;
          buf += ch;
        }
      }
      if (buf.length > 0) {
        words.push({ word: buf, startMs: wordStart, endMs: Math.max(wordStart + 1, wordEnd) });
      }
    }

    const lastEnd =
      words[words.length - 1]?.endMs ??
      Math.max(1500, Math.round((input.text.split(/\s+/).length / 2.5) * 1000));
    const finalWords =
      words.length > 0 ? words : estimateProportionalWordTimestamps(input.text, lastEnd);

    return {
      provider: this.id,
      voiceId: input.voiceId,
      cacheKey: hashVoiceoverCacheKey({
        provider: this.id,
        voiceId: input.voiceId,
        text: input.text,
        speed,
      }),
      mimeType: 'audio/mpeg',
      audioBytes,
      durationMs: lastEnd,
      words: finalWords,
      nativeTimestamps: words.length > 0,
    };
  }
}

/** OpenAI Audio Speech provider with proportional alignment fallback. */
export class OpenAiTtsProvider implements TtsProvider {
  readonly id = 'openai';

  constructor(
    private readonly apiKey: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async synthesize(input: TtsSynthesizeInput): Promise<TtsSynthesizeResult> {
    const speed = input.speed ?? 1;
    const res = await this.fetchFn('https://api.openai.com/v1/audio/speech', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini-tts',
        voice: input.voiceId || 'alloy',
        input: input.text,
        speed,
        response_format: 'wav',
      }),
    });

    if (!res.ok) {
      throw new Error(`OpenAI TTS failed with HTTP ${res.status}`);
    }

    const audioBytes = Buffer.from(await res.arrayBuffer());
    const wordLen = Math.max(1, input.text.trim().split(/\s+/).filter(Boolean).length);
    const durationMs =
      wavDurationMs(audioBytes) ?? Math.max(1500, Math.round((wordLen / (2.5 * speed)) * 1000));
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
      audioBytes,
      durationMs,
      words,
      nativeTimestamps: false,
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
