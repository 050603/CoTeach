import { afterEach, expect, it, vi } from 'vitest';
import { patchHtmlForIframe } from './iframe';
import { bindInteractiveState } from './interactive-state-compiler';

type Snapshot = Record<string, unknown>;
type Hooks = { capture(): Snapshot; restore(value: Snapshot): void };

afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); });

function activity(html = '', mode: 'legacy' | 'learner' | 'compiled' = 'legacy') {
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
  doc.documentElement.innerHTML = mode === 'compiled'
    ? patchHtmlForIframe(bindInteractiveState(html), { executionPolicy: 'learner-paced-v1', activityLifecycle: 'player-managed-v1' })
    : patchHtmlForIframe(html, mode === 'learner' ? { executionPolicy: 'learner-paced-v1' } : {});
  for (const script of doc.querySelectorAll('script[data-iframe-interaction-sync],script[data-fixture]')) {
    new Function('window', 'document', script.textContent!)(frame, doc);
  }
  const api = (frame as unknown as { __maicSync: { register(hooks: Hooks): boolean; changed(): void } }).__maicSync;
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
  api.changed(); flush();
  expect(sent).toEqual([{ one: { pressed: 'false', hidden: false }, two: { pressed: 'true', hidden: true } }]);
  first.setAttribute('aria-pressed', 'true');
  apply(sent[0]!, frame); expect(first.getAttribute('aria-pressed')).toBe('true');
  apply(sent[0]!); apply(sent[0]!); flush();
  expect(first.getAttribute('aria-pressed')).toBe('false');
  expect(clicked).not.toHaveBeenCalled();
  expect(sent).toHaveLength(1);
});

