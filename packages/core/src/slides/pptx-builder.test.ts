import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { defaultBrandKitSnapshot } from '../brand/schemas';
import { SlidesSpecSchema } from '../assets/specs';
import { listZipEntryPaths } from '../export/zip';
import { buildSlideDeckPptx } from './pptx-builder';

function readZipEntryText(zipBuffer: Buffer, targetPath: string): string {
  let idx = 0;
  while (idx < zipBuffer.length - 30) {
    if (zipBuffer.readUInt32LE(idx) === 0x04034b50) {
      const method = zipBuffer.readUInt16LE(idx + 8);
      const compSize = zipBuffer.readUInt32LE(idx + 18);
      const nameLen = zipBuffer.readUInt16LE(idx + 26);
      const extraLen = zipBuffer.readUInt16LE(idx + 28);
      const nameStart = idx + 30;
      const name = zipBuffer.subarray(nameStart, nameStart + nameLen).toString('utf8');
      const dataStart = nameStart + nameLen + extraLen;
      const payload = zipBuffer.subarray(dataStart, dataStart + compSize);
      if (name === targetPath) {
        return (method === 8 ? inflateRawSync(payload) : payload).toString('utf8');
      }
      idx = dataStart + compSize;
    } else {
      idx += 1;
    }
  }
  throw new Error(`Entry ${targetPath} not found in ZIP`);
}

describe('slides/pptx-builder', () => {
  it('builds a valid OOXML .pptx ZIP with brand theme colors, fonts, charts, tables, and speaker notes', () => {
    const kit = defaultBrandKitSnapshot(['#1D4ED8', '#0F172A', '#F59E0B']);
    kit.typography.heading.family = 'Plus Jakarta Sans';
    kit.typography.body.family = 'Inter';

    const spec = SlidesSpecSchema.parse({
      colorScheme: 'light',
      slides: [
        {
          layout: 'title',
          title: 'Q1 SaaS Growth',
          subtitle: 'Board Deck',
          speakerNotes: 'Introduce Q1 metrics.',
        },
        {
          layout: 'bullets',
          title: 'Agenda',
          bullets: ['Retention', 'Pricing'],
          speakerNotes: 'Cover priorities.',
        },
        {
          layout: 'chart',
          title: 'MRR by Tier',
          chartBars: [
            { label: 'Starter', value: 18 },
            { label: 'Growth', value: 42 },
          ],
          factIds: ['f1'],
          speakerNotes: 'Highlight Growth tier momentum.',
        },
        {
          layout: 'table',
          title: 'Plan Comparison',
          tableRows: [
            ['Tier', 'Seats'],
            ['Pro', '10'],
          ],
          speakerNotes: 'Summarize plans.',
        },
        {
          layout: 'cta',
          title: 'Approve Q2 Roadmap',
          subtitle: 'Thank you',
          speakerNotes: 'Ask for sign-off.',
        },
      ],
      altTexts: ['Title', 'Agenda', 'Chart', 'Table', 'CTA'],
    });

    const pptx = buildSlideDeckPptx({ title: 'Q1 SaaS Growth', spec, brandKit: kit });
    expect(pptx.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));

    const paths = listZipEntryPaths(pptx);
    expect(paths).toEqual(
      expect.arrayContaining([
        '[Content_Types].xml',
        'ppt/presentation.xml',
        'ppt/theme/theme1.xml',
        'ppt/slides/slide1.xml',
        'ppt/slides/slide3.xml',
        'ppt/notesSlides/notesSlide1.xml',
      ]),
    );

    const themeXml = readZipEntryText(pptx, 'ppt/theme/theme1.xml');
    expect(themeXml).toContain('Plus Jakarta Sans');
    expect(themeXml).toContain('Inter');

    const chartSlideXml = readZipEntryText(pptx, 'ppt/slides/slide3.xml');
    expect(chartSlideXml).toContain('Growth: 42');

    const notesXml = readZipEntryText(pptx, 'ppt/notesSlides/notesSlide1.xml');
    expect(notesXml).toContain('Introduce Q1 metrics.');
  });

  it('shows a title slide subtitle once, not again as a bullet', () => {
    const spec = SlidesSpecSchema.parse({
      slides: [
        { layout: 'title', title: 'Deck', subtitle: 'Only once' },
        ...['A', 'B', 'C', 'D'].map((title) => ({ layout: 'bullets', title, bullets: ['x'] })),
      ],
    });
    const pptx = buildSlideDeckPptx({ title: 'Deck', spec, brandKit: defaultBrandKitSnapshot() });
    const slide = readZipEntryText(pptx, 'ppt/slides/slide1.xml');
    expect(slide.split('Only once')).toHaveLength(2);
  });
});

