import { describe, expect, it } from 'vitest';
import {
  ElevenLabsTtsProvider,
  MockTtsProvider,
  enforceReelDurationGate,
  formatSrt,
  formatVtt,
  hashVoiceoverCacheKey,
} from './tts';

describe('speech/tts', () => {
  it('changes only the edited scene cache key (per-scene voiceover cache)', () => {
    const s1 = hashVoiceoverCacheKey({ provider: 'elevenlabs', voiceId: 'v1', text: 'First hook', speed: 1 });
    const s2 = hashVoiceoverCacheKey({ provider: 'elevenlabs', voiceId: 'v1', text: 'Second point', speed: 1 });
    const s2Edited = hashVoiceoverCacheKey({ provider: 'elevenlabs', voiceId: 'v1', text: 'Second point edited', speed: 1 });

    expect(s1).toBe(hashVoiceoverCacheKey({ provider: 'elevenlabs', voiceId: 'v1', text: 'First hook', speed: 1 }));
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

  it('ElevenLabsTtsProvider extracts native word timestamps from alignment response', async () => {
    const provider = new ElevenLabsTtsProvider('xi-test', async () =>
      new Response(
        JSON.stringify({
          audio_base64: Buffer.from('fake-mp3').toString('base64'),
          alignment: {
            characters: ['H', 'i', ' ', 't', 'h', 'e', 'r', 'e'],
            character_start_times_seconds: [0.0, 0.1, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45],
            character_end_times_seconds: [0.1, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.55],
          },
        }),
        { status: 200 },
      ),
    );
    const res = await provider.synthesize({ text: 'Hi there', voiceId: 'v_1' });
    expect(res.nativeTimestamps).toBe(true);
    expect(res.words).toEqual([
      { word: 'Hi', startMs: 0, endMs: 200 },
      { word: 'there', startMs: 250, endMs: 550 },
    ]);
  });

  it('enforces 15-60s reel duration bounds', () => {
    expect(enforceReelDurationGate(8).ok).toBe(false);
    expect(enforceReelDurationGate(32).ok).toBe(true);
    expect(enforceReelDurationGate(75).ok).toBe(false);
  });
});
