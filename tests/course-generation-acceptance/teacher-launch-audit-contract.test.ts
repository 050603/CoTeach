import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { fingerprintAuditContract, renderedAuditInputFingerprint } from './teacher-launch-audit-contract';

it('retains a painted-result audit after compiler-only changes and invalidates real font/player changes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'teacher-audit-contract-'));
  const files = ['player.ts', 'font.woff2', 'compiler.ts'].map(name => path.join(root, name));
  try {
    await Promise.all(files.map(file => writeFile(file, path.basename(file))));
    const snapshot = () => fingerprintAuditContract({ browserFiles: [files[0]!], fontFiles: [files[1]!], compilerFiles: [files[2]!], browserIdentity: { version: '1', viewport: [1000, 562] } });
    const first = await snapshot(); await writeFile(files[2]!, 'fixed compiler'); const compiled = await snapshot();
    expect(compiled.browser.fingerprint).toBe(first.browser.fingerprint); expect(compiled.compiler.fingerprint).not.toBe(first.compiler.fingerprint);
    await writeFile(files[1]!, 'changed actual glyphs'); const fonts = await snapshot(); expect(fonts.browser.fingerprint).not.toBe(first.browser.fingerprint);
    await writeFile(files[0]!, 'changed CSS or visibility audit'); expect((await snapshot()).browser.fingerprint).not.toBe(fonts.browser.fingerprint);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('changes the render identity for canvas, HTML, CSS, beats and host dimensions while ignoring nonpainted metadata', () => {
  const result = { scenes: [{ id: 's', outlineId: 'p', content: { type: 'slide', canvas: { elements: ['complete'] } },
    teachingAnimations: [{ htmlScene: { html: '<b>source</b>', css: 'b{color:red}' }, beats: [{ durationMs: 1000 }], width: 1000 }] }], quality: 'needs-review' };
  const first = renderedAuditInputFingerprint(result);
  const metadataOnly = { ...result, quality: 'still-needs-review' };
  expect(renderedAuditInputFingerprint(metadataOnly)).toBe(first);
  for (const mutate of [
    (copy: typeof result) => { copy.scenes[0]!.content.canvas.elements[0] = 'changed picture'; },
    (copy: typeof result) => { copy.scenes[0]!.teachingAnimations[0]!.htmlScene.html = '<b>changed fact</b>'; },
    (copy: typeof result) => { copy.scenes[0]!.teachingAnimations[0]!.htmlScene.css = 'b{display:none}'; },
    (copy: typeof result) => { copy.scenes[0]!.teachingAnimations[0]!.beats[0]!.durationMs = 2000; },
    (copy: typeof result) => { copy.scenes[0]!.teachingAnimations[0]!.width = 700; },
  ]) { const copy = structuredClone(result); mutate(copy); expect(renderedAuditInputFingerprint(copy)).not.toBe(first); }
});

it('restores completed per-resource audits after restart and never reuses incomplete evidence', async () => {
  const { cachedRenderResourceAudit } = await import('./teacher-launch-audit-contract');
  const root = await mkdtemp(path.join(tmpdir(), 'teacher-resource-audit-')); const file = path.join(root, 'audit.json');
  let calls = 0; const inspect = async () => ({ status: 'checked', framesChecked: ++calls * 6237 });
  const identity = { revision: 'same-fonts-player-css', input: { html: '<p>source</p>', css: 'p{}', beats: [0, 1], container: [1162, 714] } };
  try {
    expect((await cachedRenderResourceAudit(file, identity, inspect)).framesChecked).toBe(6237);
    expect((await cachedRenderResourceAudit(file, identity, inspect)).framesChecked).toBe(6237); expect(calls).toBe(1);
    await cachedRenderResourceAudit(file, { ...identity, revision: 'new-fonts' }, inspect); expect(calls).toBe(2);
    const partial = path.join(root, 'partial.json'); const unavailable = async () => ({ status: 'unavailable', framesChecked: ++calls });
    await cachedRenderResourceAudit(partial, identity, unavailable); await cachedRenderResourceAudit(partial, identity, unavailable); expect(calls).toBe(4);
  } finally { await rm(root, { recursive: true, force: true }); }
});
