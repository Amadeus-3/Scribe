import { describe, expect, it } from 'vitest';
import { defaultBrandKitSnapshot } from '../brand/schemas';
import { generateAssetSpecWithLlm } from './spec-generator';

describe('assets/spec-generator', () => {
  it('retries once with validation error feedback when first LLM JSON fails Zod schema', async () => {
    let calls = 0;
    const mockFetch: typeof fetch = async () => {
      calls += 1;
      const body =
        calls === 1
          ? {
              choices: [
                {
                  message: {
                    content: JSON.stringify({ spec: { slides: [{ layout: 'hook', headline: 'Too short array' }] } }),
                  },
                },
              ],
            }
          : {
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      spec: {
                        colorScheme: 'light',
                        slides: [
                          { layout: 'hook', headline: 'Pricing', kicker: 'Guide' },
                          { layout: 'point', heading: 'Value', body: 'Align with usage' },
                          { layout: 'cta', headline: 'Start', action: 'Download' },
                        ],
                        altTexts: ['Hook', 'Value', 'CTA'],
                      },
                      copy: {
                        instagram_carousel: { caption: 'Guide', hashtags: ['#saas'] },
                      },
                    }),
                  },
                },
              ],
            };
      return new Response(JSON.stringify(body), { status: 200 });
    };

    const result = await generateAssetSpecWithLlm({
      kind: 'CAROUSEL',
      title: 'SaaS Pricing',
      language: 'en',
      formatProfiles: ['instagram_carousel'],
      brandKit: defaultBrandKitSnapshot(),
      briefSummary: 'How to structure B2B pricing tiers.',
      openRouterApiKey: 'test-key',
      fetchFn: mockFetch,
    });

    expect(calls).toBe(2);
    expect(result.attempts).toBe(2);
    expect(result.copy.instagram_carousel?.caption).toBe('Guide');
  });
});
