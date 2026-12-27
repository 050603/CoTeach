import type { PlaybackTracker } from '@openmaic/lib/progress/playback-coverage';
import { browserRandomUUID } from './random-uuid';

/** A rolling, per-player checkpoint for browser termination without pagehide.
 * Only the normal immutable progress queue is ever sent to the server. */
export class PlaybackDraft {
  private readonly prefix: string;
  private readonly key: string;
  private readonly snapshots = new Map<string, string>();
  private nextWrite = 0;

  constructor(scope: string) {
    this.prefix = `openpbl.playback-draft.v1:${encodeURIComponent(scope)}:`;
    this.key = this.prefix + browserRandomUUID();
  }

  checkpoint(tracker: PlaybackTracker) {
    const now = performance.now();
    if (now < this.nextWrite) return;
    this.nextWrite = now + 500;
    try {
      const raw = JSON.stringify(tracker.changes());
      localStorage.setItem(this.key, raw);
      this.snapshots.set(this.key, raw);
    } catch { /* The normal save path reports storage errors to the learner. */ }
  }

  recover(tracker: PlaybackTracker) {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(this.prefix)) continue;
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      try {
        tracker.recoverDraft(JSON.parse(raw));
        this.snapshots.set(key, raw);
      } catch { /* A malformed draft must not block valid progress. */ }
    }
    if (!tracker.hasChanges) this.clearQueued();
  }

  // Never remove a newer checkpoint produced by another open tab.
  clearQueued() {
    this.nextWrite = 0;
    for (const [key, raw] of this.snapshots) {
      try {
        if (localStorage.getItem(key) === raw) localStorage.removeItem(key);
      } catch { /* A redundant checkpoint will be merged on the next entry. */ }
    }
    this.snapshots.clear();
  }
}
