import { afterEach, expect, it, vi } from 'vitest';
import { patchHtmlForIframe } from './iframe';

type Snapshot = Record<string, unknown>;
type Hooks = { capture(): Snapshot; restore(value: Snapshot): void };

afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); });

function activity(html = '') {
  const iframe = document.createElement('iframe');
  document.body.append(iframe);
  const frame = iframe.contentDocument!.defaultView!;
  const doc = frame.document;
  const sent: Snapshot[] = [];
  vi.spyOn(frame.parent, 'postMessage').mockImplementation((message) => {
    if (message.kind === 'state-broadcast') sent.push(message.state);
  });
  const raf: FrameRequestCallback[] = [];
  vi.spyOn(frame, 'requestAnimationFrame').mockImplementation(callback => raf.push(callback));
  const flush = () => raf.splice(0).forEach(callback => callback(0));
  doc.documentElement.innerHTML = patchHtmlForIframe(html);
  const code = doc.querySelector('script[data-iframe-interaction-sync]')!.textContent!;
  new Function('window', 'document', code)(frame, doc);
  const api = (frame as unknown as { __maicSync: { registered: boolean; restoring: boolean; register(hooks: Hooks): boolean; changed(): void } }).__maicSync;
  const apply = (state: Snapshot, source = frame.parent) => frame.dispatchEvent(new frame.MessageEvent('message', { source,
    data: { __maicInteractive: true, kind: 'apply-state', state } }));
  return { frame, doc, api, sent, apply, flush };
}

it('retains ARIA button selection and visibility without clicking, leaking undeclared feedback or echoing replay', () => {
  const { frame, doc, api, apply, flush, sent } = activity(
    '<button data-sync="one" aria-pressed="false">甲</button><button data-sync="two" aria-pressed="true" hidden>乙</button>' +
    '<output id="answer" data-maic-feedback hidden>隐含答案</output><input data-sync="login" type="password" value="pass">');
  const clicked = vi.fn();
  doc.addEventListener('click', clicked);
  const first = doc.querySelector('button')!;
  const legacy = vi.fn();
  frame.addEventListener('message', e => { if (e.data.type === 'sync-apply') legacy(e.data.state); });
  api.changed(); flush();
  expect(sent).toEqual([{ one: { pressed: 'false', hidden: false }, two: { pressed: 'true', hidden: true } }]);
  first.setAttribute('aria-pressed', 'true');
  apply(sent[0]!, frame); expect(first.getAttribute('aria-pressed')).toBe('true');
  apply(sent[0]!); apply(sent[0]!); flush();
  expect(first.getAttribute('aria-pressed')).toBe('false');
  expect(legacy).toHaveBeenCalledOnce(); expect(clicked).not.toHaveBeenCalled(); expect(sent).toHaveLength(1);
});

it('preserves progress, drag origin, unsaved edits and previous execution results as one silent snapshot', () => {
  const { frame, api, apply, sent, doc, flush } = activity('<textarea data-sync="source"></textarea><button>运行</button>');
  const model = { progress: 3, origin: { k: 0, b: -1 }, current: { k: 2, b: 3 }, edit: 'print(4)', output: '3', trace: [1, 3], feedback: '已修改' };
  const packet = { __maicSnapshot: { version: 1, value: structuredClone(model) } };
  let current: Snapshot = structuredClone(model);
  const restore = vi.fn((snapshot: Snapshot) => { current = snapshot; api.changed(); });
  const run = vi.fn();
  for (const type of ['change', 'click', 'input', 'sync-apply']) frame.addEventListener(type, run);
  doc.querySelector('textarea')!.value = 'not part of explicit snapshot';
  const hooks = { capture: () => current, restore };
  expect(api.register(hooks)).toBe(true); expect(api.register(hooks)).toBe(false);
  expect(api.registered).toBe(true); flush(); expect(sent).toEqual([packet]);
  current = { progress: 0 }; api.changed(); flush();
  apply(packet); apply(packet); flush();
  expect(restore).toHaveBeenCalledOnce(); expect(current).toEqual(model); expect(sent).toHaveLength(2);
  current.progress = 0; api.changed(); flush(); apply(packet); flush();
  expect(restore).toHaveBeenCalledTimes(2); expect(current).toEqual(model);
  expect(packet.__maicSnapshot.value.progress).toBe(3); expect(run).not.toHaveBeenCalled();
});

it('queues only the newest valid snapshot while the page initializes and restores before its initial broadcast', () => {
  const { api, apply, flush, sent } = activity();
  let current: Snapshot = { ready: false };
  apply({ __maicSnapshot: { version: 1, value: { n: 1 } } });
  apply({ __maicSnapshot: { version: 1, value: { n: 2 } } });
  api.register({ capture: () => current, restore: next => { current = next; } });
  api.changed(); flush(); expect(current).toEqual({ n: 2 }); expect(sent).toEqual([]);
});

it('drops empty, unsafe, lossy and oversize snapshots on capture and restore, then accepts the next valid one', () => {
  const { api, apply, flush, sent } = activity('<button data-sync="run">运行</button>');
  api.changed(); flush(); expect(sent).toEqual([]);
  let value: Snapshot = {};
  const restore = vi.fn();
  api.register({ capture: () => value, restore });
  const cycle: Snapshot = {}; cycle.ref = cycle;
  for (value of [{}, cycle, { invalid: NaN }, { nested: [undefined] }, { hidden: () => 1 }, { text: '汉'.repeat(11000) },
    { entries: Array(2001).fill(1) }, { at: new Date() }, JSON.parse('{"__proto__":{"n":1}}')]) {
    api.changed(); flush(); apply({ __maicSnapshot: { version: 1, value } });
  }
  expect(sent).toEqual([]); expect(restore).not.toHaveBeenCalled();
  value = { done: false }; api.changed(); flush();
  expect(sent).toEqual([{ __maicSnapshot: { version: 1, value } }]);
});

it('coalesces edits when the animation frame is suspended, without a late duplicate', () => {
  const { frame, api, sent, flush } = activity();
  flush();
  const timers = vi.spyOn(frame, 'setTimeout');
  const cancel = vi.spyOn(frame, 'cancelAnimationFrame');
  let progress = 1;
  api.register({ capture: () => ({ progress }), restore: vi.fn() });
  progress = 2;
  api.changed();
  const fallback = timers.mock.calls.find(([, delay]) => delay === 120)?.[0] as () => void;
  expect(fallback).toBeTypeOf('function');
  fallback();
  expect(cancel).toHaveBeenCalledOnce();
  expect(sent).toEqual([{ __maicSnapshot: { version: 1, value: { progress: 2 } } }]);
  flush();
  expect(sent).toHaveLength(1);
});

it('marks programmatic writes only while restoring or handling the reset click', () => {
  const { api, apply, doc } = activity('<button data-activity-reset>Reset</button>');
  const observations: boolean[] = [];
  api.register({ capture: () => ({ x: 1 }), restore: () => { observations.push(api.restoring); } });
  doc.querySelector('button')!.onclick = () => { observations.push(api.restoring); };
  apply({ __maicSnapshot: { version: 1, value: { x: 2 } } });
  observations.push(api.restoring);
  doc.querySelector('button')!.click();
  observations.push(api.restoring);
  expect(observations).toEqual([true, false, true, false]);
});
