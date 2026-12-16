const LANGUAGES = [
  ['en', 'English'],
  ['fr', 'French'],
  ['ar', 'Arabic'],
  ['es', 'Spanish'],
  ['de', 'German'],
  ['it', 'Italian'],
  ['pt', 'Portuguese'],
  ['nl', 'Dutch'],
] as const;

/** Content languages, as options for a select. */
export function LanguageOptions() {
  return LANGUAGES.map(([code, label]) => (
    <option key={code} value={code}>
      {label}
    </option>
  ));
}
