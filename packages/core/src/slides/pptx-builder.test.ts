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
