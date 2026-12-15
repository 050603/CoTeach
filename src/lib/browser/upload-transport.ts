import { GatewaySessionError } from './campus-gateway';
import { campusGatewayPrefix } from './campus-path';

// A slow link may need many minutes to send one file. Only new bytes renew
// the idle budget. A separate, finite wait covers conversion and the receipt.
const UPLOAD_IDLE_MS = 180_000;
const RECEIPT_TIMEOUT_MS = 600_000;
const MAX_REQUEST_MS = 2 * 60 * 60 * 1_000;

/** Send exactly once. The caller checks the HTTP status and application receipt.
 * A progress value of 100 means that the browser sent the body, not that the
 * server committed the operation. */
export async function sendUpload(
  request: XMLHttpRequest, body: File | FormData, onProgress?: (percent: number) => void,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      let sent = 0;
      let waitingForReceipt = false;
      function armTimer() {
        clearTimeout(timer);
        timer = setTimeout(() => {
          reject(new Error(waitingForReceipt
            ? '服务器尚未确认上传，请先检查文件是否已保存。'
            : '上传长时间没有进展，请检查网络后重试。'));
          request.abort();
        }, waitingForReceipt ? RECEIPT_TIMEOUT_MS : UPLOAD_IDLE_MS);
      }
      request.timeout = MAX_REQUEST_MS;
      request.upload.onprogress = event => {
        if (waitingForReceipt || event.loaded <= sent) return;
        sent = event.loaded;
        armTimer();
        if (event.lengthComputable && event.total > 0) {
          onProgress?.(Math.min(99, Math.floor(sent * 100 / event.total)));
        }
      };
      request.upload.onload = () => {
        waitingForReceipt = true;
        armTimer();
        onProgress?.(100);
      };
      request.onload = () => resolve();
      request.onabort = () => reject(new DOMException('上传已取消。', 'AbortError'));
      request.onerror = () => reject(new Error(waitingForReceipt
        ? '未收到上传回执，请检查网络并确认文件是否已保存。'
        : '上传中断，请检查网络后重试。'));
      request.ontimeout = () => reject(new Error('上传超时，请先确认文件是否已保存。'));
      armTimer();
      request.send(body);
    });
    // These endpoints only return JSON. A portal sign-in page cannot confirm a write.
    if (request.status >= 200 && request.status < 300 && campusGatewayPrefix()
      && /^text\/html\b/i.test(request.getResponseHeader('Content-Type') ?? '')) {
      throw new GatewaySessionError();
    }
  } finally {
    clearTimeout(timer);
  }
}

export function uploadProgressLabel(percent: number | undefined): string {
  return percent === undefined ? '上传中…' : percent === 100 ? '正在确认上传…' : `上传中 ${percent}%`;
}
