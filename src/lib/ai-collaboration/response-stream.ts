import { AsyncLocalStorage } from "node:async_hooks";

type CollaborationEvent =
  | { type: "text"; text: string }
  | { type: "status"; status: "processing" }
  | { type: "done"; status: number; body: object };

const responseStream = new AsyncLocalStorage<{ publish: (text: string) => void }>();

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
export function streamCollaborationResponse(execute: () => Promise<Response>): Response {
  const encoder = new TextEncoder();
  let connected = true;
  let lastText: string | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: CollaborationEvent) => {
        if (!connected) return;
        try { controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`)); }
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
