import { hexToOklch, oklchToHex, rgbToHex } from './palette';

/**
 * Reads a brand's colors and fonts from the styles of its website. The styles
 * come from outside, so every step here takes time in line with their size.
 */

/** Sheets of WordPress itself and of its plugins say nothing about the brand. */
const NOT_THE_BRANDS_STYLES = /fonts\.googleapis\.com|\/wp-includes\/|\/wp-content\/plugins\//i;
const MAX_SHEETS = 8;
/** Stops at the next "<": looking further for the ">" of a broken tag takes minutes. */
const TAG = /<(?:link|style)\b[^<>]*>/gi;

/** The value of an attribute, with or without quotes around it. */
export function htmlAttribute(tag: string, name: string): string | undefined {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(
    ` ${tag}`,
  );
  return (match?.[1] ?? match?.[2] ?? match?.[3])?.replace(/&amp;/g, '&').trim();
}

export type StyleSource = { url: string } | { css: string };

/** The styles of a page in the order a browser applies them. */
export function listStyleSources(html: string, pageUrl: URL): StyleSource[] {
  const sources: StyleSource[] = [];
  let sheets = 0;
  for (const match of html.matchAll(TAG)) {
    const tag = match[0];
    if (/^<style/i.test(tag)) {
      const start = match.index + tag.length;
      const end = html.indexOf('</style', start);
      if (end === -1) break;
      sources.push({ css: html.slice(start, end) });
      continue;
    }
    if (!/\bstylesheet\b/i.test(htmlAttribute(tag, 'rel') ?? '')) continue;
    if (/^print$/i.test(htmlAttribute(tag, 'media') ?? '')) continue;
    const href = htmlAttribute(tag, 'href');
    if (!href || !URL.canParse(href, pageUrl.href)) continue;
    const url = new URL(href, pageUrl.href);
    if (!/^https?:$/.test(url.protocol) || NOT_THE_BRANDS_STYLES.test(url.href)) continue;
    if (sheets >= MAX_SHEETS) continue;
    sheets += 1;
    sources.push({ url: url.href });
  }
  return sources;
}

interface CssRule {
  selector: string;
  /** Only used by the dark theme of the site. */
  dark: boolean;
  declarations: Array<[property: string, value: string]>;
}

const DARK = /prefers-color-scheme:\s*dark|\bdark\b/i;

/** Not a full parser: enough to know which rule a declaration belongs to. */
function readRules(css: string): CssRule[] {
  const source = css
    .split('/*')
    .map((part, index) => {
      if (index === 0) return part;
      const end = part.indexOf('*/');
      return end === -1 ? '' : part.slice(end + 2);
    })
    .join(' ');

  const rules: CssRule[] = [];
  const open: CssRule[] = [];
  let start = 0;
  const declare = (text: string) => {
    const rule = open.at(-1);
    if (!rule) return;
    for (const declaration of text.split(';')) {
      const colon = declaration.indexOf(':');
      if (colon < 1) continue;
      const property = declaration.slice(0, colon).trim();
      const value = declaration
        .slice(colon + 1)
        .replace('!important', '')
        .trim();
      if (property.toLowerCase() === 'color-scheme' && /^dark$/i.test(value)) rule.dark = true;
      rule.declarations.push([property, value]);
    }
  };

  for (const brace of source.matchAll(/[{}]/g)) {
    const text = source.slice(start, brace.index);
    start = brace.index + 1;
    if (brace[0] === '}') {
      declare(text);
      const rule = open.pop();
      if (rule && rule.declarations.length > 0) rules.push(rule);
      continue;
    }
    // A rule can hold others: what comes before the last ";" is still its own.
    const own = text.lastIndexOf(';') + 1;
    declare(text.slice(0, own));
    const selector = text.slice(own).trim();
    const parent = open.at(-1);
    open.push({
      selector:
        selector.startsWith('@') && !/^@font-face/i.test(selector)
          ? (parent?.selector ?? '')
          : selector,
      dark: (parent?.dark ?? false) || DARK.test(selector),
      declarations: [],
    });
  }
  return rules;
}

