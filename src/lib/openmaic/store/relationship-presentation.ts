import { create } from 'zustand';

type RelationshipPresentationState = {
  scope: string | null;
  owner: symbol | null;
  frameIndex: number;
  manual: boolean;
  diagnostics: string[];
  update: (scope: string, frameIndex: number, diagnostics?: string[], owner?: symbol, automatic?: boolean) => void;
  selectFrame: (scope: string, frameIndex: number, frameCount: number) => void;
  clear: (scope?: string, owner?: symbol) => void;
};

/** Ephemeral page cursor. Saved native elements and presentation frames remain
 * in the canonical scene; visiting a different page never reuses its cursor. */
export const useRelationshipPresentationStore = create<RelationshipPresentationState>((set, get) => ({
  scope: null, owner: null, frameIndex: 0, manual: false, diagnostics: [],
  update: (scope, frameIndex, diagnostics = [], owner, automatic = true) => {
    const state = get();
    const manual = state.scope === scope && state.manual && !automatic;
    if (manual) frameIndex = state.frameIndex;
    if (state.scope === scope && state.frameIndex === frameIndex && state.manual === manual && state.owner === (owner ?? null)
      && state.diagnostics.join('\n') === diagnostics.join('\n')) return;
    set({ scope, frameIndex, diagnostics, owner: owner ?? null, manual });
  },
  selectFrame: (scope, index, count) => set({ scope, frameIndex: Math.max(0, Math.min(Math.max(1, count) - 1, Number.isFinite(index) ? Math.floor(index) : 0)),
    owner: get().scope === scope ? get().owner : null, manual: true }),
  clear: (scope, owner) => {
    const state = get();
    if (scope !== undefined && state.scope !== scope || owner !== undefined && state.owner !== owner) return;
    set({ scope: null, owner: null, frameIndex: 0, manual: false, diagnostics: [] });
  },
}));

export const relationshipPageScope = (stageId: string | undefined, sceneId: string): string => JSON.stringify([stageId, sceneId]);
