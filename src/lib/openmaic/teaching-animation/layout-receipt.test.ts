import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readTeachingAnimationLayout, recordTeachingAnimationLayout, teachingAnimationAuditEnvironment } from './layout-receipt';
import type { TeachingAnimationCursor, TeachingAnimationResource } from './types';
const resource: TeachingAnimationResource = { kind: 'teaching-animation', version: 2, id: 'measured', title: '条件', question: '条件', rationale: '依据',
  visualIdea: '观察', sourceBasis: ['原资料'], manuscriptFingerprint: 'original', width: 1280, height: 720, layers: [], scene: { html: '<p data-node="p">条件</p>', css: 'p{font-size:24px}' },
  beats: [{ id: 'b', speechId: 'speech', speechAnchor: { quote: '条件' }, goal: '条件', explanation: '关系', durationMs: 1000, poses: [], states: [{ nodeId: 'p' }] }],
  exit: { speechId: 'speech', speechAnchor: { quote: '返回' } } };
const cursor: TeachingAnimationCursor = { resource, beatIndex: 0, progress: .5, eventDurationMs: 1000 };
const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
const fonts = Object.assign(new EventTarget(), { status: 'loaded', size: 1 });
beforeEach(() => { Object.defineProperty(document, 'fonts', { configurable: true, value: fonts }); });
afterEach(() => {
  document.body.replaceChildren(); vi.restoreAllMocks();
  if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts); else Reflect.deleteProperty(document, 'fonts');
});
function fixture() {
  const host = document.createElement('div'); document.body.append(host); const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = '<style>p{font-size:24px}</style><p data-node="p">条件</p>';
  const rect = { x: 0, y: 0, width: 906, height: 516 } as DOMRect;
  vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(rect);
  return { host, root, rect };
}
it('accepts only an exact immutable player frame, returns a copy, and never trusts forged dataset diagnostics', () => {
  const { root, host } = fixture(); host.dataset.animationLayoutIssues = '[]'; expect(readTeachingAnimationLayout(root, cursor)).toBeUndefined();
  recordTeachingAnimationLayout(root, cursor, ['真实诊断']);
  expect(readTeachingAnimationLayout(root, structuredClone(cursor))).toEqual(['真实诊断']);
  readTeachingAnimationLayout(root, cursor)!.length = 0; expect(readTeachingAnimationLayout(root, cursor)).toEqual(['真实诊断']);
  expect(readTeachingAnimationLayout(root, { ...cursor, progress: .6 })).toBeUndefined();
  expect(readTeachingAnimationLayout(root, { ...cursor, eventDurationMs: 2000 })).toBeUndefined();
  expect(readTeachingAnimationLayout(root, { ...cursor, resource: { ...resource, scene: { ...resource.scene!, css: 'p{font-size:28px}' } } })).toBeUndefined();
});
it('rejects stale viewport, scroll and font evidence without waiting for React to render again', () => {
  const { root, rect, host } = fixture(); recordTeachingAnimationLayout(root, cursor, []);
  rect.width = 992; expect(readTeachingAnimationLayout(root, cursor)).toBeUndefined(); rect.width = 906;
  recordTeachingAnimationLayout(root, cursor, []); host.scrollTop = 2; expect(readTeachingAnimationLayout(root, cursor)).toBeUndefined();
  host.scrollTop = 0; recordTeachingAnimationLayout(root, cursor, []); fonts.dispatchEvent(new Event('loadingdone'));
  expect(readTeachingAnimationLayout(root, cursor)).toBeUndefined();
});
it('rejects replaced scene, CSS, motion geometry or formula DOM before the asynchronous observer callback', () => {
  const { root } = fixture(); recordTeachingAnimationLayout(root, cursor, []);
  root.querySelector('p')!.style.transform = 'translate(3px, 0)'; expect(readTeachingAnimationLayout(root, cursor)).toBeUndefined();
  recordTeachingAnimationLayout(root, cursor, []); root.querySelector('style')!.textContent = 'p{font-size:32px}';
  expect(readTeachingAnimationLayout(root, cursor)).toBeUndefined();
  recordTeachingAnimationLayout(root, cursor, []); root.querySelector('p')!.append(document.createElement('span'));
  expect(readTeachingAnimationLayout(root, cursor)).toBeUndefined();
  const other = fixture(); expect(readTeachingAnimationLayout(other.root, cursor)).toBeUndefined();
});
it('rejects a CSSOM rule update even when stylesheet text and DOM attributes stay identical', () => {
  const { root } = fixture(); const sheet = new CSSStyleSheet(); sheet.insertRule('p{font-size:24px}');
  Object.defineProperty(root.querySelector('style'), 'sheet', { configurable: true, value: sheet });
  recordTeachingAnimationLayout(root, cursor, []); expect(readTeachingAnimationLayout(root, cursor)).toEqual([]);
  sheet.insertRule('p{font-size:32px}'); expect(readTeachingAnimationLayout(root, cursor)).toBeUndefined();
});
it('changes the complete audit environment when fonts, global CSS or deployed player chunks change', () => {
  const initial = teachingAnimationAuditEnvironment(document);
  fonts.dispatchEvent(new Event('loadingdone'));
  const afterFonts = teachingAnimationAuditEnvironment(document); expect(afterFonts).not.toBe(initial);
  const style = document.createElement('style'); style.textContent = 'body{font-family:serif}'; document.head.append(style);
  const afterStyle = teachingAnimationAuditEnvironment(document); expect(afterStyle).not.toBe(afterFonts);
  const script = document.createElement('script'); script.src = '/_next/static/chunks/new-player.js'; document.head.append(script);
  try { expect(teachingAnimationAuditEnvironment(document)).not.toBe(afterStyle); }
  finally { style.remove(); script.remove(); }
});
