import { describe, expect, it } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import type { Scene } from '@openmaic/lib/types/stage';
import { LectureChatProvider, resolveLectureChatPage, useLectureChatSelection, type LectureChatSelection, type LectureChatScope } from './lecture-chat-context';

describe('lecture chat source pages', () => {
  it('keeps adaptive conversations on the original page when an insertion is recreated', () => {
    const page = (insertionId: string) => resolveLectureChatPage({
      id: `adaptive:${insertionId}:source:page`, type: 'slide',
      openpblAdaptiveInsertionId: insertionId, openpblAdaptiveClassroomId: 'resource',
    } as unknown as Scene, 'main');
    expect(page('run-1')).toEqual({ classroomId: 'resource', sceneId: 'source:page' });
    expect(page('run-2')).toEqual(page('run-1'));
  });

  it('excludes assessment and teacher-only pages from the lecture input', () => {
    expect(resolveLectureChatPage(null, 'main')).toBeNull();
    for (const scene of [{ type: 'quiz' }, { type: 'pbl' }, { type: 'slide', audience: 'teacher' }]) {
      expect(resolveLectureChatPage(scene as Scene, 'main')).toBeNull();
    }
    expect(resolveLectureChatPage({ id: 'page', type: 'slide' } as Scene, 'main'))
      .toEqual({ classroomId: 'main', sceneId: 'page' });
  });
});

describe('lecture page reference selection', () => {
  const scope: LectureChatScope = { courseId: 'course', classroomId: 'room', studentId: 'student' };

  function setup(initialScope: LectureChatScope | null = scope) {
    let current: LectureChatSelection | null = null;
    function Consumer() {
      current = useLectureChatSelection();
      return <output>{current ? JSON.stringify({ page: current.pageKey, selecting: current.selecting, ids: current.referenceElementIds }) : 'disabled'}</output>;
    }
    const tree = (next: LectureChatScope | null) => <LectureChatProvider scope={next}><Consumer /></LectureChatProvider>;
    const view = render(tree(initialScope));
    return { get selection() { return current; }, rerender: (next: LectureChatScope | null) => view.rerender(tree(next)) };
  }

  it('toggles multiple references in stable order, enforces the limit, and finishes without clearing the draft', () => {
    const view = setup();
    act(() => view.selection!.beginSelection('page', ['a', 'a', 'b']));
    act(() => {
      view.selection!.toggleReference('a');
      for (let i = 0; i < 10; i += 1) view.selection!.toggleReference(`x${i}`);
    });
    expect(view.selection!.referenceElementIds).toEqual(['b', 'x0', 'x1', 'x2', 'x3', 'x4', 'x5', 'x6']);
    act(() => view.selection!.removeReference('x1'));
    act(() => view.selection!.finishSelection());
    expect(view.selection!.selecting).toBe(false);
    expect(view.selection!.referenceElementIds).toEqual(['b', 'x0', 'x2', 'x3', 'x4', 'x5', 'x6']);
    act(() => view.selection!.toggleReference('inactive'));
    expect(view.selection!.referenceElementIds).not.toContain('inactive');
    act(() => view.selection!.clearSelection());
    expect(view.selection!.referenceElementIds).toEqual([]);
  });

  it('restores the supplied page draft, keeps same-page mode and exits when navigating', () => {
    const view = setup();
    act(() => view.selection!.beginSelection('page-a', ['a']));
    act(() => view.selection!.setSelectionPage('page-a', ['a', 'b']));
    expect(view.selection!.selecting).toBe(true);
    act(() => view.selection!.setSelectionPage('page-b', ['other']));
    expect(view.selection!.selecting).toBe(false);
    expect(view.selection!.referenceElementIds).toEqual(['other']);
    act(() => view.selection!.setSelectionPage('page-a', ['a', 'b']));
    expect(view.selection!.referenceElementIds).toEqual(['a', 'b']);
    expect(view.selection!.selecting).toBe(false);
  });

  it('isolates students, courses and classroom scopes and disables read-only selections', () => {
    const view = setup();
    for (const next of [{ ...scope, studentId: 'other' }, { ...scope, courseId: 'other' }, { ...scope, classroomId: 'other' }]) {
      act(() => view.selection!.beginSelection('page', ['private']));
      view.rerender(next);
      expect(view.selection!.referenceElementIds).toEqual([]);
      expect(view.selection!.selecting).toBe(false);
    }
    view.rerender({ ...scope, readOnly: true });
    expect(screen.getByText('disabled')).toBeTruthy();
    view.rerender(null);
    expect(view.selection).toBeNull();
  });
});
