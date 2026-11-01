// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { joinCollaborationStream, publishCollaborationText, streamCollaborationResponse, wantsCollaborationStream } from "./response-stream";

describe("collaboration response stream", () => {
  afterEach(() => { vi.useRealTimers(); });
  it('subscribes to an existing task after disconnect without executing again', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const execute = vi.fn(async () => {
      publishCollaborationText('已生成的第一句');
      await gate;
      publishCollaborationText('完整回答');
      return Response.json({ status: 'completed', result: { message: '完整回答' } });
    });
    const initial = streamCollaborationResponse(execute, { key: 'student-task-reconnect' });
    const first = initial.body!.getReader();
    await first.read();
    await first.cancel();
    expect(joinCollaborationStream('other-student-task')).toBeUndefined();
    const reconnected = joinCollaborationStream('student-task-reconnect')!;
    const reader = reconnected.body!.getReader();
    await reader.read();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('已生成的第一句');
    release();
    let body = '';
    while (true) { const part = await reader.read(); if (part.done) break; body += new TextDecoder().decode(part.value); }
    expect(body).toContain('完整回答');
    expect(body).toContain('"type":"done"');
    expect(execute).toHaveBeenCalledOnce();
    expect(joinCollaborationStream('student-task-reconnect')).toBeUndefined();
  });
  it.each([
    ["application/x-ndjson", true], ["application/json, application/x-ndjson; q=0.8", true],
    ["application/x-ndjson;q=0", false], ["application/x-ndjson; q=0.00", false], ["application/json", false],
  ])("negotiates %s as %s", (accept, expected) => {
    expect(wantsCollaborationStream(new Request("http://localhost", { headers: { accept } }))).toBe(expected);
  });

  it("publishes answer snapshots followed by the original final status and object", async () => {
    const result = { error: "STAGE_CHANGED", requestId: "request", message: "课堂已经变化。" };
    const response = streamCollaborationResponse(async () => {
      publishCollaborationText("回答");
      publishCollaborationText("回答");
      publishCollaborationText("");
      publishCollaborationText("完整回答");
      return Response.json(result, { status: 409 });
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-accel-buffering")).toBe("no");
    expect(response.headers.get("content-type")).toContain("application/x-ndjson");
    expect((await response.text()).trim().split("\n").map((line) => JSON.parse(line))).toEqual([
      { type: "status", status: "processing" },
      { type: "text", text: "回答" }, { type: "text", text: "" }, { type: "text", text: "完整回答" },
      { type: "done", status: 409, body: result },
    ]);
  });

  it("keeps concurrent students' text in their own responses", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const first = streamCollaborationResponse(async () => {
      await gate;
      publishCollaborationText("first student");
      return Response.json({ first: true });
    });
    const second = streamCollaborationResponse(async () => {
      publishCollaborationText("second student");
      release();
      return Response.json({ second: true });
    });
    const [firstBody, secondBody] = await Promise.all([first.text(), second.text()]);
    expect(firstBody).toContain("first student"); expect(firstBody).not.toContain("second student");
    expect(secondBody).toContain("second student"); expect(secondBody).not.toContain("first student");
  });

  it("continues server execution and persistence after the browser cancels", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const persist = vi.fn();
    let finished!: () => void;
    const complete = new Promise<void>((resolve) => { finished = resolve; });
    const response = streamCollaborationResponse(async () => {
      publishCollaborationText("开始回答");
      await gate;
      publishCollaborationText("完整回答");
      persist();
      finished();
      return Response.json({ status: "completed" });
    });
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();
    release();
    await complete;
    expect(persist).toHaveBeenCalledOnce();
  });

  it("never exposes an exception or provider JSON as an error receipt", async () => {
    const response = streamCollaborationResponse(async () => { throw new Error("private upstream token and draft JSON"); });
    const text = await response.text();
    expect(text).not.toContain("private");
    expect(JSON.parse(text.trim().split("\n").at(-1)!)).toMatchObject({ type: "done", status: 500, body: { error: "AI_REQUEST_FAILED" } });
  });

  it("keeps the connection alive during a long review without inventing a reasoning trace", async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const response = streamCollaborationResponse(async () => { await gate; return Response.json({ ok: true }); });
    const reader = response.body!.getReader();
    // The first status must be available before the model/review settles.
    expect(JSON.parse(new TextDecoder().decode((await reader.read()).value))).toEqual({ type: "status", status: "processing" });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(JSON.parse(new TextDecoder().decode((await reader.read()).value))).toEqual({ type: "status", status: "processing" });
    release();
    expect(JSON.parse(new TextDecoder().decode((await reader.read()).value))).toMatchObject({ type: "done", status: 200 });
    await expect(reader.read()).resolves.toMatchObject({ done: true });
    expect(vi.getTimerCount()).toBe(0);
  });
});
