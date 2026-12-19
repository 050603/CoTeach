import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { uploadMultipartWithReceipt } from './upload-request';

const fetchMock = vi.fn();
const file = new File(['image'], 'image.png', { type: 'image/png', lastModified: 10 });
function form() { const value = new FormData(); value.set('file', file); value.set('courseId', 'course'); return value; }
function success() { return Response.json({ id: 'asset', url: '/api/uploads/asset' }, { status: 201 }); }
function key(index: number) { return fetchMock.mock.calls[index][1].headers['Idempotency-Key']; }
describe('upload request identity', () => {
  beforeEach(() => { sessionStorage.clear(); fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); sessionStorage.clear(); });
  it('retains the operation after a lost response and reads it again after module reload', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('connection reset')).mockResolvedValueOnce(success()).mockResolvedValueOnce(success());
    await expect(uploadMultipartWithReceipt('student:course', file, form())).rejects.toThrow('connection reset');
    vi.resetModules();
    const reloaded = await import('./upload-request');
    await reloaded.uploadMultipartWithReceipt('student:course', file, form());
    expect(key(1)).toBe(key(0));
    await reloaded.uploadMultipartWithReceipt('student:course', file, form());
    expect(key(2)).not.toBe(key(0));
  });
  it('keeps a server-failed upload pending but clears an explicit conflict for a new selection', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({}, { status: 503 })).mockResolvedValueOnce(Response.json({}, { status: 409 })).mockResolvedValueOnce(success());
    await uploadMultipartWithReceipt('student:course', file, form());
    await uploadMultipartWithReceipt('student:course', file, form());
    await uploadMultipartWithReceipt('student:course', file, form());
    expect(key(1)).toBe(key(0));
    expect(key(2)).not.toBe(key(0));
  });
  it('separates actors and metadata while using an end-to-end header independent from request tracing', async () => {
    fetchMock.mockRejectedValue(new TypeError('offline'));
    await uploadMultipartWithReceipt('student-a:course', file, form()).catch(() => undefined);
    await uploadMultipartWithReceipt('student-b:course', file, form()).catch(() => undefined);
    const changed = form(); changed.set('title', 'changed title');
    await uploadMultipartWithReceipt('student-a:course', file, changed).catch(() => undefined);
    expect(new Set([key(0), key(1), key(2)]).size).toBe(3);
    expect(fetchMock.mock.calls[0][1].headers['x-request-id']).toBeUndefined();
  });
  it('reuses the operation ID when resending a raw local artifact to the custom endpoint', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('lost response')).mockResolvedValueOnce(Response.json({ versionId: 'version', uploadId: 'file' }));
    const options = { endpoint: '/api/courses/course/showcase/artifacts/pdf', requestIdField: 'requestId', receiptShape: 'artifact' as const };
    const first = form(); first.set('title', '成果 100%');
    await uploadMultipartWithReceipt('artifact:course', file, first, options).catch(() => undefined);
    const retry = form(); retry.set('title', '成果 100%');
    await uploadMultipartWithReceipt('artifact:course', file, retry, options);
    expect(fetchMock.mock.calls[0][0]).toBe(options.endpoint);
    expect(fetchMock.mock.calls[0][1].body).toBe(file);
    expect(fetchMock.mock.calls[1][1].headers).toMatchObject({
      'X-OpenPBL-Upload-Mode': 'stream', 'X-Upload-File-Name': 'image.png', 'X-Upload-Title': encodeURIComponent('成果 100%'),
    });
    expect(key(1)).toBe(key(0));
    expect(sessionStorage.length).toBe(0);
  });
  it('keeps explicit retries idempotent in a storage-restricted browser and clears successful operations', async () => {
    vi.stubGlobal('sessionStorage', { getItem() { throw new DOMException('Storage blocked'); }, setItem() { throw new DOMException('Storage blocked'); } });
    fetchMock.mockRejectedValueOnce(new TypeError('network')).mockResolvedValueOnce(success()).mockResolvedValueOnce(success());
    await expect(uploadMultipartWithReceipt('restricted', file, form())).rejects.toThrow('network');
    await uploadMultipartWithReceipt('restricted', file, form());
    await uploadMultipartWithReceipt('restricted', file, form());
    expect(key(1)).toBe(key(0));
    expect(key(2)).not.toBe(key(0));
  });
  it('bounds a stalled request and keeps its identity for the next retry', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementationOnce(() => new Promise(() => {})).mockResolvedValueOnce(success());
    const pending = uploadMultipartWithReceipt('timeout:course', file, form());
    const rejected = expect(pending).rejects.toThrow('服务器响应超时');
    await vi.advanceTimersByTimeAsync(180_000);
    await rejected;
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
    await uploadMultipartWithReceipt('timeout:course', file, form());
    expect(key(1)).toBe(key(0));
  });
});

class UploadRequest {
  static sent: UploadRequest[] = [];
  status = 201;
  responseText = '';
  upload: { onprogress: (event: Partial<ProgressEvent>) => void; onload: () => void } = { onprogress: () => {}, onload: () => {} };
  onload = () => {};
  onabort = () => {};
  onerror = () => {};
  ontimeout = () => {};
  timeout = 0;
  url = '';
  body?: FormData | File;
  headers = new Headers();
  open(method: string, url: string) { expect(method).toBe('POST'); this.url = url; }
  setRequestHeader(name: string, value: string) { this.headers.set(name, value); }
  contentType = 'application/json';
  getResponseHeader() { return this.contentType; }
  getAllResponseHeaders() { return `Content-Type: ${this.contentType}\r\n`; }
  send(body: FormData | File) { this.body = body; UploadRequest.sent.push(this); }
  abort = vi.fn(() => this.onabort());
  progress(loaded: number) { this.upload.onprogress({ lengthComputable: true, total: 100, loaded }); }
}

