import { describe, expect, it } from 'vitest';
import { ReelSpecSchema } from '../assets/specs';
import { MockTtsProvider } from '../speech/tts';
import { buildFfmpegReelArgs, buildReelTimeline } from './reel-renderer';

describe('render/reel-renderer', () => {
  it('computes synced word timelines, safe-zone union, flash rate, and -14 LUFS ffmpeg args', async () => {
    const spec = ReelSpecSchema.parse({
      targetSeconds: 20,
      scenes: [
        {
          kind: 'headline',
          onScreenText: 'Stop underpricing SaaS',
          voiceover: 'Stop underpricing your SaaS product today.',
        },
        {
          kind: 'stat',
          onScreenText: '3x expansion',
          voiceover: 'Value metrics drive three times higher expansion revenue.',
        },
        {
          kind: 'end_card',
          onScreenText: 'Follow us',
          voiceover: 'Follow for weekly pricing breakdowns.',
        },
      ],
    });

    const tts = new MockTtsProvider();
    const sceneAudios = await Promise.all(
      spec.scenes.map((s) => tts.synthesize({ text: s.voiceover, voiceId: 'default' })),
    );

    const timeline = buildReelTimeline({
      spec,
      sceneAudios,
      formatProfiles: ['instagram_reel', 'tiktok', 'youtube_short'],
    });

    expect(timeline.width).toBe(1080);
    expect(timeline.height).toBe(1920);
    expect(timeline.safeZone).toEqual({ top: 220, bottom: 420, left: 60, right: 140 });
    expect(timeline.maxCaptionOffsetMs).toBeLessThanOrEqual(150);
    expect(timeline.flashEventsPerSecond).toBeLessThanOrEqual(3);
    expect(timeline.allWords.length).toBe(sceneAudios.reduce((sum, a) => sum + a.words.length, 0));

    const args = buildFfmpegReelArgs({
      concatDemuxPath: '/tmp/frames.txt',
      voiceoverWavPath: '/tmp/voice.wav',
      musicTrackPath: '/tmp/music.mp3',
      musicVolume: 0.2,
      outputPath: '/tmp/reel.mp4',
    });
    const joined = args.join(' ');
    expect(joined).toContain('1080:1920');
    expect(joined).toContain('libx264');
    expect(joined).toContain('loudnorm=I=-14');
    expect(joined).toContain('sidechaincompress');
  });

  it('keeps the voice, and plays the music under it', () => {
    const filter = filterOf({ musicTrackPath: '/tmp/music.mp3' });
    // The music is what gets compressed, keyed on the voice, and both are mixed.
    expect(filter).toContain('[1:a]asplit=2[voice][key]');
    expect(filter).toContain('[music][key]sidechaincompress');
    expect(filter).toContain('[voice][ducked]amix=inputs=2');
  });

  it('delivers 48 kHz sound, with and without music', () => {
    // loudnorm raises the rate to 192 kHz, and social networks expect 48 kHz.
    expect(filterOf({})).toMatch(/loudnorm=[^\[]*,aresample=48000\[aout\]/);
    expect(filterOf({ musicTrackPath: '/tmp/m.mp3' })).toMatch(
      /loudnorm=[^\[]*,aresample=48000\[aout\]/,
    );
  });

  it('plays each clip behind the frames of its own scene', () => {
    const args = {
      clips: [{ path: '/tmp/c0.mp4', startMs: 3000, durationMs: 4000 }],
      musicTrackPath: '/tmp/music.mp3',
      totalDurationMs: 10_000,
    };
    const filter = filterOf(args);
    expect(filter).toContain('d=10.000[base0]');
    expect(filter).toContain('trim=duration=4.080,setpts=PTS-STARTPTS+2.960/TB[clip0]');
    expect(filter).toContain('[base1][frames]overlay');
    // Clips come before the music, so its input number moves.
    expect(filter).toContain('[3:a]');
  });
});

function filterOf(options: Partial<Parameters<typeof buildFfmpegReelArgs>[0]>): string {
  const args = buildFfmpegReelArgs({
    concatDemuxPath: '/tmp/frames.txt',
    voiceoverWavPath: '/tmp/voice.wav',
    outputPath: '/tmp/reel.mp4',
    ...options,
  });
  return args[args.indexOf('-filter_complex') + 1] ?? '';
}
