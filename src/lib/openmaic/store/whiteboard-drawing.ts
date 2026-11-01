import { create } from 'zustand';
import type { WhiteboardDrawingFrame } from '../whiteboard/drawing-timeline';

type DrawingState = {
  scope: string | null;
  frames: Record<string, WhiteboardDrawingFrame>;
  update: (scope: string, frames: Record<string, WhiteboardDrawingFrame>) => void;
  finish: () => void;
  reset: () => void;
};

/** Transient presentation only. No drawing state enters saved courses/history. */
export const useWhiteboardDrawingStore = create<DrawingState>((set) => ({
  scope: null,
  frames: {},
  update: (scope, frames) => set((state) => ({ scope,
    frames: { ...(state.scope === scope ? state.frames : {}), ...frames } })),
  finish: () => set((state) => ({ frames: Object.fromEntries(Object.entries(state.frames)
    .map(([id, frame]) => [id, { ...frame, progress: 1 }])) })),
  reset: () => set({ scope: null, frames: {} }),
}));
