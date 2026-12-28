/**
 * Playback Engine - Unified state machine for lecture playback and live discussion
 *
 * Consumes Scene.actions[] directly via ActionEngine.
 * No intermediate compile step — actions are executed as-is.
 *
 * State machine:
 *
 *                  start()                  pause()
 *   idle ──────────────────→ playing ──────────────→ paused
 *     ▲                         ▲                       │
 *     │                         │  resume()             │
 *     │                         └───────────────────────┘
 *     │
 *     │  handleEndDiscussion()
 *     │                         confirmDiscussion()
 *     │                         / handleUserInterrupt()
 *     │                              │
 *     │                              ▼         pause()
 *     └──────────────────────── live ──────────────→ paused
 *                                 ▲                    │
 *                                 │ resume / user msg  │
 *                                 └────────────────────┘
 */

import { estimatedSpeechMediaDurationMs } from '@openmaic/lib/progress/playback-coverage';
import type { Scene } from '@openmaic/lib/types/stage';
import type {
  Action,
  SpeechAction,
  DiscussionAction,
  SpotlightAction,
  LaserAction,
  WhiteboardAction,
} from '@openmaic/lib/types/action';
import { isWhiteboardAction } from '@openmaic/lib/types/action';
import { orderedActionExecutionEntries } from '@openmaic/lib/whiteboard/action-timeline';
import { planWhiteboardDrawing, whiteboardDrawingFrame, type WhiteboardDrawingCue } from '@openmaic/lib/whiteboard/drawing-timeline';
import { useWhiteboardDrawingStore } from '@openmaic/lib/store/whiteboard-drawing';
import { useTeachingAnimationStore } from '@openmaic/lib/store/teaching-animation';
import { initialTeachingAnimationFrame, planTeachingAnimations, teachingAnimationAt, validTeachingAnimationAlignmentSpans, type TeachingAnimationPlan } from '@openmaic/lib/teaching-animation/timeline';
import { planRelationshipPresentation, relationshipFrameAt, type RelationshipPresentationPlan } from '@openmaic/lib/relationship-presentation';
import { relationshipPageScope, useRelationshipPresentationStore } from '@openmaic/lib/store/relationship-presentation';
import type {
  EngineMode,
  TopicState,
  PlaybackEngineCallbacks,
  PlaybackSnapshot,
  TriggerEvent,
  Effect,
  ActivityGate,
  ActivityPurpose,
  ActivityCompletionReason,
} from './types';
import type { AudioPlayer } from '@openmaic/lib/utils/audio-player';
import { ActionEngine } from '@openmaic/lib/action/engine';
import { resolvePlaybackCursor } from './engine-cursor';
import { useCanvasStore } from '@openmaic/lib/store/canvas';
import { useSettingsStore } from '@openmaic/lib/store/settings';
import { useSceneRuntimeErrors } from '@openmaic/lib/store/scene-runtime-errors';
import { isTTSProviderEnabled } from '@openmaic/lib/audio/provider-enablement';
import { getTimelinePauseDurationMs, normalizeRetiredGuidedActions } from '@openmaic/lib/utils/speech-pause';
import { createLogger } from '@openmaic/lib/logger';
import {
  normalizeSlideActivityPause,
  normalizeStudentActivityPause,
} from '@openmaic/lib/generation/activity-gate';
import {
  findSpeechCueAnchorRange,
  resolveAlignedSpeechCueAnchor,
  resolveAlignedSpeechCueBoundary,
  resolveAlignedSpeechCueRange,
  resolveSpeechCueEnd,
  speechCueSentenceEnd,
} from '@openmaic/lib/generation/speech-cue-boundaries';

export function shouldUseBrowserNativeTtsFallback(options: {
  hasText: boolean;
  ttsEnabled: boolean;
  browserNativeEnabled: boolean;
  speechSynthesisAvailable: boolean;
}): boolean {
  return (
    options.hasText
    && options.ttsEnabled
    && options.browserNativeEnabled
    && options.speechSynthesisAvailable
  );
}

const log = createLogger('PlaybackEngine');

/**
 * If more than 30% of characters are CJK, treat the text as Chinese.
 * Intentionally low: mixed Chinese text often contains punctuation,
 * numbers, and short Latin fragments (e.g. "AI课堂").
 */
const CJK_LANG_THRESHOLD = 0.3;
const LASER_DEFAULT_DURATION_MS = 2500;
const SPEECH_CLOCK_INTERVAL_MS = 40;

type VisualCueAction = SpotlightAction | LaserAction;

// Media and browser voices use different clocks. Keep the original text
// offset for browser synthesis, never infer an exact seek from elapsed time.
type SpeechPosition = { ratio: number; ms?: number; char?: number };

type SpeechAlignmentSpan = {
  text: string;
  startChar: number;
  endChar: number;
  startMs: number;
  endMs: number;
};

type AlignedSpeechAction = SpeechAction & {
  speechAlignment?: {
    status: 'pending' | 'aligned' | 'failed';
    spans: SpeechAlignmentSpan[];
  };
};

type TimedVisualCueAction = VisualCueAction & {
  endSpeechAnchor?: { quote: string; occurrence?: number };
  endSpeechOffsetMs?: number;
};

type TimedLaserWaypoint = NonNullable<LaserAction['waypoints']>[number] & {
  speechAnchor?: { quote: string; occurrence?: number };
  speechOffsetMs?: number;
};

interface SpeechCuePoint {
  key: string;
  action: VisualCueAction;
  startMs: number;
  endMs: number;
  startChar: number | null;
  endChar: number | null;
}

interface ActiveEffectRange {
  speechIds: Set<string>;
  endSpeechId: string;
}

interface WhiteboardCuePoint {
  action: WhiteboardAction;
  startMs: number;
  startChar: number | null;
}

function isVisualCue(action: Action): action is VisualCueAction {
  return action.type === 'spotlight' || action.type === 'laser';
}

function isSpeechBarrier(action: Action): boolean {
  if (isWhiteboardAction(action) && action.speechId) return false;
  if (action.type !== 'speech') return !isVisualCue(action);
  const timed = action as SpeechAction & {
    timelinePauseSec?: number;
    activityPauseSec?: number;
  };
  return Number(timed.timelinePauseSec) > 0 || Number(timed.activityPauseSec) > 0;
}

/**
 * Resolve the contiguous narration interval owned by one cue. Legacy cues and
 * lasers own one speech; a spotlight may extend through endSpeechId.
 */
function resolveVisualCueRange(
  actions: ReadonlyArray<Action>,
  cue: VisualCueAction,
  fallbackSpeechId?: string,
): ActiveEffectRange | null {
  const startSpeechId = cue.speechId ?? fallbackSpeechId;
  if (!startSpeechId) return null;
  const endSpeechId = cue.type === 'spotlight'
    ? (cue.endSpeechId ?? startSpeechId)
    : startSpeechId;
  const startIndex = actions.findIndex(
    (candidate) => candidate.type === 'speech' && candidate.id === startSpeechId,
  );
  const endIndex = actions.findIndex(
    (candidate) => candidate.type === 'speech' && candidate.id === endSpeechId,
  );
  if (startIndex < 0 || endIndex < startIndex) return null;

  const interval = actions.slice(startIndex, endIndex + 1);
  if (interval.some(isSpeechBarrier)) return null;
  const speechIds = new Set(
    interval.flatMap((candidate) => candidate.type === 'speech' ? [candidate.id] : []),
  );
  return speechIds.size > 0 ? { speechIds, endSpeechId } : null;
}

/** Resolve an explicit binding first, then support the legacy adjacent cue shape. */
function findVisualCueForSpeech(
  actions: ReadonlyArray<Action>,
  speechIndex: number,
): VisualCueAction | null {
  const speech = actions[speechIndex];
  if (!speech || speech.type !== 'speech') return null;
  let rangedCue: VisualCueAction | null = null;
  for (let index = speechIndex - 1; index >= 0; index--) {
    const candidate = actions[index];
    if (!isVisualCue(candidate) || !candidate.speechId) continue;
    if (candidate.speechAnchor) continue;
    if (candidate.speechId === speech.id && (candidate.speechOffsetMs ?? 0) > 0) continue;
    const range = resolveVisualCueRange(actions, candidate);
    if (range?.speechIds.has(speech.id)) {
      rangedCue = candidate;
      break;
    }
  }
  if (rangedCue) return rangedCue;
  for (let index = speechIndex - 1; index >= 0; index--) {
    const candidate = actions[index];
    if (candidate.type === 'speech') break;
    if (isVisualCue(candidate) && !candidate.speechId) return candidate;
  }
  return null;
}

function findQuoteRange(
  text: string,
  anchor: { quote: string; occurrence?: number },
): { start: number; end: number } | null {
  return findSpeechCueAnchorRange(text, anchor);
}

function validAlignmentSpans(speech: AlignedSpeechAction): SpeechAlignmentSpan[] | null {
  return validTeachingAnimationAlignmentSpans(speech);
}

function resolveAnchorPosition(
  speech: AlignedSpeechAction,
  anchor: { quote: string; occurrence?: number },
  edge: 'start' | 'end',
): { char: number; ms: number } | null {
  const spans = validAlignmentSpans(speech);
  const range = findQuoteRange(speech.text, anchor);
  if (!spans || !range) return null;
  const position = resolveAlignedSpeechCueAnchor(speech.text, spans, anchor);
  if (!position) return null;
  return edge === 'start'
    ? { char: range.start, ms: position.startMs }
    : { char: range.end, ms: position.endMs };
}

function resolveCharacterPosition(
  speech: AlignedSpeechAction,
  charIndex: number,
  edge: 'start' | 'end',
): { char: number; ms: number } | null {
  const spans = validAlignmentSpans(speech);
  if (!spans) return null;
  const char = Math.max(0, Math.min(speech.text.length, charIndex));
  const ms = resolveAlignedSpeechCueBoundary(speech.text, spans, char, edge);
  return ms === null ? null : { char, ms };
}

export class PlaybackEngine {
  private scenes: Scene[] = [];
  private sceneIndex: number = 0;
  private actionIndex: number = 0;
  private mode: EngineMode = 'idle';
  private consumedDiscussions: Set<string> = new Set();

  // Discussion state save
  private savedSceneIndex: number | null = null;
  private savedActionIndex: number | null = null;

  // Discussion topic state
  private currentTopicState: TopicState | null = null;

  // Dependencies
  private audioPlayer: AudioPlayer;
  private actionEngine: ActionEngine;
  private callbacks: PlaybackEngineCallbacks;

