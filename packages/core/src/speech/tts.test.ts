import { describe, expect, it, vi } from 'vitest';
import type { VoiceModel } from '../ai/media-models';
import {
  MockTtsProvider,
  OpenRouterTtsProvider,
  enforceReelDurationGate,
  formatSrt,
  formatVtt,
  hashVoiceoverCacheKey,
  mp3DurationMs,
} from './tts';

describe('speech/tts', () => {
  it('changes only the edited scene cache key (per-scene voiceover cache)', () => {
    const s1 = hashVoiceoverCacheKey({
      provider: 'elevenlabs',
      voiceId: 'v1',
      text: 'First hook',
      speed: 1,
    });
    const s2 = hashVoiceoverCacheKey({
      provider: 'elevenlabs',
      voiceId: 'v1',
      text: 'Second point',
      speed: 1,
    });
    const s2Edited = hashVoiceoverCacheKey({
      provider: 'elevenlabs',
      voiceId: 'v1',
      text: 'Second point edited',
      speed: 1,
    });

    expect(s1).toBe(
      hashVoiceoverCacheKey({
        provider: 'elevenlabs',
        voiceId: 'v1',
        text: 'First hook',
        speed: 1,
      }),
    );
    expect(s2).not.toBe(s2Edited);
  });

  it('MockTtsProvider synthesizes RIFF WAV headers + timestamps and exports valid SRT & VTT', async () => {
    const tts = new MockTtsProvider();
    const res = await tts.synthesize({
      text: 'Focus on clear value metrics for every pricing tier.',
      voiceId: 'default',
    });

    expect(res.audioBytes.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(res.words.length).toBe(9);
    const srt = formatSrt(res.words);
    const vtt = formatVtt(res.words);
    expect(srt).toContain('00:00:00,000 -->');
    expect(vtt).toContain('WEBVTT');
  });

  it('changes the cache key with the model, so switching models re-records', () => {
    const base = { provider: 'openrouter', voiceId: 'sarah', text: 'Hi', speed: 1 };
    expect(hashVoiceoverCacheKey({ ...base, model: 'a' })).not.toBe(
      hashVoiceoverCacheKey({ ...base, model: 'b' }),
    );
  });

  it('enforces 15-60s reel duration bounds', () => {
    expect(enforceReelDurationGate(8).ok).toBe(false);
    expect(enforceReelDurationGate(32).ok).toBe(true);
    expect(enforceReelDurationGate(75).ok).toBe(false);
  });
});

/** Silent MPEG 1 Layer III frames: 128 kbps, 44.1 kHz, 417 bytes, 26.12 ms each. */
function mp3(frames: number): Buffer {
  const frame = Buffer.alloc(417);
  frame.writeUInt32BE(0xfffb9000, 0);
  return Buffer.concat(Array.from({ length: frames }, () => frame));
}

describe('mp3DurationMs', () => {
  it('adds up the frames, skipping an ID3 tag', () => {
    const tag = Buffer.concat([
      Buffer.from('ID3'),
      Buffer.from([4, 0, 0, 0, 0, 1, 2]),
      Buffer.alloc(130, 0xff),
    ]);
    expect(mp3DurationMs(mp3(100))).toBe(2612);
    expect(mp3DurationMs(Buffer.concat([tag, mp3(100)]))).toBe(2612);
    expect(mp3DurationMs(Buffer.from('not audio at all'))).toBeNull();
  });
});

describe('OpenRouterTtsProvider', () => {
  const timed: VoiceModel = {
    id: 'elevenlabs/eleven-v4-turbo',
    name: 'Eleven',
    voices: ['george', 'sarah'],
    wordTimings: true,
    speed: { min: 0.7, max: 1.2 },
    usdPerMillionChars: 40,
  };
  const bodyOf = (fetchFn: ReturnType<typeof vi.fn<typeof fetch>>) =>
    JSON.parse(String(fetchFn.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;

  it('uses the real word timings and the full length of the audio', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () =>
      Response.json({
        audio: mp3(100).toString('base64'),
        words: [
          { text: 'Hi', start: 0, end: 0.2 },
          { text: 'there', start: 0.25, end: 0.55 },
        ],
      }),
    );
    const result = await new OpenRouterTtsProvider('k', timed, fetchFn).synthesize({
      text: 'Hi there',
      voiceId: 'default',
      speed: 1.25,
    });
    expect(result.words).toEqual([
      { word: 'Hi', startMs: 0, endMs: 200 },
      { word: 'there', startMs: 250, endMs: 550 },
    ]);
    // Not 550: cutting at the last word would clip its tail.
    expect(result.durationMs).toBe(2612);
    expect(result.nativeTimestamps).toBe(true);
    expect(bodyOf(fetchFn)).toMatchObject({
      voice: 'george',
      speed: 1.2,
      timestamp_granularities: ['word'],
    });
  });

  it('spreads captions over the audio when a model has no timings', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => new Response(new Uint8Array(mp3(100))));
    const model = { ...timed, wordTimings: false, speed: null, voices: [] };
    const result = await new OpenRouterTtsProvider('k', model, fetchFn).synthesize({
      text: 'Hi there',
      voiceId: 'default',
      speed: 1.25,
    });
    expect(result.words.at(-1)?.endMs).toBe(2612);
    expect(result.nativeTimestamps).toBe(false);
    // Asking for something the model lacks is a 404 on OpenRouter.
    expect(bodyOf(fetchFn)).toEqual({ model: timed.id, input: 'Hi there', response_format: 'mp3' });
  });
});
