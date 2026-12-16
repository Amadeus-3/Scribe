import { z } from 'zod';
import { WordTimestampSchema } from './tts';

/** One scene's voice track, small enough to travel in an event. */
export const VoiceoverTrackSchema = z.object({
  sceneIndex: z.number().int().nonnegative(),
  /** Null when no voice provider is set up: the scene is timed but silent. */
  mediaFileId: z.string().min(1).nullable(),
  durationMs: z.number().int().positive(),
  words: z.array(WordTimestampSchema),
});
export type VoiceoverTrack = z.infer<typeof VoiceoverTrackSchema>;
