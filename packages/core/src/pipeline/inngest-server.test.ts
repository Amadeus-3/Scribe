import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createInngestServer } from './inngest-server';

let close: (() => void) | undefined;
afterEach(() => close?.());

describe('createInngestServer', () => {
  it('keeps letters whole when the network cuts one in half', async () => {
    let received = '';
    const server = createInngestServer((req, res) => {
      // Exactly how the Inngest SDK reads a body before checking its signature.
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        received = body;
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    close = () => server.close();

    const bytes = Buffer.from('{"word":"دراجة"}', 'utf8');
    const { port } = server.address() as AddressInfo;
    await new Promise<void>((resolve, reject) => {
      const req = request({ port, host: '127.0.0.1', method: 'POST' }, (res) => {
        res.resume();
        res.on('end', resolve);
      });
      req.on('error', reject);
      req.write(bytes.subarray(0, 10));
      setTimeout(() => req.end(bytes.subarray(10)), 30);
    });
    expect(received).toBe('{"word":"دراجة"}');
  });
});
