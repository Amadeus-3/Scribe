import { describe, expect, it } from 'vitest';
import { applyExactEdits } from './exact-edits';

describe('applyExactEdits', () => {
  const content = 'Intro.\n\nTrump first called for a cap.\n\nAt $200 a month, it helps.';

  it('replaces a unique match, treating $ and other symbols literally', () => {
    expect(
      applyExactEdits(content, [
        { oldText: 'Trump first called', newText: 'Trump called', replaceAll: false },
        { oldText: 'At $200 a month', newText: 'Compare: at $200 a month', replaceAll: false },
      ]),
    ).toBe('Intro.\n\nTrump called for a cap.\n\nCompare: at $200 a month, it helps.');
  });

  it('keeps "$&" and "$1" in the new text literal', () => {
    expect(
      applyExactEdits('Fee: X', [{ oldText: 'X', newText: '$& and $1', replaceAll: false }]),
    ).toBe('Fee: $& and $1');
  });

  it('refuses a missing match and names the edit', () => {
    expect(() =>
      applyExactEdits(content, [{ oldText: 'not there', newText: 'x', replaceAll: false }]),
    ).toThrow(/Edit 1: oldText was not found/);
  });

  it('refuses an ambiguous match unless replaceAll is set', () => {
    const text = 'a cap, a cap';
    expect(() =>
      applyExactEdits(text, [{ oldText: 'a cap', newText: 'the cap', replaceAll: false }]),
    ).toThrow(/appears 2 times/);
    expect(
      applyExactEdits(text, [{ oldText: 'a cap', newText: 'the cap', replaceAll: true }]),
    ).toBe('the cap, the cap');
  });

  it('matches across Windows line endings', () => {
    expect(
      applyExactEdits('One.\r\n\r\nTwo.', [
        { oldText: 'One.\n\nTwo.', newText: 'Both.', replaceAll: false },
      ]),
    ).toBe('Both.');
  });
});
