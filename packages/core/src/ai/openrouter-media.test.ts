import { Buffer } from 'node:buffer';
import { describe, expect, it, vi } from 'vitest';
import { LOW_BALANCE_MESSAGE } from './openrouter-chat';
import { generateOpenRouterImage } from './openrouter-image';
import { generateOpenRouterMusic } from './openrouter-music';
import {
  downloadOpenRouterVideo,
  getOpenRouterVideoStatus,
  submitOpenRouterVideo,
} from './openrouter-video';

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(8),
]).toString('base64');

function reply(body: unknown, status = 200) {
  return vi.fn<typeof fetch>(
    async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }),
  );
}
function sent(fetchFn: ReturnType<typeof reply>) {
  const [url, init] = fetchFn.mock.calls[0] ?? [];
  return {
    url,
    init,
    headers: init?.headers as Record<string, string>,
    body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined,
  };
}

describe('generateOpenRouterImage', () => {
  const request = {
    apiKey: 'sk-or-test',
    model: 'google/gemini-nano-banana-3',
    prompt: ' A desk ',
  };

  it('returns the picture and what OpenRouter charged', async () => {
    const fetchFn = reply({
      data: [{ b64_json: PNG }],
      usage: { prompt_tokens: 9, completion_tokens: 1120, cost: 0.0336 },
    });
    const result = await generateOpenRouterImage({
      ...request,
      quality: 'high',
      aspectRatio: '16:9',
      fetchFn,
    });
    expect(result).toMatchObject({
      image: { mimeType: 'image/png', dataBase64: PNG },
      costUsd: 0.0336,
      usage: { inputTokens: 9, outputTokens: 1120 },
    });
    expect(sent(fetchFn).url).toBe('https://openrouter.ai/api/v1/images');
    expect(sent(fetchFn).body).toEqual({
      model: request.model,
      prompt: 'A desk',
      quality: 'high',
      aspect_ratio: '16:9',
    });
    // The key must never follow a redirect to another host.
    expect(sent(fetchFn).init?.redirect).toBe('error');
  });

  it('leaves out a ratio no model would understand', async () => {
    const fetchFn = reply({ data: [{ b64_json: PNG }], usage: { cost: 0.01 } });
    await generateOpenRouterImage({ ...request, aspectRatio: 'landscape', fetchFn });
    expect(sent(fetchFn).body).not.toHaveProperty('aspect_ratio');
  });

  it('refuses SVG, whatever type the reply claims', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64');
    const fetchFn = reply({ data: [{ b64_json: svg, media_type: 'image/png' }] });
    await expect(generateOpenRouterImage({ ...request, fetchFn })).rejects.toThrow(
      /not a PNG, JPEG or WebP/,
    );
  });

  it('explains a missing key, an empty balance and a retired model', async () => {
    const run = (fetchFn: typeof fetch, apiKey: string | undefined = 'sk-or-test') =>
      generateOpenRouterImage({ ...request, apiKey, fetchFn });
    const unused = reply({});
    await expect(
      generateOpenRouterImage({ ...request, apiKey: undefined, fetchFn: unused }),
    ).rejects.toThrow(/Save an OpenRouter API key/);
    expect(unused).not.toHaveBeenCalled();
    await expect(run(reply({}, 402))).rejects.toThrow(LOW_BALANCE_MESSAGE);
    await expect(run(reply({}, 404))).rejects.toThrow(/Pick another model/);
  });
});

