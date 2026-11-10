import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LearningEvent } from '@/lib/session/types';
import { observeClassroomActions } from './classroom-action-observer';

const queue = vi.hoisted(() => ({ enqueue: vi.fn(), flush: vi.fn() }));
vi.mock('./learning-event-outbox', () => ({ enqueueLearningEvent: queue.enqueue, flushLearningEvents: queue.flush }));
const scope = { courseId: 'classroom', studentId: 'student', stageKey: 'make' };
let stop: (() => void) | undefined;
const events = () => queue.enqueue.mock.calls.map(([event]) => event as LearningEvent);
beforeEach(() => { vi.useFakeTimers(); queue.enqueue.mockReset(); queue.flush.mockReset().mockResolvedValue(undefined); });
afterEach(() => { stop?.(); stop = undefined; document.body.innerHTML = ''; vi.useRealTimers(); });

describe('classroom action retention', () => {
  it('retains repeated real control actions with distinct IDs, scoped context and no input text or URL secrets', () => {
    document.body.innerHTML = '<button aria-label="回看"><span>图标</span></button><textarea name="draft"></textarea><a href="/student/classroom/other?token=private">下一步</a>';
    stop = observeClassroomActions(scope, vi.fn());
    document.querySelector('span')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    document.querySelector('span')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const input = document.querySelector('textarea')!;
    input.value = 'student private draft';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('a')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    const retained = events();
    expect(retained.every(event => event.courseId === scope.courseId && event.studentId === scope.studentId && event.stageKey === scope.stageKey)).toBe(true);
    expect(retained.filter(event => event.metadata?.label === '回看')).toHaveLength(2);
    expect(new Set(retained.map(event => event.id)).size).toBe(retained.length);
    expect(retained.find(event => event.metadata?.action === 'input')?.metadata?.characterCount).toBe(input.value.length);
    expect(JSON.stringify(retained)).not.toContain(input.value);
    expect(JSON.stringify(retained)).not.toContain('token=private');
  });
  it('excludes credential and explicitly private controls, and preserves checkbox/selection actions', () => {
    document.body.innerHTML = '<input type="password" value="secret"><input autocomplete="one-time-code"><div data-learning-private><button>private</button></div><input type="checkbox" name="choice" checked><select><option>A</option><option selected>B</option></select>';
    stop = observeClassroomActions(scope, vi.fn());
    for (const target of document.querySelectorAll('input,button,select')) target.dispatchEvent(new Event('change', { bubbles: true }));
    expect(events()).toHaveLength(3);
    expect(events().find(event => event.metadata?.field === 'choice')?.metadata?.checked).toBe(true);
    expect(events().find(event => event.metadata?.tag === 'select')?.metadata?.selectedIndices).toBe('1');
  });
  it('flushes on a bounded interval, network recovery and leave, and removes capture listeners on scope changes', async () => {
    document.body.innerHTML = '<button>继续</button>';
    stop = observeClassroomActions(scope, vi.fn());
    await vi.advanceTimersByTimeAsync(5_000);
    expect(queue.flush).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new Event('online'));
    expect(queue.flush).toHaveBeenCalledTimes(3);
    window.dispatchEvent(new PageTransitionEvent('pagehide'));
    stop(); stop = undefined;
    expect(events().filter(event => event.metadata?.action === 'page-leave')).toHaveLength(1);
    const count = events().length;
    document.querySelector('button')!.click();
    expect(events()).toHaveLength(count);
  });
  it('surfaces storage failure and retries the durable queue instead of blocking the student action', async () => {
    const report = vi.fn();
    queue.enqueue.mockImplementationOnce(() => { throw new Error('storage full'); });
    queue.flush.mockRejectedValueOnce(new Error('offline'));
    stop = observeClassroomActions(scope, report);
    await Promise.resolve();
    expect(report).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(queue.flush).toHaveBeenCalledTimes(2);
  });
  it('keeps media runtime evidence separate from explicit user intent', () => {
    document.body.innerHTML = '<audio></audio>';
    stop = observeClassroomActions(scope, vi.fn());
    const media = document.querySelector('audio')!;
    media.currentTime = 12;
    media.dispatchEvent(new Event('seeked'));
    expect(events().at(-1)?.metadata).toMatchObject({ action: 'seeked', source: 'media-runtime', positionSec: 12, trusted: false });
  });
});
