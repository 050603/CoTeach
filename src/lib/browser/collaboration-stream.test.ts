import { afterEach, expect, it, vi } from 'vitest';
import { fetchCollaborationStream } from './collaboration-stream';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
const encode = (event: unknown) => new TextEncoder().encode(`${JSON.stringify(event)}\n`);

it('delivers text before the durable receipt and preserves the final HTTP result', async () => {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(value) { controller = value; } });
  const network = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(body, { headers: { 'Content-Type': 'application/x-ndjson' } }));
  vi.stubGlobal('fetch', network);
  let received!: () => void;
  const firstText = new Promise<void>(resolve => { received = resolve; });
  const onText = vi.fn(() => received());
  let finished = false;
  const result = fetchCollaborationStream('/api/ai', { method: 'POST' }, { timeoutMs: 10_000, onText })
    .then(response => { finished = true; return response; });
  controller.enqueue(encode({ type: 'text', text: '**正在回答**' }));
  await firstText;
  expect(onText).toHaveBeenCalledWith('**正在回答**');
  expect(finished).toBe(false);
  expect(new Headers(network.mock.calls[0]?.[1]?.headers).get('Accept')).toBe('application/x-ndjson');
  controller.enqueue(encode({ type: 'done', status: 409, body: { status: 'cancelled' } }));
  controller.close();
  const response = await result;
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ status: 'cancelled' });
});

it('decodes split UTF-8 characters, multiple events and a final line without newline', async () => {
  const bytes = new TextEncoder().encode(`${JSON.stringify({ type: 'text', text: '墨迹🌱\n“引号”' })}\n`
    + JSON.stringify({ type: 'done', status: 200, body: { result: { message: '完成' } } }));
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({ start(controller) {
    for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
    controller.close();
  } }), { headers: { 'Content-Type': 'application/x-ndjson' } })));
  const onText = vi.fn();
  const response = await fetchCollaborationStream('/api/ai', {}, { timeoutMs: 10_000, onText });
  expect(onText).toHaveBeenCalledExactlyOnceWith('墨迹🌱\n“引号”');
  expect(await response.json()).toEqual({ result: { message: '完成' } });
});

it('clears incomplete text rather than treating an EOF as successful completion', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(encode({ type: 'text', text: '未完成' }),
    { headers: { 'Content-Type': 'application/x-ndjson' } })));
  const onText = vi.fn();
  await expect(fetchCollaborationStream('/api/ai', {}, { timeoutMs: 10_000, onText })).rejects.toThrow('连接中断');
  expect(onText.mock.calls.map(([text]) => text)).toEqual(['未完成', '']);
});

it('bounds a hung stream and cancels delivery while leaving receipt recovery to its caller', async () => {
  vi.useFakeTimers();
  const cancel = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({ cancel }),
    { headers: { 'Content-Type': 'application/x-ndjson' } })));
  const onText = vi.fn();
  const result = fetchCollaborationStream('/api/ai', {}, { timeoutMs: 1000, onText });
  const failed = expect(result).rejects.toThrow('暂未确认');
  await vi.advanceTimersByTimeAsync(1000);
  await failed;
  expect(cancel).toHaveBeenCalledOnce();
  expect(onText).toHaveBeenLastCalledWith('');
  expect(vi.getTimerCount()).toBe(0);
});

it('accepts a normal JSON receipt from an early authorization failure', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'FORBIDDEN' }, { status: 403 })));
  const onText = vi.fn();
  const response = await fetchCollaborationStream('/api/ai', {}, { timeoutMs: 10_000, onText });
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: 'FORBIDDEN' });
  expect(onText).not.toHaveBeenCalled();
});