/** Every closing tag matches the last one opened. */
function expectWellFormed(xml: string, name: string): void {
  const open: string[] = [];
  for (const [, close, tag, selfClosed] of xml.matchAll(
    /<(\/?)([\w:]+)(?:[^<>"]|"[^"]*")*?(\/?)>/g,
  )) {
    if (close) expect(open.pop(), `${name}: </${tag}>`).toBe(tag);
    else if (!selfClosed && tag) open.push(tag);
  }
  expect(open, name).toEqual([]);
}

describe('PowerPoint opens the file without repairing it', () => {
  const allLayouts = SlidesSpecSchema.parse({
    slides: [
      { layout: 'title', title: 'Deck', subtitle: 'Sub', speakerNotes: 'Say hello.' },
      { layout: 'bullets', title: 'Bullets', bullets: ['One', 'Two'] },
      {
        layout: 'two_columns',
        title: 'Columns',
        columns: [
          { heading: 'First column', bullets: ['a'] },
          { heading: 'Second column', bullets: ['b'] },
        ],
      },
      { layout: 'chart', title: 'Chart', chartBars: [{ label: 'Bar', value: 3 }] },
      { layout: 'table', title: 'Table', tableRows: [['Head', 'Head 2']] },
      { layout: 'quote', title: 'Quote', quote: 'Great', attribution: 'A client' },
      { layout: 'big_number', title: 'Number', statValue: '42', statLabel: 'percent' },
    ],
  });
  const build = (language?: string, spec = allLayouts) =>
    buildSlideDeckPptx({
      title: 'Tom & Jerry <deck>',
      spec,
      brandKit: defaultBrandKitSnapshot(),
      ...(language ? { language } : {}),
    });
  const REL = /<Relationship Id="([^"]+)" Type="[^"]+\/([^"/]+)" Target="([^"]+)"\/>/g;

  it('has every part it refers to, with a content type', () => {
    const pptx = build();
    const paths = listZipEntryPaths(pptx);
    expect(new Set(paths).size).toBe(paths.length);
    const types = readZipEntryText(pptx, '[Content_Types].xml');

    for (const part of paths) {
      const xml = readZipEntryText(pptx, part);
      expectWellFormed(xml, part);
      if (part === '[Content_Types].xml') continue;

      if (part.endsWith('.rels')) {
        const folder = path.posix.join(path.posix.dirname(part), '..');
        for (const [, , , target] of xml.matchAll(REL)) {
          expect(paths, part).toContain(path.posix.join(folder, target ?? ''));
        }
        continue;
      }
      expect(types, part).toContain(`PartName="/${part}"`);

      const relsPath = `${path.posix.dirname(part)}/_rels/${path.posix.basename(part)}.rels`;
      const ids = [...xml.matchAll(/r:id="([^"]+)"/g)].map((match) => match[1]);
      if (ids.length === 0) continue;
      const known = [...readZipEntryText(pptx, relsPath).matchAll(REL)].map((match) => match[1]);
      expect(known, part).toEqual(expect.arrayContaining(ids));
    }
    for (const [, part] of types.matchAll(/PartName="\/([^"]+)"/g)) expect(paths).toContain(part);
  });

  it('gives the notes a master with its own theme', () => {
    const pptx = build();
    const targets = (part: string) =>
      Object.fromEntries(
        [...readZipEntryText(pptx, part).matchAll(REL)].map(([, , type, target]) => [type, target]),
      );
    expect(targets('ppt/notesSlides/_rels/notesSlide1.xml.rels').notesMaster).toBe(
      '../notesMasters/notesMaster1.xml',
    );
    const slideTheme = targets('ppt/slideMasters/_rels/slideMaster1.xml.rels').theme;
    const notesTheme = targets('ppt/notesMasters/_rels/notesMaster1.xml.rels').theme;
    expect(notesTheme).toBeTruthy();
    expect(notesTheme).not.toBe(slideTheme);
    // The schema fixes the order of these three.
    expect(readZipEntryText(pptx, 'ppt/presentation.xml')).toMatch(
      /<p:sldMasterIdLst>.*<p:notesMasterIdLst>.*<p:sldIdLst>/s,
    );
  });

  it('has the three styles of each kind that a theme needs', () => {
    const pptx = build();
    for (const part of ['ppt/theme/theme1.xml', 'ppt/theme/theme2.xml']) {
      const theme = readZipEntryText(pptx, part);
      const count = (list: string, child: RegExp) =>
        (new RegExp(`<a:${list}>(.*)</a:${list}>`, 's').exec(theme)?.[1]?.match(child) ?? [])
          .length;
      expect(count('fillStyleLst', /<a:solidFill>/g)).toBe(3);
      expect(count('lnStyleLst', /<a:ln /g)).toBe(3);
      expect(count('effectStyleLst', /<a:effectStyle>/g)).toBe(3);
      expect(count('bgFillStyleLst', /<a:solidFill>/g)).toBe(3);
      expect(theme.match(/<a:latin [^>]*\/><a:ea [^>]*\/><a:cs [^>]*\/>/g)).toHaveLength(2);
    }
  });

  it('drops characters XML does not allow', () => {
    const slides = allLayouts.slides.map((slide) => ({
      ...slide,
      title: 'Bell\u0007 and\u0000 null',
    }));
    const slide = readZipEntryText(
      build(undefined, { ...allLayouts, slides }),
      'ppt/slides/slide1.xml',
    );
    expect(slide).toContain('Bell and null');
  });

  it('writes Arabic from right to left, in Arabic', () => {
    const pptx = build('ar');
    for (const number of [1, 2, 3, 4, 5, 6, 7]) {
      const slide = readZipEntryText(pptx, `ppt/slides/slide${number}.xml`);
      expect(slide).not.toContain('lang="en-US"');
      expect(slide).toMatch(/lang="ar-[A-Z]{2}"/);
      expect(slide.match(/<a:p>/g)).toHaveLength(
        (slide.match(/<a:p><a:pPr algn="r" rtl="1"\/>/g) ?? []).length,
      );
    }
    expect(readZipEntryText(pptx, 'ppt/slides/slide5.xml')).toMatch(/<a:tblPr [^>]*rtl="1"/);
    expect(readZipEntryText(pptx, 'ppt/notesSlides/notesSlide1.xml')).toContain('rtl="1"');

    // The first column is read first, so it is on the right.
    const left = (language: string, name: string) =>
      Number(
        new RegExp(`name="${name}".*?<a:off x="(\\d+)"`, 's').exec(
          readZipEntryText(build(language), 'ppt/slides/slide3.xml'),
        )?.[1],
      );
    expect(left('ar', 'LeftColumn')).toBeGreaterThan(left('ar', 'RightColumn'));
    expect(left('en', 'LeftColumn')).toBeLessThan(left('en', 'RightColumn'));
  });

  it('marks other languages, and adds no English words of its own', () => {
    const french = readZipEntryText(build('fr'), 'ppt/slides/slide1.xml');
    expect(french).toContain('lang="fr-FR"');
    expect(french).not.toContain('rtl=');
    expect(french).not.toMatch(/>Slide \d/);
    expect(french).toContain('>1 / 7<');
    expect(readZipEntryText(build('fr'), 'ppt/notesSlides/notesSlide2.xml')).not.toContain(
      'Speaker notes',
    );
    expect(readZipEntryText(build('not a language'), 'ppt/slides/slide1.xml')).toContain(
      'lang="en-US"',
    );
  });
});
