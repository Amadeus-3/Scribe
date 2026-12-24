import { describe, it, expect } from 'vitest';
import { createLogger, REDACT_PATHS, stripUrlQuery } from './logger';

describe('logger redaction', () => {
  it('lists critical secret-bearing fields in the redaction paths', () => {
    for (const path of [
      'OPENROUTER_API_KEY',
      'GEMINI_API_KEY',
      'ANTHROPIC_API_KEY',
      'AUTH_SECRET',
      'ENCRYPTION_KEY',
      'S3_SECRET_ACCESS_KEY',
      'TTS_API_KEY',
      'secretAccessKey',
      '*.secretAccessKey',
      'credentialsEnc',
      '*.credentialsEnc',
      'cmsCredentialsEnc',
      '*.cmsCredentialsEnc',
      'password',
      '*.password',
      'mcpToken',
      '*.mcpToken',
      'access_token',
      '*.access_token',
      'code_verifier',
      '*.code_verifier',
      'client_secret',
      '*.client_secret',
    ]) {
      expect(REDACT_PATHS).toContain(path);
    }
  });

  it('strips query parameters from presigned URLs before logging', () => {
    expect(
      stripUrlQuery(
        'https://minio.internal/scribe/org/1/file.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=deadbeef',
      ),
    ).toBe('https://minio.internal/scribe/org/1/file.png');
  });

  it('masks secret-bearing fields in emitted log lines (Spec §10.1.3)', () => {
    const lines: string[] = [];
    const log = createLogger({
      service: 'test',
      level: 'info',
      destination: {
        write: (chunk: string) => {
          lines.push(chunk);
        },
      },
    });

    log.info(
      {
        password: 'hunter2',
        apiKey: 'sk-secret',
        nested: { token: 'tok-abc' },
        credentials: { applicationPassword: 'wp-secret', apiToken: 'strapi-secret' },
        safe: 'visible',
      },
      'message',
    );

    const output = lines.join('');
    expect(output).not.toContain('hunter2');
    expect(output).not.toContain('sk-secret');
    expect(output).not.toContain('tok-abc');
    expect(output).not.toContain('wp-secret');
    expect(output).not.toContain('strapi-secret');
    expect(output).toContain('[REDACTED]');
    expect(output).toContain('visible');
  });
});
