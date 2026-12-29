import { describe, expect, it } from 'vitest';
import { closestTitle } from './idea-overlap';

const EXISTING = [
  'How to Build an Emergency Fund',
  'The 50/30/20 budget rule',
  'HSA',
  'Comment préparer sa retraite',
];

describe('closestTitle', () => {
  it.each([
    ['the same title in another casing', 'how to build an emergency fund', EXISTING[0]],
    ['the same subject in other words', 'Emergency funds: build yours fast', EXISTING[0]],
    ['a one-word subject', 'What is an HSA?', EXISTING[2]],
    ['accents typed differently', 'Preparer sa retraite', EXISTING[3]],
  ])('finds %s', (_case, title, expected) => {
    expect(closestTitle([title], EXISTING)).toBe(expected);
  });

  it.each([
    ['one shared word', 'How to build a money habit'],
    ['only filler words in common', 'How to talk to your bank'],
    ['nothing but filler', 'How to?'],
  ])('stays quiet about %s', (_case, title) => {
    expect(closestTitle([title], EXISTING)).toBeNull();
  });

  it('looks at every phrase given, such as an article’s title and search phrase', () => {
    expect(closestTitle(['Before the car breaks', 'emergency fund'], EXISTING)).toBe(EXISTING[0]);
  });

  it('works for writing without Latin letters', () => {
    expect(closestTitle(['كيف تبني صندوق الطوارئ'], ['صندوق الطوارئ'])).toBe('صندوق الطوارئ');
  });
});
