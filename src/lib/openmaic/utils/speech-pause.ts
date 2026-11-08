import type { Action, SpeechAction } from '@openmaic/lib/types/action';

export type ActivityPauseAction = SpeechAction & {
  activityPauseSec: number;
  activityPausePurpose?: string;
};

export type TimelinePauseAction = SpeechAction & {
  timelinePauseSec: number;
  timelinePausePurpose?: string;
};

export interface SpeechPause {
  kind: 'activity' | 'timeline';
  seconds: number;
  purpose?: string;
}

const MAX_LEGACY_TIMELINE_PAUSE_MS = 400;

export function isGuidedTimelinePausePurpose(purpose: unknown): purpose is 'guided-thinking' | 'case-observation' {
  return purpose === 'guided-thinking' || purpose === 'case-observation';
}

/** The retired guided controls never create a timer, including in saved classrooms. */
export function isRetiredGuidedControl(action: Action): boolean {
  return action.type === 'speech' && !action.text.trim()
    && isGuidedTimelinePausePurpose((action as TimelinePauseAction).timelinePausePurpose);
}

/** Remove only controls produced by the retired feature, preserving real speech and activities. */
export function normalizeRetiredGuidedActions(actions: readonly Action[], outlineId?: string): Action[] {
  const casePrefix = outlineId ? `${outlineId}:case:whiteboard-` : undefined;
  return actions.filter(action => !isRetiredGuidedControl(action)
    && !(casePrefix && action.type.startsWith('wb_')
      && (action.id.startsWith(casePrefix) || action.id === `${outlineId}:case:close`)));
}

/** Historical transition and reflection waits retain their existing brief cap. */
export function getTimelinePauseDurationMs(seconds: unknown, purpose?: unknown): number {
  if (isGuidedTimelinePausePurpose(purpose)) return 0;
  const durationSec = Number(seconds);
  if (!Number.isFinite(durationSec) || durationSec <= 0) return 0;
  return Math.min(durationSec * 1000, MAX_LEGACY_TIMELINE_PAUSE_MS);
}

const isPositiveDuration = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

export function isActivityPauseAction(action: Action): action is ActivityPauseAction {
  return action.type === 'speech'
    && isPositiveDuration((action as ActivityPauseAction).activityPauseSec);
}

export function isTimelinePauseAction(action: Action): action is TimelinePauseAction {
  return action.type === 'speech'
    && isPositiveDuration((action as TimelinePauseAction).timelinePauseSec);
}

/** Timeline pauses take precedence when legacy data carries both pause fields. */
export function getSpeechPause(action: Action): SpeechPause | null {
  if (isTimelinePauseAction(action)) {
    return { kind: 'timeline', seconds: action.timelinePauseSec, purpose: action.timelinePausePurpose };
  }
  if (isActivityPauseAction(action)) {
    return { kind: 'activity', seconds: action.activityPauseSec, purpose: action.activityPausePurpose };
  }
  return null;
}
