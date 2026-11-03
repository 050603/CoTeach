import { afterEach, describe, expect, it } from 'vitest';
import type { TeachingAnimationCursor } from '../teaching-animation/types';
import { useCanvasStore } from './canvas';
import { presentedTeachingAnimation, useTeachingAnimationStore } from './teaching-animation';
const cursor = (beatIndex: number, progress: number): TeachingAnimationCursor => ({ resource: { id: 'resource', title: '动画', manuscriptFingerprint: 'saved' } as TeachingAnimationCursor['resource'], beatIndex, progress });
afterEach(() => {
  useTeachingAnimationStore.getState().clearLive();
  useTeachingAnimationStore.setState({ scope: null, history: [], diagnostics: [] });
});
describe('resource playback history', () => {
  it('retains reached resource references through seek, close and engine reset', () => {
    const store = useTeachingAnimationStore.getState();
    store.update('stage:page', cursor(2, 1), [cursor(2, 1)]);
    store.update('stage:page', cursor(0, 0.2), [cursor(0, 0.2)]);
    expect(useTeachingAnimationStore.getState().history[0].cursor).toMatchObject({ beatIndex: 2, progress: 1 });
    store.dismiss();
    expect(presentedTeachingAnimation(useTeachingAnimationStore.getState())).toBeNull();
    store.update('stage:page', cursor(0, 0.8), [cursor(0, 0.8)]);
    expect(useCanvasStore.getState().whiteboardOpen).toBe(false);
    store.clearLive();
    store.review(useTeachingAnimationStore.getState().history[0].id);
    expect(presentedTeachingAnimation(useTeachingAnimationStore.getState())).toMatchObject({ beatIndex: 2, progress: 1 });
    expect(useCanvasStore.getState().whiteboardOpen).toBe(true);
    expect(useTeachingAnimationStore.getState().history[0]).not.toHaveProperty('elements');
  });
  it('separates pages and restores a prior resource before the new page begins playing', () => {
    const store = useTeachingAnimationStore.getState();
    store.update('stage:page-a', cursor(1, 1), [cursor(1, 1)]);
    const id = useTeachingAnimationStore.getState().history[0].id;
    store.update('stage:page-b', null);
    expect(presentedTeachingAnimation(useTeachingAnimationStore.getState())).toBeNull();
    store.review(id);
    expect(useTeachingAnimationStore.getState().scope).toBe('stage:page-a');
    expect(presentedTeachingAnimation(useTeachingAnimationStore.getState())?.resource.id).toBe('resource');
  });
  it('does not reuse old artwork history when the same resource is regenerated against unchanged narration', () => {
    const store = useTeachingAnimationStore.getState();
    store.update('stage:page', cursor(2, 1), [cursor(2, 1)]);
    const updated = cursor(0, 0.1);
    updated.resource = { ...updated.resource, title: '更新后的动画资源' };
    store.update('stage:page', updated, [updated]);
    expect(useTeachingAnimationStore.getState().history).toHaveLength(1);
    expect(useTeachingAnimationStore.getState().history[0].cursor).toMatchObject({ beatIndex: 0, progress: 0.1, resource: { title: '更新后的动画资源' } });
  });
  it('invalidates only the changed page while retaining the other page active surface and taught history', () => {
    const store = useTeachingAnimationStore.getState();
    const first = cursor(2, 1), other = cursor(1, 0.4);
    store.update('stage:page-a', first, [first]);
    store.update('stage:page-b', other, [other]);
    store.reconcileResources('stage:page-a', []);
    expect(useTeachingAnimationStore.getState().history.map((entry) => entry.scope)).toEqual(['stage:page-b']);
    expect(presentedTeachingAnimation(useTeachingAnimationStore.getState())).toBe(other);
    expect(useCanvasStore.getState().whiteboardOpen).toBe(true);
  });
});
