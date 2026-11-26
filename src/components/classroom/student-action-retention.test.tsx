import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ role: 'student', studentId: 'student', hydrated: true,
  course: { id: 'classroom', stages: [{ key: 'launch' }, { key: 'make' }], currentStageIndex: 0, status: 'teaching' },
  observe: vi.fn(), stop: vi.fn() }));
vi.mock('@/lib/session/store', () => ({ useSession: () => ({ user: { role: state.role }, studentId: state.studentId, hydrated: state.hydrated }), useCourse: (id?: string) => id === state.course.id ? state.course : undefined }));
vi.mock('@/lib/classroom/early-project-access', () => ({ getStudentStageIndex: () => state.course.currentStageIndex }));
vi.mock('@/lib/browser/classroom-action-observer', () => ({ observeClassroomActions: state.observe }));
import { StudentActionRetention } from './student-action-retention';

beforeEach(() => {
  state.role = 'student'; state.studentId = 'student'; state.hydrated = true; state.course.currentStageIndex = 0; state.course.status = 'teaching';
  state.stop.mockReset(); state.observe.mockReset().mockReturnValue(state.stop);
});
describe('authenticated classroom action scope', () => {
  it('waits for student identity and a resolved classroom and never records teacher previews', () => {
    state.hydrated = false;
    const view = render(<StudentActionRetention courseId="classroom" />);
    expect(state.observe).not.toHaveBeenCalled();
    state.hydrated = true; state.role = 'teacher';
    view.rerender(<StudentActionRetention courseId="classroom" />);
    expect(state.observe).not.toHaveBeenCalled();
    state.role = 'student'; view.rerender(<StudentActionRetention courseId="other" />);
    expect(state.observe).not.toHaveBeenCalled();
    view.unmount();
  });
  it('closes the old stage and identity before recording under the new scope', () => {
    const view = render(<StudentActionRetention courseId="classroom" />);
    expect(state.observe).toHaveBeenLastCalledWith({ courseId: 'classroom', studentId: 'student', stageKey: 'launch' }, expect.any(Function));
    state.course.currentStageIndex = 1;
    view.rerender(<StudentActionRetention courseId="classroom" />);
    expect(state.stop).toHaveBeenCalledTimes(1);
    expect(state.observe).toHaveBeenLastCalledWith({ courseId: 'classroom', studentId: 'student', stageKey: 'make' }, expect.any(Function));
    state.studentId = 'second';
    view.rerender(<StudentActionRetention courseId="classroom" />);
    expect(state.stop).toHaveBeenCalledTimes(2);
    expect(state.observe).toHaveBeenLastCalledWith({ courseId: 'classroom', studentId: 'second', stageKey: 'make' }, expect.any(Function));
    view.unmount();
    expect(state.stop).toHaveBeenCalledTimes(3);
  });

  it.each([false, true])('does not observe finished reviews, including standalone playback: %s', standalone => {
    state.course.status = 'finished';
    const view = render(<StudentActionRetention courseId="classroom" standalone={standalone} />);
    expect(state.observe).not.toHaveBeenCalled();
    state.course.status = 'teaching';
    view.rerender(<StudentActionRetention courseId="classroom" standalone={standalone} />);
    expect(state.observe).toHaveBeenCalledTimes(1);
    state.course.status = 'finished';
    view.rerender(<StudentActionRetention courseId="classroom" standalone={standalone} />);
    expect(state.stop).toHaveBeenCalledTimes(1);
    expect(state.observe).toHaveBeenCalledTimes(1);
  });
});
