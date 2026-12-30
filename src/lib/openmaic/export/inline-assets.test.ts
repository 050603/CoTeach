// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { createAssetFetcher, inlineHtmlAssets } from './inline-assets';
import { createProxiedFetch } from './proxied-fetch';

it('stops reading oversized streams without retrying them and preserves the external URL', async () => {
  const cancel = vi.fn();
  const response = new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(3)); }, cancel,
  }));
  const fetchImpl = vi.fn(async () => response);
  const url = 'https://example.test/image.png';
  const result = await inlineHtmlAssets(`<img src="${url}">`, { fetchImpl, maxAssetBytes: 5 });
  expect(result.html).toContain(url);
  expect(result.report.failed[0]?.url).toBe(url);
  expect(fetchImpl).toHaveBeenCalledOnce();
  expect(cancel).toHaveBeenCalledOnce();
});
it('shares the byte budget and de-duplicates assets across concurrent scenes', async () => {
  const fetchImpl = vi.fn(async () => new Response('abc', { headers: { 'Content-Type': 'image/png' } }));
  const read = createAssetFetcher({ fetchImpl, maxAssetBytes: 4, maxTotalBytes: 5 });
  const [a, b, c] = await Promise.all([read('a'), read('a'), read('c')]);
  expect(a?.bytes.length).toBe(3);
  expect(b).toBe(a);
  expect(c).toBeNull();
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});
it('limits requests across scenes and passes the timeout through the media proxy', async () => {
  let running = 0;
  let peak = 0;
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    peak = Math.max(peak, ++running);
    await new Promise(resolve => setTimeout(resolve, 1));
    running--;
    return new Response('xyz');
  });
  try {
    const read = createAssetFetcher({ fetchImpl: createProxiedFetch() });
    const rows = await Promise.all(Array.from({ length: 12 }, (_, index) => read(String(index))));
    expect(rows.every(row => row?.bytes.length === 3)).toBe(true);
    expect(peak).toBe(4);
  } finally { fetcher.mockRestore(); }
});
