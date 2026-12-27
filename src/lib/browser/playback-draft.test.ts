import { afterEach, expect, it, vi } from 'vitest';
import { PlaybackTracker } from '@openmaic/lib/progress/playback-coverage';
import type { Scene } from '@openmaic/lib/types/stage';
import { PlaybackDraft } from './playback-draft';

const scenes = [{ id: 'a', type: 'slide', actions: [{ type: 'speech', text: '演示' }] }] as Scene[];
const scope = 'progress:course:student:class';

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

it('restores the latest checkpoint after a crash and only clears the queued snapshot', () => {
  const now = vi.spyOn(performance, 'now').mockReturnValue(100);
  const player = new PlaybackDraft(scope);
  const tracker = new PlaybackTracker(scenes);
  tracker.record('a', 0, 0, 0.1);
  player.checkpoint(tracker);
  tracker.record('a', 0, 0.1, 0.4);
  player.checkpoint(tracker);
  expect(localStorage.length).toBe(1);
  const other = new PlaybackTracker(scenes);
  new PlaybackDraft('progress:course:other:class').recover(other);
  expect(other.hasChanges).toBe(false);
  const remount = new PlaybackDraft(scope);
  const restored = new PlaybackTracker(scenes, { a: [[600000, 900000]] });
  remount.recover(restored);
  expect(restored.changes()).toEqual({ a: [[0, 100000], [600000, 900000]] });
  now.mockReturnValue(600);
  player.checkpoint(tracker);
  remount.clearQueued();
  expect(localStorage.length).toBe(1);
  remount.recover(restored);
  expect(restored.changes()).toEqual({ a: [[0, 400000], [600000, 900000]] });
  remount.clearQueued();
  expect(localStorage.length).toBe(0);
});

it('does not resend already acknowledged ranges or combine unrelated tab snapshots across scopes', () => {
  const tracker = new PlaybackTracker(scenes);
  tracker.record('a', 0, 0, 0.3);
  new PlaybackDraft(scope).checkpoint(tracker);
  new PlaybackDraft(scope).checkpoint(tracker);
  expect(localStorage.length).toBe(2);
  const restored = new PlaybackTracker(scenes, { a: [[0, 500000]] });
  new PlaybackDraft(scope).recover(restored);
  expect(restored.hasChanges).toBe(false);
  expect(localStorage.length).toBe(0);
});
