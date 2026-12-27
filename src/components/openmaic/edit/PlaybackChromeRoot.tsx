'use client';

import { useLearningActionRecorder } from '@/components/openmaic-bridge/learning-action-context';

import responsiveStyles from './playback-responsive.module.css';

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { usePlaybackPreparation } from '@openmaic/lib/contexts/playback-preparation-context';
import { useStageStore } from '@openmaic/lib/store';
import { PENDING_SCENE_ID } from '@openmaic/lib/store/stage';
import { useCanvasStore } from '@openmaic/lib/store/canvas';
import { useSettingsStore } from '@openmaic/lib/store/settings';
import { useI18n } from '@openmaic/lib/hooks/use-i18n';
import { SceneSidebar } from '@openmaic/components/stage/scene-sidebar';
import { CanvasArea } from '@openmaic/components/canvas/canvas-area';
import { Roundtable } from '@openmaic/components/roundtable';
import {
  mergeFragmentedLectureCues,
  type LectureCue,
  type LectureCueAlignment,
} from '@openmaic/components/roundtable/lecture-subtitle-dock';
import { shouldApplyProjectedPlayback, type AppliedProjectedPlayback } from '@openmaic/lib/playback/projection-sync';
import { PlaybackEngine, computePlaybackView } from '@openmaic/lib/playback';
import type { ActivityGate, EngineMode, TriggerEvent, Effect } from '@openmaic/lib/playback';
import { ActionEngine } from '@openmaic/lib/action/engine';
import { createAudioPlayer } from '@openmaic/lib/utils/audio-player';
import { useClassroomResourceCacheScope } from '@/components/classroom/student-resource-cache-context';
import { setClassroomResourceWindow } from '@/lib/browser/classroom-resource-cache';
import { useDiscussionTTS } from '@openmaic/lib/hooks/use-discussion-tts';
import { useWidgetIframeStore } from '@openmaic/lib/store/widget-iframe';
import type { AudioIndicatorState } from '@openmaic/components/roundtable/audio-indicator';
import type { Action, DiscussionAction, SpeechAction } from '@openmaic/lib/types/action';
import { cn } from '@openmaic/lib/utils';
// Playback state persistence removed — refresh always starts from the beginning
import { ChatArea, type ChatAreaRef } from '@openmaic/components/chat/chat-area';
import { agentsToParticipants, useAgentRegistry } from '@openmaic/lib/orchestration/registry/store';
import type { AgentConfig } from '@openmaic/lib/orchestration/registry/types';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel,
} from '@openmaic/components/ui/alert-dialog';
import { AlertTriangle, PanelLeftOpen } from 'lucide-react';
import { VisuallyHidden } from 'radix-ui';
import { getStageExperienceCapabilities } from '@openmaic/components/stage-experience';
import type { RecordSpeechRange } from '@openmaic/lib/progress/playback-coverage';
import type { PlaybackSyncState, StageExperience } from '@openmaic/components/stage-experience';
import {
  PLAYBACK_ACTIVITY_COMPLETE_EVENT,
  PLAYBACK_ACTIVITY_RESET_EVENT,
  PLAYBACK_MODAL_BLOCK_EVENT,
  isPlaybackActivityComplete,
  readPlaybackModalBlock,
  type PlaybackActivityEventDetail,
  type PlaybackModalBlockDetail,
} from '@openmaic/lib/playback/activity-events';
import { continueAfterActivityConfirmation, isPlayerManagedExploration } from '@openmaic/lib/playback/activity-continuation';
import { applyPlaybackModalBlock, createPlaybackModalGateState } from '@openmaic/lib/playback/modal-gate';
import { sceneAutoAdvanceDelayMs } from '@openmaic/lib/playback/scene-completion';
import { useStudentCourseReview } from '@/components/openmaic-bridge/student-course-review-context';

/**
 * Imperative handle exposed via `ref` so the parent (`Stage`) can tear
 * down playback state synchronously before flipping mode to `'edit'`.
 * Unmount cleanup would run anyway, but the toggle needs to `await`
 * `endActiveSession()` (which aborts SSE) before we trust the engine /
 * chat to be quiescent — fire-and-forget on unmount loses that guarantee.
 */
export interface PlaybackChromeRootHandle {
  /** Ends any active SSE session, stops the engine, cleans up TTS audio. */
  teardown: () => Promise<void>;
}

interface PlaybackChromeRootProps {
  readonly active?: boolean;
  readonly onRetryOutline?: (outlineId: string) => Promise<void>;
  /** Retained for Stage API compatibility; student playback no longer renders a top header. */
  readonly canEnterProMode?: boolean;
  /** Retained for Stage API compatibility; edit transitions remain owned by Stage. */
  readonly onEnterProMode?: () => void;
  readonly experience?: StageExperience;
  /** One-shot request to start the matching scene after an external queue switch. */
  readonly autoplaySceneId?: string;
  readonly playbackState?: PlaybackSyncState;
  readonly onPlaybackStateChange?: (state: Omit<PlaybackSyncState, 'version'>) => void;
  readonly onSpeechRange?: RecordSpeechRange;
  readonly playbackCaptureRef?: React.RefObject<((pause?: boolean) => void) | null>;
  readonly onLearningSceneComplete?: (sceneId: string) => void;
  /**
   * Teacher-side interaction state for projected-readonly experience.
   * When this changes, the root posts `apply-state` into the active
   * scene's interactive iframe so students see the teacher's
   * manipulations replayed. No-op for other experiences.
   */
  readonly interactionState?: Record<string, unknown> | null;
  /** Teacher preview and students reviewing a course can browse its directory. */
  readonly allowSceneDirectory?: boolean;
  readonly onCourseReviewStart?: () => void;
  readonly completionSlot?: ReactNode;
  /** When provided, controls the page-thumbnail rail without mutating the
   * persisted player preference. */
  readonly sidebarCollapsed?: boolean;
  readonly onSidebarCollapsedChange?: (collapsed: boolean) => void;
}

/**
 * PlaybackChromeRoot — owns the entire playback/autonomous chrome and
 * its state. Mounted whenever `mode !== 'edit'`. The parent `Stage` is responsible
 * for calling `ref.teardown()` before unmounting this root so SSE and
 * the engine wind down cleanly.
 */
