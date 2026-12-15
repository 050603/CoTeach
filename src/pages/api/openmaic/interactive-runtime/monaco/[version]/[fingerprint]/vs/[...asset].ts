import type { NextApiRequest, NextApiResponse } from 'next';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { withHttpMetrics } from '@/lib/observability/http';
import { isSafeInteractiveRuntimePath, pinnedMonacoTarget, servePinnedMonaco } from '@/lib/openmaic/server/pinned-monaco-handler';

export const config = { api: { bodyParser: false, responseLimit: false } };

const route = '/api/openmaic/interactive-runtime/:runtime/:path';
const methods = {
  GET: withHttpMetrics('GET', route, servePinnedMonaco),
  HEAD: withHttpMetrics('HEAD', route, servePinnedMonaco),
};

// Next's App Router drops Content-Encoding and Content-Length when forwarding
// Web Responses. Write the selected representation directly to Node HTTP.
export default async function serveMonacoAsset(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD, OPTIONS');
    res.statusCode = req.method === 'OPTIONS' ? 204 : 405;
    res.end();
    return;
  }
  const { version, fingerprint, asset } = req.query;
  if (typeof version !== 'string' || typeof fingerprint !== 'string' || !Array.isArray(asset)
    || !isSafeInteractiveRuntimePath([version, fingerprint, ...asset])) {
    res.status(400).end('Invalid interactive runtime path');
    return;
  }
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
  }
  const controller = new AbortController();
  const abort = () => { if (!res.writableFinished) controller.abort(); };
  res.once('close', abort);
  try {
    const request = new Request(new URL(req.url ?? '/', 'http://localhost'), { method: req.method, headers, signal: controller.signal });
    const response = await methods[req.method](request, pinnedMonacoTarget([version, fingerprint, 'vs', ...asset]));
    res.statusCode = response.status;
    response.headers.forEach((value, name) => res.setHeader(name, value));
    if (response.body) {
      const stream = Readable.fromWeb(response.body as NodeReadableStream<Uint8Array>);
      await pipeline(stream, res, { signal: controller.signal });
    } else {
      res.end();
    }
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  } finally {
    res.off('close', abort);
  }
}
