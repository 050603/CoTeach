import { AsyncLocalStorage } from "node:async_hooks";

type CollaborationEvent =
  | { type: "text"; text: string }
  | { type: "status"; status: "processing" }
  | { type: "done"; status: number; body: object };

const responseStream = new AsyncLocalStorage<{ publish: (text: string) => void }>();
type LiveExecution = { text?: string; listeners: Set<(event: CollaborationEvent) => void> };
// A live view contains no authority: every subscription is authenticated by its route.
const liveExecutions = new Map<string, LiveExecution>();

export function joinCollaborationStream(key: string): Response | undefined {
  const execution = liveExecutions.get(key);
  return execution ? liveResponse(execution) : undefined;
}

function liveResponse(execution: LiveExecution): Response {
  const encoder = new TextEncoder();
  let heartbeat: ReturnType<typeof setInterval>;
  let listener: (event: CollaborationEvent) => void;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let connected = true;
      listener = event => {
        if (!connected) return;
        try { controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`)); }
        catch { connected = false; }
        if (event.type === 'done' || !connected) {
          execution.listeners.delete(listener);
          clearInterval(heartbeat);
          if (connected) { connected = false; controller.close(); }
        }
      };
      execution.listeners.add(listener);
      listener({ type: 'status', status: 'processing' });
      if (execution.text) listener({ type: 'text', text: execution.text });
      heartbeat = setInterval(() => listener({ type: 'status', status: 'processing' }), 15_000);
      heartbeat.unref?.();
    },
    cancel() { execution.listeners.delete(listener); clearInterval(heartbeat); },
  });
  return new Response(stream, { headers: {
    'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no',
  } });
}

export function wantsCollaborationStream(request: Request): boolean {
  return (request.headers.get("accept") ?? "").split(",").some((entry) => {
    const [mediaType, ...parameters] = entry.trim().toLowerCase().split(";");
    return mediaType === "application/x-ndjson"
      && !parameters.some((parameter) => /^\s*q\s*=\s*0(?:\.0*)?\s*$/.test(parameter));
  });
}

/** Publish an entire visible answer snapshot, never a provider JSON fragment. */
export function publishCollaborationText(text: string): void {
  responseStream.getStore()?.publish(text);
}

/** The persisted request owns execution; disconnecting only closes its live view. */
export function streamCollaborationResponse(execute: () => Promise<Response>, options?: { key?: string; observe?: (text: unknown, delivery?: "stream" | "receipt") => void }): Response {
  const observe = (event: CollaborationEvent) => {
    if (event.type === "text") options?.observe?.(event.text);
    if (event.type === "done" && event.status === 200 && "result" in event.body) {
      const result = event.body.result;
      if (result && typeof result === "object" && "message" in result) options?.observe?.(result.message, "receipt");
    }
  };
  const key = options?.key;
  if (key) {
    const existing = joinCollaborationStream(key);
    if (existing) return existing;
    const execution: LiveExecution = { listeners: new Set() };
    liveExecutions.set(key, execution);
    const response = liveResponse(execution);
    const emit = (event: CollaborationEvent) => {
      if (execution.listeners.size) observe(event);
      for (const listener of execution.listeners) listener(event);
    };
    void responseStream.run({ publish(text) {
      if (execution.text === text) return;
      execution.text = text;
      emit({ type: 'text', text });
    } }, async () => {
      try {
        const completed = await execute();
        const body: unknown = await completed.json();
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid collaboration receipt');
        emit({ type: 'done', status: completed.status, body });
      } catch {
        emit({ type: 'done', status: 500, body: { error: 'AI_REQUEST_FAILED', message: 'AI 组员暂时无法完成回复，请稍后重试。' } });
      } finally { if (liveExecutions.get(key) === execution) liveExecutions.delete(key); }
    });
    return response;
  }
  const encoder = new TextEncoder();
  let connected = true;
  let lastText: string | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: CollaborationEvent) => {
        if (!connected) return;
        try { controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`)); observe(event); }
        catch { connected = false; }
      };
      // Next flushes response headers with the first body chunk. A prompt
      // acknowledgement keeps the browser's short admission timeout separate
      // from the much longer generation/review budget.
      send({ type: "status", status: "processing" });
      heartbeat = setInterval(() => send({ type: "status", status: "processing" }), 15_000);
      heartbeat.unref?.();
      void responseStream.run({
        publish(text) {
          if (lastText === text) return;
          lastText = text;
          send({ type: "text", text });
        },
      }, async () => {
        try {
          const response = await execute();
          const body: unknown = await response.json();
          if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Invalid collaboration receipt");
          send({ type: "done", status: response.status, body });
        } catch {
          // Execution handlers own detailed logging and recoverable receipts.
          send({ type: "done", status: 500, body: { error: "AI_REQUEST_FAILED", message: "AI 组员暂时无法完成回复，请稍后重试。" } });
        } finally {
          clearInterval(heartbeat);
          if (connected) {
            connected = false;
            controller.close();
          }
        }
      });
    },
    cancel() { connected = false; clearInterval(heartbeat); },
  });
  return new Response(stream, { headers: {
    "Content-Type": "application/x-ndjson; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Accel-Buffering": "no",
  } });
}
