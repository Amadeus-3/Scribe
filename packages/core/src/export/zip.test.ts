import { describe, expect, it } from 'vitest';
import { buildZipArchive, listZipEntryPaths } from './zip';

describe('export/zip', () => {
  it('builds a valid ZIP archive with nested platform paths and sanitized traversal segments', () => {
    const zip = buildZipArchive([
      { path: 'instagram-reel/caption.txt', content: 'Hello Instagram' },
      { path: '../../evil.txt', content: 'sanitized' },
      { path: 'manifest.json', content: JSON.stringify({ clean: true }) },
    ]);
    expect(zip.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const names = listZipEntryPaths(zip);
    expect(names).toEqual(['instagram-reel/caption.txt', 'evil.txt', 'manifest.json']);
  });
});
