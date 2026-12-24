import { notFound, redirect } from 'next/navigation';
import { describe, expect, it } from 'vitest';
import { UserFacingError } from '@scribe/core';
import { toState } from './form-state';

function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('expected a throw');
}

describe('toState', () => {
  it("lets Next's redirect and not-found through, so a signed-out person reaches /login", () => {
    for (const signal of [thrownBy(() => redirect('/login')), thrownBy(() => notFound())]) {
      expect(thrownBy(() => toState('test', signal))).toBe(signal);
    }
  });

  it('still turns real failures into form feedback', () => {
    expect(toState('test', new UserFacingError('Pick a site.'))).toEqual({
      ok: false,
      error: 'Pick a site.',
    });
    expect(toState('test', new Error('column "x" does not exist')).error).toMatch(/went wrong/);
  });
});
