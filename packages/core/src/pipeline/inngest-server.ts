import { createServer, type RequestListener, type Server } from 'node:http';

/**
 * The HTTP server the worker and renderer answer Inngest on.
 *
 * Inngest's SDK joins a request body chunk by chunk as text. A letter such as
 * "é" or "د" takes several bytes, and when the network cuts between them the
 * text changes, the signature no longer matches and the call fails with a 401.
 * Decoding the stream first keeps such letters whole.
 */
export function createInngestServer(handler: RequestListener): Server {
  return createServer((req, res) => {
    req.setEncoding('utf8');
    handler(req, res);
  });
}
