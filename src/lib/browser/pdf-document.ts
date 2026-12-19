import { browserAppUrl, campusGatewayPrefix } from "./campus-path";
import { loadPdfRuntime } from "./pdf-runtime";

type PdfSource = { data: ArrayBuffer } | {
  url: string; rangeChunkSize: number; disableAutoFetch: true; disableStream: true;
};
type PdfTask<T> = { promise: Promise<T>; destroy?: () => Promise<void> };

/** Keep byte readers (including prepared previews) authoritative. For gateway
 * visits let PDF.js negotiate ranges for local files and fall back to a full
 * response when the endpoint does not advertise usable byte ranges. */
export async function openPreviewPdf<T extends { destroy?: () => Promise<void> }>(
  url: string, signal: AbortSignal, readBytes?: (url: string, signal: AbortSignal) => Promise<ArrayBuffer | null>,
): Promise<T> {
  const prefix = campusGatewayPrefix();
  const mapped = browserAppUrl(url);
  let source: PdfSource;
  const prepared = await readBytes?.(url, signal);
  signal.throwIfAborted();
  if (prepared) source = { data: prepared };
  else if (mapped.startsWith(prefix + "/api/platform/assignment-files/") || (prefix && mapped.startsWith(prefix + "/api/"))) {
    source = { url: mapped, rangeChunkSize: 256 * 1024, disableAutoFetch: true, disableStream: true };
  } else {
    const response = await fetch(url, { cache: "no-store", signal });
    if (!response.ok) throw new Error(`PDF 读取失败（${response.status}）`);
    source = { data: await response.arrayBuffer() };
  }
  signal.throwIfAborted();
  const runtime = await loadPdfRuntime() as { getDocument(source: PdfSource): PdfTask<T> };
  signal.throwIfAborted();
  const task = runtime.getDocument(source);
  const cancel = () => { void task.destroy?.().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const pdf = await task.promise;
    if (signal.aborted && !task.destroy) await pdf.destroy?.();
    signal.throwIfAborted();
    return pdf;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
