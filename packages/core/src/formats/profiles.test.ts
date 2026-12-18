import { describe, expect, it } from 'vitest';
import {
  FORMAT_PROFILES,
  computeUnionSafeZone,
  getFormatProfile,
  getStaleFormatProfiles,
  getTightestCopyLimits,
  listFormatProfiles,
} from './profiles';

describe('formats/profiles', () => {
  it('registers all 11 v1 platform profiles with verified timestamps', () => {
    expect(FORMAT_PROFILES.size).toBe(11);
    expect(getFormatProfile('instagram_reel')?.canvas).toEqual({ width: 1080, height: 1920 });
    expect(listFormatProfiles('CAROUSEL').map((p) => p.id)).toEqual(
      expect.arrayContaining(['instagram_carousel', 'linkedin_document', 'facebook_feed']),
    );
  });

  it('computes union safe zones across IG Reel, TikTok, and YT Shorts and finds tightest copy limits', () => {
    const union = computeUnionSafeZone(['instagram_reel', 'tiktok', 'youtube_short']);
    expect(union).toEqual({ top: 220, bottom: 420, left: 60, right: 140 });

    const tightest = getTightestCopyLimits(['instagram_feed', 'x_image', 'tiktok', 'youtube_short']);
    expect(tightest.captionMaxChars).toBe(280);
    expect(tightest.hashtagsMax).toBe(4);
    expect(tightest.titleMaxChars).toBe(100);
    expect(tightest.maxVideoSeconds).toBe(60);
  });

  it('flags format profiles older than 180 days as stale', () => {
    const future = new Date('2027-08-01T00:00:00Z');
    expect(getStaleFormatProfiles(future, 180).length).toBe(11);
    const sameDay = new Date('2026-12-20T00:00:00Z');
    expect(getStaleFormatProfiles(sameDay, 180)).toHaveLength(0);
  });
});