describe('weak-link uploads', () => {
  const large = new File(['video'], '成果.mp4', { lastModified: 20 });
  Object.defineProperty(large, 'size', { value: 100 * 1024 * 1024 });
  function start(onProgress = vi.fn()) {
    const body = new FormData();
    body.set('file', large);
    return uploadMultipartWithReceipt('local-artifact:course', large, body, {
      endpoint: '/api/courses/course/showcase/artifacts/pdf', requestIdField: 'requestId', receiptShape: 'artifact', onProgress,
    });
  }
  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    UploadRequest.sent.length = 0;
    vi.stubGlobal('XMLHttpRequest', UploadRequest);
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); sessionStorage.clear(); });

  it('keeps an active large upload alive beyond three minutes and waits for its own receipt through WebVPN', async () => {
    const prefix = '/https/0123456789abcdef';
    vi.stubGlobal('window', { location: { origin: 'https://webvpn.bnu.edu.cn', pathname: prefix + '/student' } });
    const progress = vi.fn();
    const pending = start(progress);
    const xhr = UploadRequest.sent[0];
    expect(xhr.url).toBe(prefix + '/api/courses/course/showcase/artifacts/pdf');
    expect(xhr.timeout).toBe(7_200_000);
    expect(xhr.body).toBe(large);
    expect(xhr.headers.get('X-OpenPBL-Upload-Mode')).toBe('stream');
    expect(xhr.headers.get('X-Upload-File-Name')).toBe(encodeURIComponent(large.name));
    expect(xhr.headers.get('Idempotency-Key')).toBeTruthy();
    for (const loaded of [20, 40, 60, 80, 100]) {
      await vi.advanceTimersByTimeAsync(90_000);
      xhr.progress(loaded);
    }
    expect(progress).toHaveBeenLastCalledWith(99);
    xhr.upload.onload();
    expect(progress).toHaveBeenLastCalledWith(100);
    await vi.advanceTimersByTimeAsync(200_000);
    expect(xhr.abort).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(1);
    xhr.responseText = JSON.stringify({ versionId: 'version', uploadId: 'upload', requestId: xhr.headers.get('Idempotency-Key') });
    xhr.onload();
    const response = await pending;
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ versionId: 'version', uploadId: 'upload' });
    expect(sessionStorage.length).toBe(0);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(xhr.abort).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('recognizes a WebVPN sign-in page instead of confirming a write or retrying it', async () => {
    vi.stubGlobal('window', { location: { origin: 'https://webvpn.bnu.edu.cn', pathname: '/https/0123456789abcdef/student' } });
    const pending = start();
    const xhr = UploadRequest.sent[0];
    xhr.status = 200;
    xhr.contentType = 'text/html; charset=utf-8';
    xhr.responseText = '<html>请重新登录</html>';
    xhr.onload();
    await expect(pending).rejects.toMatchObject({ name: 'GatewaySessionError' });
    expect(sessionStorage.length).toBe(1);
    expect(UploadRequest.sent).toHaveLength(1);
  });

  it('rejects a stalled transfer despite repeated events and only resends on explicit retry with the same identity', async () => {
    const rejected = expect(start()).rejects.toThrow('没有进展');
    const xhr = UploadRequest.sent[0];
    expect(xhr.url).toBe('/api/courses/course/showcase/artifacts/pdf');
    xhr.progress(10);
    await vi.advanceTimersByTimeAsync(100_000);
    xhr.progress(10);
    await vi.advanceTimersByTimeAsync(80_000);
    await rejected;
    expect(xhr.abort).toHaveBeenCalledOnce();
    expect(UploadRequest.sent).toHaveLength(1);
    const retry = start();
    const next = UploadRequest.sent[1];
    expect(next.headers.get('Idempotency-Key')).toBe(xhr.headers.get('Idempotency-Key'));
    next.responseText = JSON.stringify({ versionId: 'version', uploadId: 'upload' });
    next.onload();
    expect((await retry).ok).toBe(true);
    expect(sessionStorage.length).toBe(0);
  });

  it('limits the receipt wait without retrying or acknowledging an uncertain result', async () => {
    const rejected = expect(start()).rejects.toThrow('尚未确认上传');
    const xhr = UploadRequest.sent[0];
    xhr.upload.onload();
    await vi.advanceTimersByTimeAsync(600_000);
    await rejected;
    expect(xhr.abort).toHaveBeenCalledOnce();
    expect(sessionStorage.length).toBe(1);
    expect(UploadRequest.sent).toHaveLength(1);
  });

  it.each(['<html>请重新登录</html>', '{"requestId":"other","versionId":"v","uploadId":"id"}'])(
    'retains identity on an invalid success response: %s', async response => {
      const pending = start();
      UploadRequest.sent[0].responseText = response;
      UploadRequest.sent[0].onload();
      await expect(pending).rejects.toThrow('上传结果尚未确认');
      expect(sessionStorage.length).toBe(1);
      await vi.advanceTimersByTimeAsync(600_000);
      expect(UploadRequest.sent[0].abort).not.toHaveBeenCalled();
    },
  );
});
