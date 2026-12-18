import { Buffer } from 'node:buffer';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  LocalFsMediaStorage,
  MemoryMediaStorage,
  S3MediaStorage,
  buildMediaStorageKey,
} from './storage';

describe('media storage adapters', () => {
  it('builds scoped deterministic storage keys', () => {
    expect(
      buildMediaStorageKey({
        organizationId: 'org_1',
        brandId: 'brand_2',
        sha256: 'abc123',
        ext: '.PNG',
      }),
    ).toBe('org/org_1/brand/brand_2/abc123.png');
  });

  it('round-trips put/get/head/delete in MemoryMediaStorage and rejects path traversal', async () => {
    const storage = new MemoryMediaStorage();
    await storage.put({
      key: 'org/1/brand/2/test.png',
      body: Buffer.from('hello'),
      contentType: 'image/png',
    });
    expect(await storage.head('org/1/brand/2/test.png')).toEqual({
      bytes: 5,
      contentType: 'image/png',
    });
    expect((await storage.get('org/1/brand/2/test.png'))?.body.toString()).toBe('hello');
    await storage.delete('org/1/brand/2/test.png');
    expect(await storage.get('org/1/brand/2/test.png')).toBeNull();

    await expect(storage.get('../etc/passwd')).rejects.toThrow(/Invalid storage key/);
  });

  it('round-trips put/get/head/delete in LocalFsMediaStorage', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'scribe-media-'));
    try {
      const storage = new LocalFsMediaStorage(dir);
      await storage.put({
        key: 'org/1/brand/2/hello.txt',
        body: Buffer.from('local-bytes'),
        contentType: 'text/plain',
      });
      const fetched = await storage.get('org/1/brand/2/hello.txt');
      expect(fetched?.contentType).toBe('text/plain');
      expect(fetched?.body.toString()).toBe('local-bytes');
      expect((await storage.head('org/1/brand/2/hello.txt'))?.bytes).toBe(11);
      await storage.delete('org/1/brand/2/hello.txt');
      expect(await storage.get('org/1/brand/2/hello.txt')).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('signs SigV4 requests and presigned URLs in S3MediaStorage', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(Buffer.from('ok'), {
        status: 200,
        headers: { 'content-type': 'image/png', 'content-length': '2' },
      });
    });

    const storage = new S3MediaStorage({
      endpoint: 'http://minio:9000',
      region: 'us-east-1',
      bucket: 'scribe-media',
      accessKeyId: 'minioadmin',
      secretAccessKey: 'miniosecret',
      fetchFn: fetchMock,
    });

    await storage.put({
      key: 'org/1/brand/2/a.png',
      body: Buffer.from('ok'),
      contentType: 'image/png',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('http://minio:9000/scribe-media/org/1/brand/2/a.png');
    expect((init?.headers as Record<string, string>)['Authorization']).toContain(
      'AWS4-HMAC-SHA256 Credential=minioadmin/',
    );

    const presigned = storage.getPresignedUrl('org/1/brand/2/a.png', {
      expiresSeconds: 120,
      now: new Date('2026-12-13T18:00:00Z'),
    });
    expect(presigned).toContain('X-Amz-Algorithm=AWS4-HMAC-SHA256');
    expect(presigned).toContain('X-Amz-Expires=120');
    expect(presigned).toContain('X-Amz-Signature=');
  });
});