  // Scene identity (for snapshot validation)
  private sceneId: string | undefined;

  // Internal state
  private currentTrigger: TriggerEvent | null = null;
  private triggerDelayTimer: ReturnType<typeof setTimeout> | null = null;
  // Reading-time timer for speech actions without pre-generated audio (TTS disabled)
  private speechTimer: ReturnType<typeof setTimeout> | null = null;
  private speechTimerStart: number = 0; // Date.now() when timer was scheduled
  // Browser-native TTS state (Web Speech API)
  private browserTTSActive: boolean = false;
  private browserTTSEventVersion = 0;
  private browserTTSChunks: { text: string; start: number }[] = [];
  private browserTTSChunkIndex: number = 0; // current chunk being spoken
  private browserTTSTotalChars: number = 0;
  private speechTimerRemaining: number = 0; // remaining ms (set on pause)
  private readingDurationMs = 0;
  private speechTimerIsActivityPause: boolean = false;
  private speechTimerIsTimelinePause: boolean = false;
  private activeActivity: ActivityGate | null = null;
  private interactiveReadinessCleanup: (() => void) | null = null;
  private seekVersion = 0;
  private pendingSpeechPosition?: SpeechPosition;
  private currentSpeechPosition?: SpeechPosition;
  private activeEffectRange: ActiveEffectRange | null = null;
  private currentSpeechActionId: string | null = null;
  private currentSpeechAction: AlignedSpeechAction | null = null;
  private speechClockTimer: ReturnType<typeof setInterval> | null = null;
  private speechClockDurationMs = 0;
  private speechCuePoints: SpeechCuePoint[] = [];
  private activeSpeechCuePointKey: string | null = null;
  private speechCueTimer: ReturnType<typeof setTimeout> | null = null;
  private speechCueTimerStartedAt = 0;
  private speechCueTimerRemaining = 0;
  private speechCueQueue: VisualCueAction[] = [];
  private speechCueScheduleSpeechId: string | null = null;
  private whiteboardCuePoints: WhiteboardCuePoint[] = [];
  private executedWhiteboardCues = new Set<string>();
  private whiteboardDrawingCues: WhiteboardDrawingCue[] = [];
  private whiteboardDrawingSpeechId: string | null = null;
  private pendingSynchronousAction: symbol | null = null;
  private teachingAnimationPlans = new Map<string, TeachingAnimationPlan>();
  private readonly teachingAnimationOwner = Symbol('teaching-animation-engine');
  private relationshipPlans = new Map<string, RelationshipPresentationPlan>();
  private readonly relationshipOwner = Symbol('relationship-presentation-engine');

  constructor(
    scenes: Scene[],
    actionEngine: ActionEngine,
    audioPlayer: AudioPlayer,
    callbacks: PlaybackEngineCallbacks = {},
  ) {
    // Current classrooms may contain either a late interactive gate or a slide
    // reading pause encoded as a learner operation. Normalize at playback time
    // as well as generation time so persisted classrooms are fixed immediately.
    this.scenes = scenes.map((scene) => {
      if (!scene.actions) return scene;
      const actions = normalizeRetiredGuidedActions(scene.actions, scene.outlineId ?? scene.id);
      scene = { ...scene, actions };
      if (scene.type === 'interactive') {
        return { ...scene, actions: normalizeStudentActivityPause(actions) };
      }
      if (scene.type === 'slide') {
        return { ...scene, actions: normalizeSlideActivityPause(actions) };
      }
      return scene;
    });
    this.sceneId = scenes[0]?.id;
    this.actionEngine = actionEngine;
    this.audioPlayer = audioPlayer;
    this.callbacks = callbacks;
    this.teachingAnimationPlans = new Map(this.scenes.map((scene) => [scene.id, planTeachingAnimations(scene)]));
    this.relationshipPlans = new Map(this.scenes.map((scene) => [scene.id, planRelationshipPresentation(scene)]));
    for (const scene of this.scenes) {
      const plan = this.teachingAnimationPlans.get(scene.id)!;
      useTeachingAnimationStore.getState().reconcileResources(`${scene.stageId}:${scene.id}`,
        plan.resources.map((entry) => entry.resource), plan.diagnostics);
    }
  }

  // ==================== Public API ====================

  /** Get the current engine mode */
  getMode(): EngineMode {
    return this.mode;
  }

  /** Complete the current student activity early. Duplicate/stale events are ignored. */
  completeActivity(sceneId: string, purpose?: ActivityPurpose): boolean {
    const activity = this.activeActivity;
    if (!activity || activity.sceneId !== sceneId) return false;
    if (purpose && activity.purpose !== purpose) return false;
    return this.finishActivity('user');
  }

  /** Export a serializable playback snapshot */
  getSnapshot(): PlaybackSnapshot {
    return {
      sceneIndex: this.sceneIndex,
      actionIndex: this.actionIndex,
      consumedDiscussions: [...this.consumedDiscussions],
      sceneId: this.sceneId,
    };
  }

  /** Restore playback position from a snapshot */
  restoreFromSnapshot(snapshot: PlaybackSnapshot): void {
    this.sceneIndex = snapshot.sceneIndex;
    this.actionIndex = snapshot.actionIndex;
    this.consumedDiscussions = new Set(snapshot.consumedDiscussions);
  }

  /** idle → playing (from beginning) */
  start(): void {
    if (this.mode !== 'idle') {
      log.warn('Cannot start: not idle, current mode:', this.mode);
      return;
    }

    this.sceneIndex = 0;
    this.actionIndex = 0;
    this.pendingSpeechPosition = undefined;
    this.setMode('playing');
    this.processNext();
  }

  /** idle → playing (continue from current position, e.g. after discussion end) */
  continuePlayback(): void {
    if (this.mode !== 'idle') {
      log.warn('Cannot continue: not idle, current mode:', this.mode);
      return;
    }
    this.setMode('playing');
    const actions = this.scenes[this.sceneIndex]?.actions ?? [];
    const visualCue = findVisualCueForSpeech(actions, this.actionIndex);
    if (visualCue) {
      const pending = Symbol('continue lecture');
      this.pendingSynchronousAction = pending;
      void this.executeActionSafely(visualCue).then(() => {
        if (this.pendingSynchronousAction !== pending) return;
        this.pendingSynchronousAction = null;
        const speech = actions[this.actionIndex];
        this.activeEffectRange = speech?.type === 'speech'
          ? resolveVisualCueRange(actions, visualCue, speech.id)
          : null;
        this.fireEffectCallback(visualCue);
        if (this.mode === 'playing') this.processNext();
      });
    } else {
      this.processNext();
    }
  }

  /** Restart playback from one exact speech cue in the current scene. */
  playSpeechAt(actionIndex: number, startRatio: number = 0, startMs?: number, startChar?: number): boolean {
    const scene = this.scenes[0];
    const action = scene?.actions?.[actionIndex];
    if (!action || action.type !== 'speech' || !action.text.trim()) return false;

    this.stop();
    const seekVersion = ++this.seekVersion;
    this.sceneIndex = 0;
    this.actionIndex = actionIndex;
    const start: SpeechPosition = {
      ratio: Number.isFinite(startRatio) ? Math.max(0, Math.min(0.999, startRatio)) : 0,
      ms: startMs !== undefined && Number.isFinite(startMs) ? Math.max(0, startMs) : undefined,
      char: startChar !== undefined && Number.isFinite(startChar)
        ? Math.max(0, Math.min(action.text.length - 1, Math.floor(startChar))) : undefined,
    };
    this.pendingSpeechPosition = start;
    this.setMode('playing');
    const durationMs = Math.max(0, action.audioDurationSec ?? 0) * 1000
      || validAlignmentSpans(action)?.at(-1)?.endMs || 0;
    const boardHistory = !(scene.actions ?? []).some((candidate) => isWhiteboardAction(candidate) && candidate.speechId)
      ? (scene.actions ?? []).slice(0, actionIndex)
      : orderedActionExecutionEntries(scene.actions ?? []).flatMap(({ action: candidate, actionIndex: index }) => {
      if (!isWhiteboardAction(candidate)) return [];
      if (!candidate.speechId) return index < actionIndex ? [candidate] : [];
      const ownerIndex = scene.actions?.findIndex((item) => item.type === 'speech' && item.id === candidate.speechId) ?? -1;
      const owner = scene.actions?.[ownerIndex];
      if (owner?.type !== 'speech' || ownerIndex > actionIndex) return [];
      const position = this.cueStartPosition(owner, candidate);
      if (!position) return [];
      return ownerIndex < actionIndex || position.ms <= (start.ms ?? start.ratio * durationMs) ? [candidate] : [];
    });
    const pending = Symbol('subtitle seek');
    this.pendingSynchronousAction = pending;
    void this.actionEngine.restoreWhiteboard(boardHistory)
      .then(async () => {
        if (this.seekVersion !== seekVersion) return;
        const visualCue = findVisualCueForSpeech(scene.actions ?? [], actionIndex);
        if (visualCue && this.mode === 'playing') {
          await this.executeActionSafely(visualCue);
          if (this.seekVersion !== seekVersion) return;
          this.activeEffectRange = resolveVisualCueRange(scene.actions ?? [], visualCue, action.id);
          this.fireEffectCallback(visualCue);
        }
        if (this.pendingSynchronousAction === pending) this.pendingSynchronousAction = null;
        if (this.mode === 'playing') this.processNext();
      })
      .catch((cause) => {
        if (this.seekVersion !== seekVersion) return;
        if (this.pendingSynchronousAction === pending) this.pendingSynchronousAction = null;
        const error = cause instanceof Error ? cause : new Error(String(cause));
        log.error('Whiteboard timeline restore failed:', error);
        this.setMode('idle');
        this.callbacks.onError?.(error);
      });
    return true;
  }

  /** Sample synchronously before a lifecycle change can discard the last clock tick. */
  captureSpeechProgress(): void {
    if (this.mode !== 'playing') return;
    if (this.speechTimer) this.reportReadingProgress();
    else if (this.currentSpeechPosition && this.audioPlayer.isPlaying?.()) {
      this.reportMediaProgress(this.audioPlayer.getCurrentTime?.() ?? 0);
    }
  }

