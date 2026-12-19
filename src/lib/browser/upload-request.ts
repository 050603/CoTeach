import { browserRandomUUID } from './random-uuid';
import { boundedFetch } from './bounded-fetch';
import { browserAppUrl } from '@/lib/browser/campus-path';
import { sendUpload } from './upload-transport';

const PREFIX = 'openpbl.upload-request.v1:';
// Sandboxed browsers may deny sessionStorage. Keep unresolved operations
// available for an explicit retry in the same tab without retaining file data.
const pendingInMemory = new Map<string, string>();
function uploadIdentity(key: string) {
  let requestId = pendingInMemory.get(key);
  try { requestId ??= sessionStorage.getItem(key) ?? undefined; } catch { /* Storage unavailable. */ }
  requestId ||= browserRandomUUID();
  try { sessionStorage.setItem(key, requestId); }
  catch {
    if (pendingInMemory.size >= 64 && !pendingInMemory.has(key)) pendingInMemory.delete(pendingInMemory.keys().next().value!);
    pendingInMemory.set(key, requestId);
  }
  return requestId;
}

function acknowledgeUpload(key: string, requestId: string) {
  if (pendingInMemory.get(key) === requestId) pendingInMemory.delete(key);
  try { if (sessionStorage.getItem(key) === requestId) sessionStorage.removeItem(key); }
  catch { /* A confirmed upload remains successful if storage is restricted. */ }
}

async function postUpload(endpoint: string, file: File, body: FormData | File, headers: Record<string, string>, onProgress?: (percent: number) => void) {
  // Keep small requests on the existing fetch path. For larger transfers XHR
  // exposes actual byte progress so a slow but active upload can keep going.
  if (file.size < 1024 * 1024) {
    return boundedFetch(endpoint, { method: 'POST', headers, body }, 180_000);
  }
  const request = new XMLHttpRequest();
  request.open('POST', browserAppUrl(endpoint));
  for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
  await sendUpload(request, body, onProgress);
  const responseHeaders = new Headers();
  for (const line of request.getAllResponseHeaders().trim().split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon > 0) responseHeaders.append(line.slice(0, colon), line.slice(colon + 1).trim());
  }
  return new Response([204, 205, 304].includes(request.status) ? null : request.responseText, {
    status: request.status, statusText: request.statusText, headers: responseHeaders,
  });
}

/** Keep the logical operation across response loss, reselection and a page reload.
 * The server checks a cryptographic content fingerprint; this local key identifies
 * the pending file selection and never decides whether two uploads are equal. */
export async function uploadMultipartWithReceipt(scope: string, file: File, body: FormData,
  options: { endpoint?: string; requestIdField?: string; receiptShape?: 'upload' | 'artifact' | 'attachment'; onProgress?: (percent: number) => void } = {},
): Promise<Response> {
  const endpoint = options.endpoint ?? '/api/uploads';
  const metadata = Array.from(body.entries()).filter(([name, value]) => typeof value === 'string' && name !== options.requestIdField).sort(([a], [b]) => a.localeCompare(b));
  const key = PREFIX + encodeURIComponent(JSON.stringify([options.endpoint ? `${scope}:${endpoint}` : scope, file.name, file.size, file.type, file.lastModified, metadata]));
  const requestId = uploadIdentity(key);
  // Keep the same local identity as pre-streaming tabs so that a retry after
  // an upgrade can still recover a previously committed artifact receipt.
  const headers: Record<string, string> = { 'Idempotency-Key': requestId };
  const artifact = options.receiptShape === 'artifact';
  if (artifact) {
    headers['X-OpenPBL-Upload-Mode'] = 'stream';
    headers['X-Upload-File-Name'] = encodeURIComponent(file.name);
    const title = body.get('title');
    if (typeof title === 'string') headers['X-Upload-Title'] = encodeURIComponent(title);
  } else if (options.requestIdField) body.set(options.requestIdField, requestId);
  const response = await postUpload(endpoint, file, artifact ? file : body, headers, options.onProgress);
  if (response.ok) {
    const payload = await response.clone().json().catch(() => null) as { id?: string; url?: string; requestId?: string; versionId?: string; uploadId?: string } | null;
    const valid = options.receiptShape === 'artifact'
      ? payload?.versionId && payload.uploadId
      : payload?.id && (options.receiptShape === 'attachment' || payload.url);
    if (!valid || (payload?.requestId && payload.requestId !== requestId)) {
      throw new Error('上传结果尚未确认，请检查登录状态并核对文件是否已保存。');
    }
    acknowledgeUpload(key, requestId);
  } else if ([400, 403, 404, 409, 413, 415, 422].includes(response.status)) {
    // Explicit rejection did not accept this operation. A new selection may retry
    // with changed content/metadata, while 5xx/network failures retain the key.
    acknowledgeUpload(key, requestId);
  }
  return response;
}
