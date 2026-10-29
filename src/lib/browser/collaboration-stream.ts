/** Read live text separately from the durable completion receipt. A dropped
 * stream is an unknown outcome: callers must query the same request ID. */
export async function fetchCollaborationStream(
  url: string,
  init: RequestInit,
  options: { timeoutMs: number; onText: (text: string) => void },
): Promise<Response> {
  const controller = new AbortController();
  const startedAt = Date.now();
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/x-ndjson');
  let rejectAbort: (reason: unknown) => void = () => undefined;
  const cancelled = new Promise<never>((_, reject) => { rejectAbort = reject; });
  const abort = () => {
    const reason = init.signal?.reason ?? new DOMException('Aborted', 'AbortError');
    controller.abort(reason);
    rejectAbort(reason);
  };
  init.signal?.addEventListener('abort', abort, { once: true });
  const timeout = () => {
    const reason = new TypeError('暂未确认 AI 回答，请查询已保存的结果。');
    controller.abort(reason);
    rejectAbort(reason);
  };
  let timer = setTimeout(timeout, Math.min(8_000, options.timeoutMs));
  if (init.signal?.aborted) abort();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    return await Promise.race([
      (async () => {
        controller.signal.throwIfAborted();
        const response = await fetch(url, { ...init, headers, signal: controller.signal });
        controller.signal.throwIfAborted();
        if (!response.headers.get('content-type')?.includes('application/x-ndjson')) {
          const body = await response.arrayBuffer();
          controller.signal.throwIfAborted();
          return new Response(response.status === 204 ? null : body, { status: response.status, headers: response.headers });
        }
        clearTimeout(timer);
        timer = setTimeout(timeout, Math.max(0, options.timeoutMs - (Date.now() - startedAt)));
        if (!response.ok || !response.body) throw new TypeError('AI 回答连接未完成。');
        reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        const consume = (line: string): Response | undefined => {
          if (!line.trim()) return;
          const event = JSON.parse(line) as { type?: unknown; text?: unknown; status?: unknown; body?: unknown };
          if (event.type === 'text' && typeof event.text === 'string') {
            options.onText(event.text);
          } else if (event.type === 'done' && typeof event.status === 'number'
            && event.status >= 200 && event.status <= 599 && event.body && typeof event.body === 'object') {
            return Response.json(event.body, { status: event.status });
          }
        };
        while (true) {
          const { done, value } = await reader.read();
          controller.signal.throwIfAborted();
          buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            const completed = consume(line);
            if (completed) return completed;
          }
          if (done) {
            const completed = consume(buffer);
            if (completed) return completed;
            throw new TypeError('AI 回答连接中断，请查询已保存的结果。');
          }
        }
      })(),
      cancelled,
    ]);
  } catch (error) {
    options.onText('');
    throw error;
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener('abort', abort);
    // Cancelling delivery must not cancel the server-owned AI execution.
    if (reader) { void reader.cancel().catch(() => undefined); }
  }
}
