import { describe, expect, it } from 'vitest';
import { listStyleSources, pickBrandColors, pickBrandFonts } from './site-styles';

const page = new URL('https://brand.example.com/fr/');

describe('finding the styles of a page', () => {
  it('lists style files and style blocks in page order, without what is not the brand’s own', () => {
    const html = `
      <link rel="stylesheet" href="/_next/static/a.css?v=1&amp;x=2" data-precedence="next"/>
      <style>:root { --primary: #0f766e }</style>
      <link rel=stylesheet href=theme.css>
      <link rel="stylesheet" media="print" href="/print.css">
      <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">
      <link rel="stylesheet" href="/wp-includes/css/dist/block-library/style.min.css">
      <link rel="stylesheet" href="/wp-content/plugins/shop/shop.css">
      <link rel="icon" href="/icon.png">
      <link rel="stylesheet" href="data:text/css,a{}">`;
    expect(listStyleSources(html, page)).toEqual([
      { url: 'https://brand.example.com/_next/static/a.css?v=1&x=2' },
      { css: ':root { --primary: #0f766e }' },
      { url: 'https://brand.example.com/fr/theme.css' },
    ]);
  });
});

describe('brand colors', () => {
  it('takes main, second and accent color of the light theme, in that order', () => {
    // The structure of a real site: Tailwind and daisyUI, with a dark theme after the light one.
    const css = `
      @layer base{:where(:root),[data-theme=acme-light]{color-scheme:light;--color-base-100:#f6f8f7;--color-accent:#3aafa6;--color-accent-content:#0a0f0a;--color-primary:#1fa85c;--color-primary-content:#0a0f0a;--color-secondary:#1e1b4b;--color-error:#ef4444}
      @media (prefers-color-scheme:dark){:root:not([data-theme]){color-scheme:dark;--color-primary:#2ecb71;--color-accent:#4ecdc4}}
      :is(:root:has(input[value=acme-dark]:checked),[data-theme=acme-dark]){--color-primary:#2ecb71}}`;
    expect(pickBrandColors(css)).toEqual(['#1fa85c', '#1e1b4b', '#3aafa6']);
  });

  it('lets a later rule win, as a browser does', () => {
    expect(pickBrandColors(':root{--primary:#0000aa} :root{--primary:#0f766e}')).toEqual([
      '#0f766e',
    ]);
  });

  it.each([
    ['rgb(15 118 110)', '#0f766e'],
    ['rgba(15, 118, 110, 1)', '#0f766e'],
    ['rgb(15 118 110 / var(--opacity, 1))', '#0f766e'],
    ['15 118 110', '#0f766e'],
    ['#0F766EFF', '#0f766e'],
    ['hsl(175, 77%, 26%)', '#0f756d'],
    ['175 77% 26%', '#0f756d'],
    ['var(--teal)', '#0d9488'],
    ['var(--missing, #0f766e)', '#0f766e'],
  ])('reads %s', (value, hex) => {
    expect(pickBrandColors(`:root{--teal:#0d9488;--brand-color:${value}}`)).toEqual([hex]);
  });

  it('reads oklch, and the plain color next to one it cannot read', () => {
    const [color] = pickBrandColors(':root{--primary:oklch(62.8% 0.2577 29.23)}');
    expect(color).toMatch(/^#f[ef]0[0-9a-f]0[0-9a-f]$/);
    expect(
      pickBrandColors(
        ':root{--primary:#0f766e}@supports (color:lab(0% 0 0)){:root{--primary:lab(44% -30 -3)}}',
      ),
    ).toEqual(['#0f766e']);
  });

  it('prefers the middle of a scale, and skips see-through and near-white colors', () => {
    expect(
      pickBrandColors(`:root{
        --primary-50:#f0fdfa; --primary-500:#14b8a6; --primary-900:#134e4a;
        --secondary: hsl(210 40% 96%); --accent: rgba(245, 158, 11, 0.2);
      }`),
    ).toEqual(['#14b8a6']);
  });

  it('falls back to the browser bar color, then to the colors used most', () => {
    const css = `
      a{color:#0f766e} .btn{background:#0F766E;color:#fff} .btn:hover{background-color:#0d655e}
      .tag{background-color:#f59e0b} .tag.b{border-color:#f59e0b} .once{color:#7c3aed}
      p{color:#333} .x{color:#333} .y{background:#111}`;
    expect(pickBrandColors(css, '#1D4ED8')).toEqual(['#1d4ed8']);
    // A white or grey browser bar says nothing about the brand.
    expect(pickBrandColors(css, '#ffffff')).toEqual(['#0f766e', '#f59e0b']);
    expect(pickBrandColors('p{color:#333} b{color:#333}')).toEqual([]);
  });

  it('does not hang on styles that are broken on purpose', () => {
    const started = Date.now();
    pickBrandColors('/*'.repeat(400_000));
    pickBrandColors('{'.repeat(800_000));
    pickBrandColors(':root{--primary:var(--primary)}');
    const chain = Array.from({ length: 20_000 }, (_, i) => `--v${i}:var(--v${i + 1})`).join(';');
    expect(pickBrandColors(`:root{--primary:var(--v0);${chain}}`)).toEqual([]);
    pickBrandFonts(`body{font-family:${'var('.repeat(200_000)}}`);
    listStyleSources('<link '.repeat(160_000), page);
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});

describe('brand fonts', () => {
  it('gives the heading font first and the body font second', () => {
    const css = `
      @font-face{font-family:IBM Plex Mono;src:url(a.woff2)}
      @font-face{font-family:Bricolage Grotesque;src:url(b.woff2)}
      .x__variable{--font-mono-x:"IBM Plex Mono","IBM Plex Mono Fallback"}
      .y__variable{--font-bricolage:"Bricolage Grotesque","Bricolage Grotesque Fallback"}
      .z__variable{--font-plex:"IBM Plex Sans","IBM Plex Sans Fallback"}
      html,:host{font-family:var(--default-font-family,ui-sans-serif,system-ui,sans-serif)}
      code,pre{font-family:var(--font-mono-x),monospace}
      body{font-family:var(--font-plex),"IBM Plex Sans",sans-serif}
      .section-label{font-family:var(--font-mono-x),"IBM Plex Mono",monospace}
      .hero-heading{font-family:var(--font-bricolage),"Bricolage Grotesque",sans-serif}`;
    expect(pickBrandFonts(css)).toEqual(['Bricolage Grotesque', 'IBM Plex Sans']);
  });

  it('gives one font when headings and text share it, whatever else is on the page', () => {
    expect(
      pickBrandFonts('body,h1{font-family:Inter} blockquote{font-family:"Playfair Display"}'),
    ).toEqual(['Inter']);
  });

  it('prefers a real heading over a class that only sounds like one', () => {
    expect(
      pickBrandFonts(
        'body{font-family:Lato} h1,h2{font-family:Lora,serif} .card-title{font-family:Oswald}',
      ),
    ).toEqual(['Lora', 'Lato']);
  });

  it('turns the names Next.js builds back into the real ones', () => {
    expect(
      pickBrandFonts(`
        .a{--font-body:'__Plus_Jakarta_Sans_d65c78', '__Plus_Jakarta_Sans_Fallback_d65c78'}
        body{font-family:var(--font-body)} h1{font-family:__Lora_ab12cd,__Lora_Fallback_ab12cd}`),
    ).toEqual(['Lora', 'Plus Jakarta Sans']);
  });

  it('finds nothing on a site that uses the fonts of the device', () => {
    expect(
      pickBrandFonts('body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}'),
    ).toEqual([]);
  });
});