  private reportMediaProgress(currentMs: number): void {
    if (!Number.isFinite(currentMs) || currentMs < 0 || !this.currentSpeechPosition) return;
    const duration = this.audioPlayer.getDuration?.() ?? 0;
    if (Number.isFinite(duration) && duration > 0) this.speechClockDurationMs = duration;
    this.currentSpeechPosition.ms = currentMs;
    if (this.speechClockDurationMs > 0) {
      this.currentSpeechPosition.ratio = Math.min(1, currentMs / this.speechClockDurationMs);
      this.callbacks.onSpeechProgress?.(this.currentSpeechPosition.ratio);
    }
  }

  /** playing → paused | live → paused (abort SSE, truncate, topic pending) */
  pause(): void {
    if (this.mode === 'playing') {
      if (this.currentSpeechAction && this.audioPlayer.isPlaying()) {
        const currentMs = this.audioPlayer.getCurrentTime?.() ?? 0;
        this.reportMediaProgress(currentMs);
        this.reconcileSpeechCuesAtMediaTime(currentMs);
      }
      // Cancel pending timers
      if (this.triggerDelayTimer) {
        clearTimeout(this.triggerDelayTimer);
        this.triggerDelayTimer = null;
        // processNext advances the cursor before showing a delayed trigger.
        // Rewind so resume schedules that trigger again instead of skipping it.
        this.actionIndex = Math.max(0, this.actionIndex - 1);
      }
      if (this.speechTimer) {
        this.reportReadingProgress();
        // Save remaining time so resume() can reschedule
        this.speechTimerRemaining = Math.max(
          0,
          this.speechTimerRemaining - (Date.now() - this.speechTimerStart),
        );
        clearTimeout(this.speechTimer);
        this.speechTimer = null;
      }
      this.setMode('paused');
      this.actionEngine.pauseEffects?.();
      this.pauseSpeechCueSchedule();
      // Freeze TTS — but skip if waiting on ProactiveCard (no active speech)
      if (!this.currentTrigger) {
        if (this.browserTTSActive) {
          this.browserTTSEventVersion++;
          // Firefox cannot reliably resume synthesis. Preserve the last
          // reported word boundary, or the chunk start if none was emitted.
          window.speechSynthesis?.cancel();
          // Note: cancel fires onerror('canceled'), which we ignore (see playBrowserTTSChunk)
        } else {
          // A seek may still be waiting for metadata. Pause that pending start
          // too, so it cannot begin audibly after the user has paused.
          this.audioPlayer.pause();
        }
      }
    } else if (this.mode === 'live') {
      this.setMode('paused');
      this.currentTopicState = 'pending';
      // Caller is responsible for aborting SSE
    } else {
      log.warn('Cannot pause: mode is', this.mode);
    }
  }

  /** paused → playing (TTS resume) | paused (in discussion) → live */
  resume(): void {
    if (this.mode !== 'paused') {
      log.warn('Cannot resume: not paused, mode is', this.mode);
      return;
    }

    if (this.currentTopicState === 'pending') {
      // Resume discussion → live
      this.currentTopicState = 'active';
      this.setMode('live');
    } else if (this.currentTrigger) {
      // Waiting on ProactiveCard — just resume mode, don't touch audio
      this.setMode('playing');
    } else {
      // Resume lecture
      this.setMode('playing');
      this.actionEngine.resumeEffects?.();
      if (this.pendingSynchronousAction) return;
      // Indefinite task and quiz gates have no timer to reschedule. Pausing
      // and resuming must not advance the already-incremented action cursor.
      if (this.activeActivity && !this.speechTimerIsActivityPause) return;
      this.resumeSpeechCueSchedule();
      if (this.browserTTSActive && this.currentSpeechAction) {
        this.playBrowserTTS(this.currentSpeechAction, this.currentSpeechPosition?.char ?? 0);
      } else if (this.audioPlayer.hasActiveAudio()) {
        // Audio is paused — resume it; TTS onend will call processNext
        this.audioPlayer.resume();
      } else if (this.speechTimerRemaining > 0) {
        // Reading timer was paused — reschedule with remaining time
        this.speechTimerStart = Date.now();
        this.startReadingClock();
        this.speechTimer = setTimeout(() => {
          if (this.speechTimerIsActivityPause) {
            this.finishActivity('timeout');
          } else if (this.speechTimerIsTimelinePause) {
            this.speechTimer = null;
            this.speechTimerRemaining = 0;
            this.speechTimerIsTimelinePause = false;
            if (this.mode === 'playing') this.processNext();
          } else {
            this.speechTimer = null;
            this.speechTimerRemaining = 0;
            if (this.currentSpeechAction) this.updateTeachingAnimation(this.currentSpeechAction.text.length, 'character', true);
            this.finishSpeechEffect(this.currentSpeechActionId);
            this.callbacks.onSpeechEnd?.();
            if (this.mode === 'playing') this.processNext();
          }
        }, this.speechTimerRemaining);
      } else {
        // Only onEnded consumes a speech. If the element was evicted while
        // paused, reopen this clip at its last media position.
        if (this.currentSpeechPosition && !this.readingDurationMs) {
          this.pendingSpeechPosition = this.currentSpeechPosition;
          this.currentSpeechPosition = undefined;
          this.actionIndex = Math.max(0, this.actionIndex - 1);
          this.seekVersion++;
        }
        if (!this.pendingSynchronousAction) this.processNext();
      }
    }
  }

  /** → idle */
  stop(): void {
    this.captureSpeechProgress();
    this.seekVersion++;
    this.interactiveReadinessCleanup?.();
    // Set mode BEFORE stopping audio to prevent spurious processNext from
    // synchronous onend callbacks (see handleUserInterrupt for details).
    this.setMode('idle');
    this.pendingSynchronousAction = null;
    this.audioPlayer.stop();
    this.cancelBrowserTTS();
    this.actionEngine.clearEffects();
    this.actionEngine.resetWhiteboardDrawing?.();
    useWhiteboardDrawingStore.getState().reset();
    this.clearTeachingAnimation();
    if (!useTeachingAnimationStore.getState().ownsSurface) useCanvasStore.getState().setWhiteboardOpen(false);
    if (this.triggerDelayTimer) {
      clearTimeout(this.triggerDelayTimer);
      this.triggerDelayTimer = null;
    }
    if (this.speechTimer) {
      clearTimeout(this.speechTimer);
      this.speechTimer = null;
    }
    this.speechTimerRemaining = 0;
    this.speechTimerIsActivityPause = false;
    this.speechTimerIsTimelinePause = false;
    this.activeActivity = null;
    this.sceneIndex = 0;
    this.actionIndex = 0;
    this.savedSceneIndex = null;
    this.savedActionIndex = null;
    this.currentTopicState = null;
    this.currentTrigger = null;
    this.pendingSpeechPosition = undefined;
    this.currentSpeechPosition = undefined;
    this.activeEffectRange = null;
    this.currentSpeechActionId = null;
    this.currentSpeechAction = null;
    this.clearSpeechCueSchedule();
  }

  /** User clicks "Join" on ProactiveCard → save cursor → live */
  confirmDiscussion(): void {
    if (!this.currentTrigger) {
      log.warn('confirmDiscussion called but no trigger');
      return;
    }

    // Mark consumed so it won't re-trigger on replay
    this.consumedDiscussions.add(this.currentTrigger.id);

    // Save lecture state — keep actionIndex as-is (past the discussion).
    // Discussions are placed after all speech actions, so the preceding
    // speech was already fully played; no need to replay it.
    this.savedSceneIndex = this.sceneIndex;
    this.savedActionIndex = this.actionIndex;

    // Enter live mode
    this.currentTopicState = 'active';
    this.setMode('live');
    this.clearTeachingAnimation();

    // Notify callbacks
    this.callbacks.onProactiveHide?.();
    this.callbacks.onDiscussionConfirmed?.(
      this.currentTrigger.question,
      this.currentTrigger.prompt,
      this.currentTrigger.agentId,
    );
    this.currentTrigger = null;
  }

  /** User clicks "Skip" on ProactiveCard → consumed → processNext */
  skipDiscussion(): void {
    if (this.currentTrigger) {
      this.consumedDiscussions.add(this.currentTrigger.id);
      this.currentTrigger = null;
    }
    this.callbacks.onProactiveHide?.();

    if (this.mode === 'playing') {
      this.processNext();
    }
  }

  /** End discussion → restore lecture → idle (user clicks "start" to continue) */
  handleEndDiscussion(): void {
    this.actionEngine.clearEffects();
    this.currentTopicState = 'closed';

    // Close whiteboard if it was open during the discussion
    useCanvasStore.getState().setWhiteboardOpen(false);

    // Restore lecture state
    this.restoreSavedLectureState();

    this.setMode('idle');
    this.callbacks.onDiscussionEnd?.();
  }

  /**
   * Exit live discussion mode after a request failure without treating it as a
   * normal discussion end. The chat session stays retryable; this only restores
   * the playback engine to a coherent non-live state.
   */
  handleDiscussionError(): void {
    const hasSavedLectureState = this.savedSceneIndex !== null && this.savedActionIndex !== null;
    const isLiveTopic =
      this.mode === 'live' || (this.mode === 'paused' && this.currentTopicState === 'pending');

    if (!isLiveTopic && !hasSavedLectureState) {
      return;
    }

    this.actionEngine.clearEffects();
    useCanvasStore.getState().setWhiteboardOpen(false);
    this.currentTopicState = 'closed';
    this.currentTrigger = null;
    this.restoreSavedLectureState();
    this.setMode('idle');
  }

  /** User sends a message during playback → interrupt → live mode */
  handleUserInterrupt(text: string): void {
    this.captureSpeechProgress();
    if (this.mode === 'playing' || this.mode === 'paused') {
      // processNext already advanced past the active speech. A pending seek
      // or failed clip, in contrast, still points to the speech itself.
      if (this.savedSceneIndex === null) {
        this.savedSceneIndex = this.sceneIndex;
        this.savedActionIndex = this.pendingSpeechPosition ? this.actionIndex : Math.max(0, this.actionIndex - 1);
        if (this.currentSpeechPosition) {
          this.pendingSpeechPosition = this.currentSpeechPosition;
          this.currentSpeechPosition = undefined;
          // A reading fallback owns a separate end timer. It cannot finish
          // the clip or credit the remaining text during a discussion.
          if (this.speechTimer) clearTimeout(this.speechTimer);
          this.speechTimer = null;
          this.speechTimerRemaining = 0;
        }
      }

      // Cancel pending trigger delay
      if (this.triggerDelayTimer) {
        clearTimeout(this.triggerDelayTimer);
        this.triggerDelayTimer = null;
      }
    }

    // Set mode BEFORE stopping audio — speechSynthesis.cancel() may fire the
    // onend callback synchronously, and the processNext guard checks
    // `this.mode === 'playing'`.  Setting mode first prevents a spurious
    // processNext that would advance actionIndex past the interrupted speech.
    this.seekVersion++;
    this.pendingSynchronousAction = null;
    this.currentTopicState = 'active';
    this.setMode('live');
    this.actionEngine.clearEffects();
    this.activeEffectRange = null;
    this.clearSpeechCueSchedule();
    this.clearTeachingAnimation();
    this.audioPlayer.stop();
    this.cancelBrowserTTS();
    this.callbacks.onUserInterrupt?.(text);
  }

