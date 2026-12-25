import { describe, expect, it, vi } from 'vitest';
import type { SceneOutline, GeneratedInteractiveContent } from '../types/generation';
import { applyInteractivePatch, guardEditorRestore, verifyInteractiveDraft } from './interactive-runtime-repair';
import { localInteractiveAsset, type InteractiveAudit } from './interactive-browser-audit';

const html = '<html><body><input id="r" type="range"><button type="button" data-activity-reset>重置</button><button type="button" data-activity-complete>完成</button><script>update(r);draw(r);</script></body></html>';
const outline = { id: 'lesson', type: 'interactive', widgetType: 'simulation' } as SceneOutline;
const content: GeneratedInteractiveContent = { html, activityLifecycle: 'player-managed-v1', executionPolicy: 'learner-paced-v1', initialVisibleTargetIds: ['r'] };
const request = { content, outline, diagnostic: vi.fn(), actions: [] };
const result = (...errors: string[]): InteractiveAudit => ({
  status: 'checked', errors, ready: !errors.length, actions: 0, operated: !errors.length, reset: !errors.length,
});
const correction = JSON.stringify({ oldText: 'update(r)', newText: 'refresh(r)' });

describe('interactive draft execution', () => {
  it('never purchases review of a working page or a browser/environment failure', async () => {
    const patch = vi.fn();
    for (const check of [result(), { ...result('runtime missing'), status: 'unavailable' as const }]) {
      expect(await verifyInteractiveDraft({ ...request, patch, audit: async () => check })).toBe(content);
    }
    expect(patch).not.toHaveBeenCalled();
  });
  it('requires browser proof for markup built at mount time, preserving the draft when unavailable', async () => {
    const draft = { ...content, html: '<html><body><script>void 0</script></body></html>' };
    const patch = vi.fn(), config = { ...request, patch, content: draft, freeDesign: true };
    const unavailable = vi.fn().mockResolvedValue({ ...result(), status: 'unavailable' });
    await expect(verifyInteractiveDraft({ ...config, audit: unavailable }))
      .rejects.toMatchObject({ code: 'COURSE_GENERATION_INTERACTIVE_BROWSER_UNAVAILABLE' });
    expect(unavailable.mock.calls[0].at(-1)).toEqual(['r']);
    await expect(verifyInteractiveDraft({ ...config, audit: async () => result() }))
      .rejects.toMatchObject({ code: 'COURSE_GENERATION_INTERACTIVE_BROWSER_INVALID' });
    expect(patch).not.toHaveBeenCalled();
  });
  it('separates the advisory agency finding from repair eligibility and historical requests', async () => {
    const audit = vi.fn().mockResolvedValue({ ...result(), agencyConcern: 'preset' });
    const diagnostic = vi.fn(), patch = vi.fn();
    expect(await verifyInteractiveDraft({ ...request, diagnostic, audit, patch })).toBe(content);
    expect(diagnostic).not.toHaveBeenCalled();
    expect(await verifyInteractiveDraft({ ...request, diagnostic, audit, patch, learnerAgency: true })).toBe(content);
    expect(diagnostic).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('自主探索需复核'));
    expect(patch).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledTimes(2);
  });
  it('recognizes guided inspection as a useful alternative in current page reviews without buying a patch', async () => {
    const audit = vi.fn().mockResolvedValue({ ...result(), agencyConcern: 'steps' });
    const diagnostic = vi.fn(), patch = vi.fn();
    expect(await verifyInteractiveDraft({ ...request, diagnostic, audit, patch,
      learnerAgency: true, subjectExperience: true })).toBe(content);
    expect(audit).toHaveBeenCalledExactlyOnceWith(content, [], undefined, true, true);
    expect(diagnostic).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('在同一幅图上逐层看清'));
    expect(patch).not.toHaveBeenCalled();
  });
  it('uses browser evidence for free designs without purchasing a rewrite on failure', async () => {
    const patch = vi.fn(), diagnostic = vi.fn();
    const scene = { ...outline, widgetOutline: { controls: [{ type: 'draggable-card' }, { type: 'draggable-card' },
      { type: 'drop-target' }], keyVariables: [{ allowedValues: ['a', 'b'] }] } } as SceneOutline;
    const config = { ...request, outline: scene, freeDesign: true, subjectExperience: true, patch, diagnostic };
    await verifyInteractiveDraft({ ...config, audit: async () => ({ ...result(), graphicChanged: true }) });
    expect(diagnostic).not.toHaveBeenCalled();
    await verifyInteractiveDraft({ ...config, audit: async () => ({ ...result(), agencyConcern: 'preset' as const }) });
    expect(diagnostic).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('互动呈现需复核'));
    await expect(verifyInteractiveDraft({ ...config, audit: async () => result('mount failed') }))
      .rejects.toMatchObject({ runtimeIssues: ['mount failed'] });
    expect(patch).not.toHaveBeenCalled();
  });
  it('flags a single replaceable slot without treating composition or free inputs as presets', async () => {
    const diagnostic = vi.fn(), patch = vi.fn();
    const items = [{ type: 'draggable-card' }, { type: 'draggable-card' }];
    const slot = { type: 'drop-target' };
    const choices = { allowedValues: ['a', 'b'] };
    const review = async (controls: object[], keyVariables: object[], learnerAgency = true) => {
      const scene = { ...outline, widgetOutline: { controls, keyVariables } } as SceneOutline;
      expect(await verifyInteractiveDraft({ ...request, outline: scene, diagnostic, patch, learnerAgency,
        audit: async () => result() })).toBe(content);
    };
    await review([...items, slot], [choices], false);
    await review([...items, slot, slot], [choices]);
    await review([...items, { ...slot, capacity: 2 }], [choices]);
    await review([...items, slot], [choices, { min: 1, max: 5 }]);
    await review([...items, slot, { type: 'range' }], [choices]);
    expect(diagnostic).not.toHaveBeenCalled();
    await review([...items, slot], [choices, { fixedValue: 2 }]);
    expect(diagnostic).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('等同于单选'));
    expect(patch).not.toHaveBeenCalled();
  });
  const guarded = 'function render(x,y){if(x||y){const parts=[];parts.push(x);}return x||y?parts.join(" "):"";}';
  const scopeError = result('Uncaught ReferenceError: parts is not defined (about:srcdoc:93)');
  it('rechecks a shared array filled and read under the same guard before requesting a patch', async () => {
    const draft = { ...content, html: html.replace('draw(r);', guarded) };
    const audit = vi.fn().mockResolvedValueOnce(scopeError).mockResolvedValueOnce(result());
    const patch = vi.fn();
    const verified = await verifyInteractiveDraft({ ...request, content: draft, subjectExperience: true, audit, patch });
    expect(verified.html).toBe(draft.html.replace('if(x||y){const parts=[];', 'const parts=[];\nif(x||y){'));
    expect(patch).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledTimes(2);
    for (const check of [{ ...result(), reset: false }, { ...result(), syncReplay: 'mismatch' }]) {
      audit.mockResolvedValueOnce(scopeError).mockResolvedValueOnce(check);
      await expect(verifyInteractiveDraft({ ...request, content: draft, subjectExperience: true, audit }))
        .rejects.toMatchObject({ runtimeIssues: scopeError.errors });
    }
  });
  it.each([guarded.replace('[]', '[getValue()]'), guarded.replace('return x||y', 'return y'),
    guarded.replace('parts.push(x);', 'parts.push(x);other(parts);'), guarded + 'function b(){return parts;}',
    guarded.replace('return x||y?', 'return ()=>x||y?')])('leaves ambiguous scopes intact: %s', async body => {
    const draft = { ...content, html: html.replace('draw(r);', body) };
    const audit = vi.fn().mockResolvedValue(scopeError);
    await expect(verifyInteractiveDraft({ ...request, content: draft, subjectExperience: true, audit }))
      .rejects.toMatchObject({ runtimeIssues: scopeError.errors });
    expect(audit).toHaveBeenCalledOnce();
  });
  it('validates an isolated stray clear locally without purchasing a model patch', async () => {
    const draft = { ...content, html: html.replace('draw(r);', 'function draw(){ghost.value = null; refresh(r);}') };
    const patch = vi.fn();
    const audit = vi.fn().mockResolvedValueOnce(result('Uncaught ReferenceError: ghost is not defined (about:srcdoc:57)'))
      .mockResolvedValueOnce(result());
    const verified = await verifyInteractiveDraft({ ...request, content: draft, audit, patch });
    expect(verified.html).toBe(draft.html.replace('ghost.value = null;', ''));
    expect(patch).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledTimes(2);
  });
  it.each(['ghost.value = 0;', 'ghost.value = compute();', 'if (r) ghost.value = null;',
    'const ghost = r; ghost.value = null;', 'ghost.value = null; update(ghost);', 'obj.ghost.value = null;'])(
    'never drops meaningful state or control flow: %s', async assignment => {
      const draft = { ...content, html: html.replace('draw(r);', 'function draw(){' + assignment + '}') };
      const audit = vi.fn().mockResolvedValue(result('ReferenceError: ghost is not defined'));
      await expect(verifyInteractiveDraft({ ...request, content: draft, audit })).rejects.toMatchObject({
        code: 'COURSE_GENERATION_INTERACTIVE_BROWSER_INVALID',
      });
      expect(audit).toHaveBeenCalledOnce();
    });
  it('stops after a single scoped script fix even if it removed only part of the errors', async () => {
    const audit = vi.fn().mockResolvedValueOnce(result('a', 'b')).mockResolvedValueOnce(result('b'));
    const patch = vi.fn().mockResolvedValue(correction);
    await expect(verifyInteractiveDraft({ ...request, audit, patch })).rejects.toMatchObject({ runtimeIssues: ['a', 'b'] });
    expect(content.html).toBe(html);
    expect(patch).toHaveBeenCalledOnce();
  });
  it.each(['initial-view', 'binding'])('does not pay for speculative %s repairs', async failure => {
    const patch = vi.fn();
    await expect(verifyInteractiveDraft({ ...request, patch,
      audit: async () => ({ ...result(failure), scriptPatchEligible: false }),
    })).rejects.toMatchObject({ runtimeIssues: [failure] });
    expect(patch).not.toHaveBeenCalled();
  });
  it('preserves a usable original with an inconclusive observation and reports a diagnostic', async () => {
    const patch = vi.fn(), diagnostic = vi.fn();
    const checked = await verifyInteractiveDraft({ ...request, patch, diagnostic,
      audit: async () => ({ ...result(), staleGraphic: true, diagnostics: ['核对变化'] }),
    });
    expect(checked).toBe(content);
    expect(diagnostic).toHaveBeenCalledWith(expect.stringContaining('核对变化'));
    expect(patch).not.toHaveBeenCalled();
  });
  it.each([result('new'), result('a', 'b'), { ...result(), status: 'unavailable' as const }])('retains a failed repair without a blind retry', async second => {
    const audit = vi.fn().mockResolvedValueOnce(result('a', 'b')).mockResolvedValueOnce(second);
    const patch = vi.fn().mockResolvedValue(correction);
    await expect(verifyInteractiveDraft({ ...request, audit, patch })).rejects.toMatchObject({
      code: 'COURSE_GENERATION_INTERACTIVE_BROWSER_INVALID', stage: 'content', artifactId: 'lesson',
    });
    expect(patch).toHaveBeenCalledOnce();
  });
  it('rejects ambiguous, out-of-script and teaching-value changes', () => {
    for (const [oldText, newText] of [['r', 'x'], ['重置', '移除'], ['update(r)', 'update(5)'], ['update(r)', '</script>'], ['absent', 'new']]) {
      expect(applyInteractivePatch(html, JSON.stringify({ oldText, newText }))).toBeUndefined();
    }
  });
  it('does not clear an error by removing an operation, altering a formula or replacing a caption', () => {
    const original = '<script>update(r); paint(x * y, "Total cost");</script>';
    for (const [oldText, newText] of [['update(r);', '/* update(r); */'], ['x * y', 'x / y'], ['Total cost', 'Total distance']]) {
      expect(applyInteractivePatch(original, JSON.stringify({ oldText, newText }))).toBeUndefined();
    }
  });
  it('only resolves the fixed local public runtime assets', () => {
    const asset = 'https://interactive-check.invalid/api/openmaic/interactive-runtime/three/0.160.0/';
    expect(localInteractiveAsset(asset + 'build/three.min.js')).toContain('node_modules/three/build/three.min.js');
    for (const path of ['private.js', 'examples/jsm/%2fetc.js', 'examples/jsm/../../../secret.js', 'build/three.min.js.json']) {
      expect(localInteractiveAsset(asset + path)).toBeUndefined();
    }
    expect(localInteractiveAsset('https://external.invalid/api/openmaic/interactive-runtime/three/0.160.0/build/three.min.js')).toBeUndefined();
  });
});

