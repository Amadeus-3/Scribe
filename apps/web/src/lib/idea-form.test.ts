import { describe, expect, it } from 'vitest';
import { ideaFromForm } from './idea-form';

function form(fields: Array<[string, string]>): FormData {
  const data = new FormData();
  for (const [name, value] of fields) data.append(name, value);
  return data;
}

const POST: Array<[string, string]> = [
  ['pieces.0.keep', 'on'],
  ['pieces.0.kind', 'POST'],
  ['pieces.0.title', 'My post'],
  ['pieces.0.angle', 'One bill.'],
  ['pieces.0.channels', 'instagram_feed'],
  ['pieces.0.channels', 'linkedin_image'],
];
const ARTICLE: Array<[string, string]> = [
  ['pieces.1.kind', 'ARTICLE'],
  ['pieces.1.title', 'My article'],
  ['pieces.1.angle', ''],
  ['pieces.1.searchPhrase', 'sinking funds'],
];
const HEAD: Array<[string, string]> = [
  ['suggestionId', 's1'],
  ['title', 'My title'],
  ['language', 'fr'],
  ['pieceCount', '2'],
];

describe('ideaFromForm', () => {
  it('reads the idea as the person edited it', () => {
    const input = ideaFromForm(
      form([...HEAD, ['siteId', 'site'], ...POST, ['pieces.1.keep', 'on'], ...ARTICLE]),
    );
    expect(input).toMatchObject({
      suggestionId: 's1',
      siteId: 'site',
      idea: {
        title: 'My title',
        language: 'fr',
        pieces: [
          {
            kind: 'POST',
            title: 'My post',
            angle: 'One bill.',
            channels: ['instagram_feed', 'linkedin_image'],
          },
          { kind: 'ARTICLE', title: 'My article', searchPhrase: 'sinking funds' },
        ],
      },
    });
  });

  it('leaves out what was unticked', () => {
    const { idea } = ideaFromForm(form([...HEAD, ...POST, ...ARTICLE]));
    expect(idea.pieces.map(({ title }) => title)).toEqual(['My post']);
  });

  it('keeps a title on one line, because its box can wrap', () => {
    const { idea } = ideaFromForm(
      form([
        ['pieceCount', '1'],
        ['title', 'My\r\ntitle'],
        ['pieces.0.keep', 'on'],
        ['pieces.0.title', 'My\npost'],
      ]),
    );
    expect([idea.title, idea.pieces[0]?.title]).toEqual(['My title', 'My post']);
  });

  it('falls back to the title when the search phrase was emptied', () => {
    const { idea } = ideaFromForm(
      form([
        ...HEAD,
        ...POST,
        ['pieces.1.keep', 'on'],
        ...ARTICLE.filter(([name]) => !name.endsWith('searchPhrase')),
        ['pieces.1.searchPhrase', '  '],
      ]),
    );
    expect(idea.pieces[1]?.searchPhrase).toBeUndefined();
  });

  it('reads no more pieces than an idea can have, whatever count is posted', () => {
    const { idea } = ideaFromForm(form([['pieceCount', '999999999'], ...POST]));
    expect(idea.pieces).toHaveLength(1);
  });
});