  /** Whether all remaining actions have been consumed (no speech left to play) */
  isExhausted(): boolean {
    if (this.activeActivity) return false;
    if (this.speechTimerIsTimelinePause && this.speechTimerRemaining > 0) return false;
    let si = this.sceneIndex;
    let ai = this.actionIndex;
    while (si < this.scenes.length) {
      const actions = this.scenes[si].actions || [];
      while (ai < actions.length) {
        const action = actions[ai];
        // Consumed discussions don't count as remaining work
        if (action.type === 'discussion' && this.consumedDiscussions.has(action.id)) {
          ai++;
          continue;
        }
        return false;
      }
      si++;
      ai = 0;
    }
    return true;
  }

  // ==================== Private ====================

  private setMode(mode: EngineMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.callbacks.onModeChange?.(mode);
  }

  private clearSpeechCueSchedule(): void {
    if (this.speechClockTimer) clearInterval(this.speechClockTimer);
    this.speechClockTimer = null;
    this.speechClockDurationMs = 0;
    this.readingDurationMs = 0;
    this.speechCuePoints = [];
    this.activeSpeechCuePointKey = null;
    if (this.speechCueTimer) clearTimeout(this.speechCueTimer);
    this.speechCueTimer = null;
    this.speechCueTimerStartedAt = 0;
    this.speechCueTimerRemaining = 0;
    this.speechCueQueue = [];
    this.speechCueScheduleSpeechId = null;
    this.whiteboardCuePoints = [];
    this.executedWhiteboardCues.clear();
    this.whiteboardDrawingCues = [];
    this.whiteboardDrawingSpeechId = null;
  }

  private pauseSpeechCueSchedule(): void {
    if (this.speechClockTimer) clearInterval(this.speechClockTimer);
    this.speechClockTimer = null;
    if (!this.speechCueTimer) return;
    clearTimeout(this.speechCueTimer);
    this.speechCueTimer = null;
    this.speechCueTimerRemaining = Math.max(
      0,
      this.speechCueTimerRemaining - (Date.now() - this.speechCueTimerStartedAt),
    );
  }

  private resumeSpeechCueSchedule(): void {
    if (this.currentSpeechAction && this.audioPlayer.hasActiveAudio()) {
      this.startAudioSpeechClock(this.currentSpeechAction);
      return;
    }
    if (
      this.speechCueScheduleSpeechId !== this.currentSpeechActionId
      || this.speechCueQueue.length === 0
    ) return;
    this.scheduleNextSpeechCue(this.speechCueTimerRemaining);
  }

  private cueStartPosition(
    speech: AlignedSpeechAction,
    cue: VisualCueAction | TimedLaserWaypoint | WhiteboardAction,
    allowCharacterBoundary = false,
  ): { ms: number; char: number | null } | null {
    const anchor = cue.speechAnchor;
    if (anchor) {
      const position = resolveAnchorPosition(speech, anchor, 'start');
      if (!position && allowCharacterBoundary) {
        const range = findQuoteRange(speech.text, anchor);
        if (range) {
          return {
            char: range.start,
            ms: speech.text.length > 0 ? (range.start / speech.text.length) * 1_000 : 0,
          };
        }
      }
      // Anchored cues explicitly promise semantic timing. Never fall back to a
      // guessed media offset. Browser speech may instead use its real character
      // boundary events, which are independent of the server audio timeline.
      if (!position) return null;
      return position;
    }
    const offset = Number(cue.speechOffsetMs ?? 0);
    return Number.isFinite(offset) && offset >= 0 ? { ms: offset, char: null } : null;
  }

  private buildSpeechCuePoints(
    speech: AlignedSpeechAction,
    durationMs: number,
    allowCharacterBoundary = false,
  ): SpeechCuePoint[] {
    const actions = this.scenes[this.sceneIndex]?.actions ?? [];
    const points: Array<Omit<SpeechCuePoint, 'endMs' | 'endChar'>> = [];
    actions.forEach((candidate, actionIndex) => {
      if (!isVisualCue(candidate) || candidate.speechId !== speech.id) return;
      if (!resolveVisualCueRange(actions, candidate)?.speechIds.has(speech.id)) return;
      const cue = candidate as TimedVisualCueAction;
      const start = this.cueStartPosition(speech, cue, allowCharacterBoundary);
      if (!start) return;
      const alignedEndAnchor = cue.endSpeechAnchor
        ? resolveAnchorPosition(speech, cue.endSpeechAnchor, 'end')
        : null;
      const characterEndAnchor = cue.endSpeechAnchor && allowCharacterBoundary
        ? findQuoteRange(speech.text, cue.endSpeechAnchor)
        : null;
      if (cue.endSpeechAnchor && !alignedEndAnchor && !characterEndAnchor) return;

      const waypoints = cue.type === 'laser'
        ? (cue.waypoints ?? []) as TimedLaserWaypoint[]
        : [];
      const hasTimedWaypoints = waypoints.some(
        (waypoint) => waypoint.speechAnchor || waypoint.speechOffsetMs !== undefined,
      );
      const primaryAction = hasTimedWaypoints
        ? { ...cue, waypoints: undefined }
        : cue;
      points.push({
        key: `${actionIndex}:primary`,
        action: primaryAction,
        startMs: start.ms,
        startChar: start.char,
      });

      if (cue.type === 'laser' && hasTimedWaypoints) {
        waypoints.forEach((waypoint, waypointIndex) => {
          const waypointStart = this.cueStartPosition(speech, waypoint, allowCharacterBoundary);
          if (!waypointStart) return;
          points.push({
            key: `${actionIndex}:waypoint:${waypointIndex}`,
            action: {
              ...cue,
              elementId: waypoint.elementId,
              selector: waypoint.selector,
              speechAnchor: waypoint.speechAnchor,
              speechOffsetMs: waypoint.speechOffsetMs,
              waypoints: undefined,
            },
            startMs: waypointStart.ms,
            startChar: waypointStart.char,
          });
        });
      }
    });

    points.sort((left, right) => left.startMs - right.startMs);
    return points.map((point, index) => {
      const cue = point.action as TimedVisualCueAction;
      const endAnchor = cue.endSpeechAnchor
        ? resolveAnchorPosition(speech, cue.endSpeechAnchor, 'end')
        : null;
      const characterEnd = cue.endSpeechAnchor && allowCharacterBoundary
        ? findQuoteRange(speech.text, cue.endSpeechAnchor)?.end ?? null
        : null;
      const explicitEndOffset = Number(cue.endSpeechOffsetMs);
      const nextStart = points[index + 1]?.startMs;
      const startAnchorRange = cue.speechAnchor
        ? findQuoteRange(speech.text, cue.speechAnchor)
        : null;
      const defaultEndChar = startAnchorRange
        ? speechCueSentenceEnd(speech.text, startAnchorRange.end)
        : speech.text.length;
      const spans = validAlignmentSpans(speech);
      const alignedRange = startAnchorRange && spans
        ? resolveAlignedSpeechCueRange(
            speech.text,
            spans,
            startAnchorRange.start,
            endAnchor?.char ?? defaultEndChar,
          )
        : null;
      if (startAnchorRange && !alignedRange && !allowCharacterBoundary) return null;
      const defaultEndPosition = alignedRange
        ? { char: defaultEndChar, ms: alignedRange.endMs }
        : resolveCharacterPosition(speech, defaultEndChar, 'end');
      const defaultEndMs = Number.isFinite(explicitEndOffset) && explicitEndOffset > point.startMs
        ? explicitEndOffset
        : defaultEndPosition?.ms ?? durationMs;
      let endMs = resolveSpeechCueEnd({
        start: point.startMs,
        defaultEnd: defaultEndMs,
        explicitEnd: endAnchor?.ms,
        nextStart,
      });
      if (
        cue.type === 'laser'
        && point.startChar === null
        && cue.duration !== undefined
        && !nextStart
        && !endAnchor
      ) {
        endMs = Math.min(endMs, point.startMs + Math.max(0, cue.duration));
      }
      return {
        ...point,
        endMs: Math.max(point.startMs, endMs),
        endChar: point.startChar === null
          ? null
          : resolveSpeechCueEnd({
              start: point.startChar,
              defaultEnd: defaultEndChar,
              explicitEnd: endAnchor?.char ?? characterEnd,
              nextStart: points[index + 1]?.startChar,
            }),
      };
    }).filter((point): point is SpeechCuePoint => point !== null);
  }

  private activateSpeechCuePoint(point: SpeechCuePoint, currentMs: number): void {
    if (useCanvasStore.getState().whiteboardOpen) return;
    if (this.activeSpeechCuePointKey === point.key) return;
    const remainingMs = Math.max(150, point.endMs - currentMs);
    const action = point.action.type === 'laser'
      ? {
          ...point.action,
          duration: remainingMs,
          waypoints: undefined,
          timelineControlled: true,
        } as LaserAction
      : point.action;
    void this.executeActionSafely(action);
    const actions = this.scenes[this.sceneIndex]?.actions ?? [];
    this.activeEffectRange = resolveVisualCueRange(actions, point.action, point.action.speechId);
    this.activeSpeechCuePointKey = point.key;
    this.fireEffectCallback(action);
  }

  private reconcileSpeechCuesAtMediaTime(currentMs: number): void {
    this.updateTeachingAnimation(currentMs, 'media');
    this.reconcileWhiteboardCues(currentMs);
    const point = [...this.speechCuePoints]
      .reverse()
      .find((candidate) => currentMs >= candidate.startMs && currentMs < candidate.endMs);
    if (point) {
      this.activateSpeechCuePoint(point, currentMs);
    } else if (this.activeSpeechCuePointKey) {
      this.actionEngine.clearEffects();
      this.activeEffectRange = null;
      this.activeSpeechCuePointKey = null;
    }
  }

