import sharp from 'sharp';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '../auth/authorize';
import { deleteMediaFile, getMediaFileBytes, uploadMediaFile } from '../media/media-service';
import { MemoryMediaStorage } from '../media/storage';
import { MediaUploadValidationError } from '../media/upload';
import { CrossTenantAccessError } from '../tenancy/scope';
import { createTestBrand, createTestUser, getTestPrisma, truncateAll } from '../test/db';
import {
  createBrandKitSuggestion,
  getOrDefaultBrandKitSnapshot,
  saveBrandKit,
} from './brand-kit-service';
import { setBrandLogo, setBrandLogoFromSuggestion } from './brand-logo';

const db = getTestPrisma();
let storage: MemoryMediaStorage;
let admin: Actor;
let editor: Actor;
let brandId: string;

const png = (color: string) =>
  sharp({ create: { width: 40, height: 20, channels: 4, background: color } })
    .png()
    .toBuffer();
const svg = (inside: string) =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 12">${inside}<rect width="24" height="12" fill="#ff0000"/></svg>`,
  );
const logoOf = async (id = brandId) =>
  (await getOrDefaultBrandKitSnapshot(db, admin, id)).logos.primaryMediaFileId;

async function libraryImage(brand: string, color = '#00ff00') {
  const { file } = await uploadMediaFile(db, storage, admin, {
    brandId: brand,
    bytes: await png(color),
    source: 'UPLOAD',
    description: 'From the library',
  });
  return file.id;
}

beforeEach(async () => {
  await truncateAll(db);
  storage = new MemoryMediaStorage();
  admin = (await createTestUser(db, { email: 'admin@test.local', role: 'ADMIN' })).actor;
  editor = (await createTestUser(db, { email: 'editor@test.local', role: 'EDITOR' })).actor;
  brandId = (await createTestBrand(db, { name: 'Acme' })).id;
});

afterAll(async () => {
  await db.$disconnect();
});

describe('brand logo', () => {
  it('stores an uploaded logo, keeps it when the kit is saved again, and can remove it', async () => {
    await saveBrandKit(db, admin, brandId, {
      paletteColors: ['#0f766e'],
      voice: { tone: 'Warm' },
    });
    const kit = await setBrandLogo(db, storage, admin, brandId, {
      bytes: await png('#ff0000'),
      filename: 'logo.png',
    });
    const logoId = kit.snapshot.logos.primaryMediaFileId;
    expect(logoId).not.toBeNull();
    expect(kit.snapshot.palette.inputs).toEqual(['#0f766e']);
    expect(kit.snapshot.voice.tone).toBe('Warm');

    // The kit form does not send the logo.
    await saveBrandKit(db, admin, brandId, { paletteColors: ['#1d4ed8'] });
    expect(await logoOf()).toBe(logoId);

    await setBrandLogo(db, storage, admin, brandId, null);
    expect(await logoOf()).toBeNull();
    expect(await db.brandKitVersion.count({ where: { brandId } })).toBe(4);
  });

  it('keeps a logo out of the pictures the AI may use, also one that was in the library', async () => {
    const pickedId = await libraryImage(brandId);
    await setBrandLogo(db, storage, admin, brandId, { mediaFileId: pickedId });
    expect(await logoOf()).toBe(pickedId);

    // The same bytes again: the library keeps one copy, which has to be marked too.
    const sameId = await libraryImage(brandId, '#0000ff');
    await setBrandLogo(db, storage, admin, brandId, {
      bytes: await png('#0000ff'),
      filename: 'again.png',
    });
    expect(await logoOf()).toBe(sameId);

    for (const { tags } of await db.mediaFile.findMany()) expect(tags).toContain('logo');
  });

  it('turns an SVG into a sharp PNG, whether uploaded or picked', async () => {
    await setBrandLogo(db, storage, admin, brandId, { bytes: svg(''), filename: 'logo.svg' });
    const uploaded = await logoOf();
    const { file, body } = await getMediaFileBytes(db, storage, admin, uploaded ?? '');
    expect([file.mimeType, file.width]).toEqual(['image/png', 1024]);
    expect((await sharp(body).metadata()).hasAlpha).toBe(true);

    await setBrandLogo(db, storage, admin, brandId, null);
    const vector = await db.mediaFile.findFirstOrThrow({ where: { mimeType: 'image/svg+xml' } });
    await setBrandLogo(db, storage, admin, brandId, { mediaFileId: vector.id });
    expect(await logoOf()).toBe(uploaded);
  });

  it('refuses files that would not show up as a logo', async () => {
    const pdf = { bytes: Buffer.from('%PDF-1.7 test'), filename: 'logo.pdf' };
    await expect(setBrandLogo(db, storage, admin, brandId, pdf)).rejects.toThrow(/cannot be used/);
    // The server has no fonts: the words would silently be missing.
    const words = { bytes: svg('<text>Acme</text>'), filename: 'logo.svg' };
    await expect(setBrandLogo(db, storage, admin, brandId, words)).rejects.toThrow(/outlines/);
    expect(await logoOf()).toBeNull();
  });

  it('only takes pictures of the same brand, from people who may change the kit', async () => {
    const otherBrand = await createTestBrand(db, { name: 'Other' });
    const otherId = await libraryImage(otherBrand.id);
    await expect(
      setBrandLogo(db, storage, admin, brandId, { mediaFileId: otherId }),
    ).rejects.toBeInstanceOf(CrossTenantAccessError);
    await expect(
      saveBrandKit(db, admin, brandId, { logos: { primaryMediaFileId: otherId } }),
    ).rejects.toBeInstanceOf(CrossTenantAccessError);

    const { actor: outsider } = await createTestUser(db, {
      email: 'owner@other-agency.test',
      role: 'ADMIN',
      organizationId: 'org_other',
    });
    const upload = { bytes: await png('#ff0000'), filename: 'logo.png' };
    await expect(setBrandLogo(db, storage, outsider, brandId, upload)).rejects.toBeInstanceOf(
      CrossTenantAccessError,
    );
    await expect(setBrandLogo(db, storage, editor, brandId, upload)).rejects.toThrow(
      /not permitted/,
    );
    expect(await db.mediaFile.count({ where: { brandId } })).toBe(0);
    expect(await logoOf()).toBeNull();
  });

  it('does not let a logo in use be deleted: every asset of the brand would fail', async () => {
    const id = await libraryImage(brandId);
    await setBrandLogo(db, storage, admin, brandId, { mediaFileId: id });
    await expect(deleteMediaFile(db, storage, admin, id)).rejects.toThrow(/logo/);
    await setBrandLogo(db, storage, admin, brandId, null);
    await deleteMediaFile(db, storage, admin, id);
    expect(await db.mediaFile.count()).toBe(0);
  });
});

