/** Words that say nothing about the subject, in the languages offered most. */
const FILLER = new Set(
  [
    'how the and for you your our what when with why who are can that this from not does did was were will into out about more than have has get its they their without before after best guide tips explained really',
    'les des une pour dans avec sur vos votre nos notre est sont qui que quoi comment pourquoi quand son ses sa aux par pas plus sans guide',
    'los las una unas unos para con por como que del sus tus cual cuando porque sin mas',
  ].flatMap((words) => words.split(' ')),
);

/** The words that carry the subject, without accents, casing or a plural "s". */
function subjectWords(text: string): Set<string> {
  const words = text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length >= 3 && !FILLER.has(word))
    .map((word) => (word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word));
  return new Set(words);
}

function sameSubject(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  const smaller = Math.min(a.size, b.size);
  if (smaller === 0) return false;
  const shared = [...a].filter((word) => b.has(word)).length;
  // One shared word is a coincidence, unless it is the whole subject of both.
  if (shared < 2) return shared === a.size && shared === b.size;
  return shared / smaller >= 0.6;
}

/**
 * The first existing title about the same subject as any of the phrases. The
 * model is asked not to repeat work, but what it says about that can be wrong,
 * so the app compares the words itself. A hint for a person, never a refusal.
 */
export function closestTitle(
  phrases: readonly string[],
  existing: readonly string[],
): string | null {
  const wanted = phrases.map(subjectWords);
  return (
    existing.find((title) => {
      const words = subjectWords(title);
      return wanted.some((phrase) => sameSubject(phrase, words));
    }) ?? null
  );
}