  private reconcileSpeechCuesAtCharacter(charIndex: number): void {
    this.updateTeachingAnimation(charIndex, 'character');
    this.reconcileWhiteboardCues(charIndex, true);
    const point = [...this.speechCuePoints]
      .reverse()
      .find((candidate) => (
        candidate.startChar !== null
        && charIndex >= candidate.startChar
        && (candidate.endChar === null || charIndex < candidate.endChar)
      ));
    if (point) this.activateSpeechCuePoint(point, point.startMs);
    else if (this.activeSpeechCuePointKey) {
      this.actionEngine.clearEffects();
      this.activeEffectRange = null;
      this.activeSpeechCuePointKey = null;
    }
  }

  private updateTeachingAnimation(position: number, unit: 'media' | 'character', staticOnly = false): void {
    const scene = this.scenes[this.sceneIndex];
    if (this.mode !== 'playing' || !scene || !this.currentSpeechActionId) return;
    const relationshipPlan = this.relationshipPlans.get(scene.id);
    if (relationshipPlan && relationshipPlan.frameCount > 1) {
      // Reading timers are estimates. Only the real audio clock or browser
      // voice character boundaries may advance a relationship automatically.
      const frame = staticOnly
        ? { frameIndex: 0, diagnostics: [...relationshipPlan.diagnostics, '当前讲稿无精确语音时钟，关系步骤可手动查看'], automatic: false }
        : relationshipFrameAt(relationshipPlan, { speechId: this.currentSpeechActionId, position, unit });
      useRelationshipPresentationStore.getState().update(relationshipPageScope(scene.stageId, scene.id), frame.frameIndex,
        frame.diagnostics, this.relationshipOwner, frame.automatic);
    }
    const plan = this.teachingAnimationPlans.get(scene.id);
    if (!plan || !plan.resources.length && !plan.diagnostics.length) return;
    const frame = teachingAnimationAt(plan, { speechId: this.currentSpeechActionId, position, unit });
    if (staticOnly) {
      if (frame.cursor && frame.history.some((cursor) => cursor.resource.id === frame.cursor!.resource.id
        && cursor.beatIndex === frame.cursor!.beatIndex)) frame.cursor = { ...frame.cursor, progress: 1 };
      frame.history = frame.history.map((cursor) => ({ ...cursor, progress: 1 }));
    }
    useTeachingAnimationStore.getState().update(`${scene.stageId}:${scene.id}`, frame.cursor, frame.history,
      [...plan.diagnostics, ...frame.diagnostics, ...(staticOnly ? ['当前讲稿无音频，教学动画按已到达的文本边界显示静态步骤'] : [])], this.teachingAnimationOwner);
    if (useTeachingAnimationStore.getState().ownsSurface) {
      this.actionEngine.clearEffects(); this.activeEffectRange = null; this.activeSpeechCuePointKey = null;
    }
  }

  private clearTeachingAnimation(): void {
    const scene = this.scenes[this.sceneIndex];
    if (scene) useTeachingAnimationStore.getState().clearLive(`${scene.stageId}:${scene.id}`, this.teachingAnimationOwner);
    if (scene) useRelationshipPresentationStore.getState().clear(relationshipPageScope(scene.stageId, scene.id), this.relationshipOwner);
  }

  private reportReadingProgress(): void {
    if (!this.readingDurationMs || this.mode !== 'playing') return;
    const remaining = this.speechTimerRemaining - (Date.now() - this.speechTimerStart);
    const ratio = Math.max(0, Math.min(1, 1 - remaining / this.readingDurationMs));
    if (this.currentSpeechPosition) this.currentSpeechPosition.ratio = ratio;
    this.callbacks.onSpeechProgress?.(ratio);
  }

  private startReadingClock(): void {
    if (!this.readingDurationMs || !this.callbacks.onSpeechProgress) return;
    this.speechClockTimer = setInterval(() => this.reportReadingProgress(), 100);
  }

  private startAudioSpeechClock(speech: AlignedSpeechAction): void {
    if (this.currentSpeechActionId !== speech.id || !this.audioPlayer.hasActiveAudio()) return;
    if (this.speechClockTimer) clearInterval(this.speechClockTimer);
    const duration = this.audioPlayer.getDuration?.() ?? 0;
    const alignedDuration = validAlignmentSpans(speech)?.at(-1)?.endMs ?? 0;
    this.speechClockDurationMs = duration > 0
      ? duration
      : Math.max(Math.max(0, speech.audioDurationSec ?? 0) * 1000, alignedDuration);
    this.speechCuePoints = this.buildSpeechCuePoints(speech, this.speechClockDurationMs);
    this.whiteboardCuePoints = this.buildWhiteboardCuePoints(speech);
    this.prepareWhiteboardDrawing(speech, this.speechClockDurationMs);
    const update = () => {
      if (this.mode !== 'playing' || this.currentSpeechActionId !== speech.id) return;
      if (!this.audioPlayer.isPlaying()) return;
      const currentMs = this.audioPlayer.getCurrentTime?.() ?? 0;
      this.reportMediaProgress(currentMs);
      this.reconcileSpeechCuesAtMediaTime(currentMs);
    };
    update();
    this.speechClockTimer = setInterval(update, SPEECH_CLOCK_INTERVAL_MS);
  }

  private buildWhiteboardCuePoints(speech: AlignedSpeechAction, allowCharacterBoundary = false): WhiteboardCuePoint[] {
    return orderedActionExecutionEntries(this.scenes[this.sceneIndex]?.actions ?? []).flatMap(({ action }) => {
      if (!isWhiteboardAction(action) || action.speechId !== speech.id) return [];
      const position = this.cueStartPosition(speech, action, allowCharacterBoundary);
      return position ? [{ action, startMs: position.ms, startChar: position.char }] : [];
    });
  }

  private reconcileWhiteboardCues(position: number, byCharacter = false): void {
    if (this.mode !== 'playing') return;
    this.updateWhiteboardDrawing(position);
    const due = this.whiteboardCuePoints.filter((point) => !this.executedWhiteboardCues.has(point.action.id)
      && (byCharacter ? point.startChar !== null && point.startChar <= position : point.startMs <= position));
    if (!due.length) return;
    try {
      this.actionEngine.executeWhiteboardTimeline(due.map((point) => point.action));
      for (const point of due) this.executedWhiteboardCues.add(point.action.id);
      this.activeEffectRange = null;
      this.activeSpeechCuePointKey = null;
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error(String(cause));
      log.error('Whiteboard speech timeline failed:', error);
      this.stop();
      this.callbacks.onError?.(error);
    }
  }

  private prepareWhiteboardDrawing(speech: SpeechAction, duration: number, byCharacter = false): void {
    const scene = this.scenes[this.sceneIndex];
    if (!scene || duration <= 0) return;
    this.whiteboardDrawingCues = planWhiteboardDrawing({ actions: scene.actions ?? [], speech, duration, byCharacter });
    this.whiteboardDrawingSpeechId = speech.id;
  }

  private updateWhiteboardDrawing(position: number): void {
    if (this.mode !== 'playing' || this.whiteboardDrawingSpeechId !== this.currentSpeechActionId) return;
    const scene = this.scenes[this.sceneIndex];
    if (!scene || !this.whiteboardDrawingCues.length) return;
    useWhiteboardDrawingStore.getState().update(`${scene.stageId}:${scene.id}`,
      whiteboardDrawingFrame(this.whiteboardDrawingCues, position));
  }

  private scheduleNextSpeechCue(delayMs: number): void {
    if (this.speechCueQueue.length === 0 || !this.speechCueScheduleSpeechId) return;
    this.speechCueTimerRemaining = Math.max(0, delayMs);
    if (this.mode !== 'playing') return;
    this.speechCueTimerStartedAt = Date.now();
    this.speechCueTimer = setTimeout(() => {
      this.speechCueTimer = null;
      this.speechCueTimerRemaining = 0;
      const cue = this.speechCueQueue.shift();
      if (
        !cue
        || this.mode !== 'playing'
        || this.currentSpeechActionId !== this.speechCueScheduleSpeechId
      ) return;
      void this.executeActionSafely(cue);
      const actions = this.scenes[this.sceneIndex]?.actions ?? [];
      this.activeEffectRange = resolveVisualCueRange(actions, cue, cue.speechId);
      this.fireEffectCallback(cue);
      const next = this.speechCueQueue[0];
      if (next) {
        const speed = Math.max(0.1, this.callbacks.getPlaybackSpeed?.() ?? 1);
        const interval = Math.max(
          0,
          ((next.speechOffsetMs ?? 0) - (cue.speechOffsetMs ?? 0)) / speed,
        );
        this.scheduleNextSpeechCue(interval);
      }
    }, this.speechCueTimerRemaining);
  }

  private startSpeechCueSchedule(
    speech: SpeechAction,
    startRatio: number,
    durationMs: number,
  ): void {
    if (this.currentSpeechActionId !== speech.id) return;
    this.clearSpeechCueSchedule();
    const actions = this.scenes[this.sceneIndex]?.actions ?? [];
    const cues = actions
      .filter((action): action is VisualCueAction => (
        isVisualCue(action)
        && action.speechId === speech.id
        && !action.speechAnchor
        && (action.speechOffsetMs ?? 0) > 0
        && Boolean(resolveVisualCueRange(actions, action)?.speechIds.has(speech.id))
      ))
      .sort((left, right) => (
        (left.speechOffsetMs ?? 0) - (right.speechOffsetMs ?? 0)
      ));
    if (cues.length === 0) return;

    const mediaDuration = durationMs > 0
      ? durationMs
      : estimatedSpeechMediaDurationMs(speech.text);
    const currentMediaMs = Math.max(0, Math.min(0.999, startRatio)) * mediaDuration;
    const elapsed = cues.filter((cue) => (cue.speechOffsetMs ?? 0) <= currentMediaMs);
    const latest = elapsed.at(-1);
    if (latest) {
      const offset = latest.speechOffsetMs ?? 0;
      const stillVisible = latest.type === 'spotlight'
        || currentMediaMs - offset < (latest.duration ?? LASER_DEFAULT_DURATION_MS);
      if (stillVisible) {
        void this.executeActionSafely(latest);
        this.activeEffectRange = resolveVisualCueRange(actions, latest, speech.id);
        this.fireEffectCallback(latest);
      } else {
        this.actionEngine.clearEffects();
        this.activeEffectRange = null;
      }
    }

    this.speechCueQueue = cues.filter((cue) => (cue.speechOffsetMs ?? 0) > currentMediaMs);
    this.speechCueScheduleSpeechId = speech.id;
    const next = this.speechCueQueue[0];
    if (!next) return;
    const speed = Math.max(0.1, this.callbacks.getPlaybackSpeed?.() ?? 1);
    this.scheduleNextSpeechCue(((next.speechOffsetMs ?? 0) - currentMediaMs) / speed);
  }

