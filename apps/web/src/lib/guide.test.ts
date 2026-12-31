import { describe, expect, it } from 'vitest';
import { routineSections, setupSteps, type GuideSite, type SetupState } from './guide';

const site = (over: Partial<GuideSite> = {}): GuideSite => ({
  id: 's1',
  name: 'Acme Blog',
  hasLogin: true,
  hasStyleGuide: true,
  hasPosts: true,
  hasKeywords: true,
  ...over,
});
const state = (over: Partial<SetupState> = {}): SetupState => ({
  role: 'ADMIN',
  hasAiKey: true,
  brandIds: ['b1'],
  sites: [site()],
  ...over,
});
const step = (over: Partial<SetupState>, label: string) => {
  const found = setupSteps(state(over)).find((s) => s.label === label);
  if (!found) throw new Error(`No step called ${label}`);
  return found;
};

describe('setupSteps', () => {
  it('ticks nothing on an empty workspace and leads to where each thing is created', () => {
    const steps = setupSteps(state({ hasAiKey: false, brandIds: [], sites: [] }));
    expect(steps.map((s) => s.done)).toEqual(steps.map(() => false));
    expect(steps.map((s) => s.href)).toEqual([
      '/settings#api-key',
      '/brands/new',
      '/sites',
      '/sites',
      '/sites',
      '/sites',
    ]);
  });

  it('ticks everything once a site is fully set up', () => {
    expect(setupSteps(state()).every((s) => s.done)).toBe(true);
  });

  it('unticks a step when one of several sites still needs it, names it and opens it', () => {
    const sites = [site(), site({ id: 's2', name: 'Beta', hasStyleGuide: false })];
    expect(step({ sites }, 'Save a style guide')).toMatchObject({
      done: false,
      note: 'Still needed for Beta.',
      href: '/sites/s2?tab=setup#style-guide',
    });
    expect(step({ sites }, 'Connect the site')).toMatchObject({ done: true, note: undefined });
  });

  it('keeps the list of unfinished sites short', () => {
    const sites = ['A', 'B', 'C', 'D', 'E'].map((name) =>
      site({ id: name, name, hasLogin: false }),
    );
    expect(step({ sites }, 'Connect the site').note).toBe('Still needed for A, B, C and 2 more.');
  });

  it('does not name the site when there is only one', () => {
    expect(step({ sites: [site({ hasLogin: false })] }, 'Connect the site').note).toBeUndefined();
  });

  it('opens the only site directly, at the part the step is about', () => {
    expect(setupSteps(state()).map((s) => s.href)).toEqual([
      '/settings#api-key',
      '/brands/b1/kit',
      '/sites/s1?tab=setup#cms',
      '/sites/s1?tab=setup#style-guide',
      '/sites/s1?tab=setup#live-posts',
      '/sites/s1?tab=keywords',
    ]);
  });

  it('leads to the list when there are several and none needs the step', () => {
    const over = { brandIds: ['b1', 'b2'], sites: [site(), site({ id: 's2' })] };
    expect(step(over, 'Create the brand').href).toBe('/brands');
    expect(step(over, 'Add keywords').href).toBe('/sites');
  });

  it('gives no button to someone who may not do the step, and says who can', () => {
    for (const s of setupSteps(state({ role: 'EDITOR' }))) {
      expect(s, s.label).toMatchObject({ href: undefined, who: 'Admin' });
    }
  });
});

describe('routineSections', () => {
  const steps = (role: SetupState['role']) => routineSections(role).flatMap((s) => s.steps);

  it('lets an editor review and share, but not start new work', () => {
    const byLabel = Object.fromEntries(steps('EDITOR').map((s) => [s.label, s]));
    expect(byLabel['Start an article']).toMatchObject({ href: undefined, who: 'Admin' });
    expect(byLabel['Approve it, in two clicks']).toMatchObject({
      href: '/inbox',
      who: 'Admin or Editor',
    });
    expect(byLabel['Create a private link']).toMatchObject({ href: '/calendar/share' });
  });

  it('gives an admin every button', () => {
    expect(steps('ADMIN').filter((s) => s.who && !s.href)).toEqual([]);
  });

  it('offers a viewer only what a viewer may do', () => {
    expect(steps('VIEWER').filter((s) => s.who && s.href)).toEqual([]);
  });
});
