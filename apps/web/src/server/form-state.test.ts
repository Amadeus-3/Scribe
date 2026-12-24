import { describe, expect, it } from 'vitest';
import { AuthorizationError } from '@scribe/core';
import { toState } from './form-state';

const actor = { id: 'usr_1', role: 'ADMIN', organizationId: 'org_other' } as const;

describe('toState', () => {
  it('shows why a workspace cannot change what Scribe manages for everyone', () => {
    const e = new AuthorizationError(
      actor,
      'settings.update',
      'AI provider keys are managed by Scribe for every workspace.',
    );
    expect(toState('test', e)).toEqual({
      ok: false,
      error: 'AI provider keys are managed by Scribe for every workspace.',
    });
  });

  it('keeps every other refusal generic', () => {
    const e = new AuthorizationError(
      actor,
      'settings.update',
      'Resource belongs to a different organization',
    );
    expect(toState('test', e).error).toBe('You are not permitted to perform this action.');
  });
});