  private restoreSavedLectureState(): void {
    if (this.savedSceneIndex !== null && this.savedActionIndex !== null) {
      this.sceneIndex = this.savedSceneIndex;
      this.actionIndex = this.savedActionIndex;
    }
    this.savedSceneIndex = null;
    this.savedActionIndex = null;
  }

  private finishActivity(reason: ActivityCompletionReason): boolean {
    const activity = this.activeActivity;
    if (!activity) return false;

    this.activeActivity = null;
    if (this.speechTimer) {
      clearTimeout(this.speechTimer);
      this.speechTimer = null;
    }
    this.speechTimerRemaining = 0;
    this.speechTimerIsActivityPause = false;
    this.speechTimerIsTimelinePause = false;
    this.callbacks.onActivityComplete?.(activity, reason);
    if (this.mode === 'playing') queueMicrotask(() => this.processNext());
    return true;
  }

  /**
   * Get the current action, or null if playback is complete.
   * Advances sceneIndex automatically when a scene's actions are exhausted.
   * A scene with no actions yields one synthetic dwell beat (so the slide still
   * shows) instead of being skipped — see {@link resolvePlaybackCursor}.
   */
  private getCurrentAction(): { action: Action; sceneId: string } | null {
    const res = resolvePlaybackCursor(this.scenes, this.sceneIndex, this.actionIndex);
    if (!res) return null;
    this.sceneIndex = res.sceneIndex;
    this.actionIndex = res.actionIndex;
    return { action: res.action, sceneId: res.sceneId };
  }

  /** One adjacent lecture clip; never preload beyond a student activity. */
  private getNextNarrationUrl(): string | undefined {
    for (let sceneIndex = this.sceneIndex; sceneIndex <= this.sceneIndex + 1; sceneIndex++) {
      const scene = this.scenes[sceneIndex];
      if (!scene || scene.type !== 'slide') return;
      const actions = scene.actions ?? [];
      const start = sceneIndex === this.sceneIndex ? this.actionIndex : 0;
      for (let index = start; index < actions.length; index++) {
        const action = actions[index];
        if (action.type === 'discussion' && !this.consumedDiscussions.has(action.id)) return;
        if (action.type === 'play_video') return;
        if (action.type !== 'speech') continue;
        const timed = action as SpeechAction & { activityPauseSec?: number; timelinePauseSec?: number };
        if (Number(timed.activityPauseSec) > 0) return;
        if (Number(timed.timelinePauseSec) > 0) continue;
        return action.audioUrl;
      }
    }
  }

