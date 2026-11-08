'use client';

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { Scene } from '@openmaic/lib/types/stage';
import type { LectureChatPage } from '@/lib/courses/lecture-chat-types';
import { MAX_LECTURE_REFERENCES } from '@/lib/courses/lecture-chat-references';

export type LectureChatScope = { courseId: string; classroomId: string; studentId: string; readOnly?: boolean; teacherPreview?: boolean };
const LectureChatContext = createContext<LectureChatScope | null>(null);

export type LectureChatSelection = {
  pageKey: string | null;
  selecting: boolean;
  referenceElementIds: string[];
  beginSelection: (pageKey: string, ids?: string[]) => void;
  setSelectionPage: (pageKey: string, ids?: string[]) => void;
  finishSelection: () => void;
  clearSelection: () => void;
  toggleReference: (elementId: string) => void;
  removeReference: (elementId: string) => void;
};

const LectureChatSelectionContext = createContext<LectureChatSelection | null>(null);

export function LectureChatProvider({ children, scope }: { children: ReactNode; scope: LectureChatScope | null }) {
  const scopeKey = scope ? JSON.stringify([scope.studentId, scope.courseId, scope.classroomId, !!scope.readOnly, !!scope.teacherPreview]) : 'off';
  return <LectureChatContext.Provider value={scope}>
    <SelectionProvider key={scopeKey} enabled={!!scope && !scope.readOnly}>{children}</SelectionProvider>
  </LectureChatContext.Provider>;
}

function cleanIds(ids: string[]): string[] {
  return [...new Set(ids.filter((id) => typeof id === 'string' && !!id))].slice(0, MAX_LECTURE_REFERENCES);
}

function SelectionProvider({ children, enabled }: { children: ReactNode; enabled: boolean }) {
  const [state, setState] = useState({ pageKey: null as string | null, selecting: false, referenceElementIds: [] as string[] });
  const beginSelection = useCallback((pageKey: string, ids?: string[]) => {
    setState((previous) => ({ pageKey, selecting: true, referenceElementIds: cleanIds(ids ?? (previous.pageKey === pageKey ? previous.referenceElementIds : [])) }));
  }, []);
  const setSelectionPage = useCallback((pageKey: string, ids?: string[]) => {
    setState((previous) => {
      const referenceElementIds = cleanIds(ids ?? (previous.pageKey === pageKey ? previous.referenceElementIds : []));
      if (previous.pageKey === pageKey && previous.referenceElementIds.join('\0') === referenceElementIds.join('\0')) return previous;
      return { pageKey, selecting: previous.pageKey === pageKey && previous.selecting, referenceElementIds };
    });
  }, []);
  const finishSelection = useCallback(() => setState((previous) => previous.selecting ? { ...previous, selecting: false } : previous), []);
  const clearSelection = useCallback(() => setState((previous) => previous.referenceElementIds.length ? { ...previous, referenceElementIds: [] } : previous), []);
  const removeReference = useCallback((elementId: string) => setState((previous) => ({ ...previous, referenceElementIds: previous.referenceElementIds.filter((id) => id !== elementId) })), []);
  const toggleReference = useCallback((elementId: string) => {
    setState((previous) => {
      if (!previous.selecting || !elementId) return previous;
      const selected = previous.referenceElementIds.includes(elementId);
      if (!selected && previous.referenceElementIds.length >= MAX_LECTURE_REFERENCES) return previous;
      return { ...previous, referenceElementIds: selected
        ? previous.referenceElementIds.filter((id) => id !== elementId)
        : [...previous.referenceElementIds, elementId] };
    });
  }, []);
  const value = useMemo(() => ({ ...state, beginSelection, setSelectionPage, finishSelection, clearSelection, toggleReference, removeReference }),
    [state, beginSelection, setSelectionPage, finishSelection, clearSelection, toggleReference, removeReference]);
  return <LectureChatSelectionContext.Provider value={enabled ? value : null}>{children}</LectureChatSelectionContext.Provider>;
}

export function useLectureChatScope(): LectureChatScope | null {
  return useContext(LectureChatContext);
}

export function useLectureChatSelection(): LectureChatSelection | null {
  return useContext(LectureChatSelectionContext);
}

/** Resolve the durable source page rather than an insertion-specific runtime id. */
export function resolveLectureChatPage(scene: Scene | null | undefined, mainClassroomId: string): LectureChatPage | null {
  if (!scene || scene.type === 'quiz' || scene.type === 'pbl' || scene.audience === 'teacher') return null;
  const adaptive = scene as Scene & { openpblAdaptiveClassroomId?: string; openpblAdaptiveInsertionId?: string };
  const prefix = adaptive.openpblAdaptiveInsertionId ? `adaptive:${adaptive.openpblAdaptiveInsertionId}:` : '';
  return {
    classroomId: adaptive.openpblAdaptiveClassroomId || mainClassroomId,
    sceneId: prefix && scene.id.startsWith(prefix) ? scene.id.slice(prefix.length) : scene.id,
  };
}
