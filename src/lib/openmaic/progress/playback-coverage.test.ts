import { describe, expect, it } from 'vitest';
import type { Scene } from '@openmaic/lib/types/stage';
import { mergePlaybackCoverage, PlaybackTracker, playbackPercent } from './playback-coverage';

const lesson = {
  id: 'lecture', type: 'slide', actions: [
    { type: 'speech', id: 'a', text: '先观察', audioDurationSec: 8 },
    { type: 'laser', elementId: 'item' },
    { type: 'speech', text: '', timelinePauseSec: 10 },
    { type: 'speech', id: 'b', text: '再比较', audioDurationSec: 2 },
  ],
} as Scene;

describe('narrated page coverage', () => {
  it('weights actual media duration and never rounds 79.99% up to completion', () => {
    const tracker = new PlaybackTracker([lesson]);
    expect(tracker.record('lecture', 0, 0, 0.9999)).toBe(79);
    expect(tracker.record('lecture', 0, 0.9999, 1)).toBe(80);
    expect(tracker.record('lecture', 3, 0, 1)).toBe(100);
    expect(tracker.changes()).toEqual({ lecture: [[0, 1_000_000]] });
  });

  it('unions interrupted listens across saves without crediting seeks, repeats or stale receipts', () => {
    const tracker = new PlaybackTracker([lesson], { lecture: [[0, 400000]] });
    expect(tracker.record('lecture', 0, 0, 0.5)).toBeUndefined();
    expect(tracker.hasChanges).toBe(false);
    expect(tracker.record('lecture', 3, 0, 1)).toBe(60);
    tracker.markQueued();
    tracker.restore({ lecture: [[0, 200000]] });
    expect(tracker.record('lecture', 0, 0.25, 0.75)).toBe(80);
    expect(tracker.changes()).toEqual({ lecture: [[0, 600000], [800000, 1000000]] });
  });

  it('excludes non-lecture pages, gates, invalid data and unknown IDs', () => {
    for (const type of ['quiz', 'interactive', 'pbl'] as const) {
      expect(new PlaybackTracker([{ ...lesson, type } as Scene]).tracks('lecture')).toBe(false);
    }
    const gate = { type: 'speech', text: '', activityPauseSec: 20 };
    expect(new PlaybackTracker([{ ...lesson, actions: [...lesson.actions!, gate] } as Scene]).tracks('lecture')).toBe(false);
    const value = mergePlaybackCoverage(undefined, {
      lecture: [[0, 200000], [100000, 300000], [-1, 800000], [10, 1e9], [20, 10], null, [0, '800000']],
      other: [[0, 1000000]],
    }, new Set(['lecture']));
    expect(value).toEqual({ lecture: [[0, 300000]] });
    expect(playbackPercent(value.lecture)).toBe(30);
  });
});
