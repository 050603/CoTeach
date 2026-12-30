// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LLM_THINKING_SCENARIOS, type LlmThinkingScenarioConfigs } from "@openmaic/lib/ai/thinking-scenarios";
import type { ProviderId } from "@openmaic/lib/types/provider";

const mocks = vi.hoisted(() => ({ transport: vi.fn(), usage: vi.fn(), settings: {
  endpoint: "https://api.deepseek.com/v1", apiKey: "test-key", model: "deepseek-chat", proxy: "http://managed-proxy.internal:8080",
  providerId: undefined as ProviderId | undefined,
  thinkingScenarioConfigs: undefined as LlmThinkingScenarioConfigs | undefined,
} }));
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

import { callLLM, callLLMStream, generateCourseContent } from "./client";

describe("teacher and student LLM network transport", () => {
  beforeEach(() => {
    mocks.transport.mockReset();
    mocks.usage.mockReset();
    mocks.settings.endpoint = "https://api.deepseek.com/v1"; mocks.settings.model = "deepseek-chat";
    mocks.settings.providerId = undefined; mocks.settings.thinkingScenarioConfigs = undefined;
    // A direct fetch must never bypass the deployment's managed transport.
    vi.stubGlobal("fetch", vi.fn(() => { throw new Error("unexpected direct network request"); }));
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it.each(LLM_THINKING_SCENARIOS.map(({ id }) => id))("sends only the explicitly selected %s scenario override", async (scenario) => {
    mocks.settings.providerId = "openai";
    mocks.settings.model = "gpt-6.1-sol";
    mocks.settings.thinkingScenarioConfigs = Object.fromEntries(
      LLM_THINKING_SCENARIOS.map(({ id }) => [id, id === scenario ? "high" : "low"]),
    );
    mocks.transport.mockResolvedValue(Response.json({ choices: [{ message: { content: "OK" } }] }));
    await callLLM([{ role: "user", content: "Say OK" }], { thinkingScenario: scenario });
    expect(JSON.parse(mocks.transport.mock.calls[0][1].body)).toMatchObject({ reasoning_effort: "high" });
  });

  it("uses course-planning depth for the legacy course-content generation entry", async () => {
    mocks.settings.providerId = "openai";
    mocks.settings.model = "gpt-6.1-sol";
    mocks.settings.thinkingScenarioConfigs = { "course-planning": "high", "content-generation": "low" };
    mocks.transport.mockResolvedValue(Response.json({ choices: [{ message: { content: '{"pblOutline":"课程方案"}' } }] }));
    const result = await generateCourseContent({ action: "pblOutline", input: {
      name: "校园蒸发实验", subject: "科学", grade: "四年级", hours: 1, summary: "比较蒸发条件",
      drivingQuestion: "如何验证温度对蒸发快慢的影响？", stages: [],
    } });
    expect(result.content.pblOutline).toBe("课程方案");
    expect(JSON.parse(mocks.transport.mock.calls[0][1].body)).toMatchObject({ reasoning_effort: "high" });
  });

  it('uses native Responses with the same JSON, reasoning, budget and usage contract', async () => {
    mocks.settings.endpoint = 'https://api.openai.com/v1';
    mocks.settings.providerId = 'openai';
    mocks.settings.model = 'gpt-6.1-sol';
    mocks.settings.thinkingScenarioConfigs = { 'course-planning': 'high' };
    mocks.transport.mockResolvedValue(Response.json({ status: 'completed', output: [
      { type: 'reasoning', summary: [] },
      { type: 'message', content: [{ type: 'output_text', text: '{"ok":true}' }] },
    ], usage: { input_tokens: 20, output_tokens: 30, total_tokens: 50,
      input_tokens_details: { cached_tokens: 5 }, output_tokens_details: { reasoning_tokens: 9 } } }));
    await expect(callLLM([{ role: 'system', content: 'Return JSON' }, { role: 'user', content: 'Say OK' }], {
      jsonMode: true, maxOutputTokens: 1024, thinkingScenario: 'course-planning',
    })).resolves.toBe('{"ok":true}');
    expect(mocks.transport.mock.calls[0][0]).toBe('https://api.openai.com/v1/responses');
    const body = JSON.parse(mocks.transport.mock.calls[0][1].body);
    expect(body).toMatchObject({ store: false, input: [{ role: 'developer', content: 'Return JSON' },
      { role: 'user', content: 'Say OK' }], reasoning: { effort: 'high' }, max_output_tokens: 1024,
      text: { format: { type: 'json_object' } } });
    for (const key of ['messages', 'max_tokens', 'max_completion_tokens', 'response_format', 'reasoning_effort', 'temperature']) {
      expect(body).not.toHaveProperty(key);
    }
    expect(mocks.usage).toHaveBeenCalledExactlyOnceWith(50, expect.any(Number), expect.objectContaining({
      provider: 'openai.responses', inputTokens: 20, outputTokens: 30, cacheReadTokens: 5, reasoningTokens: 9,
    }));
  });

  it.each(['completion', 'stream'] as const)('resolves a saved GPT-5.6 alias for native %s calls while preserving gateway IDs', async (mode) => {
    mocks.settings.endpoint = 'https://api.openai.com/v1';
    mocks.settings.model = 'gpt-5.6';
    mocks.settings.providerId = 'openai';
    const invoke = async () => {
      if (mode === 'completion') return callLLM([{ role: 'user', content: 'Say OK' }]);
      const chunks: string[] = [];
      for await (const chunk of callLLMStream([{ role: 'user', content: 'Say OK' }])) chunks.push(chunk);
      return chunks.join('');
    };
    const response = { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }] };
    mocks.transport.mockResolvedValue(mode === 'completion' ? Response.json(response) : new Response([
      { type: 'response.output_text.delta', delta: 'OK' }, { type: 'response.completed', response },
    ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('')));
    await expect(invoke()).resolves.toBe('OK');
    expect(JSON.parse(mocks.transport.mock.calls[0][1].body).model).toBe('gpt-5.6-sol');
    mocks.settings.endpoint = 'https://gateway.internal/v1';
    mocks.transport.mockResolvedValue(mode === 'completion'
      ? Response.json({ choices: [{ message: { content: 'OK' } }] })
      : new Response('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
    await expect(invoke()).resolves.toBe('OK');
    expect(JSON.parse(mocks.transport.mock.calls[1][1].body).model).toBe('gpt-5.6');
  });

  it.each(['completion', 'stream'] as const)('delivers native Responses deltas through %s and rejects incomplete output', async (mode) => {
    mocks.settings.endpoint = 'https://api.openai.com/v1';
    mocks.settings.model = 'gpt-6.1-terra';
    const wire = (status: 'completed' | 'incomplete') => new Response([
      { type: 'response.output_text.delta', delta: '中文' },
      { type: `response.${status}`, response: { status,
        incomplete_details: status === 'incomplete' ? { reason: 'max_output_tokens' } : undefined,
        usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7 } } },
    ].map(event => `data: ${JSON.stringify(event)}\r\n\r\n`).join(''));
    const invoke = async () => {
      const deltas: string[] = [];
      if (mode === 'completion') await callLLM([{ role: 'user', content: 'Say OK' }], { onTextDelta: delta => deltas.push(delta) });
      else for await (const delta of callLLMStream([{ role: 'user', content: 'Say OK' }])) deltas.push(delta);
      return deltas;
    };
    mocks.transport.mockResolvedValueOnce(wire('completed'));
    await expect(invoke()).resolves.toEqual(['中文']);
    expect(mocks.transport.mock.calls[0][0]).toBe('https://api.openai.com/v1/responses');
    const body = JSON.parse(mocks.transport.mock.calls[0][1].body);
    expect(body).toMatchObject({ stream: true, store: false });
    expect(body).not.toHaveProperty('stream_options');
    mocks.transport.mockResolvedValueOnce(wire('incomplete'));
    await expect(invoke()).rejects.toThrow('未完成（length）');
    expect(mocks.transport).toHaveBeenCalledTimes(2);
  });

  it('rejects incomplete native Responses JSON without retrying a started response', async () => {
    mocks.settings.endpoint = 'https://api.openai.com/v1';
    mocks.settings.model = 'gpt-6.1-sol';
    mocks.transport.mockResolvedValue(Response.json({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' },
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'partial' }] }] }));
    await expect(callLLM([{ role: 'user', content: 'Say OK' }])).rejects.toThrow('未完成（length）');
    expect(mocks.transport).toHaveBeenCalledOnce();
  });

  it("pins settings and rejects reported truncation in an opted-in Chat Completions call", async () => {
    const settings = { ...mocks.settings, endpoint: "https://pinned.test/v1", model: "pinned-model" };
    mocks.transport.mockImplementation(async () => Response.json({
      choices: [{ finish_reason: "length", message: { content: '{"valid":true}' } }],
      usage: { prompt_tokens: 5, completion_tokens: 30, total_tokens: 35 },
    }));
    const messages = [{ role: "user" as const, content: "Return JSON" }];
    await expect(callLLM(messages, { settings, requireCompleteResponse: true }))
      .rejects.toMatchObject({ code: "LLM_STREAM_INCOMPLETE", isRetryable: false });
    expect(mocks.transport).toHaveBeenCalledOnce();
    expect(mocks.transport.mock.calls[0][0]).toBe("https://pinned.test/v1/chat/completions");
    expect(JSON.parse(mocks.transport.mock.calls[0][1].body)).toMatchObject({ model: "pinned-model" });
    expect(mocks.usage).toHaveBeenCalledExactlyOnceWith(35, expect.any(Number), expect.objectContaining({ outcome: "failed" }));

    await expect(callLLM(messages)).resolves.toBe('{"valid":true}');
    expect(mocks.transport.mock.calls[1][0]).toBe("https://api.deepseek.com/v1/chat/completions");
  });

  it.each(['completion', 'stream'] as const)('finishes native %s at the terminal event and releases its connection', async (mode) => {
    mocks.settings.endpoint = 'https://api.openai.com/v1';
    mocks.settings.model = 'gpt-6.1-sol';
    const cancel = vi.fn();
    mocks.transport.mockResolvedValue(new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode([
          { type: 'response.output_text.delta', delta: 'OK' },
          { type: 'response.completed', response: { status: 'completed' } },
        ].map(event => `data: ${JSON.stringify(event)}\n\n`).join('')));
      }, cancel,
    })));
    if (mode === 'completion') await expect(callLLM([{ role: 'user', content: 'Say OK' }], { onTextDelta: vi.fn() })).resolves.toBe('OK');
    else {
      const chunks: string[] = [];
      for await (const chunk of callLLMStream([{ role: 'user', content: 'Say OK' }])) chunks.push(chunk);
      expect(chunks).toEqual(['OK']);
    }
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
    expect(mocks.transport).toHaveBeenCalledOnce();
  });

  it.each(["completion", "stream"] as const)("sends the saved course-planning depth in a legacy %s request", async (mode) => {
    mocks.settings.providerId = "openai";
    mocks.settings.model = "gpt-6.1-sol";
    mocks.settings.thinkingScenarioConfigs = { "course-planning": "high", "content-generation": "low" };
    mocks.transport.mockResolvedValue(mode === "completion"
      ? Response.json({ choices: [{ message: { content: "OK" } }] })
      : new Response('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
    if (mode === "completion") {
      await expect(callLLM([{ role: "user", content: "Say OK" }], {
        thinkingScenario: "course-planning",
      })).resolves.toBe("OK");
    } else {
      const chunks: string[] = [];
      for await (const chunk of callLLMStream([{ role: "user", content: "Say OK" }], {
        thinkingScenario: "course-planning",
      })) chunks.push(chunk);
      expect(chunks).toEqual(["OK"]);
    }
    expect(JSON.parse(mocks.transport.mock.calls[0][1].body)).toMatchObject({ reasoning_effort: "high" });
    expect(mocks.transport).toHaveBeenCalledOnce();
  });

  it("sends a saved thinking-off choice through the shared provider adapter", async () => {
    mocks.settings.providerId = "openai";
    mocks.settings.model = "gpt-6-luna";
    mocks.settings.thinkingScenarioConfigs = { "course-planning": "none" };
    mocks.transport.mockResolvedValue(Response.json({ choices: [{ message: { content: "OK" } }] }));
    await callLLM([{ role: "user", content: "Say OK" }], { thinkingScenario: "course-planning" });
    expect(JSON.parse(mocks.transport.mock.calls[0][1].body)).toMatchObject({ reasoning_effort: "none" });
  });

  it.each([undefined, "baseline"] as const)("omits thinking parameters for an unset or baseline scenario (%s)", async (preset) => {
    mocks.settings.providerId = "openai";
    mocks.settings.model = "gpt-6.1-sol";
    mocks.settings.thinkingScenarioConfigs = { "course-planning": preset, "content-generation": "max" };
    mocks.transport.mockResolvedValue(Response.json({ choices: [{ message: { content: "OK" } }] }));
    await callLLM([{ role: "user", content: "Say OK" }], { thinkingScenario: "course-planning" });
    const body = JSON.parse(mocks.transport.mock.calls[0][1].body);
    expect(body).not.toHaveProperty("reasoning_effort");
    expect(body).not.toHaveProperty("enable_thinking");
    expect(body).not.toHaveProperty("thinking");
  });

  it("does not apply a saved scenario to an unclassified legacy request", async () => {
    mocks.settings.providerId = "openai";
    mocks.settings.model = "gpt-6.1-sol";
    mocks.settings.thinkingScenarioConfigs = { "course-planning": "max" };
    mocks.transport.mockResolvedValue(Response.json({ choices: [{ message: { content: "OK" } }] }));
    await callLLM([{ role: "user", content: "Say OK" }]);
    expect(JSON.parse(mocks.transport.mock.calls[0][1].body)).not.toHaveProperty("reasoning_effort");
  });

  it.each(['gpt-6.1-sol', 'gpt-6-astra', 'gpt-5.4-mini', 'o3'])(
    'preserves the output budget with the supported parameter for %s', async (model) => {
      mocks.settings.model = model;
      mocks.transport.mockResolvedValue(Response.json({ choices: [{ message: { content: 'OK' } }] }));
      await expect(callLLM([{ role: 'user', content: 'Say OK' }], { maxOutputTokens: 131072 })).resolves.toBe('OK');
      const body = JSON.parse(mocks.transport.mock.calls[0][1].body);
      expect(body).toMatchObject({ model, max_completion_tokens: 131072 });
      expect(body).not.toHaveProperty('max_tokens');
      expect(body).not.toHaveProperty('temperature');
      expect(mocks.transport).toHaveBeenCalledOnce();
    },
  );

  it('keeps reasoning-model sampling parameters out of the legacy streaming request', async () => {
    mocks.settings.model = 'gpt-6.1-sol';
    mocks.transport.mockResolvedValue(new Response(
      'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    ));
    const chunks: string[] = [];
    for await (const chunk of callLLMStream([{ role: 'user', content: 'Say OK' }])) chunks.push(chunk);
    expect(chunks).toEqual(['OK']);
    const body = JSON.parse(mocks.transport.mock.calls[0][1].body);
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('max_tokens');
  });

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

  it.each([
    ["https://api.deepseek.com/v1", { thinking: { type: "disabled" } }],
    ["https://deployment.cn-beijing.maas.aliyuncs.com/compatible-mode/v1", { enable_thinking: false }],
  ] as const)("uses the fast teammate setting on %s without changing evaluation", async (endpoint, expected) => {
    Object.assign(mocks.settings, { providerId: "deepseek", model: "deepseek-v4.1-flash-1017", endpoint,
      thinkingScenarioConfigs: { "learning-assessment": "high" } });
    mocks.transport.mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "ok" } }] }));
    await callLLM([{ role: "user", content: "test" }], { thinkingScenario: "project-teammate" });
    expect(JSON.parse(mocks.transport.mock.calls[0][1].body)).toMatchObject(expected);
  });

  it("maps both legacy DeepSeek request modes to the official API model without changing thinking depth", async () => {
    mocks.settings.providerId = "deepseek";
    mocks.settings.model = "deepseek-v4.1-flash-1017";
    mocks.settings.thinkingScenarioConfigs = { "course-planning": "low" };
    const messages = [{ role: "user" as const, content: "课程方案" }];
    mocks.transport.mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "方案" } }] }));
    await expect(callLLM(messages, { thinkingScenario: "course-planning" })).resolves.toBe("方案");
    expect(JSON.parse(mocks.transport.mock.calls[0][1].body)).toMatchObject({ model: "deepseek-flash", reasoning_effort: "low" });
    mocks.transport.mockResolvedValueOnce(new Response(
      'data: {"choices":[{"delta":{"content":"方案"}}]}\n\ndata: [DONE]\n\n',
      { headers: { "content-type": "text/event-stream" } },
    ));
    const chunks: string[] = [];
    for await (const chunk of callLLMStream(messages, { thinkingScenario: "course-planning" })) chunks.push(chunk);
    expect(chunks.join("")).toBe("方案");
    expect(JSON.parse(mocks.transport.mock.calls[1][1].body)).toMatchObject({ model: "deepseek-flash", stream: true, reasoning_effort: "low" });
  });

  it("bounds screening output and reserves the actual request before transport", async () => {
    mocks.transport.mockResolvedValue(Response.json({ choices: [{ message: { content: "初筛" } }] }));
    mocks.settings.endpoint = "https://deployment.cn-beijing.maas.aliyuncs.com/compatible-mode/v1";
    mocks.settings.model = "deepseek-v4.1-flash-1017";
    mocks.settings.providerId = "deepseek";
    mocks.settings.thinkingScenarioConfigs = { "learning-assessment": "high" };
    const beforeRequest = vi.fn(async () => { expect(mocks.transport).not.toHaveBeenCalled(); });
    await callLLM([{ role: "user", content: "作品" }], {
      maxOutputTokens: 1024, lightweightScreening: true, beforeRequest, thinkingScenario: "learning-assessment",
    });
    expect(beforeRequest).toHaveBeenCalledTimes(1);
    expect(JSON.parse(mocks.transport.mock.calls[0][1].body)).toMatchObject({ max_tokens: 1024, enable_thinking: false });
    mocks.transport.mockClear();
    const refusal = new Error("budget exhausted");
    await expect(callLLM([{ role: "user", content: "作品" }], { beforeRequest: async () => { throw refusal; } })).rejects.toBe(refusal);
    const controller = new AbortController();
    await expect(callLLM([{ role: "user", content: "作品" }], {
      abortSignal: controller.signal,
      beforeRequest: async () => { controller.abort(); },
    })).rejects.toMatchObject({ name: "AbortError" });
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
