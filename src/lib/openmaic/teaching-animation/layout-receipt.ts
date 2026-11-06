import type { TeachingAnimationCursor } from './types';
import { sampleTeachingAnimationNodeStates } from './html-scene';

/** Only the production player can deposit measured evidence. A data attribute
 * is display output, never an authority for the internal browser auditor. */
type Receipt = { frame: string; environment: string; revision: number; issues: readonly string[] };
type RootState = { observer: MutationObserver; revision: number; receipt?: Receipt };
const roots = new WeakMap<ShadowRoot, RootState>();
const fontEpochs = new WeakMap<Document, { epoch: number; fonts: FontFaceSet | undefined }>();
/** Bump when the production frame/measurement protocol changes. Chunk URLs
 * additionally distinguish deployed player, CSS and font asset revisions. */
export const TEACHING_ANIMATION_AUDIT_RENDERER_VERSION = 'player-layout-batch-v3-document-math-fonts';
function fontEpoch(document: Document): number {
  let state = fontEpochs.get(document);
  if (!state || state.fonts !== document.fonts) {
    state = { epoch: (state?.epoch ?? -1) + 1, fonts: document.fonts }; fontEpochs.set(document, state);
    const current = state;
    for (const event of ['loading', 'loadingdone', 'loadingerror']) document.fonts?.addEventListener(event, () => { current.epoch++; });
  }
  return state.epoch;
}
export function teachingAnimationAuditEnvironment(document: Document): string {
  return JSON.stringify([TEACHING_ANIMATION_AUDIT_RENDERER_VERSION, fontEpoch(document), document.fonts?.status,
    Array.from(document.fonts ?? []).map((font) => [font.family, font.style, font.weight, font.stretch, font.status]),
    [...document.querySelectorAll<HTMLScriptElement>('script[src]')].map((script) => script.src),
    [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].map((link) => [link.href, Boolean(link.sheet)]),
    [...document.querySelectorAll('style')].map((style) => style.textContent),
    [...document.styleSheets].map((sheet) => {
      try { return [sheet.href, [...sheet.cssRules].map((rule) => rule.cssText)]; }
      catch { return [sheet.href, 'unreadable-stylesheet']; }
    })]);
}
function rootState(root: ShadowRoot): RootState | undefined {
  let state = roots.get(root);
  if (!state && typeof MutationObserver !== 'undefined') {
    const observer = new MutationObserver((records) => { if (records.length) state!.revision++; });
    state = { observer, revision: 0 }; roots.set(root, state);
    observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true });
  }
  if (state?.observer.takeRecords().length) state.revision++;
  return state;
}
function frameIdentity(cursor: TeachingAnimationCursor): string {
  return JSON.stringify([cursor.resource, cursor.beatIndex, cursor.progress, cursor.eventDurationMs,
    [...sampleTeachingAnimationNodeStates(cursor.resource, cursor.beatIndex, cursor.progress, cursor.eventDurationMs)]]);
}
export function teachingAnimationLayoutEnvironment(root: ShadowRoot): string {
  const host = root.host; const box = host.getBoundingClientRect(); const document = host.ownerDocument;
  const view = document.defaultView;
  return JSON.stringify([box.x, box.y, box.width, box.height, host.scrollLeft, host.scrollTop,
    view?.innerWidth, view?.innerHeight, view?.devicePixelRatio, document.fonts?.status, document.fonts?.size, fontEpoch(document),
    [...root.querySelectorAll('style,link')].map((element) => element instanceof HTMLLinkElement
      ? [element.href, Boolean(element.sheet)] : [element.textContent, element instanceof HTMLStyleElement ? [...(element.sheet?.cssRules ?? [])].map((rule) => rule.cssText) : []])]);
}
export function recordTeachingAnimationLayout(root: ShadowRoot, cursor: TeachingAnimationCursor, issues: readonly string[]): void {
  const state = rootState(root); if (!state) return;
  state.receipt = { frame: frameIdentity(cursor), environment: teachingAnimationLayoutEnvironment(root), revision: state.revision, issues: [...issues] };
}
export function readTeachingAnimationLayout(root: ShadowRoot, cursor: TeachingAnimationCursor): string[] | undefined {
  const state = rootState(root); const receipt = state?.receipt;
  if (!receipt || receipt.revision !== state!.revision || receipt.frame !== frameIdentity(cursor)
    || receipt.environment !== teachingAnimationLayoutEnvironment(root)) return;
  return [...receipt.issues];
}
