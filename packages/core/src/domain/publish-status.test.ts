import { describe, expect, it } from 'vitest';
import { SEND_GRACE_MS, deriveSendPhase } from './publish-status';

const now = new Date('2026-12-15T12:00:00Z');
const base = { versionSent: false, blocker: null, approvedAt: now, now };

describe('deriveSendPhase', () => {
  it('has nothing to report before approval', () => {
    expect(deriveSendPhase({ ...base, status: 'PENDING_REVIEW' })).toBeNull();
    expect(deriveSendPhase({ ...base, status: 'CHANGES_REQUESTED' })).toBeNull();
    expect(deriveSendPhase({ ...base, status: 'REJECTED' })).toBeNull();
  });

  it('follows the publish states', () => {
    expect(deriveSendPhase({ ...base, status: 'PUBLISHING' })).toBe('sending');
    expect(deriveSendPhase({ ...base, status: 'PUBLISHED' })).toBe('sent');
    expect(deriveSendPhase({ ...base, status: 'PUBLISH_FAILED' })).toBe('failed');
  });

  it('stops claiming "sending" once the worker has had its chance', () => {
    const at = (ms: number) => new Date(now.getTime() - ms);
    expect(
      deriveSendPhase({ ...base, status: 'APPROVED', approvedAt: at(SEND_GRACE_MS - 1) }),
    ).toBe('sending');
    expect(deriveSendPhase({ ...base, status: 'APPROVED', approvedAt: at(SEND_GRACE_MS) })).toBe(
      'not_sent',
    );
  });

  it('never says "sending" when something blocks the send', () => {
    expect(deriveSendPhase({ ...base, status: 'APPROVED', blocker: 'The site is paused.' })).toBe(
      'not_sent',
    );
  });

  it('treats an already delivered version as sent', () => {
    expect(deriveSendPhase({ ...base, status: 'APPROVED', versionSent: true })).toBe('sent');
  });
});