it('preserves progress, drag origin, unsaved edits and previous execution results as one silent snapshot', () => {
  const { api, apply, sent, doc, flush } = activity('<textarea data-sync="source"></textarea><button>运行</button>');
  const model = { progress: 3, origin: { x: -1 }, edit: 'print(4)', output: '3' };
  const packet = { __maicSnapshot: { version: 1, value: structuredClone(model) } };
  let current: Snapshot = structuredClone(model);
  const restore = vi.fn((snapshot: Snapshot) => { current = snapshot; api.changed(); });
  doc.querySelector('textarea')!.value = 'not part of explicit snapshot';
  const hooks = { capture: () => current, restore };
  api.register(hooks);
  flush(); expect(sent).toEqual([packet]);
  current = { progress: 0 }; api.changed(); flush();
  apply(packet); apply(packet); flush();
  expect(restore).toHaveBeenCalledOnce(); expect(current).toEqual(model); expect(sent).toHaveLength(2);
  current.progress = 0; api.changed(); flush(); apply(packet); flush();
  expect(restore).toHaveBeenCalledTimes(2); expect(current).toEqual(model);
  expect(packet.__maicSnapshot.value.progress).toBe(3);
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

it('discovers only bounded classroom variables without copying private, hidden or free-form fields', () => {
  const { api, sent, flush, apply, doc } = activity(
    '<input type="range" id="scale" value="32"><select data-var="view"><option>near</option><option>far</option></select>' +
    '<input type="number" name="api-key" value="100"><input type="text" name="notes" value="notes"><textarea id="answer">private</textarea>' +
    '<input type="file" name="image"><input type="hidden" id="id" value="42"><input type="range" hidden id="other">', 'learner');
  api.changed(); flush();
  expect(sent).toEqual([{ scale: { value: '32' }, view: { value: 'near' } }]);
  apply({ scale: { value: '45' }, view: { value: 'far' }, answer: { value: 'changed' } });
  flush();
  expect(doc.querySelector('textarea')!.value).toBe('private');
  expect(doc.querySelector('select')!.value).toBe('far');
  expect(doc.querySelector('input')!.value).toBe('45');
  expect(sent).toHaveLength(1);
});

it('preserves an explicit opt-in list and leaves unmarked fields in other documents alone', () => {
  const explicit = activity('<input id="speed" type="range"><input data-sync="note" value="value">', 'learner');
  explicit.api.changed(); explicit.flush();
  expect(explicit.sent).toEqual([{ note: { value: 'value' } }]);
  const legacy = activity('<input id="speed" type="range">');
  legacy.api.changed(); legacy.flush();
  expect(legacy.sent).toEqual([]);
});

it('restores the selected radio once, without notifying its unselected peers or repeating a student action', () => {
  const { api, doc, sent, apply, flush } = activity(
    '<input type="radio" name="path" value="left"><input type="radio" name="path" value="right" checked>', 'learner');
  const [left, right] = Array.from(doc.querySelectorAll('input'));
  const changed = vi.fn();
  doc.addEventListener('change', e => changed(e.target));
  api.changed(); flush();
  left!.checked = true;
  apply(sent[0]!); apply(sent[0]!); flush();
  expect(right!.checked).toBe(true);
  expect(left!.checked).toBe(false);
  expect(changed).toHaveBeenCalledExactlyOnceWith(right);
  expect(sent).toHaveLength(1);
});

it('rebinds a second field replaced by a redraw while the first field is applied', () => {
  const { doc, apply, flush, sent } = activity('<input type="range" id="x"><input type="range" id="y">', 'learner');
  doc.querySelector('input')!.oninput = () => { doc.querySelector('#y')!.outerHTML = '<input type="range" id="y">'; };
  apply({ x: { value: '5' }, y: { value: '60' } }); flush();
  expect(Array.from(doc.querySelectorAll('input'), el => el.value)).toEqual(['5', '60']);
  expect(sent).toEqual([]);
});

it('applies only a dedicated classroom reset and never passes it through as completion or a second broadcast', () => {
  const { doc, apply, frame, flush, sent } = activity(
    '<input type="range" id="x"><button type="button" data-activity-reset>Reset</button>', 'learner');
  const count = vi.fn();
  doc.querySelector('button')!.onclick = () => {
    count();
    (frame as unknown as { __maicActivity: { reset: () => void } }).__maicActivity.reset();
  };
  apply({ x: { value: '32' } });
  expect(count).not.toHaveBeenCalled();
  const packet = { __maicReset: true, x: { value: '50' } };
  apply(packet, frame);
  expect(count).not.toHaveBeenCalled();
  apply(packet); apply(packet); flush();
  expect(count).toHaveBeenCalledOnce();
  expect(sent).toEqual([]);
  expect(vi.mocked(frame.parent.postMessage).mock.calls.some(([m]) => ['activity-complete', 'activity-reset', 'learner-action'].includes(m.kind))).toBe(false);
  doc.querySelector('button')!.setAttribute('data-activity-complete', '');
  apply({ ...packet, x: { value: '77' } });
  expect(count).toHaveBeenCalledOnce();
});

it('restores an old unwrapped mount draft without echoing the projection', () => {
  const { frame, apply, sent, flush } = activity('<script>maic.mount({point:1}, draw)</script>', 'learner');
  const model = (frame as unknown as { maic: { mount(v: Snapshot, draw: (v: Snapshot) => void): void; set(v: Snapshot): void } }).maic;
  const draw = vi.fn();
  model.mount({ point: 1 }, draw); flush();
  model.set({ point: 2 }); flush();
  expect(sent).toHaveLength(2);
  apply(sent[0]!); flush();
  expect(draw).toHaveBeenLastCalledWith({ point: 1 });
  expect(sent).toHaveLength(2);
});

function mount(html: string) {
  const { frame, doc, sent, apply, flush } = activity(html, 'compiled');
  doc.dispatchEvent(new frame.Event('DOMContentLoaded'));
  flush();
  const choose = (id: string, value: string) => {
    const el = doc.getElementById(id) as HTMLSelectElement;
    el.value = value;
    el.dispatchEvent(new frame.Event('change', { bubbles: true }));
    flush();
  };
  return { doc, sent, choose, apply, flush, view: () => doc.querySelector('output')!.textContent };
}

const inventory = `<select id="shelf"><option>A</option><option>B</option></select>
<select id="product"><option>book</option><option>cup</option><option>box</option></select><output></output>
<script data-fixture>
document.addEventListener('DOMContentLoaded', () => {
 const shelf = document.getElementById('shelf'), product = document.getElementById('product');
 const labels = ['A','B'], initial = ['book', 'book'];
 let items = initial.slice(), current = 0;
 function show() {
   product.value = items[current];
   document.querySelector('output').textContent = items.join('/') + '@' + current;
 }
 shelf.addEventListener('change', () => { current = labels.indexOf(shelf.value); show(); });
 product.addEventListener('change', () => { items[current] = product.value; show(); });
 show();
});
</script>`;

it('recovers all indexed edits at once on a fresh receiver without replaying actions, and remains editable', () => {
  expect(bindInteractiveState(bindInteractiveState(inventory))).toEqual(bindInteractiveState(inventory));
  const sender = mount(inventory);
  sender.choose('product', 'cup'); sender.choose('shelf', 'B'); sender.choose('product', 'box');
  const final = sender.sent.at(-1)!;
  expect(final).toHaveProperty('__maicSnapshot');
  expect(JSON.stringify(final)).not.toMatch(/cup|box|shelf|product/);
  const receiver = mount(inventory);
  receiver.sent.length = 0;
  const action = vi.fn();
  for (const type of ['click', 'change', 'input', 'sync-apply']) receiver.doc.addEventListener(type, action);
  receiver.apply(final);
  receiver.flush();
  expect(receiver.view()).toBe('cup/box@1');
  expect(receiver.doc.querySelector('select')!.value).toEqual('B');
  expect(receiver.sent).toEqual([]); expect(action).not.toHaveBeenCalled();
  receiver.choose('product', 'book'); expect(receiver.view()).toBe('cup/book@1');
});

it('rejects invalid or partial indexes before altering a single selection', () => {
  const target = mount(inventory);
  for (const indexes of [[1], [1, 1, 1, 1, 4], [1, 1, -1, 1, 0], [1, 2, 1, 1, 'book']]) {
    target.apply({ __maicSnapshot: { version: 1, value: { indexes } } });
    expect(target.view()).toBe('book/book@0');
    expect(target.doc.querySelector('select')!.selectedIndex).toBe(0);
  }
});

it('leaves explicit adapters, unknown write paths, non-drawing actions and malformed documents alone', () => {
  for (const candidate of [
    inventory.replace('<select', '<select data-sync="s"'),
    inventory.replace('show();', 'window.__maicSync.changed(); show();'),
    inventory.replace('function show()', 'function show('),
    inventory.replace('items[current] = product.value', 'items[current] = Math.random()'),
    inventory.replace('function show() {', 'function show() { document.querySelector("button").click();'),
    inventory.replace('function show() {', 'function run() { fetch("/"); } function show() { run();'),
    inventory.replaceAll('product', 'apiKey'),
    '<!-- ' + inventory + ' -->',
  ]) expect(bindInteractiveState(candidate)).toBe(candidate);
  const privateEditor = mount('<textarea>personal work</textarea>' + inventory);
  privateEditor.choose('product', 'box');
  expect(privateEditor.sent.at(-1)).not.toHaveProperty('__maicSnapshot');
  expect(JSON.stringify(privateEditor.sent)).not.toContain('personal work');
});
