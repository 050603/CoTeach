// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { invalidatingEditor } from './interactive-editor-invalidation';
import { guardEditorRestore } from './interactive-runtime-repair';

const change = 'view.on("change", function () { model.text = view.getValue().slice(0, 50); model.output = null; draw(); })';

it('recognizes only direct invalidation on a matching editor and model', () => {
  expect(invalidatingEditor(change)).toBe('view');
  expect(invalidatingEditor(change.replace('.slice(0, 50)', ''))).toBe('view');
  for (const altered of [change.replace('view.getValue', 'other.getValue'), change.replace('model.output', 'other.output'),
    change.replace('model.output', 'model.text'), change.replace('function ()', 'function (event)'),
    change.replace('draw()', 'draw(arguments)'), change.replace('null', 'compute()')]) {
    expect(invalidatingEditor(altered)).toBeUndefined();
  }
});

it('keeps the restored result and continues invalidating after a learner edit', () => {
  const doc = '<script>const view = CodeMirror.fromTextArea(node); window.__maicSync.register({}); ' + change + ';</script>';
  const recovered = guardEditorRestore(doc);
  expect(guardEditorRestore(recovered)).toBe(recovered);
  const model = { text: 'first', output: 'saved' };
  const api = { restoring: true, register: vi.fn() };
  const on = vi.fn(), draw = vi.fn();
  const view = { on, getValue: () => 'updated' };
  new Function('window', 'CodeMirror', 'node', 'model', 'draw', recovered.slice(8, -9))(
    { __maicSync: api }, { fromTextArea: () => view }, {}, model, draw);
  const handler = on.mock.calls[0][1];
  handler(view, { origin: 'setValue' });
  expect(model.output).toBe('saved');
  expect(draw).not.toHaveBeenCalled();
  api.restoring = false;
  handler(view, { origin: 'setValue' });
  expect(model).toEqual({ text: 'updated', output: null });
  expect(draw).toHaveBeenCalledOnce();
});
