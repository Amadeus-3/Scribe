import { describe, expect, it } from 'vitest';
import { fetchMediaCatalog, normalizeVideoModel, videoUsdPerSecond } from './media-catalog';
import { DEFAULT_MEDIA_CATALOG, RECOMMENDED_MODELS, resolveVoice } from './media-models';
import { OpenRouterMediaError, isTemporaryMediaError } from './openrouter-http';

const video = {
  id: 'alibaba/happywan',
  name: 'HappyWan',
  supported_resolutions: ['1080p', '480p', '720p'],
  supported_aspect_ratios: ['16:9', '9:16'],
  supported_durations: [-1, 5, 2],
  supported_frame_images: ['first_frame'],
  supported_tasks: ['generate', 'edit'],
  required_input_modalities: ['text'],
  pricing_skus: { duration_seconds_480p: '0.05', duration_seconds_720p: '0.1' },
};

describe('normalizeVideoModel', () => {
  it('keeps what a reel needs: real lengths, the right size and its price', () => {
    expect(normalizeVideoModel(video)).toEqual({
      id: 'alibaba/happywan',
      name: 'HappyWan',
      durations: [2, 5],
      resolution: '720p',
      usdPerSecond: 0.1,
      firstFrame: true,
    });
  });

  it('drops models a reel cannot use or Plurafold cannot price', () => {
    for (const unusable of [
      { supported_tasks: ['edit'] },
      { supported_aspect_ratios: ['16:9'] },
      { supported_durations: [] },
      { required_input_modalities: ['text', 'audio'] },
      { pricing_skus: { reference_images: '0.04' } },
    ]) {
      expect(normalizeVideoModel({ ...video, ...unusable })).toBeNull();
    }
  });
});

describe('videoUsdPerSecond', () => {
  it('reads every way OpenRouter lists a price', () => {
    expect(
      videoUsdPerSecond(
        {
          duration_seconds_with_audio_720p: '0.05',
          duration_seconds_without_audio_720p: '0.03',
          duration_seconds_without_audio: '0.05',
        },
        '720p',
      ),
    ).toBe(0.03);
    expect(videoUsdPerSecond({ cents_per_second_output: '15' }, '720p')).toBeCloseTo(0.15);
    expect(videoUsdPerSecond({ video_output_seconds_720p: '0.08' }, '720p')).toBe(0.08);
    // 1280 x 720 x 24 / 1024 = 21,600 tokens a second.
    expect(videoUsdPerSecond({ video_tokens: '0.0000117' }, '720p')).toBeCloseTo(0.25272, 6);
    expect(videoUsdPerSecond({}, '720p')).toBeNull();
  });
});

describe('fetchMediaCatalog', () => {
  it('builds the pickers from the five model lists', async () => {
    const speech = (id: string, extra: object = {}) => ({
      id,
      name: id,
      output_modalities: [
        {
          type: 'speech',
          supported_parameters: {
            voice: { type: 'enum', values: ['sarah'] },
            response_format: { type: 'enum', values: ['mp3', 'pcm'] },
            ...extra,
          },
        },
      ],
    });
    const lists: Record<string, unknown[]> = {
      '/images/models': [
        { id: 'a/photo', name: 'Photo', supported_parameters: {} },
        { id: 'a/photo:batch', name: 'Photo batch' },
        {
          id: 'a/vector',
          name: 'Vector',
          supported_parameters: { output_format: { type: 'enum', values: ['svg'] } },
        },
      ],
      '/audio/speech/models': [
        speech('b/timed', {
          timestamp_granularities: { type: 'enum', values: ['word'] },
          speed: { type: 'range', min: 0.7, max: 1.2 },
        }),
        speech('b/token-priced'),
      ],
      '/models?output_modalities=speech': [
        { id: 'b/timed', name: 't', pricing: { prompt: '0.00004', completion: '0' } },
        { id: 'b/token-priced', name: 'p', pricing: { prompt: '0.000001', completion: '0.00002' } },
      ],
      '/models?output_modalities=audio': [
        { id: 'c/song', name: 'Song', pricing: { prompt: '0', request: '0.04' } },
        { id: 'c/talker', name: 'Talker', pricing: { prompt: '0.0000025' } },
      ],
      '/videos/models': [video],
    };
    const catalog = await fetchMediaCatalog({
      apiKey: 'k',
      now: new Date('2026-12-24T00:00:00Z'),
      fetchFn: async (url) =>
        Response.json({ data: lists[String(url).replace('https://openrouter.ai/api/v1', '')] }),
    });

    expect(catalog.syncedAt).toBe('2026-12-24T00:00:00.000Z');
    expect(catalog.image).toEqual([{ id: 'a/photo', name: 'Photo' }]);
    expect(catalog.voice).toEqual([
      {
        id: 'b/timed',
        name: 'b/timed',
        voices: ['sarah'],
        wordTimings: true,
        speed: { min: 0.7, max: 1.2 },
        usdPerMillionChars: 40,
      },
    ]);
    expect(catalog.music).toEqual([{ id: 'c/song', name: 'Song', usdPerTrack: 0.04 }]);
    expect(catalog.video.map(({ id }) => id)).toEqual(['alibaba/happywan']);
  });
});

describe('recommended models', () => {
  it('are all in the built-in catalog', () => {
    for (const kind of ['image', 'voice', 'music', 'video'] as const) {
      expect(DEFAULT_MEDIA_CATALOG[kind].map(({ id }) => id)).toEqual(
        RECOMMENDED_MODELS[kind].map(({ id }) => id),
      );
    }
  });
});

describe('resolveVoice', () => {
  const model = { voices: ['george', 'sarah'] };

  it('accepts a listed voice however it is typed, and the default', () => {
    expect(resolveVoice(model, ' Sarah ')).toBe('sarah');
    expect(resolveVoice(model, '')).toBe('default');
    expect(resolveVoice(model, 'default')).toBe('default');
  });

  it('refuses a voice the model does not have, which would fail every reel', () => {
    expect(resolveVoice(model, 'georges')).toBeNull();
  });

  it('trusts the person when the model lists no voices', () => {
    expect(resolveVoice({ voices: [] }, 'My-Clone')).toBe('My-Clone');
  });
});

describe('isTemporaryMediaError', () => {
  it('is true only when trying again can help', () => {
    const temporary = [408, 409, 429, 500, 503].map((s) => new OpenRouterMediaError('x', s));
    const timeout = new DOMException('The operation timed out.', 'TimeoutError');
    for (const err of [...temporary, timeout, new TypeError('fetch failed')]) {
      expect(isTemporaryMediaError(err)).toBe(true);
    }
    for (const status of [400, 401, 402, 404]) {
      expect(isTemporaryMediaError(new OpenRouterMediaError('x', status))).toBe(false);
    }
    expect(isTemporaryMediaError(new Error('no clip'))).toBe(false);
  });
});
