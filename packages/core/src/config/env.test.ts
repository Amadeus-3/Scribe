import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { describe, it, expect } from 'vitest';
import { loadEnv } from './env';

const valid: NodeJS.ProcessEnv = {
  NODE_ENV: 'test',
  APP_BASE_URL: 'http://localhost:3000',
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  DIRECT_URL: 'postgresql://u:p@localhost:5432/db',
  ANTHROPIC_API_KEY: 'sk-ant-test',
  AUTH_SECRET: 'a-very-long-test-secret-value',
  ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'),
};

describe('loadEnv', () => {
  it('parses a valid environment', () => {
    const env = loadEnv(valid);
    expect(env.APP_BASE_URL).toBe('http://localhost:3000');
    expect(env.SETUP_TOKEN).toBeUndefined();
    expect(env.NODE_ENV).toBe('test');
  });

  it('throws when a required variable is missing', () => {
    const { DATABASE_URL: _omit, ...partial } = valid;
    expect(() => loadEnv(partial)).toThrow(/DATABASE_URL/);
  });

  it('rejects an ENCRYPTION_KEY that is not 32 bytes', () => {
    expect(() =>
      loadEnv({ ...valid, ENCRYPTION_KEY: Buffer.alloc(16).toString('base64') }),
    ).toThrow(/ENCRYPTION_KEY/);
  });

  it('rejects an invalid APP_BASE_URL', () => {
    expect(() => loadEnv({ ...valid, APP_BASE_URL: 'not-a-url' })).toThrow(/APP_BASE_URL/);
  });

  it('rejects too-short AUTH_SECRET', () => {
    expect(() => loadEnv({ ...valid, AUTH_SECRET: 'short' })).toThrow(/AUTH_SECRET/);
  });
});

describe('SETUP_TOKEN', () => {
  it('treats an empty value as unset and enforces a minimum length', () => {
    expect(loadEnv({ ...valid, SETUP_TOKEN: '' }).SETUP_TOKEN).toBeUndefined();
    expect(loadEnv({ ...valid, SETUP_TOKEN: 'long-enough-token' }).SETUP_TOKEN).toBe(
      'long-enough-token',
    );
    expect(() => loadEnv({ ...valid, SETUP_TOKEN: 'short' })).toThrow(/SETUP_TOKEN/);
  });
});

describe('blank values', () => {
  it('treats a blank optional variable as unset', () => {
    const env = loadEnv({
      ...valid,
      ANTHROPIC_API_KEY: '',
      EMAIL_SERVER: '',
      SENTRY_DSN: '',
      S3_REGION: '',
    });
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.EMAIL_SERVER).toBeUndefined();
    expect(env.SENTRY_DSN).toBeUndefined();
    expect(env.S3_REGION).toBe('us-east-1');
  });

  it('still refuses a blank required variable', () => {
    expect(() => loadEnv({ ...valid, DATABASE_URL: '' })).toThrow(/DATABASE_URL/);
  });

  it('accepts .env.example once the two secrets are filled in', () => {
    const example = parseEnv(
      readFileSync(new URL('../../../../.env.example', import.meta.url), 'utf8'),
    );
    // The setup guide asks for exactly these two; everything else must work as shipped.
    const env = loadEnv({
      ...example,
      AUTH_SECRET: valid.AUTH_SECRET,
      ENCRYPTION_KEY: valid.ENCRYPTION_KEY,
    });
    expect(env.APP_BASE_URL).toBe('http://localhost:4000');
  });
});
