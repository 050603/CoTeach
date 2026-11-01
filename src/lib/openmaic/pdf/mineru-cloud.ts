import { proxyFetch } from '@openmaic/lib/server/proxy-fetch';
/**
 * MinerU Cloud API (v4) — https://mineru.net/api/v4
 *
 * Flow: POST /file-urls/batch → PUT presigned URL → poll /extract-results/batch/{id} → download ZIP
 * ZIP contains: full.md + images/ + content_list.json
 */

import JSZip from 'jszip';
import type { PDFParserConfig } from './types';
import type { ParsedPdfContent } from '@openmaic/lib/types/pdf';
import { extractMinerUResult } from './mineru-parser';
import { MINERU_CLOUD_DEFAULT_BASE } from './constants';
import { createLogger } from '@openmaic/lib/logger';

const log = createLogger('MinerUCloud');

const TIMEOUTS = {
  batch: 60_000,
  upload: 180_000,
  poll: 30_000,
  zip: 180_000,
} as const;

const POLL_INTERVAL_MS = 2_500;
const POLL_MAX_MS = 15 * 60 * 1_000; // 15 minutes

const MIME_MAP: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

export type MinerUCloudCheckpoint = {
  batchId: string;
  fileName: string;
  phase: 'created' | 'uploaded' | 'done';
  uploadUrl?: string;
  resultUrl?: string;
  extractedPages?: number;
  totalPages?: number;
  state?: string;
};

export type MinerUCloudOptions = {
  signal?: AbortSignal;
  checkpoint?: MinerUCloudCheckpoint;
  onCheckpoint?: (checkpoint: MinerUCloudCheckpoint) => Promise<void> | void;
};

function requestSignal(timeout: number, signal?: AbortSignal): AbortSignal {
  return signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout);
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const finish = () => { signal?.removeEventListener('abort', abort); resolve(); };
    const timer = setTimeout(finish, ms);
    const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(signal?.reason ?? new Error('Aborted')); };
    signal?.addEventListener('abort', abort, { once: true });
  });
}

function extToMime(ext: string): string {
  return MIME_MAP[ext.toLowerCase()] ?? 'application/octet-stream';
}

function isRetryable(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  return /http (?:429|50[0-9]|52[0-9])/.test(msg) || ['fetch failed', 'econnreset', 'etimedout', 'timeout', 'aborted', 'terminated'].some((s) =>
    msg.includes(s),
  );
}

async function fetchWithRetry<T>(fn: () => Promise<T>, context: string, attempts = 4, signal?: AbortSignal): Promise<T> {
  let lastErr: unknown;
  for (let i = 1; i <= attempts; i++) {
    signal?.throwIfAborted();
    try {
      return await fn();
    } catch (err) {
      signal?.throwIfAborted();
      lastErr = err;
      if (!isRetryable(err) || i === attempts) break;
      log.warn(`[MinerU Cloud] ${context} — retry ${i}/${attempts}:`, err);
      await sleep(400 * i, signal);
    }
  }
  const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
  throw new Error(`MinerU Cloud ${context} failed: ${msg}`);
}

// ── API envelope ──────────────────────────────────────────────────────────────

interface MinerUEnvelope<T = unknown> {
  code: number;
  msg: string;
  data: T;
}

async function readMinerUJson<T>(res: Response, context: string): Promise<T> {
  const text = await res.text();
  let json: MinerUEnvelope<T>;
  try {
    json = JSON.parse(text) as MinerUEnvelope<T>;
  } catch {
    throw new Error(
      `MinerU Cloud ${context}: invalid JSON (HTTP ${res.status}): ${text.slice(0, 500)}`,
    );
  }
  if (!res.ok) {
    throw new Error(
      `MinerU Cloud ${context}: HTTP ${res.status} — ${json.msg || text.slice(0, 300)}`,
    );
  }
  if (json.code !== 0) {
    throw new Error(`MinerU Cloud ${context}: ${json.msg || 'unknown error'} (code ${json.code})`);
  }
  return json.data;
}

// ── Filename sanitization ─────────────────────────────────────────────────────

const MINERU_CLOUD_SUPPORTED_EXTENSIONS = new Set(['pdf', 'docx', 'pptx']);

function sanitizeFileName(name: string | undefined): string {
  const fallback = 'document.pdf';
  const raw = (name ?? fallback).split(/[/\\]/).pop()?.trim() ?? fallback;
  const trimmed = raw.slice(0, 240);
  if (trimmed.includes('..')) return fallback;
  const extension = trimmed.split('.').pop()?.toLowerCase();
  if (!extension || !MINERU_CLOUD_SUPPORTED_EXTENSIONS.has(extension)) return fallback;
  return trimmed || fallback;
}

// ── ZIP parsing ───────────────────────────────────────────────────────────────

interface BatchExtractRow {
  file_name?: string;
  state?: string;
  full_zip_url?: string;
  err_msg?: string;
  extract_progress?: { extracted_pages?: number; total_pages?: number };
}

