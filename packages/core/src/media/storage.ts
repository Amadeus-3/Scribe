import { Buffer } from 'node:buffer';
import { createHash, createHmac } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';

export interface MediaStoragePutInput {
  key: string;
  body: Buffer;
  contentType: string;
}

export interface MediaStorageObject {
  body: Buffer;
  contentType: string;
  bytes: number;
}

export interface MediaStorage {
  readonly mode: 'proxy' | 'presigned';
  put(input: MediaStoragePutInput): Promise<void>;
  get(key: string): Promise<MediaStorageObject | null>;
  head(key: string): Promise<{ bytes: number; contentType: string } | null>;
  delete(key: string): Promise<void>;
  getPresignedUrl?(key: string, opts?: { expiresSeconds?: number; filename?: string }): string;
}

function sanitizeKey(key: string): string {
  const normalized = key.replace(/^\/+/, '');
  if (!normalized || normalized.includes('..') || normalized.includes('\\')) {
    throw new Error('Invalid storage key.');
  }
  return normalized;
}

export function buildMediaStorageKey(args: {
  organizationId: string;
  brandId?: string | null;
  sha256: string;
  ext: string;
}): string {
  const cleanExt = args.ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';
  const brandSegment = args.brandId ? args.brandId : 'shared';
  return `org/${args.organizationId}/brand/${brandSegment}/${args.sha256}.${cleanExt}`;
}

export class MemoryMediaStorage implements MediaStorage {
  readonly mode: 'proxy' | 'presigned';
  private readonly store = new Map<string, MediaStorageObject>();

  constructor(mode: 'proxy' | 'presigned' = 'proxy') {
    this.mode = mode;
  }

  async put(input: MediaStoragePutInput): Promise<void> {
    const key = sanitizeKey(input.key);
    this.store.set(key, {
      body: Buffer.from(input.body),
      contentType: input.contentType,
      bytes: input.body.byteLength,
    });
  }

  async get(key: string): Promise<MediaStorageObject | null> {
    const entry = this.store.get(sanitizeKey(key));
    if (!entry) return null;
    return {
      body: Buffer.from(entry.body),
      contentType: entry.contentType,
      bytes: entry.bytes,
    };
  }

  async head(key: string): Promise<{ bytes: number; contentType: string } | null> {
    const entry = this.store.get(sanitizeKey(key));
    return entry ? { bytes: entry.bytes, contentType: entry.contentType } : null;
  }

  async delete(key: string): Promise<void> {
    this.store.delete(sanitizeKey(key));
  }

  getPresignedUrl(key: string, opts?: { expiresSeconds?: number }): string {
    const clean = sanitizeKey(key);
    const expires = opts?.expiresSeconds ?? 300;
    return `https://memory-storage.local/${clean}?X-Amz-Expires=${expires}&X-Amz-Signature=memory`;
  }
}

export class LocalFsMediaStorage implements MediaStorage {
  readonly mode = 'proxy' as const;
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = resolve(rootDir);
  }

  private resolveSafePath(key: string): string {
    const clean = sanitizeKey(key);
    const target = resolve(this.rootDir, clean);
    if (!target.startsWith(`${this.rootDir}${sep}`)) {
      throw new Error('Storage key escapes root directory.');
    }
    return target;
  }

  async put(input: MediaStoragePutInput): Promise<void> {
    const filePath = this.resolveSafePath(input.key);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, input.body);
    await writeFile(
      `${filePath}.meta.json`,
      JSON.stringify({ contentType: input.contentType }),
      'utf8',
    );
  }

  async get(key: string): Promise<MediaStorageObject | null> {
    const filePath = this.resolveSafePath(key);
    try {
      const body = await readFile(filePath);
      let contentType = 'application/octet-stream';
      try {
        const meta = JSON.parse(await readFile(`${filePath}.meta.json`, 'utf8')) as {
          contentType?: unknown;
        };
        if (typeof meta.contentType === 'string' && meta.contentType) {
          contentType = meta.contentType;
        }
      } catch {
        // metadata sidecar optional
      }
      return { body, contentType, bytes: body.byteLength };
    } catch {
      return null;
    }
  }

  async head(key: string): Promise<{ bytes: number; contentType: string } | null> {
    const filePath = this.resolveSafePath(key);
    try {
      const info = await stat(filePath);
      let contentType = 'application/octet-stream';
      try {
        const meta = JSON.parse(await readFile(`${filePath}.meta.json`, 'utf8')) as {
          contentType?: unknown;
        };
        if (typeof meta.contentType === 'string' && meta.contentType) {
          contentType = meta.contentType;
        }
      } catch {
        // metadata sidecar optional
      }
      return { bytes: info.size, contentType };
    } catch {
      return null;
    }
  }

  async delete(key: string): Promise<void> {
    const filePath = this.resolveSafePath(key);
    await unlink(filePath).catch(() => {});
    await unlink(`${filePath}.meta.json`).catch(() => {});
  }
}

