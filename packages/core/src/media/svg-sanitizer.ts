import { MediaUploadValidationError } from './upload-error';

/**
 * Makes an uploaded SVG safe by rebuilding it, not by deleting from it. The
 * file is read as XML and written again using only the names listed here, so
 * nothing we did not recognise can end up in the result, and removing one part
 * can never join two others into a tag. Anything that is not plain, well-formed
 * XML is refused.
 */

const ALLOWED_ELEMENTS: ReadonlySet<string> = new Set([
  ...['svg', 'g', 'defs', 'symbol', 'use', 'switch', 'title', 'desc', 'style'],
  ...['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'image'],
  ...['text', 'tspan', 'textPath'],
  ...['linearGradient', 'radialGradient', 'stop', 'pattern', 'clipPath', 'mask', 'marker'],
  ...['filter', 'feBlend', 'feColorMatrix', 'feComponentTransfer', 'feComposite'],
  ...['feConvolveMatrix', 'feDiffuseLighting', 'feDisplacementMap', 'feDistantLight'],
  ...['feDropShadow', 'feFlood', 'feFuncA', 'feFuncB', 'feFuncG', 'feFuncR', 'feGaussianBlur'],
  ...['feMerge', 'feMergeNode', 'feMorphology', 'feOffset', 'fePointLight'],
  ...['feSpecularLighting', 'feSpotLight', 'feTile', 'feTurbulence'],
]);

/** Elements whose text means something. Text anywhere else is only layout. */
const TEXT_ELEMENTS: ReadonlySet<string> = new Set([
  'text',
  'tspan',
  'textPath',
  'title',
  'desc',
  'style',
]);

const NAME = /[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?/y;
const ATTRIBUTE = /\s+([^\s=<>/"']+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;
const TAG_END = /\s*(\/?)>/y;
const CLOSE_TAG = /<\/([^\s<>/]+)\s*>/y;
const DOCTYPE = /<!DOCTYPE(?:[^[>"']|"[^"]*"|'[^']*')*(?:\[(?:[^\]"']|"[^"]*"|'[^']*')*\]\s*)?>/iy;

const LOCAL_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]*$/i;
const LOCAL_CSS_URL =
  /^(?:#|data:(?:image\/(?:png|jpe?g|gif|webp)|font\/|application\/(?:x-)?font))/i;

function unreadable(): MediaUploadValidationError {
  return new MediaUploadValidationError(
    'This SVG could not be read. Export it again from your design tool, or upload a PNG instead.',
  );
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/** Resolves the five XML entities and character codes. A file's own entities are refused. */
function decode(raw: string): string {
  return raw.replace(/&([^;&\s]*);?/g, (whole, name: string) => {
    if (!whole.endsWith(';')) throw unreadable();
    const named = Object.hasOwn(NAMED_ENTITIES, name) ? NAMED_ENTITIES[name] : undefined;
    if (named !== undefined) return named;
    const code = /^#(?:x([0-9a-f]{1,6})|(\d{1,7}))$/i.exec(name);
    if (!code) throw unreadable();
    const point = code[1] ? Number.parseInt(code[1], 16) : Number(code[2]);
    const printable = point >= 0x20 || point === 0x9 || point === 0xa || point === 0xd;
    if (!printable || point > 0x10ffff) throw unreadable();
    return String.fromCodePoint(point);
  });
}

function encode(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * CSS with everything that loads from elsewhere taken out, or null when it holds
 * something we cannot judge (a backslash can spell `url(` in a hidden way).
 */
function cleanCss(css: string): string | null {
  const cleaned = css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@import\s*(?:url\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\s*\)|"[^"]*"|'[^']*')[^;}]*;?/gi, '')
    .replace(
      /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"']*))\s*\)/gi,
      (whole, double?: string, single?: string, bare?: string) =>
        LOCAL_CSS_URL.test((double ?? single ?? bare ?? '').trim()) ? whole : 'none',
    );
  const rest = cleaned.replace(/url\(\s*["']?\s*(?:#|data:)/gi, '');
  return /\\|@import|url\s*\(|image-set|src\s*\(|expression|javascript:|binding|behavior/i.test(
    rest,
  )
    ? null
    : cleaned;
}

function cleanAttribute(element: string, name: string, raw: string): [string, string] | null {
  // The two namespaces are written once, on the root.
  if (name === 'xmlns' || name.startsWith('xmlns:')) return null;
  if (name === 'href' || name === 'xlink:href') {
    const target = decode(raw).trim();
    const local = target.startsWith('#') || (element === 'image' && LOCAL_IMAGE.test(target));
    return local ? [name, target] : null;
  }
  if (name !== 'xml:space' && !/^[A-Za-z][A-Za-z0-9-]*$/.test(name)) return null;
  // Every event handler starts with "on", and no drawing attribute does.
  if (/^on/i.test(name)) return null;
  const value = decode(raw);
  if (!/url|\\|@import|expression|javascript/i.test(value)) return [name, value];
  const css = cleanCss(value);
  return css === null ? null : [name, css];
}

interface OpenElement {
  /** As written in the file, to match its closing tag. */
  name: string;
  /** As written to the result, or null when the element and all inside it is dropped. */
  output: string | null;
}

export function sanitizeSvg(rawSvg: string): string {
  const source = rawSvg.replace(/^\uFEFF/, '');
  const out: string[] = [];
  const open: OpenElement[] = [];
  let css = '';
  let rootSeen = false;
  let at = 0;

  const match = (pattern: RegExp): RegExpExecArray | null => {
    pattern.lastIndex = at;
    const found = pattern.exec(source);
    if (found) at = pattern.lastIndex;
    return found;
  };
  const skipPast = (end: string): string => {
    const stop = source.indexOf(end, at);
    if (stop < 0) throw unreadable();
    const skipped = source.slice(at, stop);
    at = stop + end.length;
    return skipped;
  };
  const addText = (text: string): void => {
    const parent = open.at(-1);
    if (!parent) {
      if (text.trim()) throw unreadable();
      return;
    }
    if (parent.output === null || !TEXT_ELEMENTS.has(parent.output)) return;
    // A style is judged whole, so nothing can hide by being split in two.
    if (parent.output === 'style') css += text;
    else out.push(encode(text));
  };

  while (at < source.length) {
    if (source[at] !== '<') {
      const next = source.indexOf('<', at);
      const text = source.slice(at, next < 0 ? source.length : next);
      at += text.length;
      const parent = open.at(-1);
      const kept = parent?.output && TEXT_ELEMENTS.has(parent.output);
      addText(parent && !kept ? '' : decode(text));
    } else if (source.startsWith('<!--', at)) {
      at += 4;
      skipPast('-->');
    } else if (source.startsWith('<![CDATA[', at)) {
      at += 9;
      addText(skipPast(']]>'));
    } else if (source.startsWith('<?', at)) {
      at += 2;
      skipPast('?>');
    } else if (source.startsWith('<!', at)) {
      if (rootSeen || !match(DOCTYPE)) throw unreadable();
    } else if (source.startsWith('</', at)) {
      const closed = match(CLOSE_TAG);
      const element = open.pop();
      if (!closed || !element || closed[1] !== element.name) throw unreadable();
      if (element.output === 'style') {
        const cleaned = cleanCss(css);
        if (cleaned === null) throw unreadable();
        out.push(encode(cleaned));
        css = '';
      }
      if (element.output !== null) out.push(`</${element.output}>`);
    } else {
      at += 1;
      const name = match(NAME)?.[0];
      if (!name) throw unreadable();
      const parent = open.at(-1);
      if (!parent && (rootSeen || name !== 'svg')) throw unreadable();

      const keep =
        (!parent || (parent.output !== null && parent.output !== 'style')) &&
        (ALLOWED_ELEMENTS.has(name) || name === 'a');
      // A link only groups what is inside it, so that part stays.
      const output = !keep ? null : name === 'a' ? 'g' : name;

      const attributes = new Map<string, string>();
      for (let found = match(ATTRIBUTE); found; found = match(ATTRIBUTE)) {
        const attributeName = found[1];
        if (output === null || !attributeName) continue;
        const kept = cleanAttribute(name, attributeName, found[2] ?? found[3] ?? '');
        if (kept) attributes.set(...kept);
      }
      const end = match(TAG_END);
      if (!end) throw unreadable();
      const selfClosing = end[1] === '/';

      if (output !== null) {
        if (!rootSeen) {
          attributes.set('xmlns', 'http://www.w3.org/2000/svg');
          attributes.set('xmlns:xlink', 'http://www.w3.org/1999/xlink');
        }
        const written = [...attributes].map(([key, value]) => ` ${key}="${encode(value)}"`);
        out.push(`<${output}${written.join('')}${selfClosing ? '/' : ''}>`);
      }
      rootSeen = true;
      if (!selfClosing) open.push({ name, output });
    }
  }
  if (!rootSeen || open.length > 0) throw unreadable();
  return out.join('');
}
