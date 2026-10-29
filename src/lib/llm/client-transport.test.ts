// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ transport: vi.fn(), usage: vi.fn(), settings: { endpoint: "https://api.deepseek.com/v1", apiKey: "test-key", model: "deepseek-chat", proxy: "http://managed-proxy.internal:8080" } }));
vi.mock("@openmaic/lib/server/proxy-fetch", () => ({ proxyFetch: mocks.transport }));
vi.mock("./settings", () => ({
  getActiveAiSettings: async () => mocks.settings,
}));
vi.mock("@/lib/course-generation/llm-concurrency", () => ({
  isCourseGenerationLlmContext: () => false,
  runWithCourseGenerationLlmCallContext: (run: () => unknown) => run(),
  withCourseGenerationLlmSlot: (run: () => unknown) => run(),
  reportCourseGenerationTokenUsage: mocks.usage,
}));

import { callLLM, callLLMStream } from "./client";

describe("teacher and student LLM network transport", () => {
  beforeEach(() => {
    mocks.transport.mockReset();
    mocks.usage.mockReset();
    mocks.settings.endpoint = "https://api.deepseek.com/v1"; mocks.settings.model = "deepseek-chat";
    // A direct fetch must never bypass the deployment's managed transport.
    vi.stubGlobal("fetch", vi.fn(() => { throw new Error("unexpected direct network request"); }));
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it("opts a normal completion into SSE without losing JSON mode, budget, proxy, or usage", async () => {
    const encoded = new TextEncoder().encode([
      'data: {"choices":[{"delta":{"reasoning_content":"private reasoning","content":"中"}}]}',
      'data: {"choices":[{"delta":{"content":"文"},"finish_reason":"stop"}]}',
      'data: {"choices":[],"usage":{"prompt_tokens":20,"completion_tokens":30,"total_tokens":50,"prompt_tokens_details":{"cached_tokens":5},"completion_tokens_details":{"reasoning_tokens":9}}}',
      "data: [DONE]",
    ].join("\r\n\r\n"));
    const body = new ReadableStream<Uint8Array>({ start(controller) {
      for (let offset = 0; offset < encoded.length; offset += 5) controller.enqueue(encoded.slice(offset, offset + 5));
      controller.close();
    } });
    mocks.transport.mockResolvedValue(new Response(body));
    const onTextDelta = vi.fn();
    const beforeRequest = vi.fn();
    await expect(callLLM([{ role: "user", content: "问题" }], {
      jsonMode: true, maxOutputTokens: 4_096, onTextDelta, beforeRequest,
    })).resolves.toBe("中文");
    expect(onTextDelta.mock.calls).toEqual([["中"], ["文"]]);
    expect(beforeRequest).toHaveBeenCalledOnce();
    expect(JSON.parse(mocks.transport.mock.calls[0][1].body)).toMatchObject({
      stream: true, stream_options: { include_usage: true }, max_tokens: 4_096, response_format: { type: "json_object" },
    });
    expect(mocks.transport.mock.calls[0][2]).toBe("http://managed-proxy.internal:8080");
    expect(mocks.usage).toHaveBeenCalledExactlyOnceWith(50, expect.any(Number), expect.objectContaining({
      inputTokens: 20, outputTokens: 30, cacheReadTokens: 5, reasoningTokens: 9,
      reasoningCharacters: "private reasoning".length, outputCharacters: 2, outcome: "response",
    }));
  });

  it("delivers normal-completion deltas before the provider finishes", async () => {
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    mocks.transport.mockResolvedValue(new Response(new ReadableStream({ start(controller) { stream = controller; } })));
    const onTextDelta = vi.fn();
    const result = callLLM([{ role: "user", content: "问题" }], { onTextDelta });
    stream.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"开头"}}]}\n\n'));
    await vi.waitFor(() => expect(onTextDelta).toHaveBeenCalledExactlyOnceWith("开头"));
    stream.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"结尾"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
    stream.close();
    await expect(result).resolves.toBe("开头结尾");
  });

  it("resets an emitted draft before a retry and retains the final completion only", async () => {
    vi.useFakeTimers();
    let delivered = false;
    const broken = new ReadableStream<Uint8Array>({ pull(controller) {
      if (!delivered) {
        delivered = true;
        controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"失败草稿"}}]}\n\n'));
      } else controller.error(new TypeError("fetch failed"));
    } });
    mocks.transport.mockResolvedValueOnce(new Response(broken)).mockResolvedValueOnce(new Response(
      'data: {"choices":[{"delta":{"content":"最终回答"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    ));
    const observed: string[] = [];
    const pending = expect(callLLM([{ role: "user", content: "问题" }], {
      onTextDelta: (delta) => { observed.push(delta); }, onTextReset: () => { observed.push("reset"); }, maxTransientRetries: 1,
    })).resolves.toBe("最终回答");
    await vi.runAllTimersAsync();
    await pending;
    expect(observed).toEqual(["失败草稿", "reset", "最终回答"]);
    expect(mocks.transport).toHaveBeenCalledTimes(2);
    expect(mocks.usage).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['data: {"choices":[{"delta":{"content":"部分"}}]}\n\ndata: [DONE]\n', "提前结束"],
    ['data: {"choices":[{"delta":{"content":"部分"},"finish_reason":"length"}]}\n\ndata: [DONE]\n', "未完成（length）"],
    ['data: {broken-json}\n', "流式响应损坏"],
  ])("rejects an incomplete or corrupt normal-completion stream", async (wire, message) => {
    mocks.transport.mockResolvedValue(new Response(wire));
    await expect(callLLM([{ role: "user", content: "问题" }], { onTextDelta: vi.fn() })).rejects.toThrow(message);
    expect(mocks.usage).toHaveBeenCalledExactlyOnceWith(undefined, expect.any(Number), expect.objectContaining({ outcome: "failed" }));
  });

  it("uses the managed transport for a complete non-streaming answer on the first attempt", async () => {
    mocks.transport.mockResolvedValue(Response.json({ choices: [{ message: { content: "回答" } }] }));
    const controller = new AbortController();
    await expect(callLLM([{ role: "user", content: "问题" }], { abortSignal: controller.signal })).resolves.toBe("回答");
    expect(mocks.transport).toHaveBeenCalledTimes(1);
    expect(mocks.transport.mock.calls[0][2]).toBe("http://managed-proxy.internal:8080");
    const [url, init] = mocks.transport.mock.calls[0];
    expect(url).toBe("https://api.deepseek.com/v1/chat/completions");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toMatchObject({ model: "deepseek-chat", messages: [{ role: "user", content: "问题" }] });
    controller.abort();
    expect(init.signal.aborted).toBe(true);
  });

  it("bounds screening output and reserves the actual request before transport", async () => {
    mocks.transport.mockResolvedValue(Response.json({ choices: [{ message: { content: "初筛" } }] }));
    mocks.settings.endpoint = "https://deployment.cn-beijing.maas.aliyuncs.com/compatible-mode/v1";
    mocks.settings.model = "deepseek-v4.1-flash-1017";
    const beforeRequest = vi.fn(async () => { expect(mocks.transport).not.toHaveBeenCalled(); });
    await callLLM([{ role: "user", content: "作品" }], { maxOutputTokens: 1024, lightweightScreening: true, beforeRequest });
    expect(beforeRequest).toHaveBeenCalledTimes(1);
    expect(JSON.parse(mocks.transport.mock.calls[0][1].body)).toMatchObject({ max_tokens: 1024, enable_thinking: false });
    mocks.transport.mockClear();
    const refusal = new Error("budget exhausted");
    await expect(callLLM([{ role: "user", content: "作品" }], { beforeRequest: async () => { throw refusal; } })).rejects.toBe(refusal);
    expect(mocks.transport).not.toHaveBeenCalled();
  });

  it("uses the same managed transport for the full streaming answer on the first attempt", async () => {
    mocks.transport.mockResolvedValue(new Response(
      'data: {"choices":[{"delta":{"content":"回答"}}]}\n\ndata: [DONE]\n\n',
      { headers: { "content-type": "text/event-stream" } },
    ));
    const chunks: string[] = [];
    for await (const chunk of callLLMStream([{ role: "user", content: "问题" }])) chunks.push(chunk);
    expect(chunks).toEqual(["回答"]);
    expect(mocks.transport.mock.calls[0][2]).toBe("http://managed-proxy.internal:8080");
    expect(mocks.transport).toHaveBeenCalledTimes(1);
    expect(JSON.parse(mocks.transport.mock.calls[0][1].body)).toMatchObject({ stream: true });
  });

  it("preserves a connection failure without silently switching to an unconfigured direct route", async () => {
    const failure = new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
    mocks.transport.mockRejectedValue(failure);
    await expect(callLLM([{ role: "user", content: "问题" }])).rejects.toThrow("ECONNREFUSED");
    expect(mocks.transport).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("accepts a finish_reason at EOF, including a final SSE line without a newline", async () => {
    mocks.transport.mockResolvedValue(new Response('data:{"choices":[{"delta":{"content":"回答"},"finish_reason":"stop"}]}'));
    const chunks: string[] = [];
    for await (const chunk of callLLMStream([{ role: "user", content: "问题" }])) chunks.push(chunk);
    expect(chunks).toEqual(["回答"]);
  });

  it("reports an EOF without a completion marker and never repeats already emitted text", async () => {
    mocks.transport.mockResolvedValue(new Response('data: {"choices":[{"delta":{"content":"未完成"}}]}\n\n'));
    const stream = callLLMStream([{ role: "user", content: "问题" }]);
    await expect(stream.next()).resolves.toMatchObject({ value: "未完成", done: false });
    await expect(stream.next()).rejects.toThrow("流式连接提前结束");
    expect(mocks.transport).toHaveBeenCalledTimes(1);
  });

  it("does not treat a token-limit finish followed by DONE as a complete answer", async () => {
    mocks.transport.mockResolvedValue(new Response('data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n'));
    await expect(callLLMStream([{ role: "user", content: "问题" }]).next()).rejects.toThrow("未完成（length）");
  });

  it.each(["consumer", "done"])("cancels an unfinished response when completion comes from %s", async (completion) => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"回答"}}]}\n\n'
          + (completion === "done" ? 'data: [DONE]\n\n' : '')));
      },
      cancel,
    });
    mocks.transport.mockResolvedValue(new Response(body));
    const stream = callLLMStream([{ role: "user", content: "问题" }]);
    await stream.next();
    if (completion === "consumer") await stream.return();
    else await expect(stream.next()).resolves.toMatchObject({ done: true });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
  });

  it("prioritizes caller cancellation over a buffered DONE and releases the response", async () => {
    const controller = new AbortController();
    const reason = new DOMException("user cancelled", "AbortError");
    mocks.transport.mockResolvedValue(new Response('data: {"choices":[{"delta":{"content":"回答"}}]}\n\ndata: [DONE]\n\n'));
    const stream = callLLMStream([{ role: "user", content: "问题" }], { abortSignal: controller.signal });
    await stream.next();
    controller.abort(reason);
    await expect(stream.next()).rejects.toBe(reason);
    expect(mocks.transport).toHaveBeenCalledTimes(1);
  });

  it("does not start a request when the caller already cancelled", async () => {
    const reason = new DOMException("user cancelled", "AbortError");
    await expect(callLLMStream([{ role: "user", content: "问题" }], { abortSignal: AbortSignal.abort(reason) }).next()).rejects.toBe(reason);
    expect(mocks.transport).not.toHaveBeenCalled();
  });
});