  /**
   * Core processing loop: consume the next action.
   */
  private async processNext(): Promise<void> {
    if (this.mode !== 'playing') return;

    const playbackVersion = this.seekVersion;
    const previousSceneIndex = this.sceneIndex;
    const current = this.getCurrentAction();

    // Check for scene boundary (fire scene change callback at start of each new scene)
    if (current && (this.actionIndex === 0 || previousSceneIndex !== this.sceneIndex)) {
      const scene = this.scenes[this.sceneIndex];
      this.actionEngine.clearEffects();
      this.activeEffectRange = null;
      this.clearSpeechCueSchedule();
      this.clearTeachingAnimation();
      const animationPlan = this.teachingAnimationPlans.get(scene.id);
      const initialFrame = animationPlan?.teachingSurface === 'animation' ? initialTeachingAnimationFrame(animationPlan) : null;
      useTeachingAnimationStore.getState().update(`${scene.stageId}:${scene.id}`, initialFrame, [],
        animationPlan?.diagnostics, this.teachingAnimationOwner);
      const relationshipPlan = this.relationshipPlans.get(scene.id);
      if (relationshipPlan?.frameCount && relationshipPlan.frameCount > 1) useRelationshipPresentationStore.getState()
        .update(relationshipPageScope(scene.stageId, scene.id), 0, relationshipPlan.diagnostics, this.relationshipOwner, false);
      this.callbacks.onSceneChange?.(scene.id);
      this.callbacks.onSpeakerChange?.('teacher');
      if (!initialFrame) useCanvasStore.getState().setWhiteboardOpen(false);
      if (scene.actions?.some((candidate) => isWhiteboardAction(candidate) && candidate.speechId)) {
        const pending = Symbol('prepare whiteboard');
        this.pendingSynchronousAction = pending;
        await this.actionEngine.restoreWhiteboard?.([]);
        if (this.pendingSynchronousAction !== pending) return;
        this.pendingSynchronousAction = null;
        if (this.mode !== 'playing' || this.seekVersion !== playbackVersion) return;
      }
    }
    if (!current) {
      // All scenes complete
      this.clearSpeechCueSchedule();
      this.actionEngine.clearEffects();
      this.clearTeachingAnimation();
      this.setMode('idle');
      this.callbacks.onComplete?.();
      return;
    }

    const { action, sceneId } = current;
    const currentScene = this.scenes[this.sceneIndex];
    if (currentScene.content.type === 'interactive' && currentScene.content.executionPolicy === 'learner-paced-v1'
      && !useSceneRuntimeErrors.getState().ready[sceneId]) {
      if (this.interactiveReadinessCleanup) return;
      // Initial narration must wait for the real iframe, including asynchronous
      // setup. This is a runtime handshake, not a generation review or rewrite.
      let unsubscribe = () => {};
      const cleanup = () => {
        clearTimeout(timer);
        unsubscribe();
        if (this.interactiveReadinessCleanup === cleanup) this.interactiveReadinessCleanup = null;
      };
      const fail = (message: string) => {
        cleanup();
        if (this.seekVersion !== playbackVersion || this.scenes[this.sceneIndex]?.id !== sceneId) return;
        this.setMode('idle');
        this.callbacks.onError?.(new Error(message));
      };
      const timer = setTimeout(() => fail('互动页面尚未准备好，请检查页面提示后重试。'), 30_000);
      this.interactiveReadinessCleanup = cleanup;
      const observe = () => {
        if (this.seekVersion !== playbackVersion || this.scenes[this.sceneIndex]?.id !== sceneId) { cleanup(); return; }
        const state = useSceneRuntimeErrors.getState();
        if (state.errors[sceneId]?.length) { fail('互动页面初始化失败，请检查页面提示后重试。'); return; }
        if (state.ready[sceneId]) {
          cleanup();
          if (this.mode === 'playing') queueMicrotask(() => this.processNext());
        }
      };
      unsubscribe = useSceneRuntimeErrors.subscribe(observe);
      observe();
      return;
    }

    // Notify progress BEFORE advancing the cursor so the snapshot points at
    // the current action.  On restore the same action will be replayed — this
    // is the desired behaviour for speech (user may have only heard half).
    this.callbacks.onProgress?.(this.getSnapshot());

    this.actionIndex++;

    // Bound board actions are dispatched by their owning speech clock, wherever
    // they are stored in the action array. Never reveal them before the audio.
    if (isWhiteboardAction(action) && action.speechId) {
      void this.processNext();
      return;
    }

    switch (action.type) {
      case 'speech': {
        const speechAction = action as AlignedSpeechAction;
        const speechActionIndex = this.actionIndex - 1;
        this.clearSpeechCueSchedule();
        if (this.activeEffectRange && !this.activeEffectRange.speechIds.has(speechAction.id)) {
          this.actionEngine.clearEffects();
          this.activeEffectRange = null;
        }
        this.currentSpeechActionId = speechAction.id;
        this.currentSpeechAction = speechAction;
        useWhiteboardDrawingStore.getState().finish();
        const requestedPosition = this.pendingSpeechPosition;
        const speechStart = requestedPosition ?? { ratio: 0 };
        const speechStartRatio = speechStart.ratio;
        this.pendingSpeechPosition = undefined;
        const drawingDuration = Math.max(0, speechAction.audioDurationSec ?? 0) * 1000
          || validAlignmentSpans(speechAction)?.at(-1)?.endMs || 0;
        this.prepareWhiteboardDrawing(speechAction, drawingDuration);
        this.updateWhiteboardDrawing(speechStart.ms ?? speechStartRatio * drawingDuration);
        const timelinePause = speechAction as SpeechAction & {
          timelinePauseSec?: number;
          timelinePausePurpose?: string;
        };
        const pauseMs = getTimelinePauseDurationMs(timelinePause.timelinePauseSec, timelinePause.timelinePausePurpose);
        if (pauseMs > 0) {
          this.actionEngine.clearEffects();
          this.activeEffectRange = null;
          // Historical passive waits retain the brief transition cap.
          this.speechTimerStart = Date.now();
          this.speechTimerRemaining = pauseMs;
          this.speechTimerIsActivityPause = false;
          this.speechTimerIsTimelinePause = true;
          this.speechTimer = setTimeout(() => {
            this.speechTimer = null;
            this.speechTimerRemaining = 0;
            this.speechTimerIsTimelinePause = false;
            if (this.mode === 'playing') this.processNext();
          }, pauseMs);
          break;
        }
        const activityPauseSec = Number(
          (speechAction as SpeechAction & { activityPauseSec?: number }).activityPauseSec,
        );
        if (Number.isFinite(activityPauseSec) && activityPauseSec > 0) {
          this.actionEngine.clearEffects();
          this.activeEffectRange = null;
          const configuredPurpose = (speechAction as SpeechAction & {
            activityPausePurpose?: ActivityPurpose;
          }).activityPausePurpose;
          const sceneType = this.scenes[this.sceneIndex]?.type;
          const purpose: ActivityPurpose =
            configuredPurpose === 'quiz-submit' || configuredPurpose === 'quiz' || configuredPurpose === 'interaction'
              ? configuredPurpose
              : sceneType === 'quiz'
                ? 'quiz'
                : 'interaction';
          const completionPolicy = speechAction.activityCompletionPolicy;
          this.activeActivity = { sceneId, purpose, durationSec: activityPauseSec,
            ...(completionPolicy ? { completionPolicy } : {}) };
          // Quiz durations are planning/UI metadata, not deadlines. The quiz
          // view releases submission and review gates separately. Interactive
          // Historical widgets retain their bounded fallback. New guided
          // activities complete only from evidence or an explicit user skip.
          const pauseMs = activityPauseSec * 1000;
          const shouldTimeout = purpose === 'interaction' && completionPolicy !== 'explicit-completion';
          this.speechTimerStart = shouldTimeout ? Date.now() : 0;
          this.speechTimerRemaining = shouldTimeout ? pauseMs : 0;
          this.speechTimerIsActivityPause = shouldTimeout;
          this.speechTimerIsTimelinePause = false;
          this.speechTimer = shouldTimeout
            ? setTimeout(() => {
                this.finishActivity('timeout');
              }, pauseMs)
            : null;
          this.callbacks.onActivityStart?.(this.activeActivity);
          break;
        }
        this.currentSpeechPosition = speechStart;
        this.callbacks.onSpeechStart?.(speechAction.text, {
          sceneId,
          actionIndex: this.actionIndex - 1,
          ...(requestedPosition && { startRatio: requestedPosition.ratio }),
          ...(requestedPosition?.ms !== undefined && { startMs: requestedPosition.ms }),
        });
        // For timed seeks the metadata can differ from the browser's media
        // duration. The first real sample must be the origin for coverage.
        if (speechStart.ms === undefined && speechStart.char === undefined) {
          this.callbacks.onSpeechProgress?.(speechStartRatio);
        }

        // Ignore an ended event from audio that was stopped by a subtitle
        // seek or page change. Audio elements may dispatch it after a newer
        // clip has already installed its callback.
        const speechPlaybackVersion = this.seekVersion;
        // onEnded → processNext; if paused, resume() will call processNext
        this.audioPlayer.onEnded(() => {
          if (
            this.seekVersion !== speechPlaybackVersion
            || this.currentSpeechActionId !== speechAction.id
          ) return;
          if (this.speechClockTimer) clearInterval(this.speechClockTimer);
          this.speechClockTimer = null;
          this.reconcileWhiteboardCues(this.speechClockDurationMs);
          this.updateTeachingAnimation(this.speechClockDurationMs, 'media');
          this.callbacks.onSpeechProgress?.(1);
          this.finishSpeechEffect(speechAction.id);
          this.callbacks.onSpeechEnd?.();
          if (this.mode === 'playing') {
            this.processNext();
          }
        });

        // Estimated reading time when no pre-generated audio (TTS disabled).
        // CJK text: ~150ms/char (one char ≈ one word).
        // Non-CJK text: ~240ms/word (≈250 WPM).
        // Min 2s. Cancelled on pause; resume() calls processNext directly.
        const scheduleReadingTimer = () => {
          const text = speechAction.text;
          const speed = this.callbacks.getPlaybackSpeed?.() ?? 1;
          const rawMs = estimatedSpeechMediaDurationMs(text);
          const readingMs = rawMs / speed;
          if (speechStart.ms !== undefined || speechStart.char !== undefined) {
            this.callbacks.onSpeechProgress?.(speechStartRatio);
          }
          this.startSpeechCueSchedule(speechAction, speechStartRatio, rawMs);
          this.updateTeachingAnimation(0, 'character', true);
          this.speechTimerStart = Date.now();
          this.readingDurationMs = readingMs;
          this.speechTimerRemaining = readingMs * (1 - speechStartRatio);
          this.startReadingClock();
          this.speechTimerIsActivityPause = false;
          this.speechTimerIsTimelinePause = false;
          this.speechTimer = setTimeout(() => {
            this.speechTimer = null;
            this.speechTimerRemaining = 0;
            this.updateTeachingAnimation(speechAction.text.length, 'character', true);
            this.finishSpeechEffect(speechAction.id);
            this.callbacks.onSpeechEnd?.();
            if (this.mode === 'playing') this.processNext();
          }, this.speechTimerRemaining);
        };

        // A speech line with no text (e.g. a freshly inserted blank slide's
        // seeded clip, or one the user cleared) has nothing to synthesize —
        // route it straight to the reading timer for a short dwell. Speaking an
        // empty SpeechSynthesisUtterance doesn't reliably fire onend in Chromium,
        // which would hang playback on that slide.
        const hasText = !!speechAction.text.trim();
        const playSpeechFallback = () => {
          const settings = useSettingsStore.getState();
          const browserNativeEnabled = isTTSProviderEnabled(
            'browser-native-tts',
            settings.ttsProvidersConfig?.['browser-native-tts'],
          );
          if (shouldUseBrowserNativeTtsFallback({
            hasText,
            ttsEnabled: settings.ttsEnabled,
            browserNativeEnabled,
            speechSynthesisAvailable: typeof window !== 'undefined' && Boolean(window.speechSynthesis),
          })) {
            this.startSpeechCueSchedule(
              speechAction,
              speechStartRatio,
              estimatedSpeechMediaDurationMs(speechAction.text),
            );
            this.speechCuePoints = this.buildSpeechCuePoints(
              speechAction,
              estimatedSpeechMediaDurationMs(speechAction.text),
              true,
            ).filter((point) => point.startChar !== null);
            this.whiteboardCuePoints = this.buildWhiteboardCuePoints(speechAction, true);
            this.prepareWhiteboardDrawing(speechAction, speechAction.text.length, true);
            const startChar = speechStart.char ?? Math.floor(speechAction.text.length * speechStartRatio);
            this.updateTeachingAnimation(startChar, 'character');
            this.playBrowserTTS(speechAction, startChar);
          } else {
            scheduleReadingTimer();
          }
        };

        const preserveSpeechForRetry = (positionMs?: number) => {
          if (this.speechClockTimer) clearInterval(this.speechClockTimer);
          this.speechClockTimer = null;
          if (positionMs !== undefined && Number.isFinite(positionMs) && positionMs > (speechStart.ms ?? 0)) {
            speechStart.ms = positionMs;
            if (this.speechClockDurationMs > 0) speechStart.ratio = Math.min(1, positionMs / this.speechClockDurationMs);
          }
          this.actionIndex = speechActionIndex;
          this.pendingSpeechPosition = speechStart;
          this.currentSpeechPosition = undefined;
          this.seekVersion++;
          if (this.mode !== 'paused') this.setMode('idle');
          this.actionEngine.clearEffects();
          this.activeEffectRange = null;
        };

        this.audioPlayer.onError?.((error, positionMs) => {
          if ((this.mode !== 'playing' && this.mode !== 'paused')
            || this.currentSpeechActionId !== speechAction.id
            || this.seekVersion !== speechPlaybackVersion) return;
          preserveSpeechForRetry(positionMs);
          this.callbacks.onError?.(error);
        });

        const playback = speechStart.ms === undefined
          ? this.audioPlayer.play(speechAction.audioId || '', speechAction.audioUrl, speechStartRatio)
          : this.audioPlayer.play(speechAction.audioId || '', speechAction.audioUrl, speechStartRatio, speechStart.ms);
        playback
          .then((audioStarted) => {
            if ((this.mode !== 'playing' && this.mode !== 'paused') || this.currentSpeechActionId !== speechAction.id || this.seekVersion !== speechPlaybackVersion) {
              return;
            }
            if (this.mode === 'paused') {
              if (!audioStarted && !this.audioPlayer.hasActiveAudio()) preserveSpeechForRetry();
              return;
            }
            if (audioStarted) {
              this.startAudioSpeechClock(speechAction);
              this.audioPlayer.preloadNext?.(this.getNextNarrationUrl());
            } else {
              if (this.scenes[this.sceneIndex]?.ttsPolicy === 'target-duration') {
                const error = new Error(`课堂语音资源缺失：${speechAction.id}`);
                log.error(error.message);
                preserveSpeechForRetry();
                this.callbacks.onError?.(error);
                return;
              }
              // Server-generated audio can still be pending when a newly
              // created classroom opens. Fall back to the explicitly enabled
              // browser voice regardless of which server provider is selected.
              playSpeechFallback();
            }
          })
          .catch((err) => {
            if ((this.mode !== 'playing' && this.mode !== 'paused') || this.currentSpeechActionId !== speechAction.id || this.seekVersion !== speechPlaybackVersion) {
              return;
            }
            log.error('TTS error:', err);
            const error = err instanceof Error ? err : new Error(String(err));
            this.callbacks.onError?.(error);
            if (this.mode === 'paused') {
              preserveSpeechForRetry();
              return;
            }
            // Browser-native TTS is an explicit configured provider, not fake
            // narration. If it is disabled, stop and surface the real media
            // failure instead of silently advancing on a reading timer.
            const settings = useSettingsStore.getState();
            const browserNativeEnabled = isTTSProviderEnabled(
              'browser-native-tts',
              settings.ttsProvidersConfig?.['browser-native-tts'],
            );
            if (browserNativeEnabled) playSpeechFallback();
            else {
              // Keep the failed cue so the next Play retries its narration.
              preserveSpeechForRetry();
            }
          });
        break;
      }

      case 'spotlight':
      case 'laser': {
        const sceneActions = this.scenes[this.sceneIndex]?.actions ?? [];
        const nextSpeech = sceneActions.slice(this.actionIndex).find(
          (candidate): candidate is SpeechAction => candidate.type === 'speech',
        );
        const cueRange = nextSpeech
          ? resolveVisualCueRange(sceneActions, action, nextSpeech.id)
          : null;
        // A generated binding must match the immediately following narration.
        // Invalid/stale fine-grained cues are skipped instead of pointing elsewhere.
        if (
          !nextSpeech
          || (action.speechId && action.speechId !== nextSpeech.id)
          || !cueRange
          || !cueRange.speechIds.has(nextSpeech.id)
        ) {
          this.actionEngine.clearEffects();
          this.activeEffectRange = null;
          queueMicrotask(() => this.processNext());
          break;
        }
        if (
          Boolean(action.speechId)
          || (action.speechOffsetMs ?? 0) > 0
          || Boolean(action.speechAnchor)
          || (action.type === 'laser' && action.waypoints?.some((waypoint) => (
            Boolean((waypoint as TimedLaserWaypoint).speechAnchor)
            || (waypoint as TimedLaserWaypoint).speechOffsetMs !== undefined
          )))
        ) {
          queueMicrotask(() => this.processNext());
          break;
        }
        void this.executeActionSafely(action);
        this.activeEffectRange = cueRange;
        this.fireEffectCallback(action);
        // Don't block — continue immediately (use queueMicrotask to avoid
        // stack overflow from deep synchronous recursion when many consecutive
        // spotlight/laser actions appear in sequence)
        queueMicrotask(() => this.processNext());
        break;
      }

      case 'discussion': {
        this.actionEngine.clearEffects();
        this.activeEffectRange = null;
        const discussionAction = action as DiscussionAction;
        // Check if already consumed
        if (this.consumedDiscussions.has(discussionAction.id)) {
          this.processNext();
          return;
        }
        // Skip if the discussion's agent isn't in the user's selected list
        if (
          discussionAction.agentId &&
          this.callbacks.isAgentSelected &&
          !this.callbacks.isAgentSelected(discussionAction.agentId)
        ) {
          this.consumedDiscussions.add(discussionAction.id);
          this.processNext();
          return;
        }

        // 3s delay before showing ProactiveCard (allows previous speech to finish naturally)
        const trigger: TriggerEvent = {
          id: discussionAction.id,
          question: discussionAction.topic,
          prompt: discussionAction.prompt,
          agentId: discussionAction.agentId,
        };

        this.triggerDelayTimer = setTimeout(() => {
          this.triggerDelayTimer = null;
          if (this.mode !== 'playing') return; // Cancelled if user paused/stopped
          this.currentTrigger = trigger;
          this.callbacks.onProactiveShow?.(trigger);
          // Engine pauses here — user calls confirmDiscussion() or skipDiscussion()
        }, 3000);
        break;
      }

      case 'play_video':
      case 'wb_open':
      case 'wb_draw_text':
      case 'wb_draw_image':
      case 'wb_draw_shape':
      case 'wb_draw_chart':
      case 'wb_draw_latex':
      case 'wb_draw_table':
      case 'wb_draw_line':
      case 'wb_draw_code':
      case 'wb_edit_code':
      case 'wb_clear':
      case 'wb_delete':
      case 'wb_close':
      case 'widget_highlight':
      case 'widget_setState':
      case 'widget_annotation':
      case 'widget_reveal': {
        this.actionEngine.clearEffects();
        this.activeEffectRange = null;
        // Synchronous actions — await completion, then continue
        const pending = Symbol(action.id);
        this.pendingSynchronousAction = pending;
        await this.executeActionSafely(action);
        if (this.pendingSynchronousAction === pending) this.pendingSynchronousAction = null;
        if (this.mode === 'playing' && this.seekVersion === playbackVersion) {
          this.processNext();
        }
        break;
      }

      default:
        // Unknown action, skip
        this.processNext();
        break;
    }
  }

