import type { DeckSlide, SlidesSpec } from '../assets/specs';
import type { BrandKitSnapshot } from '../brand/schemas';
import { buildZipArchive, type ZipEntryInput } from '../export/zip';
import {
  SLIDE_GRID,
  SLIDE_HEIGHT_EMU,
  SLIDE_WIDTH_EMU,
  escapeXml,
  stripHexHash,
  type SlideBoxEmu,
} from './layout-grid';

export interface BuildSlideDeckPptxOptions {
  title: string;
  spec: SlidesSpec;
  brandKit: BrandKitSnapshot;
}

function paragraphXml(
  text: string,
  font: string,
  sizePt: number,
  colorHex: string,
  bold = false,
): string {
  const sz = Math.round(sizePt * 100);
  const b = bold ? ' b="1"' : '';
  return `<a:p><a:r><a:rPr lang="en-US" sz="${sz}"${b} dirty="0"><a:solidFill><a:srgbClr val="${colorHex}"/></a:solidFill><a:latin typeface="${escapeXml(font)}"/></a:rPr><a:t>${escapeXml(text)}</a:t></a:r></a:p>`;
}

function textShapeXml(options: {
  id: number;
  name: string;
  box: SlideBoxEmu;
  paragraphs: string[];
  fillHex?: string;
}): string {
  const fillXml = options.fillHex
    ? `<a:solidFill><a:srgbClr val="${options.fillHex}"/></a:solidFill>`
    : '<a:noFill/>';
  return `<p:sp>
    <p:nvSpPr><p:cNvPr id="${options.id}" name="${escapeXml(options.name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
    <p:spPr><a:xfrm><a:off x="${options.box.x}" y="${options.box.y}"/><a:ext cx="${options.box.cx}" cy="${options.box.cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fillXml}</p:spPr>
    <p:txBody><a:bodyPr wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720"/><a:lstStyle/>${options.paragraphs.join('')}</p:txBody>
  </p:sp>`;
}

