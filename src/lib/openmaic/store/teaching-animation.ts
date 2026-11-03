import { create } from 'zustand';
import type { TeachingAnimationCursor } from '../teaching-animation/types';
import { useCanvasStore } from './canvas';
import { useWhiteboardPagesStore } from './whiteboard-pages';

export type TeachingAnimationHistory = { id: string; scope: string; cursor: TeachingAnimationCursor };
const resourceKeys = new WeakMap<TeachingAnimationCursor['resource'], string>();
const resourceKey = (cursor: Pick<TeachingAnimationCursor, 'resource'>) => {
  const saved = resourceKeys.get(cursor.resource);
  if (saved) return saved;
  // Narration identity alone does not identify regenerated artwork. Cache a
  // content revision once per immutable resource, outside the media tick.
  let hash = 2166136261;
  const source = JSON.stringify(cursor.resource);
  for (let i = 0; i < source.length; i++) hash = Math.imul(hash ^ source.charCodeAt(i), 16777619);
  const key = `${cursor.resource.id}:${cursor.resource.manuscriptFingerprint}:${(hash >>> 0).toString(16)}`;
  resourceKeys.set(cursor.resource, key); return key;
};
const visible = (state: Pick<TeachingAnimationState, 'live' | 'reviewId' | 'history' | 'dismissed' | 'scope'>) =>
  state.history.find((entry) => entry.id === state.reviewId && entry.scope === state.scope)?.cursor
    ?? (state.live && state.dismissed !== resourceKey(state.live) ? state.live : null);
const syncSurface = (wasOwned: boolean, cursor: TeachingAnimationCursor | null) => {
  if (cursor) { useWhiteboardPagesStore.getState().closeReview(); useCanvasStore.getState().setWhiteboardOpen(true, true); }
  else if (wasOwned) useCanvasStore.getState().setWhiteboardOpen(false, true);
};

export interface TeachingAnimationState {
  scope: string | null;
  live: TeachingAnimationCursor | null;
  history: TeachingAnimationHistory[];
  reviewId: string | null;
  dismissed: string | null;
  ownsSurface: boolean;
  diagnostics: string[];
  owner: symbol | null;
  update: (scope: string, cursor: TeachingAnimationCursor | null, history?: TeachingAnimationCursor[], diagnostics?: string[], owner?: symbol) => void;
  reconcileResources: (scope: string, resources: readonly TeachingAnimationCursor['resource'][], diagnostics?: string[]) => void;
  dismiss: () => void;
  review: (id: string) => void;
  returnToLive: () => void;
  clearLive: (scope?: string, owner?: symbol) => void;
}

/** Resource references and taught cursors only: never images or whiteboard
 * elements. Completed history survives backwards seeks and engine recreation. */
export const useTeachingAnimationStore = create<TeachingAnimationState>((set, get) => ({
  scope: null, live: null, history: [], reviewId: null, dismissed: null, ownsSurface: false, diagnostics: [], owner: null,
  update: (scope, live, visited = [], diagnostics = [], owner) => {
    const previous = get();
    const history = [...previous.history];
    for (const cursor of visited) {
      const id = `${scope}:${resourceKey(cursor)}`;
      // A regenerated resource supersedes that same resource's session view;
      // never present old artwork under the new resource identity.
      for (let i = history.length - 1; i >= 0; i--) if (history[i].scope === scope
        && history[i].cursor.resource.id === cursor.resource.id && history[i].id !== id) history.splice(i, 1);
      const index = history.findIndex((entry) => entry.id === id);
      const old = history[index]?.cursor;
      if (old && (old.beatIndex > cursor.beatIndex || old.beatIndex === cursor.beatIndex && old.progress >= cursor.progress)) continue;
      const entry = { id, scope, cursor };
      if (index < 0) history.push(entry); else history[index] = entry;
    }
    const next = { scope, live, history, owner: owner ?? null, reviewId: previous.scope === scope ? previous.reviewId : null,
      dismissed: previous.scope === scope ? previous.dismissed : null,
      diagnostics: [...new Set([...(previous.scope === scope ? previous.diagnostics : []), ...diagnostics])] };
    const cursor = visible(next);
    set({ ...next, ownsSurface: Boolean(cursor) }); syncSurface(previous.ownsSurface, cursor);
  },
  reconcileResources: (scope, resources, diagnostics = []) => {
    const state = get(); const allowed = new Set(resources.map((resource) => resourceKey({ resource })));
    const history = state.history.filter((entry) => entry.scope !== scope || allowed.has(resourceKey(entry.cursor)));
    // A new saved scene is authoritative even before its first audio event.
    // Keep taught history for unchanged versions and other pages, but never
    // offer removed, regenerated or unplayable artwork as a current answer.
    if (state.scope !== scope) { set({ history }); return; }
    const live = state.live && allowed.has(resourceKey(state.live)) ? state.live : null;
    const next = { ...state, history, live, owner: live ? state.owner : null,
      reviewId: history.some((entry) => entry.id === state.reviewId) ? state.reviewId : null,
      dismissed: state.dismissed && allowed.has(state.dismissed) ? state.dismissed : null, diagnostics: [...diagnostics] };
    const cursor = visible(next); set({ ...next, ownsSurface: Boolean(cursor) }); syncSurface(state.ownsSurface, cursor);
  },
  dismiss: () => {
    const state = get();
    set({ dismissed: state.live ? resourceKey(state.live) : state.dismissed, reviewId: null, ownsSurface: false });
    syncSurface(state.ownsSurface, null);
  },
  review: (id) => {
    const state = get();
    const entry = state.history.find((item) => item.id === id);
    if (!entry) return;
    set({ scope: entry.scope, live: state.scope === entry.scope ? state.live : null,
      owner: state.scope === entry.scope ? state.owner : null, reviewId: id, ownsSurface: true });
    syncSurface(state.ownsSurface, entry.cursor);
  },
  returnToLive: () => {
    const state = get();
    set({ reviewId: null, dismissed: null, ownsSurface: Boolean(state.live) }); syncSurface(state.ownsSurface, state.live);
  },
  clearLive: (scope, owner) => {
    const state = get();
    if (scope && state.scope !== scope || owner !== undefined && state.owner !== owner) return;
    set({ live: null, owner: null, reviewId: null, dismissed: null, ownsSurface: false }); syncSurface(state.ownsSurface, null);
  },
}));

export const presentedTeachingAnimation = visible;