export interface S3MediaStorageConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
  mode?: 'proxy' | 'presigned';
  fetchFn?: typeof fetch;
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function encodeS3Path(path: string): string {
  return path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function formatAmzDate(now: Date): { amzDate: string; dateStamp: string } {
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

/**
 * Minimal zero-dependency S3 / MinIO / R2 client using AWS SigV4.
 */
export class S3MediaStorage implements MediaStorage {
  readonly mode: 'proxy' | 'presigned';
  private readonly endpointUrl: URL;
  private readonly region: string;
  private readonly bucket: string;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;
  private readonly forcePathStyle: boolean;
  private readonly fetchFn: typeof fetch;

  constructor(config: S3MediaStorageConfig) {
    this.endpointUrl = new URL(config.endpoint);
    this.region = config.region;
    this.bucket = config.bucket;
    this.accessKeyId = config.accessKeyId;
    this.secretAccessKey = config.secretAccessKey;
    this.forcePathStyle = config.forcePathStyle ?? true;
    this.mode = config.mode ?? 'proxy';
    this.fetchFn = config.fetchFn ?? fetch;
  }

  private buildObjectUrl(key: string): { url: URL; canonicalUri: string; host: string } {
    const clean = sanitizeKey(key);
    const base = new URL(this.endpointUrl.toString());
    if (this.forcePathStyle) {
      const basePath = base.pathname.replace(/\/+$/, '');
      const path = `${basePath}/${encodeURIComponent(this.bucket)}/${encodeS3Path(clean)}`;
      base.pathname = path;
      return { url: base, canonicalUri: path, host: base.host };
    }
    base.hostname = `${this.bucket}.${base.hostname}`;
    const basePath = base.pathname.replace(/\/+$/, '');
    const path = `${basePath}/${encodeS3Path(clean)}`;
    base.pathname = path;
    return { url: base, canonicalUri: path, host: base.host };
  }

  private signingKey(dateStamp: string): Buffer {
    const kDate = hmacSha256(`AWS4${this.secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, this.region);
    const kService = hmacSha256(kRegion, 's3');
    return hmacSha256(kService, 'aws4_request');
  }

  private signHeaders(args: {
    method: 'PUT' | 'GET' | 'HEAD' | 'DELETE';
    key: string;
    payloadHash: string;
    extraHeaders?: Record<string, string>;
    now?: Date;
  }): { url: string; headers: Record<string, string> } {
    const now = args.now ?? new Date();
    const { amzDate, dateStamp } = formatAmzDate(now);
    const { url, canonicalUri, host } = this.buildObjectUrl(args.key);

    const headers: Record<string, string> = {
      host,
      'x-amz-content-sha256': args.payloadHash,
      'x-amz-date': amzDate,
      ...(args.extraHeaders ?? {}),
    };
    const sortedKeys = Object.keys(headers)
      .map((k) => k.toLowerCase())
      .sort();
    const lowerMap = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v.trim()]));
    const canonicalHeaders = sortedKeys.map((k) => `${k}:${lowerMap.get(k) ?? ''}\n`).join('');
    const signedHeaders = sortedKeys.join(';');

    const canonicalRequest = [
      args.method,
      canonicalUri,
      '',
      canonicalHeaders,
      signedHeaders,
      args.payloadHash,
    ].join('\n');

    const scope = `${dateStamp}/${this.region}/s3/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join(
      '\n',
    );
    const signature = hmacSha256(this.signingKey(dateStamp), stringToSign).toString('hex');

    return {
      url: url.toString(),
      headers: {
        ...Object.fromEntries(lowerMap.entries()),
        Authorization: `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
      },
    };
  }

  async put(input: MediaStoragePutInput): Promise<void> {
    const signed = this.signHeaders({
      method: 'PUT',
      key: input.key,
      payloadHash: sha256Hex(input.body),
      extraHeaders: { 'content-type': input.contentType },
    });
    const res = await this.fetchFn(signed.url, {
      method: 'PUT',
      headers: signed.headers,
      body: new Uint8Array(input.body),
    });
    if (!res.ok) {
      throw new Error(`S3 PUT failed (${res.status} ${res.statusText}).`);
    }
  }

  async get(key: string): Promise<MediaStorageObject | null> {
    const signed = this.signHeaders({
      method: 'GET',
      key,
      payloadHash: sha256Hex(''),
    });
    const res = await this.fetchFn(signed.url, { method: 'GET', headers: signed.headers });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`S3 GET failed (${res.status} ${res.statusText}).`);
    }
    const body = Buffer.from(await res.arrayBuffer());
    return {
      body,
      contentType: res.headers.get('content-type') ?? 'application/octet-stream',
      bytes: body.byteLength,
    };
  }

  async head(key: string): Promise<{ bytes: number; contentType: string } | null> {
    const signed = this.signHeaders({
      method: 'HEAD',
      key,
      payloadHash: sha256Hex(''),
    });
    const res = await this.fetchFn(signed.url, { method: 'HEAD', headers: signed.headers });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`S3 HEAD failed (${res.status} ${res.statusText}).`);
    }
    const len = Number(res.headers.get('content-length') ?? 0);
    return {
      bytes: Number.isFinite(len) ? len : 0,
      contentType: res.headers.get('content-type') ?? 'application/octet-stream',
    };
  }

  async delete(key: string): Promise<void> {
    const signed = this.signHeaders({
      method: 'DELETE',
      key,
      payloadHash: sha256Hex(''),
    });
    const res = await this.fetchFn(signed.url, { method: 'DELETE', headers: signed.headers });
    if (res.status === 404) return;
    if (!res.ok) {
      throw new Error(`S3 DELETE failed (${res.status} ${res.statusText}).`);
    }
  }

  getPresignedUrl(
    key: string,
    opts: { expiresSeconds?: number; filename?: string; now?: Date } = {},
  ): string {
    const now = opts.now ?? new Date();
    const { amzDate, dateStamp } = formatAmzDate(now);
    const expires = Math.max(1, Math.min(86_400, opts.expiresSeconds ?? 300));
    const { url, canonicalUri, host } = this.buildObjectUrl(key);
    const scope = `${dateStamp}/${this.region}/s3/aws4_request`;

    const queryPairs: Array<[string, string]> = [
      ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
      ['X-Amz-Credential', `${this.accessKeyId}/${scope}`],
      ['X-Amz-Date', amzDate],
      ['X-Amz-Expires', String(expires)],
      ['X-Amz-SignedHeaders', 'host'],
    ];
    if (opts.filename) {
      queryPairs.push([
        'response-content-disposition',
        `attachment; filename="${opts.filename.replaceAll('"', '')}"`,
      ]);
    }
    queryPairs.sort(([a], [b]) => a.localeCompare(b));
    const canonicalQuery = queryPairs
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&');

    const canonicalRequest = [
      'GET',
      canonicalUri,
      canonicalQuery,
      `host:${host}\n`,
      'host',
      'UNSIGNED-PAYLOAD',
    ].join('\n');

    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join(
      '\n',
    );
    const signature = hmacSha256(this.signingKey(dateStamp), stringToSign).toString('hex');

    return `${url.origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
  }
}

/**
 * Where local files go when nothing is configured. The web app, worker and
 * renderer each start in their own folder, so a path relative to the current
 * directory would give every process its own private storage.
 */
function defaultLocalDir(): string {
  let dir = process.cwd();
  while (!existsSync(resolve(dir, 'pnpm-workspace.yaml'))) {
    const parent = dirname(dir);
    if (parent === dir) return resolve(process.cwd(), '.scribe-media');
    dir = parent;
  }
  return resolve(dir, '.scribe-media');
}

export function createMediaStorageFromEnv(env: NodeJS.ProcessEnv = process.env): MediaStorage {
  const endpoint = env.S3_ENDPOINT?.trim();
  const bucket = env.S3_BUCKET?.trim();
  const accessKeyId = env.S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.S3_SECRET_ACCESS_KEY?.trim();

  if (endpoint && bucket && accessKeyId && secretAccessKey) {
    return new S3MediaStorage({
      endpoint,
      region: env.S3_REGION?.trim() || 'us-east-1',
      bucket,
      accessKeyId,
      secretAccessKey,
      forcePathStyle: env.S3_FORCE_PATH_STYLE !== 'false',
      mode: env.MEDIA_SERVE_MODE === 'presigned' ? 'presigned' : 'proxy',
    });
  }

  const localDir = env.MEDIA_STORAGE_DIR?.trim() || defaultLocalDir();
  return new LocalFsMediaStorage(localDir);
}
