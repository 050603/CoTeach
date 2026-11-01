import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), provider: vi.fn() }));
vi.mock("@openmaic/lib/server/proxy-fetch", () => ({ proxyFetch: mocks.fetch }));
vi.mock("@/lib/openmaic/server/provider-config", () => ({ resolveServerEmbeddingProvider: mocks.provider }));

import { embedTextbookTexts } from "./embedding";

describe("textbook embedding cancellation", () => {
  beforeEach(() => {
    mocks.fetch.mockReset();
    mocks.provider.mockReset().mockReturnValue({ providerId: "local", baseUrl: "http://127.0.0.1:11434/v1", model: "embedding" });
  });

  it("does not start a fetch after the request was already cancelled", async () => {
    const controller = new AbortController();
    controller.abort(new Error("cancelled before fetch"));
    await expect(embedTextbookTexts(["控制变量"], { signal: controller.signal })).rejects.toThrow("cancelled before fetch");
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("propagates caller cancellation into the actual fetch signal", async () => {
    let fetchSignal: AbortSignal | undefined;
    mocks.fetch.mockImplementation((_url: string, options: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      fetchSignal = options.signal;
      options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
    }));
    const controller = new AbortController();
    const pending = embedTextbookTexts(["控制变量"], { signal: controller.signal });
    const failure = expect(pending).rejects.toThrow("deadline reached");
    controller.abort(new Error("deadline reached"));
    await failure;
    expect(fetchSignal?.aborted).toBe(true);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it("preserves cancellation while consuming the response body", async () => {
    const controller = new AbortController();
    mocks.fetch.mockResolvedValue({ ok: true, json: async () => {
      controller.abort(new Error("cancelled while reading"));
      throw new DOMException("cancelled", "AbortError");
    } });
    await expect(embedTextbookTexts(["控制变量"], { signal: controller.signal })).rejects.toThrow("cancelled while reading");
  });
});
