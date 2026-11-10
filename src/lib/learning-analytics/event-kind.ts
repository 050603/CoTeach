import type { LearningEvent } from '@/lib/session/types';

/** Audit facts preserve process without implying progress, attention or difficulty. */
export function isLearningAnalysisEvent(event: Pick<LearningEvent, 'type'>): boolean {
  return !['ui-action', 'playback-action', 'interaction-action', 'stage-exit', 'quiz-evidence'].includes(event.type);
}