export const PlaybackChromeRoot = forwardRef<PlaybackChromeRootHandle, PlaybackChromeRootProps>(
  function PlaybackChromeRoot({
    active = true,
    onRetryOutline,
    experience = 'student-course',
    autoplaySceneId,
    playbackState,
    onPlaybackStateChange,
    onLearningSceneComplete,
    onSpeechRange,
    playbackCaptureRef,
    interactionState,
    allowSceneDirectory = false,
    onCourseReviewStart,
    completionSlot,
    sidebarCollapsed: controlledSidebarCollapsed,
    onSidebarCollapsedChange,
  }, ref) {
    const { t } = useI18n();
    const courseReview = useStudentCourseReview();
    const recordLearningAction = useLearningActionRecorder();
    const preparePlayback = usePlaybackPreparation();
    const preparePlaybackRef = useRef(preparePlayback);
    preparePlaybackRef.current = preparePlayback;
    const {
      mode,
      getCurrentScene,
      scenes,
      currentSceneId,
      setCurrentSceneId,
      generatingOutlines,
      outlines,
    } = useStageStore();
    const failedOutlines = useStageStore.use.failedOutlines();
    const generationComplete = useStageStore.use.generationComplete();

    const currentScene = getCurrentScene();
    const capabilities = getStageExperienceCapabilities(experience);
    const isStudentCourse = capabilities.isStudentCourse;
    const showSceneDirectory = isStudentCourse && allowSceneDirectory;
    const directoryId = useId();
    const isTeacherResource = capabilities.showMinimalControls;
    const isProjectedReadonly = capabilities.readOnly;
    const onPlaybackStateChangeRef = useRef(onPlaybackStateChange);
    const onSpeechRangeRef = useRef(onSpeechRange);
    const onLearningSceneCompleteRef = useRef(onLearningSceneComplete);
    useEffect(() => {
      onPlaybackStateChangeRef.current = onPlaybackStateChange;
      onSpeechRangeRef.current = onSpeechRange;
      onLearningSceneCompleteRef.current = onLearningSceneComplete;
    }, [onPlaybackStateChange, onLearningSceneComplete, onSpeechRange]);

    // Layout state from settings store (persisted via localStorage)
    const persistedSidebarCollapsed = useSettingsStore((s) => s.sidebarCollapsed);
    const setPersistedSidebarCollapsed = useSettingsStore((s) => s.setSidebarCollapsed);
    const sidebarCollapsed = !showSceneDirectory || (controlledSidebarCollapsed ?? persistedSidebarCollapsed);
    const sidebarIsControlled = controlledSidebarCollapsed !== undefined;
    const setSidebarCollapsed = useCallback((collapsed: boolean) => {
      if (!showSceneDirectory) return;
      if (sidebarIsControlled) {
        onSidebarCollapsedChange?.(collapsed);
        return;
      }
      setPersistedSidebarCollapsed(collapsed);
    }, [showSceneDirectory, sidebarIsControlled, onSidebarCollapsedChange, setPersistedSidebarCollapsed]);
    useEffect(() => {
      if (!showSceneDirectory) return;
      const narrowWindow = window.matchMedia('(max-width: 1023px)');
      const collapseOverlayOnNarrowWindow = () => {
        if (narrowWindow.matches) setSidebarCollapsed(true);
      };
      // Explicit review may open the directory on a narrow screen. Only a
      // later resize into the overlay layout should collapse it automatically.
      narrowWindow.addEventListener('change', collapseOverlayOnNarrowWindow);
      return () => narrowWindow.removeEventListener('change', collapseOverlayOnNarrowWindow);
    }, [showSceneDirectory, setSidebarCollapsed]);
    const chatAreaWidth = useSettingsStore((s) => s.chatAreaWidth);
    const setChatAreaWidth = useSettingsStore((s) => s.setChatAreaWidth);
    const chatAreaCollapsed = useSettingsStore((s) => s.chatAreaCollapsed);
    const setChatAreaCollapsed = useSettingsStore((s) => s.setChatAreaCollapsed);
    const setTTSMuted = useSettingsStore((s) => s.setTTSMuted);
    const setTTSVolume = useSettingsStore((s) => s.setTTSVolume);

    // PlaybackEngine state
    const [engineMode, setEngineMode] = useState<EngineMode>('idle');
    const [playbackCompleted, setPlaybackCompleted] = useState(false); // Distinguishes "never played" idle from "finished" idle
    const [autoAdvancePending, setAutoAdvancePending] = useState(false);
    const [lectureSpeech, setLectureSpeech] = useState<string | null>(null); // From PlaybackEngine (lecture)
    const [lectureCueIndex, setLectureCueIndex] = useState(-1);
    const [lectureSpeechProgress, setLectureSpeechProgress] = useState(0);
    const [lectureMediaTimeMs, setLectureMediaTimeMs] = useState<number | null>(null);
    const [playbackError, setPlaybackError] = useState<string | null>(null);
    const [liveSpeech, setLiveSpeech] = useState<string | null>(null); // From buffer (discussion/QA)
    const [speechProgress, setSpeechProgress] = useState<number | null>(null); // StreamBuffer reveal progress (0–1)
    const [discussionTrigger, setDiscussionTrigger] = useState<TriggerEvent | null>(null);
    const [activeActivity, setActiveActivity] = useState<ActivityGate | null>(null);

    // Speaking agent tracking (Issue 2)
    const [speakingAgentId, setSpeakingAgentId] = useState<string | null>(null);

    // Thinking state (Issue 5)
    const [thinkingState, setThinkingState] = useState<{
      stage: string;
      agentId?: string;
    } | null>(null);

    // Cue user state (Issue 7)
    const [isCueUser, setIsCueUser] = useState(false);

    // End flash state (Issue 3)
    const [showEndFlash, setShowEndFlash] = useState(false);
    const [endFlashSessionType, setEndFlashSessionType] = useState<'qa' | 'discussion'>(
      'discussion',
    );

    // Streaming state for stop button (Issue 1)
    const [chatIsStreaming, setChatIsStreaming] = useState(false);
    const [chatSessionType, setChatSessionType] = useState<string | null>(null);

    // Topic pending state: session is soft-paused, bubble stays visible, waiting for user input
    const [isTopicPending, setIsTopicPending] = useState(false);

    // Active bubble ID for playback highlight in chat area (Issue 8)
    const [activeBubbleId, setActiveBubbleId] = useState<string | null>(null);

    // Scene switch confirmation dialog state
    const [pendingSceneId, setPendingSceneId] = useState<string | null>(null);
    const [isPresenting, setIsPresenting] = useState(false);
    const [controlsVisible, setControlsVisible] = useState(true);
    const [isPresentationInteractionActive, setIsPresentationInteractionActive] = useState(false);

    // Whiteboard state (from canvas store so AI tools can open it)
    const whiteboardOpen = useCanvasStore.use.whiteboardOpen();
    const setWhiteboardOpen = useCanvasStore.use.setWhiteboardOpen();

    // Selected agents from settings store (Zustand)
    const selectedAgentIds = useSettingsStore((s) => s.selectedAgentIds);
    const ttsMuted = useSettingsStore((s) => s.ttsMuted);
    const ttsEnabled = useSettingsStore((s) => s.ttsEnabled);
    const autoPlayLecture = useSettingsStore((s) => s.autoPlayLecture);

    // Generate participants from selected agents
    const participants = useMemo(
      () => agentsToParticipants(selectedAgentIds, t),
      [selectedAgentIds, t],
    );

    // Resolved AgentConfig array for hooks that need full agent objects
    // Subscribe to the agents record so voiceConfig changes trigger re-resolution
    const agentsRecord = useAgentRegistry((s) => s.agents);
    const selectedAgents = useMemo(
      () =>
        selectedAgentIds.map((id) => agentsRecord[id]).filter((a): a is AgentConfig => a != null),
      [agentsRecord, selectedAgentIds],
    );

    // Discussion TTS: audio indicator state
    const [audioIndicatorState, setAudioIndicatorState] = useState<AudioIndicatorState>('idle');
    const [audioAgentId, setAudioAgentId] = useState<string | null>(null);

    const discussionTTS = useDiscussionTTS({
      enabled: ttsEnabled && !ttsMuted,
      agents: selectedAgents,
      onAudioStateChange: (agentId, state) => {
        setAudioAgentId(agentId);
        setAudioIndicatorState(state);
      },
    });

    // Pick a student agent for discussion trigger (prioritize student > non-teacher > fallback)
    const pickStudentAgent = useCallback((): string => {
      const registry = useAgentRegistry.getState();
      const agents = selectedAgentIds
        .map((id) => registry.getAgent(id))
        .filter((a): a is AgentConfig => a != null);
      const students = agents.filter((a) => a.role === 'student');
      if (students.length > 0) {
        return students[Math.floor(Math.random() * students.length)].id;
      }
      const nonTeachers = agents.filter((a) => a.role !== 'teacher');
      if (nonTeachers.length > 0) {
        return nonTeachers[Math.floor(Math.random() * nonTeachers.length)].id;
      }
      return agents[0]?.id || 'default-1';
    }, [selectedAgentIds]);

    const engineRef = useRef<PlaybackEngine | null>(null);
    useLayoutEffect(() => {
      if (!playbackCaptureRef) return;
      const capture = (pause = false) => {
        const engine = engineRef.current;
        if (pause && engine?.getMode() === 'playing') engine.pause();
        else engine?.captureSpeechProgress();
      };
      playbackCaptureRef.current = capture;
      return () => {
        // The parent persists this sample in its passive unmount cleanup.
        capture();
        playbackCaptureRef.current = null;
      };
    }, [playbackCaptureRef]);
    const activeRef = useRef(active);
    activeRef.current = active;
    const appliedProjectionRef = useRef<AppliedProjectedPlayback | null>(null);
    const [projectionDisplayBlocked, setProjectionDisplayBlocked] = useState(() => Boolean(readPlaybackModalBlock('learning-display')?.blocked));
    const cacheScope = useClassroomResourceCacheScope();
    const cacheScopeRef = useRef(cacheScope);
    cacheScopeRef.current = cacheScope;
    useEffect(() => {
      if (cacheScope && isStudentCourse) setClassroomResourceWindow(cacheScope, active ? currentSceneId : null);
    }, [cacheScope, currentSceneId, active, isStudentCourse]);
    const audioPlayerRef = useRef(createAudioPlayer({ getCacheScope: () => cacheScopeRef.current ?? undefined }));
    const chatAreaRef = useRef<ChatAreaRef>(null);
    const lectureSessionIdRef = useRef<string | null>(null);
    const lectureActionCounterRef = useRef(0);
    const discussionAbortRef = useRef<AbortController | null>(null);
    const presentationIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const stageRef = useRef<HTMLDivElement>(null);
    // Guard to prevent double flash when manual stop triggers onDiscussionEnd
    const manualStopRef = useRef(false);
    // Monotonic counter incremented on each scene switch — used to discard stale SSE callbacks
    const sceneEpochRef = useRef(0);
    // When true, the next engine init will auto-start playback (for auto-play scene advance)
    const autoStartRef = useRef(false);
    const handledAutoplaySceneIdRef = useRef<string | null>(null);
    const autoAdvanceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const interruptedLectureAdvanceRef = useRef<{ sceneId: string } | null>(null);
    const completedActivitySceneIdsRef = useRef(new Set<string>());
    const modalPlaybackBlockedRef = useRef(false);
    const modalPlaybackGateRef = useRef(createPlaybackModalGateState<PlaybackEngine>());
    // Discussion buffer-level pause state (distinct from soft-pause which aborts SSE)
    const [isDiscussionPaused, setIsDiscussionPaused] = useState(false);

    const clearAutoAdvanceTimer = useCallback(() => {
      if (autoAdvanceTimerRef.current !== null) {
        clearTimeout(autoAdvanceTimerRef.current);
        autoAdvanceTimerRef.current = null;
      }
      setAutoAdvancePending(false);
    }, []);

    useEffect(() => () => {
      if (autoAdvanceTimerRef.current !== null) clearTimeout(autoAdvanceTimerRef.current);
    }, []);

    const advanceCompletedScene = useCallback((
      completedSceneId: string,
      reason: 'automatic' | 'confirmed' | 'exploration' = 'automatic',
    ) => {
      clearAutoAdvanceTimer();
      const completedScene = useStageStore.getState().scenes.find((scene) => scene.id === completedSceneId);
      if (!completedScene) return;
      if (['lecture-chat', 'learning-display', 'learning-introduction'].some(source => modalPlaybackGateRef.current.sources.has(source))) {
        interruptedLectureAdvanceRef.current = { sceneId: completedSceneId };
        return;
      }
      const advance = () => {
        autoAdvanceTimerRef.current = null;
        setAutoAdvancePending(false);
        if (modalPlaybackBlockedRef.current || !activeRef.current) return;
        const autoPlay = useSettingsStore.getState().autoPlayLecture;
        if (reason === 'automatic' && !autoPlay) return;
        if (reason !== 'exploration' && engineRef.current && engineRef.current.getMode() !== 'idle') return;
        const stageState = useStageStore.getState();
        if (stageState.currentSceneId !== completedSceneId) return;
        const allScenes = stageState.scenes;
        const index = allScenes.findIndex((scene) => scene.id === completedSceneId);
        const scene = allScenes[index];
        if (!scene || scene.type === 'pbl') return;
        if (
          (scene.type === 'quiz' || scene.type === 'interactive')
          && !completedActivitySceneIdsRef.current.has(scene.id)
        ) return;

        const canShowPendingSlot = stageState.generatingOutlines.length > 0
          || stageState.generationComplete
          || (stageState.outlines.length > 0 && allScenes.length === stageState.outlines.length);
        const nextSceneId = allScenes[index + 1]?.id ?? (canShowPendingSlot ? PENDING_SCENE_ID : null);
        if (!nextSceneId) return;
        if (reason === 'exploration') engineRef.current?.stop();
        autoStartRef.current = reason !== 'exploration' || autoPlay;
        stageState.setCurrentSceneId(nextSceneId);
      };
      if (reason === 'exploration') {
        advance();
      } else {
        setAutoAdvancePending(completedScene.type === 'slide');
        autoAdvanceTimerRef.current = setTimeout(advance, sceneAutoAdvanceDelayMs(completedScene));
      }
    }, [clearAutoAdvanceTimer]);

    useEffect(() => {
      const onComplete = (event: Event) => {
        const detail = (event as CustomEvent<PlaybackActivityEventDetail>).detail;
        if (!detail?.sceneId) return;
        if (detail.purpose !== 'quiz-submit') completedActivitySceneIdsRef.current.add(detail.sceneId);
        const { scenes: currentScenes, currentSceneId: visibleSceneId } = useStageStore.getState();
        const matchingScene = currentScenes.find((scene) => scene.id === detail.sceneId);
        const playerManagedExploration = isPlayerManagedExploration(matchingScene);
        const isStagedQuiz = matchingScene?.type === 'quiz' && matchingScene.actions?.some((action) =>
          action.type === 'speech'
          && (action as typeof action & { activityPausePurpose?: string }).activityPausePurpose === 'quiz-submit');
        if (detail.sceneId === visibleSceneId && (
          (detail.purpose === 'interaction' && playerManagedExploration)
          || (detail.purpose === 'quiz' && matchingScene?.type === 'quiz' && !isStagedQuiz)
        )) {
          onLearningSceneCompleteRef.current?.(detail.sceneId);
        }
        continueAfterActivityConfirmation(
          engineRef.current,
          detail,
          visibleSceneId,
          modalPlaybackBlockedRef.current || !activeRef.current,
          (sceneId) => {
            if (!isStagedQuiz) advanceCompletedScene(sceneId, 'confirmed');
          },
          playerManagedExploration ? (sceneId) => advanceCompletedScene(sceneId, 'exploration') : undefined,
          matchingScene?.content.type === 'interactive' && matchingScene.content.activityLifecycle === 'openmaic-native-v1',
        );
      };
      const onReset = (event: Event) => {
        const detail = (event as CustomEvent<PlaybackActivityEventDetail>).detail;
        if (!detail?.sceneId) return;
        completedActivitySceneIdsRef.current.delete(detail.sceneId);
      };
      const onModalBlock = (event: Event) => {
        const detail = (event as CustomEvent<PlaybackModalBlockDetail>).detail;
        if (!detail?.source) return;
        if (detail.source === 'learning-display') {
          setProjectionDisplayBlocked(detail.blocked);
          // Reconcile the latest teacher cursor on return even when its version
          // stayed unchanged while this student's display was interrupted.
          if (detail.blocked) appliedProjectionRef.current = null;
        }
        if (['lecture-chat', 'learning-display', 'learning-introduction'].includes(detail.source) && detail.blocked) {
          if (autoAdvanceTimerRef.current !== null) {
            const sceneId = useStageStore.getState().currentSceneId;
            if (sceneId) interruptedLectureAdvanceRef.current = { sceneId };
          }
          clearAutoAdvanceTimer();
        }
        const result = applyPlaybackModalBlock(modalPlaybackGateRef.current, detail, {
          engine: engineRef.current,
          sceneId: useStageStore.getState().currentSceneId,
          active: activeRef.current,
          audio: audioPlayerRef.current,
        });
        modalPlaybackGateRef.current = result.state;
        modalPlaybackBlockedRef.current = result.state.sources.size > 0;
        if (result.paused) {
          if (lectureSessionIdRef.current) chatAreaRef.current?.pauseBuffer(lectureSessionIdRef.current);
          const paused = chatAreaRef.current?.pauseActiveLiveBuffer();
          if (paused) {
            discussionTTS.pause();
            setIsDiscussionPaused(true);
          }
        } else if (result.resumed && lectureSessionIdRef.current) {
          chatAreaRef.current?.resumeBuffer(lectureSessionIdRef.current);
        }
      };
      window.addEventListener(PLAYBACK_ACTIVITY_COMPLETE_EVENT, onComplete);
      window.addEventListener(PLAYBACK_ACTIVITY_RESET_EVENT, onReset);
      window.addEventListener(PLAYBACK_MODAL_BLOCK_EVENT, onModalBlock);
      const displayBlock = readPlaybackModalBlock('learning-display');
      if (displayBlock) onModalBlock(new CustomEvent(PLAYBACK_MODAL_BLOCK_EVENT, { detail: displayBlock }));
      return () => {
        window.removeEventListener(PLAYBACK_ACTIVITY_COMPLETE_EVENT, onComplete);
        window.removeEventListener(PLAYBACK_ACTIVITY_RESET_EVENT, onReset);
        window.removeEventListener(PLAYBACK_MODAL_BLOCK_EVENT, onModalBlock);
      };
    }, [advanceCompletedScene, clearAutoAdvanceTimer, discussionTTS]);

    /**
     * Resume a soft-paused topic: re-call /chat with existing session messages.
     * The director picks the next agent to continue.
     */
    const doResumeTopic = useCallback(async () => {
      // Clear old bubble immediately — no lingering on interrupted text
      setIsTopicPending(false);
      setLiveSpeech(null);
      setSpeakingAgentId(null);
      setThinkingState({ stage: 'director' });
      setChatIsStreaming(true);
      // Transition engine back to live — onInputActivate paused it when soft-pausing,
      // so we must explicitly resume to keep engine mode in sync with the chat loop.
      engineRef.current?.resume();
      // Fire new chat round — SSE events will drive thinking → agent_start → speech
      await chatAreaRef.current?.resumeActiveSession();
    }, []);

    /** Reset all live/discussion state (shared by doSessionCleanup & onDiscussionEnd) */
    const resetLiveState = useCallback(() => {
      setLiveSpeech(null);
      setSpeakingAgentId(null);
      setSpeechProgress(null);
      setThinkingState(null);
      setIsCueUser(false);
      setIsTopicPending(false);
      setChatIsStreaming(false);
      setChatSessionType(null);
      setIsDiscussionPaused(false);
    }, []);

    /** Full scene reset (scene switch) — resetLiveState + lecture/visual state */
    const resetSceneState = useCallback(() => {
      resetLiveState();
      setPlaybackCompleted(false);
      setLectureSpeech(null);
      setLectureCueIndex(-1);
      setLectureSpeechProgress(0);
      setLectureMediaTimeMs(null);
      setSpeechProgress(null);
      setShowEndFlash(false);
      setActiveBubbleId(null);
      setDiscussionTrigger(null);
      setActiveActivity(null);
    }, [resetLiveState]);

    /** Request failure should exit live discussion UI without hard-closing the session. */
    const handleLiveSessionError = useCallback(() => {
      engineRef.current?.handleDiscussionError();
      resetLiveState();
      setActiveBubbleId(null);
    }, [resetLiveState]);

    /**
     * Unified session cleanup — called by both roundtable stop button and chat area end button.
     * Handles: engine transition, flash, roundtable state clearing.
     */
    const doSessionCleanup = useCallback(() => {
      const activeType = chatSessionType;

      // Engine cleanup — guard to avoid double flash from onDiscussionEnd
      manualStopRef.current = true;
      engineRef.current?.handleEndDiscussion();
      manualStopRef.current = false;

      // Show end flash with correct session type
      if (activeType === 'qa' || activeType === 'discussion') {
        setEndFlashSessionType(activeType);
        setShowEndFlash(true);
        setTimeout(() => setShowEndFlash(false), 1800);
      }

      // Stop any in-flight discussion TTS audio
      discussionTTS.cleanup();

      resetLiveState();
    }, [chatSessionType, resetLiveState, discussionTTS]);

    // Shared stop-discussion handler (used by both Roundtable and Canvas toolbar)
    const handleStopDiscussion = useCallback(async () => {
      await chatAreaRef.current?.endActiveSession();
      doSessionCleanup();
    }, [doSessionCleanup]);

    // Imperative teardown so the parent can `await` SSE / engine / TTS
    // shutdown before flipping mode to 'edit'. Mirrors what the old in-
    // component `handleToggleEditMode` did, but exposed through ref so
    // the toggle lives one layer up.
    useImperativeHandle(
      ref,
      () => ({
        teardown: async () => {
          clearAutoAdvanceTimer();
          await chatAreaRef.current?.endActiveSession();
          if (discussionAbortRef.current) {
            discussionAbortRef.current.abort();
            discussionAbortRef.current = null;
          }
          engineRef.current?.stop();
          discussionTTS.cleanup();
          resetSceneState();
        },
      }),
      [clearAutoAdvanceTimer, discussionTTS, resetSceneState],
    );

    const clearPresentationIdleTimer = useCallback(() => {
      if (presentationIdleTimerRef.current) {
        clearTimeout(presentationIdleTimerRef.current);
        presentationIdleTimerRef.current = null;
      }
    }, []);

    const resetPresentationIdleTimer = useCallback(() => {
      setControlsVisible(true);
      clearPresentationIdleTimer();
      if (isPresenting && !isPresentationInteractionActive) {
        presentationIdleTimerRef.current = setTimeout(() => {
          setControlsVisible(false);
        }, 3000);
      }
    }, [clearPresentationIdleTimer, isPresenting, isPresentationInteractionActive]);

    const togglePresentation = useCallback(async () => {
      const stageElement = stageRef.current?.closest<HTMLElement>('[data-interactive-iframe-stage]') ?? stageRef.current;
      if (!stageElement) return;

      try {
        if (document.fullscreenElement === stageElement) {
          // Unlock Escape key before exiting fullscreen
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (navigator as any).keyboard?.unlock?.();
          await document.exitFullscreen();
          return;
        }

        setControlsVisible(true);
        await stageElement.requestFullscreen();
        // Lock Escape key so it doesn't auto-exit fullscreen (#255)
        // Escape is handled manually in our keydown handler instead
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (navigator as any).keyboard?.lock?.(['Escape']).catch(() => {});
        setSidebarCollapsed(true);
        setChatAreaCollapsed(true);
      } catch {
        // Firefox may deny fullscreen from certain keyboard events (e.g. F11)
        console.warn('[Presentation] Fullscreen request denied — browser policy');
      }
    }, [setChatAreaCollapsed, setSidebarCollapsed]);

    useEffect(() => {
      const onFullscreenChange = () => {
        const target = stageRef.current?.closest<HTMLElement>('[data-interactive-iframe-stage]') ?? stageRef.current;
        const active = target !== null && document.fullscreenElement === target;
        setIsPresenting(active);

        if (!active) {
          // Ensure keyboard unlock on any fullscreen exit
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (navigator as any).keyboard?.unlock?.();
          setControlsVisible(true);
          clearPresentationIdleTimer();
        }
      };

      document.addEventListener('fullscreenchange', onFullscreenChange);
      return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
    }, [clearPresentationIdleTimer]);

    useEffect(() => {
      if (!isPresenting) {
        setControlsVisible(true);
        clearPresentationIdleTimer();
        return;
      }

      const handleActivity = () => {
        resetPresentationIdleTimer();
      };

      window.addEventListener('mousemove', handleActivity);
      window.addEventListener('mousedown', handleActivity);
      window.addEventListener('touchstart', handleActivity);
      if (isPresentationInteractionActive) {
        setControlsVisible(true);
        clearPresentationIdleTimer();
      } else {
        resetPresentationIdleTimer();
      }

      return () => {
        window.removeEventListener('mousemove', handleActivity);
        window.removeEventListener('mousedown', handleActivity);
        window.removeEventListener('touchstart', handleActivity);
        clearPresentationIdleTimer();
      };
    }, [
      clearPresentationIdleTimer,
      isPresenting,
      isPresentationInteractionActive,
      resetPresentationIdleTimer,
    ]);

    // Initialize playback engine when scene changes
    useEffect(() => {
      clearAutoAdvanceTimer();
      if (interruptedLectureAdvanceRef.current?.sceneId !== currentScene?.id) interruptedLectureAdvanceRef.current = null;
      // Bump epoch so any stale SSE callbacks from the previous scene are discarded
      sceneEpochRef.current++;

      // End any active QA/discussion session — this synchronously aborts the SSE
      // stream inside use-chat-sessions (abortControllerRef.abort()), preventing
      // stale onLiveSpeech callbacks from leaking into the new scene.
      chatAreaRef.current?.endActiveSession();

      // Also abort the engine-level discussion controller
      if (discussionAbortRef.current) {
        discussionAbortRef.current.abort();
        discussionAbortRef.current = null;
      }

      // Stop any in-flight discussion TTS audio on scene switch
      discussionTTS.cleanup();

      // Reset all roundtable/live state so scenes are fully isolated
      resetSceneState();

      // Teacher resources are a lightweight visual reader: render the scene
      // content and script, but never create a playback engine (which would
      // expose Play controls or synthesize AI narration).
      if (isTeacherResource) {
        engineRef.current = null;
        setEngineMode('idle');
        return;
      }

      // A slide scene with no actions is still playable: the engine dwells on it
      // (see resolvePlaybackCursor) so a freshly inserted / emptied blank slide
      // shows for a beat and auto-play advances past it. Non-slide scenes
      // (quiz / interactive / pbl) without timeline actions get no lecture engine
      // as before. Don't touch `autoStartRef` here: in the PENDING_SCENE_ID
      // handoff `currentScene` is null while a pending auto-start legitimately
      // waits for the next generated scene to materialize.
      const hasPlayableActions =
        !!currentScene?.actions &&
        (currentScene.actions.length > 0 || currentScene.type === 'slide');
      if (!currentScene || !hasPlayableActions) {
        engineRef.current = null;
        setEngineMode('idle');

        return;
      }

      // Stop previous engine
      if (engineRef.current) {
        engineRef.current.stop();
      }

      // Widget iframe messaging callback for interactive scenes, resolved lazily
      // at send time (keyed by sceneId). The interactive iframe now lives in the
      // keep-alive host (#619), which registers its postMessage callback a commit
      // after this engine is built — so resolving eagerly here would capture null
      // on a scene's first visit and silently drop every widget action. Looking it
      // up per-send always sees the live registration.
      const sceneIdForWidget = currentScene.id;
      const widgetSendMessage = (type: string, payload: Record<string, unknown>) =>
        useWidgetIframeStore.getState().getSendMessage(sceneIdForWidget)?.(type, payload);

      // Create ActionEngine for playback (with audioPlayer for TTS and widget messaging)
      // The first clip on each page gets a short inaudible pre-roll so a
      // sleeping laptop/Bluetooth output does not swallow its opening words.
      audioPlayerRef.current.requestPlaybackWarmup();
      const actionEngine = new ActionEngine(
        useStageStore,
        audioPlayerRef.current,
        widgetSendMessage,
      );

      // The first position after each speech start is the seek origin. Never
      // connect samples across a subtitle jump, replay or engine replacement.
      let speechIndex = -1;
      let previousPosition: number | undefined;
      const recordPosition = (position: number) => {
        if (speechIndex < 0 || engineRef.current !== engine) return;
        if (previousPosition !== undefined && position > previousPosition) {
          onSpeechRangeRef.current?.(currentScene.id, speechIndex, previousPosition, position);
        }
        previousPosition = position;
      };

      // Create new PlaybackEngine
      const engine = new PlaybackEngine([currentScene], actionEngine, audioPlayerRef.current, {
        onModeChange: (mode) => {
          if (mode === 'playing') clearAutoAdvanceTimer();
          setEngineMode(mode);
          queueMicrotask(() => {
            const activeEngine = engineRef.current;
            if (activeEngine) {
              onPlaybackStateChangeRef.current?.({ engineMode: mode, snapshot: activeEngine.getSnapshot() });
            }
          });
        },
        onSceneChange: () => {
          // Scene change handled by engine
        },
        onSpeechStart: (text, cue) => {
          speechIndex = cue?.actionIndex ?? -1;
          previousPosition = undefined;
          setPlaybackError(null);
          setLectureSpeech(text);
          setLectureCueIndex(cue?.actionIndex ?? -1);
          setLectureSpeechProgress(0);
          setLectureMediaTimeMs(null);
          // Add to lecture session with incrementing index for dedup
          // Chat area pacing is handled by the StreamBuffer (onTextReveal)
          if (lectureSessionIdRef.current) {
            const idx = lectureActionCounterRef.current++;
            const speechId = `speech-${Date.now()}`;
            chatAreaRef.current?.addLectureMessage(
              lectureSessionIdRef.current,
              { id: speechId, type: 'speech', text } as Action,
              idx,
            );
            // Track active bubble for highlight (Issue 8)
            const msgId = chatAreaRef.current?.getLectureMessageId(lectureSessionIdRef.current!);
            if (msgId) setActiveBubbleId(msgId);
          }
        },
        onSpeechProgress: (progress) => {
          recordPosition(progress);
          setLectureSpeechProgress(progress);
          const player = audioPlayerRef.current;
          if (player.hasActiveAudio()) {
            setLectureMediaTimeMs(player.getCurrentTime());
          } else if (progress < 1) {
            // Browser TTS reports character boundaries rather than audio time.
            setLectureMediaTimeMs(null);
          }
        },
        onSpeechEnd: () => {
          recordPosition(1);
          speechIndex = -1;
          const finalMediaTime = audioPlayerRef.current.getCurrentTime();
          setLectureMediaTimeMs(previous => previous === null ? null : finalMediaTime);
          // Don't clear lectureSpeech — let it persist until the next
          // onSpeechStart replaces it or the scene transitions.
          // Clearing here causes fallback to idleText (first sentence).
          setActiveBubbleId(null);
        },
        onError: (error) => {
          setPlaybackError(error.message || '课堂媒体播放失败');
        },
        onEffectFire: (effect: Effect) => {
          // Add to lecture session with incrementing index
          if (
            lectureSessionIdRef.current &&
            (effect.kind === 'spotlight' || effect.kind === 'laser')
          ) {
            const idx = lectureActionCounterRef.current++;
            chatAreaRef.current?.addLectureMessage(
              lectureSessionIdRef.current,
              {
                id: `${effect.kind}-${Date.now()}`,
                type: effect.kind,
                elementId: effect.targetId,
                selector: effect.selector,
                speechId: effect.speechId,
                ...(effect.kind === 'spotlight' ? { endSpeechId: effect.endSpeechId, targetElementIds: effect.targetElementIds } : {}),
                ...(effect.kind === 'laser'
                  ? { duration: effect.duration, waypoints: effect.waypoints }
                  : {}),
              } as Action,
              idx,
            );
          }
        },
        onActivityStart: (activity) => {
          setActiveActivity(activity);
          const stagedQuiz = currentScene?.type === 'quiz' && currentScene.actions?.some((action) =>
            action.type === 'speech'
            && (action as typeof action & { activityPausePurpose?: string }).activityPausePurpose === 'quiz-submit');
          if (courseReview || isPlaybackActivityComplete(activity)
            || (!stagedQuiz && completedActivitySceneIdsRef.current.has(activity.sceneId))) {
            if (activity.purpose !== 'quiz-submit') completedActivitySceneIdsRef.current.add(activity.sceneId);
            queueMicrotask(() => engine.completeActivity(activity.sceneId, activity.purpose));
          }
        },
        onActivityComplete: (activity) => {
          if (activity.purpose !== 'quiz-submit') completedActivitySceneIdsRef.current.add(activity.sceneId);
          setActiveActivity((current) => (
            current?.sceneId === activity.sceneId ? null : current
          ));
        },
        onProactiveShow: (trigger) => {
          if (!trigger.agentId) {
            // Mutate in-place so engine.currentTrigger also gets the agentId
            // (confirmDiscussion reads agentId from the same object reference)
            trigger.agentId = pickStudentAgent();
          }
          setDiscussionTrigger(trigger);
        },
        onProactiveHide: () => {
          setDiscussionTrigger(null);
        },
        onDiscussionConfirmed: (topic, prompt, agentId) => {
          // Start SSE discussion via ChatArea
          handleDiscussionSSE(topic, prompt, agentId);
        },
        onDiscussionEnd: () => {
          // Abort any active SSE
          if (discussionAbortRef.current) {
            discussionAbortRef.current.abort();
            discussionAbortRef.current = null;
          }
          setDiscussionTrigger(null);
          // Stop any in-flight discussion TTS audio
          discussionTTS.cleanup();
          // Clear roundtable state (idempotent — may already be cleared by doSessionCleanup)
          resetLiveState();
          // Only show flash for engine-initiated ends (not manual stop — that's handled by doSessionCleanup)
          if (!manualStopRef.current) {
            setEndFlashSessionType('discussion');
            setShowEndFlash(true);
            setTimeout(() => setShowEndFlash(false), 1800);
          }
          // If all actions are exhausted (discussion was the last action), mark
          // playback as completed so the bubble shows reset instead of play.
          if (engineRef.current === engine && engine.isExhausted()) {
            setPlaybackCompleted(true);
            if (engine.getSnapshot().actionIndex > 0
              && useStageStore.getState().currentSceneId === currentScene.id
              && !isPlayerManagedExploration(currentScene)) {
              onLearningSceneCompleteRef.current?.(currentScene.id);
            }
          }
        },
        onUserInterrupt: (text) => {
          // User interrupted → start a discussion via chat
          chatAreaRef.current?.sendMessage(text);
        },
        isAgentSelected: (agentId) => {
          const ids = useSettingsStore.getState().selectedAgentIds;
          return ids.includes(agentId);
        },
        getPlaybackSpeed: () => useSettingsStore.getState().playbackSpeed || 1,
        onProgress: (snapshot) => {
          onPlaybackStateChangeRef.current?.({
            engineMode: engineRef.current?.getMode() ?? 'idle',
            snapshot,
          });
        },
        onComplete: () => {
          if (engineRef.current !== engine || useStageStore.getState().currentSceneId !== currentScene.id) return;
          // Persist while this scene still owns the player. A stopped engine
          // can also be idle with its cursor at the last (unfinished) action.
          if (!isPlayerManagedExploration(currentScene)) onLearningSceneCompleteRef.current?.(currentScene.id);
          // lectureSpeech intentionally NOT cleared — last sentence stays visible
          // until scene transition (auto-play) or user restarts. Scene change
          // effect handles the reset.
          setPlaybackCompleted(true);

          // End lecture session on playback complete
          if (lectureSessionIdRef.current) {
            chatAreaRef.current?.endSession(lectureSessionIdRef.current);
            lectureSessionIdRef.current = null;
          }
          if (currentScene) {
            const confirmedExploration = currentScene.content.type === 'interactive'
              && currentScene.content.activityLifecycle === 'openmaic-native-v1'
              && isPlaybackActivityComplete({ sceneId: currentScene.id, purpose: 'interaction' });
            advanceCompletedScene(
              currentScene.id,
              confirmedExploration || (currentScene.type === 'quiz' && completedActivitySceneIdsRef.current.has(currentScene.id))
                ? 'confirmed' : 'automatic',
            );
          }
        },
      });

      engineRef.current = engine;
      onPlaybackStateChangeRef.current?.({ engineMode: engine.getMode(), snapshot: engine.getSnapshot() });

      // Auto-start if triggered by auto-play scene advance
      if (autoStartRef.current && activeRef.current) {
        autoStartRef.current = false;
        (async () => {
          if (preparePlaybackRef.current && !await preparePlaybackRef.current(currentScene.id)) return;
          if (useStageStore.getState().currentSceneId !== currentScene.id) return;
          if (currentScene && chatAreaRef.current) {
            const sessionId = await chatAreaRef.current.startLecture(currentScene.id);
            lectureSessionIdRef.current = sessionId;
            lectureActionCounterRef.current = 0;
          }
          if (activeRef.current && !modalPlaybackBlockedRef.current && useStageStore.getState().currentSceneId === currentScene.id) engineRef.current?.start();
        })();
      } else {
        // Load saved playback state and restore position (but never auto-play).
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps -- Only re-run when scene changes, functions are stable refs
    }, [currentScene, isTeacherResource, courseReview]);

    useEffect(() => {
      if (
        !autoplaySceneId ||
        currentScene?.id !== autoplaySceneId ||
        handledAutoplaySceneIdRef.current === autoplaySceneId
      ) return;
      if (modalPlaybackBlockedRef.current || !active) return;
      const engine = engineRef.current;
      if (!engine) return;
      handledAutoplaySceneIdRef.current = autoplaySceneId;
      setPlaybackCompleted(false);
      void (async () => {
        if (preparePlaybackRef.current && !await preparePlaybackRef.current(currentScene.id)) return;
        if (useStageStore.getState().currentSceneId !== currentScene.id) return;
        if (chatAreaRef.current) {
          const sessionId = await chatAreaRef.current.startLecture(currentScene.id);
          lectureSessionIdRef.current = sessionId;
          lectureActionCounterRef.current = 0;
        }
        if (activeRef.current && !modalPlaybackBlockedRef.current && useStageStore.getState().currentSceneId === currentScene.id) engineRef.current?.start();
      })();
    }, [active, autoplaySceneId, currentScene]);

    useEffect(() => {
      if (!isProjectedReadonly || !playbackState || !engineRef.current) return;
      if (projectionDisplayBlocked || modalPlaybackBlockedRef.current) return;
      const engine = engineRef.current;
      if (!shouldApplyProjectedPlayback(appliedProjectionRef.current, engine, playbackState.version)) return;
      engine.restoreFromSnapshot(playbackState.snapshot);
      appliedProjectionRef.current = { engine, version: playbackState.version };
      if (playbackState.engineMode === 'playing') {
        if (engine.getMode() === 'paused') engine.resume();
        else if (engine.getMode() === 'idle') engine.continuePlayback();
      } else if (playbackState.engineMode === 'paused') {
        if (engine.getMode() === 'idle') engine.continuePlayback();
        engine.pause();
      } else if (engine.getMode() !== 'idle') {
        engine.stop();
      }
    }, [isProjectedReadonly, playbackState, currentScene, projectionDisplayBlocked]);

    const projectedInteractionSender = useWidgetIframeStore((state) => isProjectedReadonly && currentScene
      ? state.sendMessageByScene[currentScene.id] : undefined);

    // Apply teacher-side interaction state to the student's interactive iframe.
    // The bridge script injected by patchHtmlForIframe listens for these
    // apply-state messages and restores element values/checked/active-classes.
    // We send a short delay after scene changes so the iframe document has time
    // to register its message listener before we post.
    useEffect(() => {
      if (!isProjectedReadonly || !interactionState || !currentScene) return;
      const sceneId = currentScene.id;
      if (!projectedInteractionSender) return;
      const timer = window.setTimeout(() => {
        const liveSend = useWidgetIframeStore.getState().getSendMessage(sceneId);
        if (liveSend) {
          liveSend('apply-state', {
            __maicInteractive: true,
            kind: 'apply-state',
            state: interactionState,
          });
        }
      }, 80);
      return () => window.clearTimeout(timer);
    }, [isProjectedReadonly, interactionState, currentScene, projectedInteractionSender]);

    // Cleanup on unmount
    useEffect(() => {
      const audioPlayer = audioPlayerRef.current;
      const chatArea = chatAreaRef.current;
      return () => {
        if (engineRef.current) {
          engineRef.current.stop();
        }
        audioPlayer.destroy();
        if (discussionAbortRef.current) {
          discussionAbortRef.current.abort();
        }
        discussionTTS.cleanup();
        chatArea?.endActiveSession();
        clearPresentationIdleTimer();
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps -- unmount-only cleanup, clearPresentationIdleTimer is stable
    }, []);

    // Sync mute state from settings store to audioPlayer
    useEffect(() => {
      audioPlayerRef.current.setMuted(ttsMuted);
    }, [ttsMuted]);

    // Sync volume from settings store to audioPlayer
    const ttsVolume = useSettingsStore((s) => s.ttsVolume);
    useEffect(() => {
      if (!ttsMuted) {
        audioPlayerRef.current.setVolume(ttsVolume);
      }
    }, [ttsVolume, ttsMuted]);

    // Sync playback speed to audio player (for live-updating current audio)
    const playbackSpeed = useSettingsStore((s) => s.playbackSpeed);
    useEffect(() => {
      audioPlayerRef.current.setPlaybackRate(playbackSpeed);
    }, [playbackSpeed]);

    /**
     * Handle discussion SSE — POST /api/chat and push events to engine
     */
    const handleDiscussionSSE = useCallback(
      async (topic: string, prompt?: string, agentId?: string) => {
        // Start discussion display in ChatArea (lecture speech is preserved independently)
        chatAreaRef.current?.startDiscussion({
          topic,
          prompt,
          agentId: agentId || 'default-1',
        });
        // Auto-switch to chat tab when discussion starts
        chatAreaRef.current?.switchToTab('chat');
        // Immediately mark streaming for synchronized stop button
        setChatIsStreaming(true);
        setChatSessionType('discussion');
        // Optimistic thinking: show thinking dots immediately (same as onMessageSend)
        setThinkingState({ stage: 'director' });
      },
      [],
    );

    // First speech text for idle display (extracted here for playbackView)
    const firstSpeechText = useMemo(
      () =>
        currentScene?.actions?.find((a): a is SpeechAction => a.type === 'speech')?.text ?? null,
      [currentScene],
    );
    const lectureCues = useMemo(
      () =>
        mergeFragmentedLectureCues(
          (currentScene?.actions ?? []).flatMap((action, actionIndex) =>
            action.type === 'speech' && action.text.trim()
              ? (() => {
                  const alignment = (action as SpeechAction & {
                    speechAlignment?: LectureCueAlignment;
                  }).speechAlignment;
                  return [{
                    actionIndex,
                    text: alignment?.status === 'aligned' ? action.text : action.text.trim(),
                    alignment,
                    audioDurationMs: action.audioDurationSec
                      ? action.audioDurationSec * 1000
                      : undefined,
                  } satisfies LectureCue];
                })()
              : [],
          ),
        ),
      [currentScene],
    );
    const activeLectureCuePosition = useMemo(() => {
      const position = lectureCues.findIndex((cue) =>
        (cue.actionIndexes ?? [cue.actionIndex]).includes(lectureCueIndex),
      );
      if (position >= 0) return position;
      const textPosition = lectureCues.findIndex((cue) => cue.text === (lectureSpeech ?? firstSpeechText));
      return textPosition >= 0 ? textPosition : 0;
    }, [firstSpeechText, lectureCueIndex, lectureCues, lectureSpeech]);
    const playLectureCueAt = useCallback((position: number) => {
      if (modalPlaybackBlockedRef.current) return false;
      const cue = lectureCues[position];
      if (!cue) return false;
      setPlaybackCompleted(false);
      const started = engineRef.current?.playSpeechAt(cue.actionIndex) ?? false;
      if (started) recordLearningAction?.('playback-action', currentSceneId ?? undefined, { action: 'seek', actionIndex: cue.actionIndex, startRatio: 0, source: 'student-control' });
      return started;
    }, [lectureCues, currentSceneId, recordLearningAction]);
    const playLectureCue = useCallback((actionIndex: number, startRatio: number) => {
      if (modalPlaybackBlockedRef.current) return false;
      setPlaybackCompleted(false);
      const started = engineRef.current?.playSpeechAt(actionIndex, startRatio) ?? false;
      if (started) recordLearningAction?.('playback-action', currentSceneId ?? undefined, { action: 'seek', actionIndex, startRatio, source: 'student-control' });
      return started;
    }, [currentSceneId, recordLearningAction]);

    // Whether the speaking agent is a student (for bubble role derivation)
    const speakingStudentFlag = useMemo(() => {
      if (!speakingAgentId) return false;
      const agent = useAgentRegistry.getState().getAgent(speakingAgentId);
      return agent?.role !== 'teacher';
    }, [speakingAgentId]);

    // Centralised derived playback view
    const playbackView = useMemo(
      () =>
        computePlaybackView({
          engineMode,
          lectureSpeech,
          liveSpeech,
          speakingAgentId,
          thinkingState,
          isCueUser,
          isTopicPending,
          chatIsStreaming,
          discussionTrigger,
          playbackCompleted,
          idleText: firstSpeechText,
          speakingStudent: speakingStudentFlag,
          sessionType: chatSessionType,
        }),
      [
        engineMode,
        lectureSpeech,
        liveSpeech,
        speakingAgentId,
        thinkingState,
        isCueUser,
        isTopicPending,
        chatIsStreaming,
        discussionTrigger,
        playbackCompleted,
        firstSpeechText,
        speakingStudentFlag,
        chatSessionType,
      ],
    );

    const isTopicActive = playbackView.isTopicActive;

    /**
     * Gated scene switch — if a topic is active, show AlertDialog before switching.
     * Returns true if the switch was immediate, false if gated (dialog shown).
     */
    const gatedSceneSwitch = useCallback(
      (targetSceneId: string): boolean => {
        if (targetSceneId === currentSceneId) return false;
        if (isTopicActive) {
          setPendingSceneId(targetSceneId);
          return false;
        }
        recordLearningAction?.('playback-action', currentSceneId ?? undefined, { action: 'page', targetSceneId, source: 'student-control' });
        setCurrentSceneId(targetSceneId);
        return true;
      },
      [currentSceneId, isTopicActive, setCurrentSceneId, recordLearningAction],
    );

    const handleReviewScene = useCallback((sceneId: string) => {
      if (!scenes.some((scene) => scene.id === sceneId)) return;
      // Completion can retain an auto-start intended for a pending generated
      // page. Explicit review should leave the chosen page ready to read.
      autoStartRef.current = false;
      clearAutoAdvanceTimer();
      onCourseReviewStart?.();
      gatedSceneSwitch(sceneId);
    }, [scenes, clearAutoAdvanceTimer, onCourseReviewStart, gatedSceneSwitch]);

    /** User confirmed scene switch via AlertDialog */
    const confirmSceneSwitch = useCallback(() => {
      if (!pendingSceneId) return;
      chatAreaRef.current?.endActiveSession();
      doSessionCleanup();
      recordLearningAction?.('playback-action', currentSceneId ?? undefined, { action: 'page', targetSceneId: pendingSceneId, source: 'student-control' });
      setCurrentSceneId(pendingSceneId);
      setPendingSceneId(null);
    }, [pendingSceneId, currentSceneId, setCurrentSceneId, doSessionCleanup, recordLearningAction]);

    /** User cancelled scene switch via AlertDialog */
    const cancelSceneSwitch = useCallback(() => {
      setPendingSceneId(null);
    }, []);

    // play/pause toggle
    const handlePlayPause = useCallback(async () => {
      if (!activeRef.current || modalPlaybackBlockedRef.current) return;
      const interrupted = interruptedLectureAdvanceRef.current;
      if (interrupted && interrupted.sceneId === currentScene?.id) {
        interruptedLectureAdvanceRef.current = null;
        advanceCompletedScene(interrupted.sceneId, 'confirmed');
        return;
      }
      let engine = engineRef.current;
      if (!engine) return;

      const mode = engine.getMode();
      if (mode === 'idle' && currentScene && preparePlaybackRef.current) {
        if (!await preparePlaybackRef.current(currentScene.id)) return;
        if (!activeRef.current || modalPlaybackBlockedRef.current || useStageStore.getState().currentSceneId !== currentScene.id) return;
        engine = engineRef.current;
        if (!engine) return;
      }
      if (mode === 'playing' || mode === 'live') {
        engine.pause();
        recordLearningAction?.('playback-action', currentScene?.id, { action: 'pause', source: 'student-control' });
        // Pause lecture buffer so text stops immediately
        if (lectureSessionIdRef.current) {
          chatAreaRef.current?.pauseBuffer(lectureSessionIdRef.current);
        }
      } else if (mode === 'paused') {
        engine.resume();
        recordLearningAction?.('playback-action', currentScene?.id, { action: 'resume', source: 'student-control' });
        // Resume lecture buffer
        if (lectureSessionIdRef.current) {
          chatAreaRef.current?.resumeBuffer(lectureSessionIdRef.current);
        }
      } else {
        const wasCompleted = playbackCompleted;
        setPlaybackCompleted(false);
        // Starting playback - create/reuse lecture session
        if (currentScene && chatAreaRef.current) {
          const sessionId = await chatAreaRef.current.startLecture(currentScene.id);
          lectureSessionIdRef.current = sessionId;
        }
        if (!activeRef.current || modalPlaybackBlockedRef.current || (currentScene && useStageStore.getState().currentSceneId !== currentScene.id)) return;
        if (wasCompleted) {
          // Restart from beginning (user clicked restart after completion)
          lectureActionCounterRef.current = 0;
          engine.start();
        } else {
          // Continue from current position (e.g. after discussion end)
          engine.continuePlayback();
        }
        recordLearningAction?.('playback-action', currentScene?.id, { action: wasCompleted ? 'replay' : 'play', source: 'student-control' });
      }
    }, [advanceCompletedScene, playbackCompleted, currentScene, recordLearningAction]);

    useEffect(() => {
      if (active) return;
      clearAutoAdvanceTimer();
      autoStartRef.current = false;
      engineRef.current?.pause();
      if (lectureSessionIdRef.current) chatAreaRef.current?.pauseBuffer(lectureSessionIdRef.current);
      if (chatAreaRef.current?.pauseActiveLiveBuffer()) setIsDiscussionPaused(true);
      discussionTTS.pause();
    }, [active, currentScene, clearAutoAdvanceTimer, discussionTTS]);

    // get scene information
    const isPendingScene = currentSceneId === PENDING_SCENE_ID;
    const hasNextPending = generatingOutlines.length > 0;
    // True when every outline has materialized into a scene and nothing is
    // currently generating — signals the classroom has finished and the user
    // can see a completion page. Comparing scenes.length === outlines.length
    // (rather than just `scenes.length > 0`) means a partial generation with
    // some failed outlines does not falsely trigger completion. The persisted
    // generationComplete flag also marks completion directly, so an edited
    // finished deck (e.g. a deleted slide, leaving outlines.length > scenes)
    // still reads as complete.
    const isCourseComplete =
      generationComplete ||
      (outlines.length > 0 && scenes.length === outlines.length && generatingOutlines.length === 0);
    const canAdvanceToPendingSlot = hasNextPending || isCourseComplete;

    // previous scene (gated)
    const handlePreviousScene = useCallback(() => {
      if (isPendingScene) {
        // From pending page → go to last real scene
        if (scenes.length > 0) {
          gatedSceneSwitch(scenes[scenes.length - 1].id);
        }
        return;
      }
      const currentIndex = scenes.findIndex((s) => s.id === currentSceneId);
      if (currentIndex > 0) {
        gatedSceneSwitch(scenes[currentIndex - 1].id);
      }
    }, [currentSceneId, gatedSceneSwitch, isPendingScene, scenes]);

    // next scene (gated)
    const handleNextScene = useCallback(() => {
      if (isPendingScene) return; // Already on pending, nowhere to go
      const currentIndex = scenes.findIndex((s) => s.id === currentSceneId);
      if (currentIndex < scenes.length - 1) {
        gatedSceneSwitch(scenes[currentIndex + 1].id);
      } else if (canAdvanceToPendingSlot) {
        // On last real scene → advance to pending slot (generating or completion page)
        setCurrentSceneId(PENDING_SCENE_ID);
      }
    }, [
      currentSceneId,
      gatedSceneSwitch,
      canAdvanceToPendingSlot,
      isPendingScene,
      scenes,
      setCurrentSceneId,
    ]);

    const currentSceneIndex = isPendingScene
      ? scenes.length
      : scenes.findIndex((s) => s.id === currentSceneId);
    const totalScenesCount = scenes.length + (canAdvanceToPendingSlot ? 1 : 0);

    // get action information
    const totalActions = currentScene?.actions?.length || 0;

    // whiteboard toggle
    const handleWhiteboardToggle = () => {
      setWhiteboardOpen(!whiteboardOpen);
    };

    const isPresentationShortcutTarget = useCallback((target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;

      if (target.isContentEditable || target.closest('[contenteditable="true"]')) {
        return true;
      }

      return (
        target.closest(
          ['input', 'textarea', 'select', '[role="slider"]', 'input[type="range"]', '[data-course-directory]', '[data-course-directory-toggle]'].join(', '),
        ) !== null
      );
    }, []);

    useEffect(() => {
      const onKeyDown = (event: KeyboardEvent) => {
        if (!activeRef.current || event.isComposing || modalPlaybackBlockedRef.current) return;
        if (isProjectedReadonly) return;
        if (event.defaultPrevented) return;
        // Let modifier-key combos (Ctrl+C, Ctrl+S, etc.) pass through to the browser
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        if (
          isPresentationShortcutTarget(event.target) ||
          isPresentationShortcutTarget(document.activeElement)
        ) {
          return;
        }

        switch (event.key) {
          case 'ArrowLeft':
            if (!isPresenting) return;
            event.preventDefault();
            handlePreviousScene();
            resetPresentationIdleTimer();
            break;
          case 'ArrowRight':
            if (!isPresenting) return;
            event.preventDefault();
            handleNextScene();
            resetPresentationIdleTimer();
            break;
          case ' ':
          case 'Spacebar':
            // During active QA/discussion, Roundtable owns Space for
            // buffer-level pause/resume — don't also fire engine play/pause.
            if (chatSessionType === 'qa' || chatSessionType === 'discussion') break;
            event.preventDefault();
            handlePlayPause();
            break;
          case 'Escape':
            // With keyboard.lock(), Escape no longer auto-exits fullscreen.
            // If panels are open, roundtable handles Escape (close panels).
            // If no panels are open, manually exit fullscreen.
            if (isPresenting && !isPresentationInteractionActive) {
              event.preventDefault();
              togglePresentation();
            }
            break;
          case 'ArrowUp':
            event.preventDefault();
            setTTSVolume(ttsVolume + 0.1);
            break;
          case 'ArrowDown':
            event.preventDefault();
            setTTSVolume(ttsVolume - 0.1);
            break;
          case 'm':
          case 'M':
            event.preventDefault();
            setTTSMuted(!ttsMuted);
            break;
          case 's':
          case 'S':
            if (!showSceneDirectory) break;
            event.preventDefault();
            setSidebarCollapsed(!sidebarCollapsed);
            break;
          case 'c':
          case 'C':
            event.preventDefault();
            setChatAreaCollapsed(!chatAreaCollapsed);
            break;
          default:
            break;
        }
      };

      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }, [
      chatSessionType,
      chatAreaCollapsed,
      handleNextScene,
      handlePlayPause,
      handlePreviousScene,
      isPresenting,
      isPresentationInteractionActive,
      isPresentationShortcutTarget,
      resetPresentationIdleTimer,
      setChatAreaCollapsed,
      setSidebarCollapsed,
      setTTSMuted,
      setTTSVolume,
      sidebarCollapsed,
      showSceneDirectory,
      togglePresentation,
      ttsMuted,
      ttsVolume,
      isProjectedReadonly,
    ]);

    // Intercept F11 to use our presentation fullscreen instead of browser fullscreen
    // This way ESC can exit fullscreen (browser F11 fullscreen requires F11 to exit)
    useEffect(() => {
      const onF11 = (event: KeyboardEvent) => {
        if (!activeRef.current || event.defaultPrevented || modalPlaybackBlockedRef.current || isProjectedReadonly) return;
        if (event.key === 'F11') {
          event.preventDefault();
          togglePresentation();
        }
      };

      window.addEventListener('keydown', onF11);
      return () => window.removeEventListener('keydown', onF11);
    }, [isProjectedReadonly, togglePresentation]);

    // Map engine mode to the CanvasArea's expected engine state
    const canvasEngineState = (() => {
      switch (engineMode) {
        case 'playing':
        case 'live':
          return 'playing';
        case 'paused':
          return 'paused';
        default:
          return 'idle';
      }
    })();

    // Build discussion request for Roundtable ProactiveCard from trigger
    const discussionRequest: DiscussionAction | null = discussionTrigger
      ? {
          type: 'discussion',
          id: discussionTrigger.id,
          topic: discussionTrigger.question,
          prompt: discussionTrigger.prompt,
          agentId: discussionTrigger.agentId || 'default-1',
        }
      : null;

    // Scene viewer height — header is 80px when visible, roundtable is
    // 192px in playback mode (autonomous hides it). Mode is guaranteed
    // non-'edit' here since the parent Stage unmounts this component
    // when entering Pro mode.
    const isShowingCourseReview = isStudentCourse && isPendingScene && isCourseComplete;
    const useSideTeachingRail =
      isStudentCourse &&
      !isShowingCourseReview &&
      !isPresenting &&
      !playbackView.isInLiveFlow &&
      !discussionRequest &&
      !isCueUser;

    return (
      <div
        ref={stageRef}
        data-pbl-control-feedback="local"
        className={cn(
          'relative min-h-0 min-w-0 flex-1 flex overflow-hidden bg-gray-50 dark:bg-gray-900',
          isPresenting && !controlsVisible && 'cursor-none',
        )}
      >
        {showSceneDirectory ? <SceneSidebar
          id={directoryId}
          collapsed={sidebarCollapsed}
          onCollapseChange={setSidebarCollapsed}
          onSceneSelect={gatedSceneSwitch}
          onRetryOutline={onRetryOutline}
          isCourseComplete={isCourseComplete}
        /> : null}

        {/* Main Content Area */}
        <div
          className={cn(
            'relative flex min-w-0 flex-1 flex-col overflow-hidden',
            useSideTeachingRail &&
              'xl:grid xl:grid-cols-[minmax(0,1fr)_19rem] xl:grid-rows-[minmax(0,1fr)]',
            useSideTeachingRail && responsiveStyles.landscapeGrid,
          )}
        >
          {playbackError ? (
            <div
              className="absolute inset-x-4 top-4 z-50 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50/95 px-4 py-3 text-sm text-red-800 shadow-lg backdrop-blur dark:border-red-400/30 dark:bg-red-950/90 dark:text-red-100"
              role="alert"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <p className="font-semibold">课堂语音播放失败</p>
                <p className="mt-0.5 text-xs opacity-85">{playbackError}</p>
              </div>
            </div>
          ) : null}
          {showSceneDirectory && sidebarCollapsed ? (
            <button
              aria-label="展开页面目录"
              aria-expanded={false}
              aria-controls={directoryId}
              data-course-directory-toggle
              className="absolute left-3 top-3 z-30 grid size-11 place-items-center rounded-xl border border-[var(--pbl-border)] bg-[var(--pbl-surface)]/95 text-[var(--pbl-text)] shadow-sm hover:bg-[var(--pbl-surface-soft)]"
              onClick={(event) => { if (event.detail === 0) setSidebarCollapsed(false); }}
              onPointerDown={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setSidebarCollapsed(false);
              }}
              title="展开页面目录"
              type="button"
            >
              <PanelLeftOpen size={20} />
            </button>
          ) : null}
          {/* Canvas Area — playback-only renderer. The parent Stage swaps
            this whole PlaybackChromeRoot out when entering edit mode, so
            no inline branching is needed here. */}
          <div
            className={cn(
              'relative isolate min-h-0 flex-1 overflow-hidden',
              useSideTeachingRail && 'xl:col-start-1 xl:row-start-1',
            )}
            suppressHydrationWarning
          >
            <CanvasArea
              currentScene={currentScene}
              currentSceneIndex={currentSceneIndex}
              scenesCount={totalScenesCount}
              mode={mode}
              engineState={canvasEngineState}
              autoAdvancePending={autoAdvancePending && autoPlayLecture}
              isLiveSession={
                chatIsStreaming || isTopicPending || engineMode === 'live' || !!chatSessionType
              }
              whiteboardOpen={whiteboardOpen}
              sidebarCollapsed={sidebarCollapsed}
              chatCollapsed={chatAreaCollapsed}
              onToggleSidebar={showSceneDirectory ? () => setSidebarCollapsed(!sidebarCollapsed) : undefined}
              onToggleChat={capabilities.showChat
                ? () => setChatAreaCollapsed(!chatAreaCollapsed)
                : undefined}
              onPrevSlide={handlePreviousScene}
              onNextSlide={handleNextScene}
              onReviewScene={handleReviewScene}
              onPlayPause={handlePlayPause}
              onWhiteboardClose={isStudentCourse ? handleWhiteboardToggle : () => undefined}
              isPresenting={isPresenting}
              onTogglePresentation={togglePresentation}
              showStopDiscussion={
                engineMode === 'live' ||
                (chatIsStreaming && (chatSessionType === 'qa' || chatSessionType === 'discussion'))
              }
              onStopDiscussion={handleStopDiscussion}
              hideToolbar={isStudentCourse || isTeacherResource || isProjectedReadonly || (isPresenting && !controlsVisible)}
              minimalToolbar={isTeacherResource}
              readOnly={isProjectedReadonly}
              showCourseComplete={isStudentCourse}
              integrated={isStudentCourse}
              isPendingScene={isPendingScene}
              isCourseComplete={isStudentCourse && isCourseComplete}
              completionSlot={isStudentCourse ? completionSlot : undefined}
              isGenerationFailed={
                isPendingScene && failedOutlines.some((f) => f.id === generatingOutlines[0]?.id)
              }
              onRetryGeneration={
                onRetryOutline && generatingOutlines[0]
                  ? () => onRetryOutline(generatingOutlines[0].id)
                  : undefined
              }
            />
          </div>

          {/* Roundtable Area */}
          {capabilities.showRoundtable && mode === 'playback' && !isShowingCourseReview && (
            <div
              className={cn(
                'transition-opacity duration-300',
                !isPresenting && 'shrink-0',
                isPresenting && 'absolute inset-x-0 bottom-0 z-20',
                useSideTeachingRail && 'xl:col-start-2 xl:row-start-1 xl:h-full xl:min-h-0',
                useSideTeachingRail && responsiveStyles.landscapeRail,
              )}
            >
              <Roundtable
                mode={mode}
                hideCompanionArea={!capabilities.showCompanionArea}
                interactionAssistance={
                  activeActivity?.purpose === 'interaction'
                    ? {
                        active: true,
                        onContinue: () => {
                          engineRef.current?.completeActivity(
                            activeActivity.sceneId,
                            activeActivity.purpose,
                          );
                        },
                      }
                    : undefined
                }
                initialParticipants={participants}
                playbackView={playbackView}
                currentSpeech={liveSpeech}
                lectureSpeech={lectureSpeech}
                lectureSpeechProgress={lectureSpeechProgress}
                lectureMediaTimeMs={lectureMediaTimeMs}
                lectureQuizWaiting={Boolean(activeActivity && activeActivity.purpose !== 'interaction')}
                lectureCues={lectureCues}
                activeLectureActionIndex={lectureCueIndex}
                idleText={firstSpeechText}
                playbackCompleted={playbackCompleted}
                autoAdvancePending={autoAdvancePending && autoPlayLecture}
                discussionRequest={discussionRequest}
                engineMode={engineMode}
                isStreaming={chatIsStreaming}
                audioIndicatorState={audioIndicatorState}
                audioAgentId={audioAgentId}
                sessionType={
                  chatSessionType === 'qa'
                    ? 'qa'
                    : chatSessionType === 'discussion'
                      ? 'discussion'
                      : undefined
                }
                speakingAgentId={speakingAgentId}
                speechProgress={speechProgress}
                showEndFlash={showEndFlash}
                endFlashSessionType={endFlashSessionType}
                thinkingState={thinkingState}
                isCueUser={isCueUser}
                isTopicPending={isTopicPending}
                onMessageSend={async (msg) => {
                  // Always clear Level-1 pause state — the closure may hold a stale
                  // isDiscussionPaused value (e.g. voice input's onTranscription callback
                  // captures onMessageSend before React re-renders with the updated state).
                  setIsDiscussionPaused(false);
                  // Clear the sticky livePausedRef so the next agent-loop buffer
                  // starts unpaused. (pauseActiveLiveBuffer sets a ref that new
                  // buffers inherit — must be cleared before sendMessage creates one.)
                  chatAreaRef.current?.resumeActiveLiveBuffer();
                  // Flush any buffered / in-flight TTS audio from the previous
                  // agent turn so it doesn't leak into the next round.
                  discussionTTS.cleanup();
                  // Clear soft-paused state — user is continuing the topic
                  if (isTopicPending) {
                    setIsTopicPending(false);
                    setLiveSpeech(null);
                    setSpeakingAgentId(null);
                  }
                  // User interrupts during playback — handleUserInterrupt triggers
                  // onUserInterrupt callback which already calls sendMessage, so skip
                  // the direct sendMessage below to avoid sending twice.
                  // Include 'paused' because onInputActivate pauses the engine before
                  // the user finishes typing — without this the interrupt position
                  // would never be saved and resuming after QA skips to the next sentence.
                  if (
                    engineRef.current &&
                    (engineMode === 'playing' || engineMode === 'live' || engineMode === 'paused')
                  ) {
                    engineRef.current.handleUserInterrupt(msg);
                  } else {
                    chatAreaRef.current?.sendMessage(msg);
                  }
                  // Auto-switch to chat tab when user sends a message
                  chatAreaRef.current?.switchToTab('chat');
                  setIsCueUser(false);
                  // Immediately mark streaming for synchronized stop button
                  setChatIsStreaming(true);
                  setChatSessionType(chatSessionType || 'qa');
                  // Optimistic thinking: show thinking dots immediately so there's
                  // no blank gap between userMessage expiry and the SSE thinking event.
                  // The real SSE event will overwrite this with the same or updated value.
                  setThinkingState({ stage: 'director' });
                }}
                onDiscussionStart={() => {
                  // User clicks "Join" on ProactiveCard
                  engineRef.current?.confirmDiscussion();
                }}
                onDiscussionSkip={() => {
                  // User clicks "Skip" on ProactiveCard
                  engineRef.current?.skipDiscussion();
                }}
                onStopDiscussion={handleStopDiscussion}
                onInputActivate={() => {
                  // Level-1 pause: freeze buffer tick + TTS audio while SSE keeps buffering.
                  // User resumes manually via Space / pause button after closing the input.
                  // No isDiscussionPaused guard — always attempt to pause the buffer.
                  // The return value ensures UI state stays in sync with buffer state.
                  if (chatSessionType === 'qa' || chatSessionType === 'discussion') {
                    const paused = chatAreaRef.current?.pauseActiveLiveBuffer();
                    if (paused) {
                      discussionTTS.pause();
                      setIsDiscussionPaused(true);
                    }
                  }
                  // Also pause playback engine
                  if (engineRef.current && (engineMode === 'playing' || engineMode === 'live')) {
                    engineRef.current.pause();
                  }
                }}
                onResumeTopic={doResumeTopic}
                onPlayPause={handlePlayPause}
                onPreviousCue={() => playLectureCueAt(activeLectureCuePosition - 1)}
                onNextCue={() => playLectureCueAt(activeLectureCuePosition + 1)}
                onCueSelect={playLectureCue}
                canGoPreviousCue={activeLectureCuePosition > 0}
                canGoNextCue={activeLectureCuePosition < lectureCues.length - 1}
                isDiscussionPaused={isDiscussionPaused}
                onDiscussionPause={() => {
                  const paused = chatAreaRef.current?.pauseActiveLiveBuffer();
                  if (paused) {
                    discussionTTS.pause();
                    setIsDiscussionPaused(true);
                  }
                }}
                onDiscussionResume={() => {
                  chatAreaRef.current?.resumeActiveLiveBuffer();
                  discussionTTS.resume();
                  setIsDiscussionPaused(false);
                }}
                totalActions={totalActions}
                currentActionIndex={0}
                currentSceneIndex={currentSceneIndex}
                scenesCount={totalScenesCount}
                whiteboardOpen={whiteboardOpen}
                sidebarCollapsed={sidebarCollapsed}
                chatCollapsed={chatAreaCollapsed}
                onToggleSidebar={showSceneDirectory ? () => setSidebarCollapsed(!sidebarCollapsed) : undefined}
                onToggleChat={capabilities.showChat
                  ? () => setChatAreaCollapsed(!chatAreaCollapsed)
                  : undefined}
                onPrevSlide={handlePreviousScene}
                onNextSlide={handleNextScene}
                onWhiteboardClose={handleWhiteboardToggle}
                isPresenting={isPresenting}
                controlsVisible={controlsVisible}
                onTogglePresentation={togglePresentation}
                onPresentationInteractionChange={setIsPresentationInteractionActive}
                fullscreenContainerRef={stageRef}
              />
            </div>
          )}
        </div>

        {/* Chat Area — playback / autonomous always renders it here; Pro
          (edit) mode unmounts this whole PlaybackChromeRoot, so the
          edit branch has no chat. */}
        {capabilities.showChat ? <div className="flex shrink-0">
          <ChatArea
            ref={chatAreaRef}
            width={chatAreaWidth}
            onWidthChange={setChatAreaWidth}
            collapsed={chatAreaCollapsed}
            onCollapseChange={setChatAreaCollapsed}
            activeBubbleId={activeBubbleId}
            onActiveBubble={(id) => setActiveBubbleId(id)}
            currentSceneId={currentSceneId}
            onLiveSpeech={(text, agentId) => {
              // Capture epoch at call time — discard if scene has changed since
              const epoch = sceneEpochRef.current;
              // Use queueMicrotask to let any pending scene-switch reset settle first
              queueMicrotask(() => {
                if (sceneEpochRef.current !== epoch) return; // stale — scene changed
                setLiveSpeech(text);
                if (agentId !== undefined) {
                  setSpeakingAgentId(agentId);
                }
                if (text !== null || agentId) {
                  setChatIsStreaming(true);
                  setChatSessionType(chatAreaRef.current?.getActiveSessionType?.() ?? null);
                  setIsTopicPending(false);
                } else if (text === null && agentId === null) {
                  setChatIsStreaming(false);
                  // Don't clear chatSessionType here — it's needed by the stop
                  // button when director cues user (cue_user → done → liveSpeech null).
                  // It gets properly cleared in doSessionCleanup and scene change.
                }
              });
            }}
            onSpeechProgress={(ratio) => {
              const epoch = sceneEpochRef.current;
              queueMicrotask(() => {
                if (sceneEpochRef.current !== epoch) return;
                setSpeechProgress(ratio);
              });
            }}
            onThinking={(state) => {
              const epoch = sceneEpochRef.current;
              queueMicrotask(() => {
                if (sceneEpochRef.current !== epoch) return;
                setThinkingState(state);
              });
            }}
            onCueUser={() => {
              setIsCueUser(true);
            }}
            onLiveSessionError={handleLiveSessionError}
            onStopSession={doSessionCleanup}
            onSegmentSealed={discussionTTS.handleSegmentSealed}
            shouldHoldAfterReveal={discussionTTS.shouldHold}
          />
        </div> : null}

        {/* Scene switch confirmation dialog */}
        <AlertDialog
          open={!!pendingSceneId}
          onOpenChange={(open) => {
            if (!open) cancelSceneSwitch();
          }}
        >
          <AlertDialogContent
            container={stageRef.current?.closest<HTMLElement>('[data-interactive-iframe-stage]') ?? stageRef.current}
            className="max-w-sm rounded-2xl p-0 overflow-hidden border-0 shadow-[0_25px_60px_-12px_rgba(0,0,0,0.15)] dark:shadow-[0_25px_60px_-12px_rgba(0,0,0,0.5)]"
          >
            <VisuallyHidden.Root>
              <AlertDialogTitle>{t('stage.confirmSwitchTitle')}</AlertDialogTitle>
            </VisuallyHidden.Root>
            {/* Top accent bar */}
            <div className="h-1 bg-gradient-to-r from-amber-400 via-orange-400 to-red-400" />

            <div className="px-6 pt-5 pb-2 flex flex-col items-center text-center">
              {/* Icon */}
              <div className="w-12 h-12 rounded-full bg-amber-50 dark:bg-amber-900/20 flex items-center justify-center mb-4 ring-1 ring-amber-200/50 dark:ring-amber-700/30">
                <AlertTriangle className="w-6 h-6 text-amber-500 dark:text-amber-400" />
              </div>
              {/* Title */}
              <h3 className="text-base font-bold text-gray-900 dark:text-gray-100 mb-1.5">
                {t('stage.confirmSwitchTitle')}
              </h3>
              {/* Description */}
              <p className="text-sm text-gray-500 dark:text-gray-400 leading-relaxed">
                {t('stage.confirmSwitchMessage')}
              </p>
            </div>

            <AlertDialogFooter className="px-6 pb-5 pt-3 flex-row gap-3">
              <AlertDialogCancel onClick={cancelSceneSwitch} className="flex-1 rounded-xl">
                {t('common.cancel')}
              </AlertDialogCancel>
              <AlertDialogAction
                onClick={confirmSceneSwitch}
                className="flex-1 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-600 hover:to-orange-600 text-white border-0 shadow-md shadow-amber-200/50 dark:shadow-amber-900/30"
              >
                {t('common.confirm')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    );
  },
);
