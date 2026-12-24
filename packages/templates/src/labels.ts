import { isRtlLanguage } from './types';

/** The few words the designs add on their own, next to the written content. */
export interface ArtworkLabels {
  tip: string;
  swipe: string;
  myth: string;
  fact: string;
}

const LABELS: Record<string, ArtworkLabels> = {
  en: { tip: 'TIP', swipe: 'Swipe', myth: 'Myth', fact: 'Fact' },
  fr: { tip: 'ASTUCE', swipe: 'Glissez', myth: 'Idée reçue', fact: 'En réalité' },
  ar: { tip: 'نصيحة', swipe: 'اسحب لليسار', myth: 'خرافة', fact: 'حقيقة' },
};

/** Empty for a language without translations: no word beats an English one. */
export function artworkLabels(language: string): Partial<ArtworkLabels> {
  return LABELS[language.trim().toLowerCase().split(/[-_]/)[0] ?? ''] ?? {};
}

/** The hint on the first slide of a carousel. The arrow needs no translation. */
export function swipeHint(language: string): string {
  const arrow = isRtlLanguage(language) ? '←' : '→';
  return [artworkLabels(language).swipe, arrow].filter(Boolean).join(' ');
}
