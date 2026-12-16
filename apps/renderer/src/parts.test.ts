import { describe, expect, it } from 'vitest';
import { selectFontFaces, subsetsFor } from './fonts';
import { captionSegments } from './frames';
import { buildFramePlaylist, buildVoiceTrackArgs } from './reel-video';

const words = Array.from({ length: 7 }, (_, i) => ({
  word: `w${i}`,
  startMs: 1000 + i * 200,
  endMs: 1150 + i * 200,
}));

describe('captionSegments', () => {
  it('highlights one word at a time and leaves no gap', () => {
    const segments = captionSegments(words, 900, 3000, 'word_highlight');
    expect(segments).toHaveLength(7);
    expect(segments[0]?.startMs).toBe(900);
    expect(segments.at(-1)?.endMs).toBe(3000);
    segments.slice(1).forEach((segment, i) => expect(segment.startMs).toBe(segments[i]?.endMs));
    expect(segments[5]?.words).toEqual([
      { word: 'w5', active: true },
      { word: 'w6', active: false },
    ]);
  });

  it('shows whole lines, or one plain frame, when asked', () => {
    expect(captionSegments(words, 900, 3000, 'line')).toHaveLength(2);
    expect(captionSegments(words, 900, 3000, 'none')).toEqual([{ startMs: 900, endMs: 3000 }]);
  });
});

describe('fonts', () => {
  it('keeps only the scripts a language needs', () => {
    const css = `/* cyrillic */\n@font-face { src: url(a); }\n/* arabic */\n@font-face { src: url(b); }\n/* latin */\n@font-face { src: url(c); }`;
    expect(selectFontFaces(css, subsetsFor('ar'))).toEqual([
      '@font-face { src: url(b); }',
      '@font-face { src: url(c); }',
    ]);
    expect(selectFontFaces(css, subsetsFor('fr'))).toEqual(['@font-face { src: url(c); }']);
  });
});

describe('ffmpeg inputs', () => {
  it('repeats the last frame so its duration counts', () => {
    expect(buildFramePlaylist([{ path: '/t/a.png', durationMs: 1500 }])).toBe(
      "ffconcat version 1.0\nfile '/t/a.png'\nduration 1.500\nfile '/t/a.png'",
    );
  });

  it('fills scenes without a voice with silence of the same length', () => {
    const args = buildVoiceTrackArgs(
      [
        { path: '/t/v0', durationMs: 2000 },
        { path: null, durationMs: 1500 },
      ],
      '/t/out.wav',
    );
    expect(args).toContain('anullsrc=r=44100:cl=stereo');
    const filter = args[args.indexOf('-filter_complex') + 1];
    expect(filter).toContain('atrim=0:2.000');
    expect(filter).toContain('atrim=0:1.500');
    expect(filter).toContain('concat=n=2');
  });
});