async function parseMinerUZip(zipUrl: string, signal?: AbortSignal): Promise<ParsedPdfContent> {
  log.info('[MinerU Cloud] Downloading result ZIP...');

  // Fetch resolves at the headers. A dropped connection while consuming the
  // body must retry the download too, reusing the completed external task.
  const zipBuf = await fetchWithRetry(async () => {
    const response = await proxyFetch(zipUrl, { signal: requestSignal(TIMEOUTS.zip, signal) });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`HTTP ${response.status}`);
    }
    return Buffer.from(await response.arrayBuffer());
  },
    'ZIP download', 4, signal,
  );
  let zip: Awaited<ReturnType<typeof JSZip.loadAsync>>;
  try {
    zip = await JSZip.loadAsync(zipBuf);
  } catch (e) {
    throw new Error(`MinerU Cloud ZIP parse failed: ${e instanceof Error ? e.message : String(e)}`);
  }

  const filePaths = Object.keys(zip.files).filter((p) => !zip.files[p].dir);
  const fullMdPath = filePaths.find((p) => /(^|\/)full\.md$/i.test(p));
  // Archives may contain both schemas in either order. V1 is the canonical
  // flat compatibility export; use V2 when it is the only readable export.
  const contentListPaths = [
    ...filePaths.filter((p) => /(?:^|[\/_])content_list\.json$/i.test(p)),
    ...filePaths.filter((p) => /(?:^|[\/_])content_list_v2\.json$/i.test(p)),
  ];
  const contentListPath = contentListPaths[0];

  if (!fullMdPath && !contentListPath) {
    throw new Error(
      `MinerU Cloud ZIP: full.md not found. Files: ${filePaths.slice(0, 10).join(', ')}`,
    );
  }

  const mdContent = fullMdPath ? await zip.file(fullMdPath)!.async('string') : '';
  const documentPath = fullMdPath ?? contentListPath!;
  const dirPrefix = documentPath.includes('/')
    ? documentPath.slice(0, documentPath.lastIndexOf('/') + 1)
    : '';

  // Parse content_list.json if present
  let contentList: unknown;
  for (const path of contentListPaths) {
    try {
      const parsed: unknown = JSON.parse(await zip.file(path)!.async('string'));
      if (Array.isArray(parsed) && parsed.length) { contentList = parsed; break; }
    } catch {
      log.warn('[MinerU Cloud] content_list JSON unreadable, checking the remaining structured exports');
    }
  }

  let middleJson: unknown;
  const middlePath = filePaths.find((path) => /(?:^|[\/_])(?:middle(?:_json)?|layout)\.json$/i.test(path));
  if (middlePath) {
    try { middleJson = JSON.parse(await zip.file(middlePath)!.async('string')); }
    catch { log.warn('[MinerU Cloud] middle/layout JSON unreadable; preserving missing-geometry diagnostics'); }
  }

  // Helper to read an image from the ZIP by relative path
  async function readImage(relPath: string): Promise<string | null> {
    const normalized = relPath.replace(/^\.?\//, '');
    for (const candidate of [dirPrefix + normalized, normalized]) {
      const entry = zip.file(candidate);
      if (!entry) continue;
      const buf = await entry.async('nodebuffer');
      const ext = candidate.split('.').pop() ?? 'png';
      return `data:${extToMime(ext)};base64,${buf.toString('base64')}`;
    }
    return null;
  }

  // Extract images referenced in content_list
  const imageData: Record<string, string> = {};
  if (Array.isArray(contentList)) {
    for (const item of contentList as Array<Record<string, unknown>>) {
      if (item.type === 'image' && typeof item.img_path === 'string') {
        const base64 = await readImage(item.img_path);
        if (base64) {
          const basename = (item.img_path as string).split('/').pop() ?? item.img_path;
          imageData[basename as string] = base64;
        }
      }
    }
  }

  // Also scan for image files not in content_list (fallback)
  for (const p of filePaths) {
    if (/\.(png|jpe?g|webp|gif)$/i.test(p)) {
      const basename = p.split('/').pop() ?? p;
      if (!imageData[basename]) {
        const base64 = await readImage(p);
        if (base64) imageData[basename] = base64;
      }
    }
  }

  // Build a synthetic fileResult compatible with extractMinerUResult
  const parsed = extractMinerUResult({
    md_content: mdContent,
    images: imageData,
    content_list: contentList,
    middle_json: middleJson,
  });
  return {
    ...parsed,
    metadata: {
      ...(parsed.metadata ?? { pageCount: 0 }),
      parser: 'mineru-cloud',
    },
  };
}

// ── Main entry point ──────────────────────────────────────────────────────────

/**
 * Parse a document using the MinerU Cloud v4 API.
 *
 * @param config - Must have `apiKey` (required) and optionally `baseUrl` (defaults to mineru.net/api/v4)
 * @param documentBuffer - Raw document bytes
 * @param sourceFileName - Original filename for the upload
 */
