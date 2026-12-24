import { describe, expect, it } from 'vitest';
import { describeNextRun } from './next-run';

const now = new Date('2026-12-24T22:30:00Z');

describe('describeNextRun', () => {
  it('names the day, because the next slot can be days away', () => {
    const sites = [{ ready: false, nextAt: new Date('2026-12-27T05:18:00Z') }];
    expect(describeNextRun(sites, now)).toBe('Dec 27, 05:18 UTC');
  });

  it('picks the earliest of several sites', () => {
    const sites = [
      { ready: false, nextAt: new Date('2026-12-27T05:18:00Z') },
      { ready: false, nextAt: new Date('2026-12-25T09:00:00Z') },
    ];
    expect(describeNextRun(sites, now)).toBe('Dec 25, 09:00 UTC');
  });

  it('says soon when a site can start now', () => {
    const sites = [
      { ready: false, nextAt: new Date('2026-12-27T05:18:00Z') },
      { ready: true, nextAt: null },
    ];
    expect(describeNextRun(sites, now)).toBe('soon');
  });

  it('never shows a time that has passed for a site held back by something else', () => {
    const sites = [{ ready: false, nextAt: new Date('2026-12-20T05:18:00Z') }];
    expect(describeNextRun(sites, now)).toBe('—');
  });
});