describe('generateOpenRouterMusic', () => {
  const sse = (...chunks: unknown[]) =>
    [
      ': OPENROUTER PROCESSING',
      ...chunks.map((c) => `data: ${JSON.stringify(c)}`),
      'data: [DONE]',
    ].join('\n\n');
  const audio = (text: string) => ({
    choices: [{ delta: { audio: { data: Buffer.from(text).toString('base64') } } }],
  });

  it('joins separately padded chunks and reads the cost', async () => {
    const fetchFn = reply(sse(audio('a'), audio('bc'), { choices: [], usage: { cost: 0.04 } }));
    const result = await generateOpenRouterMusic({
      apiKey: 'k',
      model: 'google/lyria-3-clip-preview',
      prompt: 'Calm',
      fetchFn,
    });
    expect(result.audio.toString()).toBe('abc');
    expect(result.costUsd).toBe(0.04);
    expect(sent(fetchFn).body).toMatchObject({ stream: true, modalities: ['audio', 'text'] });
  });

  it('fails on an error inside the stream and on a silent answer', async () => {
    const run = (body: string) =>
      generateOpenRouterMusic({ apiKey: 'k', model: 'm', prompt: 'p', fetchFn: reply(body) });
    await expect(run(sse(audio('a'), { error: { message: 'blocked' } }))).rejects.toThrow(
      /blocked/,
    );
    await expect(run(sse())).rejects.toThrow(/no audio/);
  });
});

describe('OpenRouter video jobs', () => {
  const job = {
    apiKey: 'sk-or-test',
    model: 'alibaba/happywan',
    prompt: 'Slow push in',
    durationSeconds: 5,
    resolution: '720p',
    aspectRatio: '9:16',
    idempotencyKey: 'key-1',
  };
  const pollingUrl = 'https://openrouter.ai/api/v1/videos/abc';

  it('starts from the picture, without sound, under an idempotency key', async () => {
    const fetchFn = reply({ id: 'abc', polling_url: pollingUrl, status: 'pending' }, 202);
    await expect(
      submitOpenRouterVideo({ ...job, firstFrame: 'data:image/jpeg;base64,AA', fetchFn }),
    ).resolves.toEqual({ pollingUrl });
    expect(sent(fetchFn).headers['Idempotency-Key']).toBe('key-1');
    expect(sent(fetchFn).body).toMatchObject({
      generate_audio: false,
      duration: 5,
      frame_images: [
        { frame_type: 'first_frame', image_url: { url: 'data:image/jpeg;base64,AA' } },
      ],
    });
  });

  it('reads running, finished and failed jobs', async () => {
    const status = (body: unknown) =>
      getOpenRouterVideoStatus({ apiKey: 'k', pollingUrl, fetchFn: reply(body) });
    const downloadUrl = `${pollingUrl}/content?index=0`;
    await expect(status({ status: 'in_progress' })).resolves.toEqual({ state: 'running' });
    await expect(
      status({ status: 'completed', unsigned_urls: [downloadUrl], usage: { cost: 0.5 } }),
    ).resolves.toEqual({ state: 'completed', downloadUrl, costUsd: 0.5 });
    await expect(status({ status: 'failed', error: 'moderated' })).resolves.toEqual({
      state: 'failed',
      reason: 'moderated',
      costUsd: null,
    });
  });

  it('never sends the key to an address outside the video API', async () => {
    const fetchFn = reply({});
    for (const url of [
      'https://evil.example/api/v1/videos/abc',
      'https://openrouter.ai.evil.example/api/v1/videos/abc',
      'http://openrouter.ai/api/v1/videos/abc',
      'https://openrouter.ai/api/v1/keys',
    ]) {
      await expect(
        getOpenRouterVideoStatus({ apiKey: 'k', pollingUrl: url, fetchFn }),
      ).rejects.toThrow(/outside its own API/);
      await expect(
        downloadOpenRouterVideo({ apiKey: 'k', downloadUrl: url, fetchFn }),
      ).rejects.toThrow(/outside its own API/);
    }
    expect(fetchFn).not.toHaveBeenCalled();
    await expect(
      submitOpenRouterVideo({
        ...job,
        fetchFn: reply({ id: 'x', polling_url: 'https://evil.example/api/v1/videos/x' }),
      }),
    ).rejects.toThrow(/outside its own API/);
  });

  it('downloads the finished file', async () => {
    const bytes = await downloadOpenRouterVideo({
      apiKey: 'k',
      downloadUrl: `${pollingUrl}/content?index=0`,
      fetchFn: reply('mp4-bytes'),
    });
    expect(bytes.toString()).toBe('mp4-bytes');
  });
});