describe('a logo found on the website', () => {
  const found = 'https://brand.example.com/img/acme%20logo.svg?v=2';
  const suggest = async (url = found) =>
    (
      await createBrandKitSuggestion(db, admin, brandId, {
        sourceUrl: 'https://brand.example.com',
        extractedAt: '2026-12-29T18:00:00.000Z',
        logoCandidates: [{ url, source: 'img:logo', score: 95 }],
      })
    ).id;
  const web = (body: Buffer | string, status = 200) => ({
    fetchFn: vi.fn(
      async (_url: string) => new Response(new Uint8Array(Buffer.from(body)), { status }),
    ),
    resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
  });

  it('is downloaded and becomes the logo of the brand', async () => {
    const site = web(svg(''));
    const kit = await setBrandLogoFromSuggestion(db, storage, admin, await suggest(), found, site);
    const logoId = kit.snapshot.logos.primaryMediaFileId ?? '';
    expect(site.fetchFn.mock.calls[0]?.[0]).toBe(found);
    const { file } = await getMediaFileBytes(db, storage, admin, logoId);
    expect([file.mimeType, file.width]).toEqual(['image/png', 1024]);
    const original = await db.mediaFile.findFirstOrThrow({ where: { mimeType: 'image/svg+xml' } });
    expect(original.description).toBe('acme logo.svg');
  });

  it('keeps every byte of a picture', async () => {
    const bytes = await png('#ff0000');
    const kit = await setBrandLogoFromSuggestion(
      db,
      storage,
      admin,
      await suggest(),
      found,
      web(bytes),
    );
    const { body } = await getMediaFileBytes(
      db,
      storage,
      admin,
      kit.snapshot.logos.primaryMediaFileId ?? '',
    );
    expect((await sharp(body).metadata()).width).toBe(40);
  });

  it('never opens an address the suggestion does not hold, or one inside our network', async () => {
    const id = await suggest();
    const site = web(await png('#ff0000'));
    await expect(
      setBrandLogoFromSuggestion(db, storage, admin, id, 'https://evil.example.com/a.png', site),
    ).rejects.toThrow(/not part of this suggestion/);
    const inside = 'http://169.254.169.254/logo.png';
    await expect(
      setBrandLogoFromSuggestion(db, storage, admin, await suggest(inside), inside, site),
    ).rejects.toThrow(/could not be downloaded/);
    await expect(setBrandLogoFromSuggestion(db, storage, editor, id, found, site)).rejects.toThrow(
      /not permitted/,
    );
    expect(site.fetchFn).not.toHaveBeenCalled();
    expect(await logoOf()).toBeNull();
  });

  it('says so when the website does not give the picture', async () => {
    const id = await suggest();
    await expect(
      setBrandLogoFromSuggestion(db, storage, admin, id, found, web('', 404)),
    ).rejects.toThrow(/could not be downloaded/);
    await expect(
      setBrandLogoFromSuggestion(db, storage, admin, id, found, web('<html>Sign in</html>')),
    ).rejects.toBeInstanceOf(MediaUploadValidationError);
    expect(await logoOf()).toBeNull();
  });
});