const ROOT = /(?:^|[\s,(])(?::root|:host|html|body)\b/i;

/** Every value a variable gets, the one the light theme of the page uses first. */
function readVariables(rules: CssRule[]): Map<string, string[]> {
  const onPage = new Map<string, string[]>();
  const elsewhere = new Map<string, string[]>();
  for (const { selector, dark, declarations } of rules) {
    const target = !dark && ROOT.test(selector) ? onPage : elsewhere;
    for (const [property, value] of declarations) {
      if (!property.startsWith('--')) continue;
      const values = target.get(property);
      if (values) values.push(value);
      else target.set(property, [value]);
    }
  }
  const all = new Map<string, string[]>();
  for (const [name, values] of onPage) all.set(name, values.reverse());
  for (const [name, values] of elsewhere) all.set(name, [...(all.get(name) ?? []), ...values]);
  return all;
}

const MAX_REFERENCES = 10;

/** The inside of `var(...)` when the value is one such reference and nothing else. */
function readReference(value: string): string | null {
  if (!/^var\(/i.test(value)) return null;
  let depth = 0;
  for (let index = 3; index < value.length; index += 1) {
    if (value[index] === '(') depth += 1;
    else if (value[index] === ')') depth -= 1;
    if (depth === 0) return index === value.length - 1 ? value.slice(4, -1) : null;
  }
  return null;
}

/** Follows `var(--a, fallback)` until `read` can make something of the value. */
function createReader<T>(variables: Map<string, string[]>, read: (value: string) => T | null) {
  const known = new Map<string, T | null>();
  const ofValue = (value: string, depth = 0): T | null => {
    if (depth > MAX_REFERENCES) return null;
    const inside = readReference(value);
    if (inside === null) return read(value);
    const comma = inside.indexOf(',');
    const name = (comma === -1 ? inside : inside.slice(0, comma)).trim();
    if (!known.has(name)) {
      known.set(name, null); // Also stops a variable that points back at itself.
      for (const candidate of variables.get(name) ?? []) {
        const result = ofValue(candidate, depth + 1);
        if (result === null) continue;
        known.set(name, result);
        break;
      }
    }
    const result = known.get(name) ?? null;
    if (result !== null || comma === -1) return result;
    return ofValue(inside.slice(comma + 1).trim(), depth + 1);
  };
  return (value: string) => ofValue(value);
}

function hslToHex(hue: number, saturation: number, lightness: number): string {
  const s = saturation / 100;
  const l = lightness / 100;
  const channel = (n: number) => {
    const k = (((n + hue / 30) % 12) + 12) % 12;
    return 255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return rgbToHex(channel(0), channel(8), channel(4));
}

/** A solid color as #rrggbb. See-through ones are tints of something else. */
function readColor(raw: string): string | null {
  const value = raw.trim().toLowerCase();
  if (value.length > 100) return null;

  const hex = /^#([0-9a-f]{3,8})$/.exec(value)?.[1];
  if (hex) {
    const full = hex.length <= 4 ? [...hex].map((digit) => digit + digit).join('') : hex;
    if (full.length === 8 && !full.endsWith('ff')) return null;
    return full.length === 6 || full.length === 8 ? `#${full.slice(0, 6)}` : null;
  }

  // Bare numbers are common too: `--primary: 175 77% 26%`, used as hsl(var(--primary)).
  const [, name = '', inside = ''] =
    /^(?:(rgb|hsl|oklch)a?\()?([^()]*(?:\([^()]*\))?[^()]*)\)?$/.exec(value) ?? [];
  const parts = inside.split(/[\s,/]+/).filter(Boolean);
  const alpha = parts[3];
  if (alpha !== undefined && !alpha.startsWith('var(') && Number.parseFloat(alpha) < 1) return null;
  if (alpha === undefined ? parts.length !== 3 : !name) return null;
  const numbers = parts
    .slice(0, 3)
    .map((part) => (/^-?[\d.]+(?:%|deg)?$/.test(part) ? Number.parseFloat(part) : NaN));
  const [a = NaN, b = NaN, c = NaN] = numbers;
  if (![a, b, c].every(Number.isFinite)) return null;
  const percent = parts.slice(0, 3).map((part) => part.endsWith('%'));

  if (name === 'oklch') {
    return oklchToHex({ l: percent[0] ? a / 100 : a, c: percent[1] ? (b / 100) * 0.4 : b, h: c });
  }
  if (name === 'hsl' || (!name && !percent[0] && percent[1] && percent[2]))
    return hslToHex(a, b, c);
  if (name === 'rgb' || !percent.includes(true)) {
    if (percent[0]) return rgbToHex(a * 2.55, b * 2.55, c * 2.55);
    return Math.max(a, b, c) <= 255 && Math.min(a, b, c) >= 0 ? rgbToHex(a, b, c) : null;
  }
  return null;
}

/** Words that make a variable a detail next to the brand color, such as the text on it. */
const COLOR_DETAILS = new Set([
  ...['content', 'foreground', 'fg', 'text', 'on', 'contrast', 'hover', 'active', 'focus'],
  ...['disabled', 'visited', 'border', 'ring', 'outline', 'shadow', 'subtle', 'soft', 'muted'],
  ...['light', 'lighter', 'lightest', 'dark', 'darker', 'darkest', 'surface', 'container'],
  ...['background', 'bg', 'inverse', 'invert', 'inverted', 'gradient', 'overlay', 'opacity'],
  ...['btn', 'button', 'link', 'nav', 'menu', 'header', 'footer', 'sidebar', 'card', 'input'],
]);
type ColorRole = 'primary' | 'secondary' | 'accent';

/** What a color variable is for, and how far it is from the plain version of that color. */
function colorRole(variable: string): { role: ColorRole; distance: number } | null {
  const words = variable
    .replace(/([a-z])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .split(/[-_]+/)
    .filter(Boolean);
  if (words.some((word) => COLOR_DETAILS.has(word))) return null;
  const role = words.includes('secondary')
    ? 'secondary'
    : words.includes('accent')
      ? 'accent'
      : words.includes('primary') ||
          words.includes('brand') ||
          /^--theme(?:-color)?$/i.test(variable)
        ? 'primary'
        : null;
  if (!role) return null;
  const shade = words.find((word) => /^\d{2,3}$/.test(word));
  return { role, distance: shade ? 1 + Math.abs(Number(shade) - 500) : 0 };
}

function isNearWhite(hex: string): boolean {
  const { l, c } = hexToOklch(hex);
  return l > 0.9 && c < 0.05;
}

function isColorful(hex: string): boolean {
  const { l, c } = hexToOklch(hex);
  return c >= 0.05 && l > 0.2 && l < 0.95;
}

function looksLike(hexA: string, hexB: string): boolean {
  const [a, b] = [hexToOklch(hexA), hexToOklch(hexB)];
  const turn = Math.abs(a.h - b.h) % 360;
  return Math.min(turn, 360 - turn) < 20;
}

const COLORED_PROPERTIES = new Set([
  'color',
  'background',
  'background-color',
  'border-color',
  'fill',
]);

/** For sites that do not name their colors: the ones used again and again. */
function mostUsedColors(rules: CssRule[], read: (value: string) => string | null): string[] {
  const uses = new Map<string, number>();
  for (const { dark, declarations } of rules) {
    if (dark) continue;
    for (const [property, value] of declarations) {
      if (!COLORED_PROPERTIES.has(property.toLowerCase())) continue;
      const hex = read(value);
      if (hex) uses.set(hex, (uses.get(hex) ?? 0) + 1);
    }
  }
  const picked: string[] = [];
  for (const [hex, count] of [...uses].sort((a, b) => b[1] - a[1])) {
    if (count < 2 || picked.length === 3) break;
    // The hover version of a color is not a second brand color.
    if (isColorful(hex) && !picked.some((other) => looksLike(other, hex))) picked.push(hex);
  }
  return picked;
}

/** Up to three colors: the main one first, then the second and the accent color. */
export function pickBrandColors(css: string, browserBarColor?: string): string[] {
  const rules = readRules(css);
  const variables = readVariables(rules);
  const read = createReader(variables, readColor);

  const best = new Map<ColorRole, { hex: string; distance: number }>();
  for (const [name, values] of variables) {
    const found = colorRole(name);
    if (!found) continue;
    const current = best.get(found.role);
    if (current && current.distance <= found.distance) continue;
    const hex = values.map(read).find((value) => value !== null);
    if (hex && !isNearWhite(hex)) best.set(found.role, { hex, distance: found.distance });
  }

  const bar = browserBarColor ? readColor(browserBarColor) : null;
  const primary = best.get('primary')?.hex ?? (bar && isColorful(bar) ? bar : undefined);
  const named = [primary, best.get('secondary')?.hex, best.get('accent')?.hex].filter(
    (hex) => hex !== undefined,
  );
  return named.length > 0 ? [...new Set(named)] : mostUsedColors(rules, read);
}

const GENERIC_FONTS: ReadonlySet<string> = new Set([
  ...['inherit', 'initial', 'unset', 'revert', 'serif', 'sans-serif', 'monospace', 'cursive'],
  ...['fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded'],
  'blinkmacsystemfont',
]);
const ICON_FONT =
  /icon|awesome|glyph|material symbols|fontello|icomoon|etmodules|slick|^star$|^woocommerce$/i;
const CODE_FONT = /\bmono\b|monospace|courier|consolas|menlo/i;

/** A name that could be a real text font: not `var(...)`, a build name, a keyword or icons. */
export function isTextFont(name: string): boolean {
  return (
    name.length <= 50 &&
    /^[\p{L}\p{N}][\p{L}\p{N}\p{M} .&'-]*$/u.test(name) &&
    !GENERIC_FONTS.has(name.toLowerCase()) &&
    !ICON_FONT.test(name)
  );
}

/** Next.js names a font `__Plus_Jakarta_Sans_d65c78` in the styles it builds. */
function realFontName(raw: string): string {
  const name = raw.replace(/["']/g, '').trim();
  const built = /^__(\w+?)_[0-9a-f]{6}$/i.exec(name)?.[1];
  return built ? built.replaceAll('_', ' ') : name;
}

/** Splits at the commas that are not inside brackets. */
function splitList(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (character === '(') depth += 1;
    else if (character === ')') depth -= 1;
    else if (character === ',' && depth === 0) {
      parts.push(value.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(value.slice(start).trim());
  return parts;
}

function headingRank(selector: string): number {
  let rank = 0;
  for (const part of selector.split(',')) {
    if (/^\s*h[1-6]\s*$/i.test(part)) return 3;
    if (/(?:^|[\s>+~(])h[1-3]\b/i.test(part)) rank = Math.max(rank, 2);
    else if (/heading|headline|display|title/i.test(part)) rank = Math.max(rank, 1);
  }
  return rank;
}

function bodyRank(selector: string): number {
  const parts = selector.split(',').map((part) => part.trim().toLowerCase());
  if (parts.includes('body')) return 3;
  if (parts.includes('html')) return 2;
  return parts.includes(':root') || parts.includes(':host') ? 1 : 0;
}

/** The heading font, then the body font. One name when both are the same. */
export function pickBrandFonts(css: string): string[] {
  const rules = readRules(css);
  const variables = readVariables(rules);
  const reader = createReader<string>(variables, (value) => firstFont(value));
  function firstFont(value: string): string | null {
    if (value.length > 1_000 || CODE_FONT.test(value)) return null;
    const names = splitList(value);
    if (names.length === 1 && /^var\(/i.test(value)) return null;
    for (const name of names) {
      if (/^var\(/i.test(name)) {
        const found = reader(name);
        if (found) return found;
        continue;
      }
      // The first name that exists is what visitors see; the rest is for when it fails.
      const real = realFontName(name);
      return isTextFont(real) && !/\bfallback$/i.test(real) ? real : null;
    }
    return null;
  }

  let heading = { name: '', rank: 0 };
  let body = { name: '', rank: 0 };
  const others: string[] = [];
  for (const { selector, declarations } of rules) {
    if (/^@font-face/i.test(selector)) continue;
    for (const [property, value] of declarations) {
      if (property.toLowerCase() !== 'font-family') continue;
      const name = reader(value);
      if (!name) continue;
      const [asHeading, asBody] = [headingRank(selector), bodyRank(selector)];
      // As in a browser, a later rule of the same weight wins.
      if (asHeading > 0 && asHeading >= heading.rank) heading = { name, rank: asHeading };
      if (asBody > 0 && asBody >= body.rank) body = { name, rank: asBody };
      if (asHeading === 0 && asBody === 0) others.push(name);
    }
  }
  const text = body.name || others.find((name) => name !== heading.name) || heading.name;
  return [...new Set([heading.name || text, text])].filter(Boolean);
}