  private async executeActionSafely(action: Action): Promise<void> {
    if (isVisualCue(action) && useCanvasStore.getState().whiteboardOpen) return;
    try {
      await this.actionEngine.execute(action);
    } catch (error) {
      log.error(`Playback action failed [${action.type}:${action.id}]:`, error);
    }
  }

  private fireEffectCallback(action: VisualCueAction): void {
    if (useCanvasStore.getState().whiteboardOpen) return;
    this.callbacks.onEffectFire?.({
      kind: action.type,
      targetId: action.elementId,
      selector: action.selector,
      speechId: action.speechId,
      ...(action.type === 'spotlight' ? { endSpeechId: action.endSpeechId, targetElementIds: action.targetElementIds } : {}),
      ...(action.type === 'spotlight'
        ? { dimOpacity: action.dimOpacity }
        : { color: action.color, duration: action.duration, waypoints: action.waypoints }),
    } as Effect);
  }

  private finishSpeechEffect(speechId: string | null): void {
    if (speechId && this.currentSpeechActionId === speechId) {
      this.clearSpeechCueSchedule();
    }
    if (speechId && this.activeEffectRange?.endSpeechId === speechId) {
      this.actionEngine.clearEffects();
      this.activeEffectRange = null;
    }
    if (this.currentSpeechActionId === speechId) {
      this.currentSpeechActionId = null;
      this.currentSpeechAction = null;
      this.currentSpeechPosition = undefined;
    }
  }

  // ==================== Browser Native TTS ====================

  /**
   * Split text into sentence-level chunks for sequential playback.
   * Chrome has a bug where utterances >~15s are silently cut off and onend
   * never fires, causing the engine to hang. Chunking avoids this.
   */
  private splitIntoChunks(text: string, start: number): { text: string; start: number }[] {
    // Keep offsets in the original manuscript, including whitespace between
    // sentences. Browser boundary events are relative to each utterance.
    const chunks: { text: string; start: number }[] = [];
    let offset = start;
    for (const part of text.slice(start).split(/(?<=[.!?。！？\n])/)) {
      const chunk = part.trim();
      if (chunk) chunks.push({ text: chunk, start: offset + part.indexOf(chunk) });
      offset += part.length;
    }
    return chunks;
  }

  /**
   * Play text using the Web Speech API (browser-native TTS).
   * Splits text into sentence-level chunks to avoid Chrome's ~15s cutoff.
   * Uses cancel+re-speak for pause/resume (Firefox compatibility).
   */
  private playBrowserTTS(speechAction: SpeechAction, startChar: number): void {
    this.browserTTSChunks = this.splitIntoChunks(speechAction.text, startChar);
    this.browserTTSChunkIndex = 0;
    this.browserTTSTotalChars = Math.max(1, speechAction.text.length);
    this.browserTTSActive = true;
    this.playBrowserTTSChunk();
  }

  private reportBrowserPosition(char: number): void {
    const ratio = Math.min(1, char / this.browserTTSTotalChars);
    this.currentSpeechPosition = { ratio, char };
    this.callbacks.onSpeechProgress?.(ratio);
  }

  /** Speak the current chunk; on completion, advance to next or finish. */
  private async playBrowserTTSChunk(): Promise<void> {
    if (this.mode !== 'playing' || !this.browserTTSActive) return;
    if (this.browserTTSChunkIndex >= this.browserTTSChunks.length) {
      // All chunks done
      this.browserTTSActive = false;
      this.browserTTSChunks = [];
      this.reconcileWhiteboardCues(this.browserTTSTotalChars, true);
      this.callbacks.onSpeechProgress?.(1);
      this.finishSpeechEffect(this.currentSpeechActionId);
      this.callbacks.onSpeechEnd?.();
      if (this.mode === 'playing') this.processNext();
      return;
    }

    const settings = useSettingsStore.getState();
    const { text: chunkText, start: chunkStart } = this.browserTTSChunks[this.browserTTSChunkIndex];
    this.reportBrowserPosition(chunkStart);
    const utterance = new SpeechSynthesisUtterance(chunkText);
    const eventVersion = ++this.browserTTSEventVersion;
    const speechId = this.currentSpeechActionId;
    const playbackVersion = this.seekVersion;
    const isCurrent = () => this.mode === 'playing' && this.browserTTSActive
      && this.browserTTSEventVersion === eventVersion && this.currentSpeechActionId === speechId
      && this.seekVersion === playbackVersion;

    // Apply settings
    const speed = this.callbacks.getPlaybackSpeed?.() ?? 1;
    // The course planner sizes narration for the provider's normal rate.
    // Only the student's explicit playback-speed control may alter it here.
    const baseRate = speed;
    utterance.rate = baseRate;
    utterance.volume = settings.ttsMuted ? 0 : (settings.ttsVolume ?? 1);

    // Ensure voices are loaded (Chrome loads them asynchronously)
    const voices = await this.ensureVoicesLoaded();
    if (!isCurrent()) return;

    // Set voice: try user's configured voice, fall back to auto-detect language
    let voiceFound = false;
    if (settings.ttsVoice && settings.ttsVoice !== 'default') {
      const voice = voices.find((v) => v.voiceURI === settings.ttsVoice);
      if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang;
        voiceFound = true;
      }
    }
    if (!voiceFound) {
      // No usable voice configured — detect text language so the browser
      // auto-selects an appropriate voice.
      const cjkRatio =
        chunkText.length > 0
          ? (chunkText.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length / chunkText.length
          : 0;
      utterance.lang = cjkRatio > CJK_LANG_THRESHOLD ? 'zh-CN' : 'en-US';
    }

    utterance.onboundary = (event) => {
      if (!isCurrent()) return;
      if (!Number.isFinite(event.charIndex)) return;
      const charIndex = Math.max(0, Math.min(chunkText.length, event.charIndex));
      this.reconcileSpeechCuesAtCharacter(chunkStart + charIndex);
      this.reportBrowserPosition(chunkStart + charIndex);
    };

    utterance.onend = () => {
      if (!isCurrent()) return;
      this.reconcileSpeechCuesAtCharacter(chunkStart + chunkText.length);
      this.reportBrowserPosition(chunkStart + chunkText.length);
      this.browserTTSChunkIndex++;
      if (this.mode === 'playing') {
        this.playBrowserTTSChunk(); // next chunk
      }
    };

    utterance.onerror = (event) => {
      if (!isCurrent()) return;
      // 'canceled' is expected when stop/pause is called — not a real error
      if (event.error !== 'canceled') {
        log.warn('Browser TTS chunk error:', event.error);
        // Skip failed chunk, try next
        this.browserTTSChunkIndex++;
        if (this.mode === 'playing') {
          this.playBrowserTTSChunk();
        }
      }
      // On 'canceled': do nothing — pause handler already saved state
    };

    // Chrome bug workaround: cancel() before speak() to clear stale synthesis
    // state that can produce garbled/broken audio output.
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
  }

  /**
   * Wait for speechSynthesis voices to load (Chrome loads them asynchronously).
   * Caches result so subsequent calls return immediately.
   */
  private cachedVoices: SpeechSynthesisVoice[] | null = null;
  private async ensureVoicesLoaded(): Promise<SpeechSynthesisVoice[]> {
    if (this.cachedVoices && this.cachedVoices.length > 0) {
      return this.cachedVoices;
    }

    let voices = window.speechSynthesis.getVoices();
    if (voices.length > 0) {
      this.cachedVoices = voices;
      return voices;
    }

    // Chrome: voices load asynchronously — wait for the voiceschanged event
    await new Promise<void>((resolve) => {
      const onVoicesChanged = () => {
        window.speechSynthesis.removeEventListener('voiceschanged', onVoicesChanged);
        resolve();
      };
      window.speechSynthesis.addEventListener('voiceschanged', onVoicesChanged);
      // Timeout after 2s to avoid hanging
      setTimeout(() => {
        window.speechSynthesis.removeEventListener('voiceschanged', onVoicesChanged);
        resolve();
      }, 2000);
    });

    voices = window.speechSynthesis.getVoices();
    this.cachedVoices = voices;
    return voices;
  }

  /** Cancel any active browser-native TTS */
  private cancelBrowserTTS(): void {
    this.browserTTSEventVersion++;
    if (this.browserTTSActive) {
      this.browserTTSActive = false;
      this.browserTTSChunks = [];
      this.browserTTSChunkIndex = 0;
      this.browserTTSTotalChars = 0;
      window.speechSynthesis?.cancel();
    }
  }
}