function tableXml(
  id: number,
  box: SlideBoxEmu,
  rows: string[][],
  font: string,
  textHex: string,
  surfaceHex: string,
  borderHex: string,
): string {
  const safeRows = rows.length > 0 ? rows : [['Metric', 'Value']];
  const colCount = Math.max(1, ...safeRows.map((r) => r.length));
  const colW = Math.floor(box.cx / colCount);
  const rowH = Math.max(450_000, Math.floor(box.cy / safeRows.length));

  const gridCols = Array.from({ length: colCount }, () => `<a:gridCol w="${colW}"/>`).join('');
  const xmlRows = safeRows
    .map((row, rIdx) => {
      const cells = Array.from({ length: colCount }, (_, cIdx) => {
        const val = row[cIdx] ?? '';
        const bg = rIdx === 0 ? borderHex : surfaceHex;
        return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${paragraphXml(val, font, 14, textHex, rIdx === 0)}</a:txBody><a:tcPr><a:solidFill><a:srgbClr val="${bg}"/></a:solidFill></a:tcPr></a:tc>`;
      }).join('');
      return `<a:tr h="${rowH}">${cells}</a:tr>`;
    })
    .join('');

  return `<p:graphicFrame>
    <p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>
    <p:xfrm><a:off x="${box.x}" y="${box.y}"/><a:ext cx="${box.cx}" cy="${box.cy}"/></p:xfrm>
    <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid>${gridCols}</a:tblGrid>${xmlRows}</a:tbl></a:graphicData></a:graphic>
  </p:graphicFrame>`;
}

function buildSlideXml(
  slide: DeckSlide,
  index: number,
  total: number,
  brandKit: BrandKitSnapshot,
  schemeName: 'light' | 'dark' | 'brand',
): string {
  const scheme = brandKit.palette.schemes[schemeName];
  const bgHex = stripHexHash(scheme.background, 'FFFFFF');
  const surfaceHex = stripHexHash(scheme.surface, 'F8FAFC');
  const textHex = stripHexHash(scheme.text, '0F172A');
  const mutedHex = stripHexHash(scheme.textMuted, '475569');
  const primaryHex = stripHexHash(scheme.primary, '2563EB');
  const accentHex = stripHexHash(scheme.accent, 'F59E0B');
  const onPrimaryHex = stripHexHash(scheme.onPrimary, 'FFFFFF');
  const borderHex = stripHexHash(scheme.border, 'CBD5E1');
  const hFont = brandKit.typography.heading.family;
  const bFont = brandKit.typography.body.family;

  const shapes: string[] = [];
  let shapeId = 2;

  shapes.push(
    textShapeXml({
      id: shapeId++,
      name: 'Title',
      box: SLIDE_GRID.titleBanner,
      paragraphs: [
        paragraphXml(slide.title, hFont, 32, textHex, true),
        ...(slide.subtitle ? [paragraphXml(slide.subtitle, bFont, 16, mutedHex)] : []),
      ],
    }),
  );

  if (slide.layout === 'two_columns' && slide.columns.length > 0) {
    const left = slide.columns[0];
    const right = slide.columns[1];
    if (left) {
      shapes.push(
        textShapeXml({
          id: shapeId++,
          name: 'LeftColumn',
          box: SLIDE_GRID.leftCol,
          fillHex: surfaceHex,
          paragraphs: [
            paragraphXml(left.heading, hFont, 20, primaryHex, true),
            ...left.bullets.map((b) => paragraphXml(`• ${b}`, bFont, 16, textHex)),
          ],
        }),
      );
    }
    if (right) {
      shapes.push(
        textShapeXml({
          id: shapeId++,
          name: 'RightColumn',
          box: SLIDE_GRID.rightCol,
          fillHex: surfaceHex,
          paragraphs: [
            paragraphXml(right.heading, hFont, 20, primaryHex, true),
            ...right.bullets.map((b) => paragraphXml(`• ${b}`, bFont, 16, textHex)),
          ],
        }),
      );
    }
  } else if (slide.layout === 'big_number') {
    shapes.push(
      textShapeXml({
        id: shapeId++,
        name: 'Stat',
        box: SLIDE_GRID.bodyMain,
        fillHex: surfaceHex,
        paragraphs: [
          paragraphXml(slide.statValue ?? '0', hFont, 64, primaryHex, true),
          paragraphXml(slide.statLabel ?? slide.subtitle ?? '', bFont, 22, textHex),
        ],
      }),
    );
  } else if (slide.layout === 'quote') {
    shapes.push(
      textShapeXml({
        id: shapeId++,
        name: 'Quote',
        box: SLIDE_GRID.bodyMain,
        fillHex: surfaceHex,
        paragraphs: [
          paragraphXml(
            `“${slide.quote ?? slide.subtitle ?? slide.title}”`,
            hFont,
            26,
            textHex,
            true,
          ),
          ...(slide.attribution
            ? [paragraphXml(`— ${slide.attribution}`, bFont, 18, accentHex)]
            : []),
        ],
      }),
    );
  } else if (slide.layout === 'table' && slide.tableRows.length > 0) {
    shapes.push(
      tableXml(
        shapeId++,
        SLIDE_GRID.bodyMain,
        slide.tableRows,
        bFont,
        textHex,
        surfaceHex,
        borderHex,
      ),
    );
  } else if (slide.layout === 'chart' && slide.chartBars.length > 0) {
    const maxVal = Math.max(1, ...slide.chartBars.map((b) => Math.abs(b.value)));
    const barSlotHeight = Math.floor(SLIDE_GRID.bodyMain.cy / Math.max(1, slide.chartBars.length));
    const barH = Math.min(520_000, Math.floor(barSlotHeight * 0.65));
    const maxBarWidth = 6_400_000;

    slide.chartBars.forEach((bar, bIdx) => {
      const y = SLIDE_GRID.bodyMain.y + bIdx * barSlotHeight;
      const w = Math.max(250_000, Math.round((Math.abs(bar.value) / maxVal) * maxBarWidth));
      shapes.push(
        textShapeXml({
          id: shapeId++,
          name: `BarLabel-${bIdx}`,
          box: { x: SLIDE_GRID.bodyMain.x, y, cx: 3_600_000, cy: barH },
          paragraphs: [paragraphXml(`${bar.label}: ${bar.value}`, bFont, 16, textHex, true)],
        }),
      );
      shapes.push(
        textShapeXml({
          id: shapeId++,
          name: `BarRect-${bIdx}`,
          box: { x: SLIDE_GRID.bodyMain.x + 3_750_000, y, cx: w, cy: barH },
          fillHex: bIdx % 2 === 0 ? primaryHex : accentHex,
          paragraphs: [paragraphXml(String(bar.value), bFont, 14, onPrimaryHex, true)],
        }),
      );
    });
  } else if (slide.bullets.length > 0) {
    // A slide without bullets (title, section, closing) already shows its
    // subtitle under the title; repeating it here doubled it.
    shapes.push(
      textShapeXml({
        id: shapeId++,
        name: 'Body',
        box: SLIDE_GRID.bodyMain,
        paragraphs: slide.bullets.map((line) => paragraphXml(`• ${line}`, bFont, 20, textHex)),
      }),
    );
  }

  shapes.push(
    textShapeXml({
      id: shapeId++,
      name: 'Footer',
      box: SLIDE_GRID.footer,
      paragraphs: [paragraphXml(`Slide ${index + 1} / ${total}`, bFont, 12, mutedHex)],
    }),
  );

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bgHex}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      ${shapes.join('\n      ')}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
}

function buildNotesSlideXml(notesText: string, font: string): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
        <p:txBody><a:bodyPr/><a:lstStyle/>${paragraphXml(notesText || 'Speaker notes', font, 12, '000000')}</p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:notes>`;
}

/**
 * Generates an editable native OpenXML `.pptx` package styled directly from
 * the BrandKit's AA-verified color scheme and fonts, including speaker notes,
 * tables, and simple bar charts scaled from brief facts.
 */
export function buildSlideDeckPptx(options: BuildSlideDeckPptxOptions): Buffer {
  const { spec, brandKit } = options;
  const scheme = brandKit.palette.schemes[spec.colorScheme];
  const headingFont = brandKit.typography.heading.family;
  const bodyFont = brandKit.typography.body.family;

  const entries: ZipEntryInput[] = [];
  const slideOverrides: string[] = [];
  const notesOverrides: string[] = [];
  const presRels: string[] = [
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>',
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>',
  ];
  const sldIdLst: string[] = [];

  spec.slides.forEach((slide, idx) => {
    const slideNum = idx + 1;
    const relId = `rId${slideNum + 2}`;
    const sldId = 256 + idx;

    entries.push({
      path: `ppt/slides/slide${slideNum}.xml`,
      content: buildSlideXml(slide, idx, spec.slides.length, brandKit, spec.colorScheme),
    });
    entries.push({
      path: `ppt/slides/_rels/slide${slideNum}.xml.rels`,
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${slideNum}.xml"/>
</Relationships>`,
    });
    entries.push({
      path: `ppt/notesSlides/notesSlide${slideNum}.xml`,
      content: buildNotesSlideXml(slide.speakerNotes, bodyFont),
    });
    entries.push({
      path: `ppt/notesSlides/_rels/notesSlide${slideNum}.xml.rels`,
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide${slideNum}.xml"/>
</Relationships>`,
    });

    slideOverrides.push(
      `<Override PartName="/ppt/slides/slide${slideNum}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
    );
    notesOverrides.push(
      `<Override PartName="/ppt/notesSlides/notesSlide${slideNum}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`,
    );
    presRels.push(
      `<Relationship Id="${relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${slideNum}.xml"/>`,
    );
    sldIdLst.push(`<p:sldId id="${sldId}" r:id="${relId}"/>`);
  });

  entries.push({
    path: '[Content_Types].xml',
    content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
  ${slideOverrides.join('\n  ')}
  ${notesOverrides.join('\n  ')}
</Types>`,
  });

  entries.push({
    path: '_rels/.rels',
    content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`,
  });

  entries.push({
    path: 'ppt/presentation.xml',
    content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst>${sldIdLst.join('')}</p:sldIdLst>
  <p:sldSz cx="${SLIDE_WIDTH_EMU}" cy="${SLIDE_HEIGHT_EMU}"/>
  <p:notesSz cx="${SLIDE_HEIGHT_EMU}" cy="${SLIDE_WIDTH_EMU}"/>
</p:presentation>`,
  });

  entries.push({
    path: 'ppt/_rels/presentation.xml.rels',
    content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${presRels.join('\n  ')}
</Relationships>`,
  });

  entries.push({
    path: 'ppt/slideMasters/slideMaster1.xml',
    content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>`,
  });

  entries.push({
    path: 'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`,
  });

  entries.push({
    path: 'ppt/slideLayouts/slideLayout1.xml',
    content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank">
  <p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
</p:sldLayout>`,
  });

  entries.push({
    path: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
    content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`,
  });

  entries.push({
    path: 'ppt/theme/theme1.xml',
    content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="${escapeXml(options.title)}">
  <a:themeElements>
    <a:clrScheme name="BrandKit">
      <a:dk1><a:srgbClr val="${stripHexHash(scheme.text, '0F172A')}"/></a:dk1>
      <a:lt1><a:srgbClr val="${stripHexHash(scheme.background, 'FFFFFF')}"/></a:lt1>
      <a:dk2><a:srgbClr val="${stripHexHash(scheme.secondary, '1E40AF')}"/></a:dk2>
      <a:lt2><a:srgbClr val="${stripHexHash(scheme.surface, 'F8FAFC')}"/></a:lt2>
      <a:accent1><a:srgbClr val="${stripHexHash(scheme.primary, '2563EB')}"/></a:accent1>
      <a:accent2><a:srgbClr val="${stripHexHash(scheme.accent, 'F59E0B')}"/></a:accent2>
      <a:accent3><a:srgbClr val="${stripHexHash(scheme.positive, '16A34A')}"/></a:accent3>
      <a:accent4><a:srgbClr val="${stripHexHash(scheme.negative, 'DC2626')}"/></a:accent4>
      <a:accent5><a:srgbClr val="${stripHexHash(scheme.border, 'CBD5E1')}"/></a:accent5>
      <a:accent6><a:srgbClr val="${stripHexHash(scheme.textMuted, '475569')}"/></a:accent6>
      <a:hlink><a:srgbClr val="${stripHexHash(scheme.primary, '2563EB')}"/></a:hlink>
      <a:folHlink><a:srgbClr val="${stripHexHash(scheme.secondary, '1E40AF')}"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="BrandFonts">
      <a:majorFont><a:latin typeface="${escapeXml(headingFont)}"/></a:majorFont>
      <a:minorFont><a:latin typeface="${escapeXml(bodyFont)}"/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="Clean"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>
  </a:themeElements>
</a:theme>`,
  });

  return buildZipArchive(entries);
}
