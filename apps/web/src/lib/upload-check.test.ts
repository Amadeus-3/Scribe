import { describe, expect, it } from 'vitest';
import { uploadProblem } from './upload-check';

const MB = 1024 * 1024;
const file = (name: string, size: number, type = '') => ({ name, size, type });

describe('checking a file before it is sent', () => {
  it('lets a normal file through', () => {
    expect(uploadProblem(file('hero.jpg', 20 * MB, 'image/jpeg'), 20 * MB)).toBeNull();
    expect(uploadProblem(file('logo.svg', 40_000, 'image/svg+xml'), 20 * MB)).toBeNull();
  });

  it('says how big the file is and what the limit is', () => {
    expect(uploadProblem(file('hero.jpg', 24.3 * MB, 'image/jpeg'), 20 * MB)).toBe(
      'This file is 24.3 MB. The limit is 20 MB.',
    );
    // Never "20 MB, the limit is 20 MB".
    expect(uploadProblem(file('hero.jpg', 20 * MB + 1, 'image/jpeg'), 20 * MB)).toBe(
      'This file is 20.1 MB. The limit is 20 MB.',
    );
  });

  it('explains what to do with a phone photo, also when the browser does not know the type', () => {
    for (const photo of [
      file('IMG_1.HEIC', MB),
      file('IMG_1.heif', MB),
      file('photo', MB, 'image/heic'),
    ]) {
      expect(uploadProblem(photo, 20 * MB)).toMatch(/HEIC.*JPEG/);
    }
  });
});
