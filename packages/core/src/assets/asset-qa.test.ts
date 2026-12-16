import { describe, expect, it } from 'vitest';
import { defaultBrandKitSnapshot } from '../brand/schemas';
import { evaluateAssetQa } from './asset-qa';

describe('assets/asset-qa', () => {
  it('passes clean carousel matching profile rules and facts traceability', () => {
    const kit = defaultBrandKitSnapshot();
    const report = evaluateAssetQa({
      kind: 'CAROUSEL',
      formatProfiles: ['instagram_carousel'],
      brandKit: kit,
      briefFacts: [{ id: 'f1', claim: '42% faster onboarding' }],
      spec: {
        colorScheme: 'light',
        slides: [
          { layout: 'hook', headline: 'How to price SaaS cleanly', kicker: 'Guide', factIds: [] },
          { layout: 'stat', value: '42%', label: 'Faster onboarding', factId: 'f1' },
          { layout: 'cta', headline: 'Try the calculator', action: 'Download template' },
        ],
        altTexts: ['Hook cover', '42% onboarding improvement stat', 'CTA slide'],
      },
      copy: {
        instagram_carousel: {
          caption: 'A concise SaaS pricing breakdown.',
          hashtags: ['#saas', '#pricing'],
        },
      },
      renderedFiles: [
        { role: 'slide', width: 1080, height: 1350, bytes: 120_000, logoRendered: true },
      ],
    });
    expect(report.overall).toBe('pass');
    expect(report.issues).toHaveLength(0);
  });

  it('flags restricted claims, misspellings, unreferenced numbers, safe zone, and flashing fixtures', () => {
    const kit = defaultBrandKitSnapshot();
    kit.context.restrictedClaims = ['guaranteed cure'];
    kit.voice.requiredDisclaimer = 'Results vary';

    const report = evaluateAssetQa({
      kind: 'REEL',
      formatProfiles: ['instagram_reel', 'tiktok'],
      brandKit: kit,
      briefFacts: [{ id: 'f1', claim: '10 customers surveyed' }],
      spec: {
        targetSeconds: 30,
        voice: { provider: 'mock', voiceId: 'default', speed: 1 },
        music: { trackId: null, volume: 0.2 },
        captionsStyle: 'word_highlight',
        colorScheme: 'dark',
        scenes: [
          { kind: 'headline', onScreenText: 'Our guaranteed cure grew 99%', voiceover: 'Recieve 99% faster growth.', factIds: [], transition: 'cut' },
          { kind: 'list', onScreenText: 'Two steps', voiceover: 'Step one.', factIds: [], transition: 'cut' },
          { kind: 'end_card', onScreenText: 'Done', voiceover: 'Follow.', factIds: [], transition: 'cut' },
        ],
      },
      copy: {
        instagram_reel: { caption: 'Hello', hashtags: [] },
        tiktok: { caption: 'Hello', hashtags: [] },
      },
      renderedFiles: [
        {
          role: 'final_video',
          width: 1080,
          height: 1920,
          bytes: 1_000_000,
          durationSeconds: 30,
          flashEventsPerSecond: 5,
          loudnessLufs: -9,
          maxCaptionOffsetMs: 250,
          placementBoxes: [{ top: 20, left: 10, width: 400, height: 100 }],
        },
      ],
    });

    expect(report.overall).toBe('fail');
    const codes = new Set(report.issues.map((i) => i.code));
    expect(codes).toEqual(
      expect.objectContaining(new Set([
        'restricted_claim',
        'spelling',
        'missing_disclaimer',
        'unreferenced_fact',
        'flashing_wcag',
        'loudness',
        'caption_sync',
        'safe_zone_violation',
      ])),
    );
  });
});
