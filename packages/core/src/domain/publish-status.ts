import type { ArticleStatus } from '@prisma/client';
import { z } from 'zod';

/**
 * What approving an article will do to it in the CMS. The review screen shows
 * this before a person signs, so it must come from the site's real publishing
 * settings and never from fixed copy.
 */
export const PublishModeSchema = z.enum(['live', 'draft', 'unavailable']);
export type PublishMode = z.infer<typeof PublishModeSchema>;

export interface PublishTarget {
  mode: PublishMode;
  /** Why nothing can be sent. Set only when mode is 'unavailable'. */
  blocker: string | null;
}

export type SendPhase = 'sending' | 'sent' | 'failed' | 'not_sent';

/**
 * How long an approved article may wait for the worker before the dashboard
 * stops saying "sending". The worker normally picks it up within a second or two.
 */
export const SEND_GRACE_MS = 60_000;

/** Where an approved article is on its way to the CMS; null before approval. */
export function deriveSendPhase(input: {
  status: ArticleStatus;
  /** Whether this exact version already reached the CMS. */
  versionSent: boolean;
  blocker: string | null;
  approvedAt: Date | null;
  now: Date;
}): SendPhase | null {
  switch (input.status) {
    case 'PUBLISHED':
      return 'sent';
    case 'PUBLISH_FAILED':
      return 'failed';
    case 'PUBLISHING':
      return 'sending';
    case 'APPROVED': {
      if (input.versionSent) return 'sent';
      if (input.blocker || !input.approvedAt) return 'not_sent';
      const waitedMs = input.now.getTime() - input.approvedAt.getTime();
      return waitedMs < SEND_GRACE_MS ? 'sending' : 'not_sent';
    }
    default:
      return null;
  }
}
