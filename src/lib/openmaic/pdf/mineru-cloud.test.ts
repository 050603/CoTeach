// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { parseWithMinerUCloud, type MinerUCloudCheckpoint } from './mineru-cloud';
import { proxyFetch } from '../server/proxy-fetch';

vi.mock('../server/proxy-fetch', () => ({ proxyFetch: vi.fn() }));
const config = { providerId: 'mineru-cloud' as const, apiKey: 'test-token' };
const input = Buffer.from('local document bytes');

async function zipped(): Promise<Response> {
  const zip = new JSZip();
  zip.file('full.md', 'Recognized source');
  zip.file('content_list.json', JSON.stringify([{ type: 'text', text: 'Recognized source', page_idx: 0, bbox: [0, 0, 900, 100] }]));
  return new Response(new Uint8Array(await zip.generateAsync({ type: 'nodebuffer' })));
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.useRealTimers());

describe('MinerU Cloud resumable transport', () => {
  it('resumes an uploaded batch without creating or uploading another task', async () => {
    vi.mocked(proxyFetch).mockResolvedValueOnce(Response.json({ code: 0, data: { extract_result: [{ file_name: 'textbook.pdf', state: 'done', full_zip_url: 'https://example.test/result.zip', extract_progress: { extracted_pages: 3, total_pages: 3 } }] } })).mockResolvedValueOnce(await zipped());
    const saves: MinerUCloudCheckpoint[] = [];
    const result = await parseWithMinerUCloud(config, input, 'textbook.pdf', { checkpoint: { batchId: 'retained-batch', fileName: 'textbook.pdf', phase: 'uploaded' }, onCheckpoint: async (checkpoint) => { saves.push(checkpoint); } });
    expect(result.text).toBe('Recognized source');
    expect(vi.mocked(proxyFetch).mock.calls.map(([url]) => String(url))).toEqual(['https://mineru.net/api/v4/extract-results/batch/retained-batch', 'https://example.test/result.zip']);
    expect(saves).toEqual(expect.arrayContaining([expect.objectContaining({ extractedPages: 3, totalPages: 3 }), expect.objectContaining({ phase: 'done', resultUrl: 'https://example.test/result.zip' })]));
    expect(result.metadata!.documentArtifact).toBeDefined();
  });
  it('reuses a completed ZIP checkpoint without polling', async () => {
    vi.mocked(proxyFetch).mockResolvedValueOnce(await zipped());
    await parseWithMinerUCloud(config, input, 'textbook.pdf', { checkpoint: { batchId: 'done', fileName: 'textbook.pdf', phase: 'done', resultUrl: 'https://example.test/result.zip' } });
    expect(vi.mocked(proxyFetch)).toHaveBeenCalledTimes(1);
  });
  it('retries interrupted response bodies without creating another recognition task', async () => {
    const interrupted = new Response();
    vi.spyOn(interrupted, 'arrayBuffer').mockRejectedValue(new TypeError('terminated'));
    vi.mocked(proxyFetch).mockResolvedValueOnce(interrupted).mockResolvedValueOnce(await zipped());
    vi.useFakeTimers();
    const pending = parseWithMinerUCloud(config, input, 'textbook.pdf', { checkpoint: { batchId: 'done', fileName: 'textbook.pdf', phase: 'done', resultUrl: 'https://example.test/result.zip' } });
    await vi.advanceTimersByTimeAsync(500);
    const result = await pending;
    expect(result.text).toBe('Recognized source');
    expect(vi.mocked(proxyFetch).mock.calls.map(([url]) => url)).toEqual(['https://example.test/result.zip', 'https://example.test/result.zip']);
  });
  it('retries a transient ZIP HTTP failure and reports permanent HTTP failures', async () => {
    vi.mocked(proxyFetch).mockResolvedValueOnce(new Response('', { status: 503 })).mockResolvedValueOnce(await zipped());
    vi.useFakeTimers();
    const options = { checkpoint: { batchId: 'done', fileName: 'textbook.pdf', phase: 'done' as const, resultUrl: 'https://example.test/result.zip' } };
    const pending = parseWithMinerUCloud(config, input, 'textbook.pdf', options);
    await vi.advanceTimersByTimeAsync(500);
    expect((await pending).text).toBe('Recognized source');
    vi.mocked(proxyFetch).mockClear().mockResolvedValueOnce(new Response('', { status: 403 }));
    await expect(parseWithMinerUCloud(config, input, 'textbook.pdf', options)).rejects.toThrow('ZIP download failed: HTTP 403');
    expect(vi.mocked(proxyFetch)).toHaveBeenCalledTimes(1);
  });
  it('selects the flat structured export regardless of ZIP member order', async () => {
    const zip = new JSZip();
    zip.file('result_content_list_v2.json', JSON.stringify([[{ type: 'paragraph', content: { paragraph_content: [{ type: 'text', content: 'Alternative' }] }, bbox: [0, 0, 900, 100] }]]));
    zip.file('result_content_list.json', JSON.stringify([{ type: 'text', text: 'Located source', page_idx: 0, bbox: [0, 0, 900, 100] }]));
    vi.mocked(proxyFetch).mockResolvedValueOnce(new Response(new Uint8Array(await zip.generateAsync({ type: 'nodebuffer' }))));
    const result = await parseWithMinerUCloud(config, input, 'textbook.pdf', { checkpoint: { batchId: 'done', fileName: 'textbook.pdf', phase: 'done', resultUrl: 'https://example.test/result.zip' } });
    expect(result.layout).toEqual([expect.objectContaining({ page: 1, content: 'Located source', position: { x: 0, y: 0, width: 0.9, height: 0.1 } })]);
  });
  it('uses a readable V2 export when the V1 export is damaged', async () => {
    const zip = new JSZip();
    zip.file('result_content_list.json', '{incomplete');
    zip.file('result_content_list_v2.json', JSON.stringify([[{ type: 'paragraph', content: { paragraph_content: [{ type: 'text', content: 'Recovered structured source 42' }] }, bbox: [10, 20, 800, 200] }]]));
    vi.mocked(proxyFetch).mockResolvedValueOnce(new Response(new Uint8Array(await zip.generateAsync({ type: 'nodebuffer' }))));
    const result = await parseWithMinerUCloud(config, input, 'textbook.pdf', { checkpoint: { batchId: 'done', fileName: 'textbook.pdf', phase: 'done', resultUrl: 'https://example.test/result.zip' } });
    expect(result.layout).toEqual([expect.objectContaining({ page: 1, content: 'Recovered structured source 42', position: { x: 0.01, y: 0.02, width: 0.79, height: 0.18 } })]);
  });
  it('rejects stale identity and stops before network access after losing its lease', async () => {
    await expect(parseWithMinerUCloud(config, input, 'textbook.pdf', { checkpoint: { batchId: 'other', fileName: 'other.pdf', phase: 'uploaded' } })).rejects.toThrow('identity mismatch');
    const controller = new AbortController(); controller.abort(new Error('Lease expired'));
    await expect(parseWithMinerUCloud(config, input, 'textbook.pdf', { signal: controller.signal })).rejects.toThrow('Lease expired');
    expect(vi.mocked(proxyFetch)).not.toHaveBeenCalled();
  });
  it('awaits persistence of the created task before uploading', async () => {
    vi.mocked(proxyFetch).mockResolvedValueOnce(Response.json({ code: 0, data: { batch_id: 'new-batch', file_urls: ['https://example.test/presigned'] } }));
    await expect(parseWithMinerUCloud(config, input, 'textbook.pdf', { onCheckpoint: async (checkpoint) => { expect(checkpoint.phase).toBe('created'); throw new Error('durable write unavailable'); } })).rejects.toThrow('durable write unavailable');
    expect(vi.mocked(proxyFetch)).toHaveBeenCalledTimes(1);
  });
  it('preserves upload checkpoint when polling reports a technical failure', async () => {
    vi.mocked(proxyFetch).mockResolvedValueOnce(Response.json({ code: 0, data: { extract_result: { file_name: 'textbook.pdf', state: 'failed', err_msg: 'broken PDF' } } }));
    const saved = vi.fn();
    await expect(parseWithMinerUCloud(config, input, 'textbook.pdf', { checkpoint: { batchId: 'failed', fileName: 'textbook.pdf', phase: 'uploaded' }, onCheckpoint: saved })).rejects.toThrow('broken PDF');
    expect(saved).toHaveBeenCalledWith(expect.objectContaining({ batchId: 'failed', state: 'failed' }));
  });
});