export async function parseWithMinerUCloud(
  config: PDFParserConfig,
  documentBuffer: Buffer,
  sourceFileName?: string,
  options: MinerUCloudOptions = {},
): Promise<ParsedPdfContent> {
  const token = config.apiKey;
  if (!token) {
    throw new Error('MinerU Cloud API key is required');
  }

  const apiRoot = (config.baseUrl || MINERU_CLOUD_DEFAULT_BASE).replace(/\/+$/, '');
  const uploadFileName = sanitizeFileName(sourceFileName);

  log.info(`[MinerU Cloud] Starting parse: ${uploadFileName} (${documentBuffer.byteLength} bytes)`);

  options.signal?.throwIfAborted();
  let checkpoint = options.checkpoint;
  const save = async (value: MinerUCloudCheckpoint) => {
    options.signal?.throwIfAborted();
    checkpoint = value;
    await options.onCheckpoint?.(value);
  };
  if (!checkpoint) {
    const batchData = await fetchWithRetry(async () => {
      const res = await proxyFetch(`${apiRoot}/file-urls/batch`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ files: [{ name: uploadFileName, is_ocr: true }], enable_formula: true, enable_table: true, model_version: 'vlm', language: 'ch' }),
        signal: requestSignal(TIMEOUTS.batch, options.signal),
      });
      return readMinerUJson<{ batch_id: string; file_urls?: string[]; files?: string[] }>(res, 'file-urls/batch');
    }, 'create batch', 4, options.signal);
    const uploadUrls = batchData.file_urls ?? batchData.files;
    if (!batchData.batch_id || !uploadUrls?.length) throw new Error('MinerU Cloud batch response missing batch_id or upload URLs');
    await save({ batchId: batchData.batch_id, fileName: uploadFileName, phase: 'created', uploadUrl: uploadUrls[0] });
  }
  if (!checkpoint) throw new Error('MinerU Cloud checkpoint missing');
  if (checkpoint.fileName !== uploadFileName) throw new Error('MinerU Cloud checkpoint file identity mismatch');
  if (checkpoint.phase === 'done' && checkpoint.resultUrl) return parseMinerUZip(checkpoint.resultUrl, options.signal);
  if (checkpoint.phase === 'created') {
    if (!checkpoint.uploadUrl) throw new Error('MinerU Cloud checkpoint upload URL missing');
    const uploadUrl = checkpoint.uploadUrl;
    await fetchWithRetry(async () => {
      const response = await proxyFetch(uploadUrl, {
        method: 'PUT', body: new Blob([new Uint8Array(documentBuffer)]),
        signal: requestSignal(TIMEOUTS.upload, options.signal),
      });
      if (!response.ok) throw new Error(`MinerU Cloud upload HTTP ${response.status}`);
    }, 'presigned upload', 5, options.signal);
    await save({ ...checkpoint, phase: 'uploaded', uploadUrl: undefined });
    await sleep(1_500, options.signal);
  }
  const batchId = checkpoint.batchId;
  // Step 3: Poll for completion
  log.info(`[MinerU Cloud] Upload complete, polling for results...`);
  const deadline = Date.now() + POLL_MAX_MS;
  let lastState = '';

  while (Date.now() < deadline) {
    const statusData = await fetchWithRetry(
      async () => {
        const res = await proxyFetch(`${apiRoot}/extract-results/batch/${batchId}`, {
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
          signal: requestSignal(TIMEOUTS.poll, options.signal),
        });
        return readMinerUJson<{ extract_result?: BatchExtractRow | BatchExtractRow[] }>(
          res,
          'extract-results/batch',
        );
      },
      'poll batch',
      3, options.signal,
    );

    const rows = statusData.extract_result;
    const list: BatchExtractRow[] = Array.isArray(rows) ? rows : rows ? [rows] : [];
    const row =
      list.find((r) => r.file_name === uploadFileName) ||
      list.find((r) => r.file_name?.toLowerCase() === uploadFileName.toLowerCase()) ||
      list[0];

    if (!row?.state) {
      await sleep(POLL_INTERVAL_MS, options.signal);
      continue;
    }

    await save({ ...checkpoint!, state: row.state, extractedPages: row.extract_progress?.extracted_pages, totalPages: row.extract_progress?.total_pages });
    if (row.state !== lastState) {
      lastState = row.state;
      log.info(`[MinerU Cloud] Batch ${batchId} → ${row.state}`);
    }

    if (row.state === 'failed') {
      throw new Error(`MinerU Cloud parsing failed: ${row.err_msg || 'unknown error'}`);
    }

    if (row.state === 'done' && row.full_zip_url) {
      await save({ ...checkpoint!, phase: 'done', resultUrl: row.full_zip_url });
      return parseMinerUZip(row.full_zip_url, options.signal);
    }

    await sleep(POLL_INTERVAL_MS, options.signal);
  }

  throw new Error(
    `MinerU Cloud timed out after ${POLL_MAX_MS / 1000}s (batch: ${batchId})`,
  );
}
