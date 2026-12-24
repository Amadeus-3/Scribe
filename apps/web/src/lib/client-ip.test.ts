import { describe, expect, it } from 'vitest';
import { clientIpFrom } from './client-ip';

const lookup = (values: Record<string, string>) => new Headers(values);

describe('clientIpFrom', () => {
  it('prefers x-real-ip, which the proxy overwrites', () => {
    expect(
      clientIpFrom(lookup({ 'x-real-ip': ' 203.0.113.7 ', 'x-forwarded-for': '198.51.100.1' })),
    ).toBe('203.0.113.7');
  });

  it('takes the last x-forwarded-for entry, the one the proxy appended', () => {
    // The first entry is whatever the client sent and must not pick the key.
    expect(clientIpFrom(lookup({ 'x-forwarded-for': '10.0.0.1, 1.2.3.4 ,203.0.113.9' }))).toBe(
      '203.0.113.9',
    );
    expect(clientIpFrom(lookup({ 'x-forwarded-for': '203.0.113.9' }))).toBe('203.0.113.9');
  });

  it('ignores blank values and trailing commas', () => {
    expect(clientIpFrom(lookup({ 'x-real-ip': '  ', 'x-forwarded-for': '203.0.113.9, ' }))).toBe(
      '203.0.113.9',
    );
  });

  it('falls back to one shared bucket when no proxy header is present', () => {
    expect(clientIpFrom(lookup({}))).toBe('unknown');
    expect(clientIpFrom(lookup({ 'x-forwarded-for': ' , ' }))).toBe('unknown');
  });
});
