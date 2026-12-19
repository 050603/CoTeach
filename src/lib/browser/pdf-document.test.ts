import { afterEach, expect, it, vi } from "vitest";
import { openPreviewPdf } from "./pdf-document";

const getDocument = vi.hoisted(() => vi.fn());
vi.mock("./pdf-runtime", () => ({ loadPdfRuntime: async () => ({ getDocument }) }));
const prefix = "/https/77726476706e69737468656265737421abcdef";
const url = "/api/uploads/fixture?preview=pdf";
afterEach(() => { vi.unstubAllGlobals(); getDocument.mockReset(); });

it("preserves the direct no-store reader and prepared bytes", async () => {
  const signal = new AbortController().signal;
  const pdf = { destroy: vi.fn() };
  const fetcher = vi.fn().mockResolvedValue(new Response("PDF"));
  vi.stubGlobal("fetch", fetcher);
  getDocument.mockReturnValue({ promise: Promise.resolve(pdf) });
  await expect(openPreviewPdf(url, signal)).resolves.toBe(pdf);
  expect(fetcher).toHaveBeenCalledWith(url, { cache: "no-store", signal });
  vi.stubGlobal("location", new URL("https://webvpn.bnu.edu.cn" + prefix + "/teacher"));
  const bytes = new ArrayBuffer(10);
  await openPreviewPdf(url, signal, async () => bytes);
  expect(getDocument).toHaveBeenLastCalledWith({ data: bytes });
  expect(fetcher).toHaveBeenCalledOnce();
});

it("allows PDF.js to request only the necessary bytes on WebVPN and cancels outstanding reads", async () => {
  vi.stubGlobal("location", new URL("https://webvpn.bnu.edu.cn" + prefix + "/student"));
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const destroy = vi.fn().mockResolvedValue(undefined);
  const controller = new AbortController();
  const pending = Promise.withResolvers<{ destroy: typeof destroy }>();
  getDocument.mockReturnValue({ promise: pending.promise, destroy });
  const task = openPreviewPdf(url, controller.signal);
  await vi.waitFor(() => expect(getDocument).toHaveBeenCalledWith({
    url: prefix + url, disableAutoFetch: true, disableStream: true, rangeChunkSize: 262144,
  }));
  controller.abort();
  pending.resolve({ destroy });
  await expect(task).rejects.toMatchObject({ name: "AbortError" });
  expect(destroy).toHaveBeenCalledOnce();
  expect(fetcher).not.toHaveBeenCalled();
});

it("negotiates ranges for image PDFs on an assignment cache miss", async () => {
  const file = "/api/platform/assignment-files/deck?role=teacher";
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  getDocument.mockReturnValue({ promise: Promise.resolve({}) });
  await openPreviewPdf(file, new AbortController().signal, async () => null);
  expect(getDocument).toHaveBeenCalledWith({
    url: file, disableAutoFetch: true, disableStream: true, rangeChunkSize: 262144,
  });
  expect(fetcher).not.toHaveBeenCalled();
});