it('keeps editor snapshots while still invalidating results for a genuine edit', () => {
  const handler = 'ed.on("change",function (view) { invalidate(view.getValue()); });';
  const doc = '<script>const ed = CodeMirror.fromTextArea(node); window.__maicSync.register({}); ' + handler + '</script>';
  const updated = guardEditorRestore(doc);
  expect(updated).not.toBe(doc);
  expect(guardEditorRestore(updated)).toBe(updated);
  const invalidate = vi.fn();
  const api = { restoring: true, register: vi.fn() };
  const on = vi.fn();
  const editor = { on, getValue: () => 'current' };
  new Function('window', 'CodeMirror', 'node', 'invalidate', updated.slice(8, -9))(
    { __maicSync: api }, { fromTextArea: () => editor }, {}, invalidate);
  const change = on.mock.calls[0][1];
  change(editor, { origin: 'setValue' });
  expect(invalidate).not.toHaveBeenCalled();
  change(editor, { origin: '+input' });
  api.restoring = false;
  change(editor, { origin: 'setValue' });
  expect(invalidate).toHaveBeenCalledTimes(2);
  for (const body of ['other.on("change",function (view) { invalidate(view.getValue()); });',
    handler.replace('view)', 'view, meta)'), handler.replace('invalidate', 'log(); invalidate')]) {
    const original = doc.replace(handler, body);
    expect(guardEditorRestore(original)).toBe(original);
  }
});

it('checks the entry target after first paint even if a static placeholder existed', async () => {
  const patch = vi.fn();
  const audit = vi.fn().mockResolvedValue(result('Missing or ambiguous mounted teaching target: r'));
  await expect(verifyInteractiveDraft({ ...request, audit, patch, freeDesign: true, groundedDesign: true }))
    .rejects.toMatchObject({ code: 'COURSE_GENERATION_INTERACTIVE_BROWSER_INVALID' });
  expect(audit).toHaveBeenCalledTimes(1);
  expect(audit.mock.calls[0].at(-1)).toEqual(['r']);
  expect(patch).not.toHaveBeenCalled();
});
