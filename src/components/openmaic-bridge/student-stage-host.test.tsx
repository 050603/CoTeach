import { clearLearningWriteRetry, learningWriteScopes, enqueueLearningWrite, readLearningWrites } from "@/lib/browser/learning-outbox";
import { StudentLearningCompletionContext, type StudentLearningCompletion } from "./student-course-review-context";
import { saveStudentPlaybackBeforeExit } from "@/lib/browser/student-playback-exit";
import { Blob as NodeBlob } from 'node:buffer';
import { useContext } from "react";
import { useLearningActionRecorder, type LearningActionRecorder } from "./learning-action-context";
import { useLectureChatScope, type LectureChatScope } from './lecture-chat-context';
import { PlaybackPreparationContext } from "@openmaic/lib/contexts/playback-preparation-context";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dispatchPlaybackActivityComplete, dispatchPlaybackActivityReset, dispatchPlaybackModalBlock } from "@openmaic/lib/playback/activity-events";
import { StudentResourceCacheProvider, useClassroomResourceCacheScope } from '@/components/classroom/student-resource-cache-context';

const resourceCache = vi.hoisted(() => ({ read: vi.fn(), invalidate: vi.fn(), retain: vi.fn(), active: vi.fn(), usable: vi.fn(), matches: vi.fn(), foreground: vi.fn(), release: vi.fn() }));
vi.mock('@/lib/browser/classroom-resource-cache', () => ({
  readCachedClassroomResource: resourceCache.read,
  retainCachedClassroomResource: resourceCache.retain,
  isClassroomResourceCacheActive: resourceCache.active,
  isClassroomResourceCacheUsable: resourceCache.usable,
  matchesClassroomResourceVersion: resourceCache.matches,
  acquireClassroomForeground: resourceCache.foreground,
  invalidateClassroomResource: resourceCache.invalidate,
}));

const stageMock = vi.hoisted(() => {
  const state = {
    scenes: [] as Array<{ id: string; title: string; type?: string; actions: unknown[] }>,
    currentSceneId: null as string | null,
    setStage: vi.fn(),
    clearStore: vi.fn(),
  };
  const listeners = new Set<(current: typeof state, previous: typeof state) => void>();
  const currentSceneHistory: string[] = [];
  return {
    state,
    currentSceneHistory,
    reset() {
      state.scenes = [];
      state.currentSceneId = null;
      state.setStage.mockClear();
      state.clearStore.mockClear();
      currentSceneHistory.length = 0;
      listeners.clear();
    },
    setState(patch: Partial<typeof state>) {
      const previous = { ...state };
      Object.assign(state, patch);
      if (typeof patch.currentSceneId === "string") currentSceneHistory.push(patch.currentSceneId);
      listeners.forEach((listener) => listener(state, previous));
    },
    subscribe(listener: (current: typeof state, previous: typeof state) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

const telemetryMock = vi.hoisted(() => ({
  createLearningEvent: vi.fn((type: string, draft: Record<string, unknown>) => ({
    ...draft,
    id: crypto.randomUUID(),
    idempotencyKey: crypto.randomUUID(),
    type,
    occurredAt: "2026-07-11T10:00:00.000Z",
  })),
  postLearningEvents: vi.fn(async (input: { events: Array<{ id: string; type: string }> }) => {
    void input;
  }),
}));

const settingsMock = vi.hoisted(() => ({
  setState: vi.fn(),
}));

const renderedStage = vi.hoisted(() => ({
  recorder: undefined as LearningActionRecorder | undefined,
  completion: undefined as StudentLearningCompletion | undefined,
  cacheScope: null as unknown,
  chatScope: null as LectureChatScope | null,
  prepare: undefined as ((sceneId: string) => Promise<boolean>) | undefined,
  props: null as null | {
    autoplaySceneId?: string;
    allowSceneDirectory?: boolean;
    onCourseReviewStart?: () => void;
    sidebarCollapsed?: boolean;
    onSidebarCollapsedChange?: (collapsed: boolean) => void;
    playbackCaptureRef?: React.RefObject<((pause?: boolean) => void) | null>;
    onSpeechRange?: (sceneId: string, index: number, from: number, to: number) => void;
    onLearningSceneComplete?: (sceneId: string) => void;
    onPlaybackStateChange?: (state: {
      engineMode: "idle" | "playing" | "paused" | "live";
      snapshot: { sceneIndex: number; actionIndex: number; consumedDiscussions: string[]; sceneId?: string };
    }) => void;
  },
}));

vi.mock("@openmaic/components/stage", () => ({
  Stage: (props: typeof renderedStage.props) => {
    renderedStage.props = props;
    renderedStage.completion = useContext(StudentLearningCompletionContext);
    renderedStage.recorder = useLearningActionRecorder();
    renderedStage.prepare = useContext(PlaybackPreparationContext);
    renderedStage.chatScope = useLectureChatScope();
    renderedStage.cacheScope = useClassroomResourceCacheScope();
    return <div>stage-ready</div>;
  },
}));
vi.mock("@openmaic/components/server-providers-init", () => ({ ServerProvidersInit: () => null }));
vi.mock("@openmaic/lib/hooks/use-theme", () => ({ ThemeProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@openmaic/lib/hooks/use-i18n", () => ({ I18nProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@openmaic/lib/contexts/media-stage-context", () => ({ MediaStageProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@openmaic/lib/edit/slide-schema", () => ({ migrateScene: (scene: unknown) => scene }));
vi.mock("@openmaic/lib/logger", () => ({ createLogger: () => ({ info: vi.fn(), error: vi.fn() }) }));
vi.mock("@openmaic/lib/store", () => ({
  useStageStore: Object.assign(() => undefined, {
    getState: () => ({
      ...stageMock.state,
      setCurrentSceneId: (sceneId: string) => stageMock.setState({ currentSceneId: sceneId }),
    }),
    setState: stageMock.setState,
    subscribe: stageMock.subscribe,
  }),
}));
vi.mock("@openmaic/lib/store/settings", () => ({ useSettingsStore: settingsMock }));
vi.mock("@/lib/learning-analytics/telemetry", () => telemetryMock);

import {
  composeAdaptiveSceneQueue,
  isClassroomAudioPrepared,
  prepareAdaptiveInsertionScenes,
  prefetchAdaptiveClassroom,
  quizScoreForScene,
  resolveAdaptiveInsertionIndex,
  selectStudentLearningScenes,
  StudentStageHost,
  shouldTrackStudentLearning,
} from "./student-stage-host";

describe("standalone classroom audio readiness", () => {
  it("requires an audio URL for every narrated speech action", () => {
    const classroom = (audioUrl?: string) => ({
      scenes: [{
        id: "scene-1",
        ttsPolicy: "target-duration",
        actions: [{ id: "speech-1", type: "speech", text: "讲解内容", audioUrl }],
      }],
    }) as never;

    expect(isClassroomAudioPrepared(classroom())).toBe(false);
    expect(isClassroomAudioPrepared(classroom("/api/audio/lesson.mp3"))).toBe(true);
  });
});

describe("adaptive scene preparation", () => {
  it("namespaces inserted ids and marks only the segment tail", () => {
    const scenes = prepareAdaptiveInsertionScenes("run-1", "resource-classroom", [
      { id: "scene-1", title: "补充一", actions: [] },
      { id: "scene-2", title: "补充二", actions: [] },
    ] as never);

    expect(scenes.map((scene) => scene.id)).toEqual([
      "adaptive:run-1:scene-1",
      "adaptive:run-1:scene-2",
    ]);
    expect(
      (scenes[0] as typeof scenes[0] & { openpblAdaptiveLastScene?: boolean })
        .openpblAdaptiveLastScene,
    ).toBe(false);
    expect(
      (scenes[1] as typeof scenes[1] & { openpblAdaptiveLastScene?: boolean })
        .openpblAdaptiveLastScene,
    ).toBe(true);
  });

  it("keeps a late adaptive insertion anchored directly after its completed quiz", () => {
    const scenes = [
      { id: "quiz-1", title: "模块测验", actions: [] },
      { id: "next-1", title: "下一知识页", actions: [] },
      { id: "next-2", title: "后续知识页", actions: [] },
    ] as unknown as import("@openmaic/lib/types/stage").Scene[];

    expect(resolveAdaptiveInsertionIndex(
      scenes,
      "next-2",
      {
        id: "run-1",
        classroomId: "resource-classroom",
        placement: "after-current",
        anchorSceneId: "quiz-1",
      },
    )).toBe(1);
  });

  it("chains multiple prerequisite segments in declared order before the main lesson", () => {
    const first = prepareAdaptiveInsertionScenes("run-a", "resource-a", [
      { id: "review-a", title: "回顾 A", actions: [] },
    ] as never);
    const second = prepareAdaptiveInsertionScenes("run-b", "resource-b", [
      { id: "review-b", title: "回顾 B", actions: [] },
    ] as never);
    const queue = composeAdaptiveSceneQueue(
      [{ id: "main-1", title: "主课开场", actions: [] }] as never,
      "main-1",
      [
        { insertion: { id: "run-a", classroomId: "resource-a", placement: "before-current" }, scenes: first },
        { insertion: { id: "run-b", classroomId: "resource-b", placement: "before-current" }, scenes: second },
      ],
    );

    expect(queue.scenes.map((scene) => scene.id)).toEqual([
      "adaptive:run-a:review-a",
      "adaptive:run-b:review-b",
      "main-1",
    ]);
    expect(queue.activatedSceneId).toBe("adaptive:run-a:review-a");
    expect((queue.scenes[0] as never as { openpblAdaptiveReturnSceneId?: string }).openpblAdaptiveReturnSceneId)
      .toBe("adaptive:run-b:review-b");
    expect((queue.scenes[1] as never as { openpblAdaptiveReturnSceneId?: string }).openpblAdaptiveReturnSceneId)
      .toBe("main-1");
  });
});

function classroomResponse() {
  return Response.json({
      success: true,
      classroom: {
        stage: { id: "classroom-1", title: "AI 课堂" },
        scenes: [{ id: "scene-1", title: "第一课", actions: [] }],
      },
    }, { status: 200, headers: { ETag: '"classroom-v1"' } });
}

function useTelemetryFakeClock() {
  const startedAt = performance.now();
  const wallStart = Date.now();
  vi.useFakeTimers();
  vi.spyOn(performance, 'now').mockImplementation(() => startedAt + Date.now() - wallStart);
}

describe("StudentStageHost reporting modes", () => {
  beforeEach(() => {
    localStorage.clear();
    stageMock.reset();
    telemetryMock.createLearningEvent.mockClear();
    telemetryMock.postLearningEvents.mockClear();
    settingsMock.setState.mockClear();
    renderedStage.props = null;
    renderedStage.prepare = undefined;
    renderedStage.cacheScope = null;
    resourceCache.read.mockReset().mockResolvedValue(undefined);
    resourceCache.invalidate.mockReset();
    resourceCache.retain.mockReset().mockResolvedValue(undefined);
    resourceCache.active.mockReset().mockReturnValue(true);
    resourceCache.usable.mockReset().mockReturnValue(true);
    resourceCache.matches.mockReset().mockReturnValue(true);
    resourceCache.foreground.mockReset().mockReturnValue(resourceCache.release);
    resourceCache.release.mockReset();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/auth/me') return Response.json({ user: { id: 'teacher-1', role: 'teacher' } });
      if (url.includes("/api/openmaic/classroom")) return classroomResponse();
      if (url.includes("/api/openmaic/progress")) {
        if (init?.method === "POST") return Response.json({ success: true, data: { progress: JSON.parse(String(init.body)) } });
        return Response.json({ data: { progress: {} } }, { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }));
  });

  it('reads authorized cached lesson bytes while still restoring the current learner progress from the server', async () => {
    const scope = { studentId: 'student-1', courseId: 'course-1', classroomId: 'classroom-1', version: 'current-file' };
    const scenes = [{ id: 'cached-first', title: '第一页', actions: [] }, { id: 'cached-second', title: '第二页', actions: [] }];
    resourceCache.read.mockResolvedValue(new NodeBlob([JSON.stringify({ success: true, classroom: { stage: { id: 'classroom-1' }, scenes } })]));
    vi.mocked(fetch).mockImplementation(async input => {
      if (String(input).includes('/classroom?')) throw new Error('Cached course should not transfer again');
      return Response.json({ data: { progress: { 'student-1': { classroomId: 'classroom-1', studentId: 'student-1',
        currentSceneIndex: 1, completedScenes: ['cached-first'], completionModelVersion: 2 } } } });
    });
    render(<StudentResourceCacheProvider value={scope}><StudentStageHost classroomId="classroom-1" courseId="course-1"
      studentId="student-1" mode="student" backHref="/student" /></StudentResourceCacheProvider>);
    await waitFor(() => expect(stageMock.state.currentSceneId).toBe('cached-second'));
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/progress?courseId=course-1&studentId=student-1'), expect.anything());
    expect(resourceCache.read).toHaveBeenCalledWith('/api/openmaic/classroom?id=classroom-1', expect.objectContaining({ scope }));
    expect(resourceCache.release).toHaveBeenCalled();
    expect(renderedStage.cacheScope).toEqual(scope);
    expect(resourceCache.retain).not.toHaveBeenCalled();
  });

  it.each(['broken JSON', '{"success":true,"classroom":{"stage":{},"scenes":[null]}}', '{"success":false}'])('falls back to ordinary HTTP for unusable cached content: %s', async body => {
    const scope = { studentId: 'student-1', courseId: 'course-1', classroomId: 'classroom-1', version: 'current-file' };
    resourceCache.read.mockResolvedValue(new NodeBlob([body]));
    render(<StudentResourceCacheProvider value={scope}><StudentStageHost classroomId="classroom-1" courseId="course-1"
      studentId="student-1" mode="student" backHref="/student" /></StudentResourceCacheProvider>);
    await waitFor(() => expect(stageMock.state.currentSceneId).toBe('scene-1'));
    expect(resourceCache.invalidate).toHaveBeenCalledWith('/api/openmaic/classroom?id=classroom-1', scope);
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/classroom?'))).toHaveLength(1);
    expect(renderedStage.cacheScope).toBeNull();
  });

  it('skips optional authorization/storage waits when this learner cache has already failed', async () => {
    const scope = { studentId: 'student-1', courseId: 'course-1', classroomId: 'classroom-1', version: 'current-file' };
    resourceCache.usable.mockReturnValue(false);
    const getScope = vi.fn(() => new Promise<null>(() => {}));
    render(<StudentResourceCacheProvider value={scope} getScope={getScope}><StudentStageHost classroomId="classroom-1" courseId="course-1"
      studentId="student-1" mode="student" backHref="/student" /></StudentResourceCacheProvider>);
    await waitFor(() => expect(stageMock.state.currentSceneId).toBe('scene-1'));
    expect(getScope).not.toHaveBeenCalled();
    expect(resourceCache.read).not.toHaveBeenCalled();
    expect(renderedStage.cacheScope).toBeNull();
  });

  it.each(['studentId', 'courseId', 'classroomId'] as const)('ignores cached material belonging to a different %s', async field => {
    const scope = { studentId: 'student-1', courseId: 'course-1', classroomId: 'classroom-1', version: 'current-file', [field]: 'foreign' };
    const view = render(<StudentResourceCacheProvider value={scope}><StudentStageHost classroomId="classroom-1" courseId="course-1"
      studentId="student-1" mode="student" backHref="/student" /></StudentResourceCacheProvider>);
    await waitFor(() => expect(view.getByText('stage-ready')).toBeTruthy());
    expect(resourceCache.read).not.toHaveBeenCalled();
    expect(renderedStage.cacheScope).toBeNull();
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/classroom?id=classroom-1'), expect.anything());
  });

  it('falls back to normal HTTP when optional local lesson lookup fails', async () => {
    const scope = { studentId: 'student-1', courseId: 'course-1', classroomId: 'classroom-1', version: 'current-file' };
    resourceCache.read.mockRejectedValue(new Error('Storage unavailable'));
    const view = render(<StudentResourceCacheProvider value={scope}><StudentStageHost classroomId="classroom-1" courseId="course-1"
      studentId="student-1" mode="student" backHref="/student" /></StudentResourceCacheProvider>);
    await waitFor(() => expect(view.getByText('stage-ready')).toBeTruthy());
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/classroom?id=classroom-1'), expect.anything());
    expect(resourceCache.release).toHaveBeenCalled();
  });

  it('does not reuse the old cache scope when fresh manifest authorization is unavailable', async () => {
    const scope = { studentId: 'student-1', courseId: 'course-1', classroomId: 'classroom-1', version: 'previous-file' };
    const getScope = vi.fn(async () => null);
    const view = render(<StudentResourceCacheProvider value={scope} getScope={getScope}><StudentStageHost classroomId="classroom-1" courseId="course-1"
      studentId="student-1" mode="student" backHref="/student" /></StudentResourceCacheProvider>);
    await waitFor(() => expect(view.getByText('stage-ready')).toBeTruthy());
    expect(getScope).toHaveBeenCalledWith(2_000, expect.any(AbortSignal), true);
    expect(resourceCache.read).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/classroom?id=classroom-1'), expect.anything());
    expect(renderedStage.cacheScope).toBeNull();
  });

  it('waits for fresh authorization of a prepared scope and then gives local lookup its separate 200ms without reloading lesson bytes', async () => {
    useTelemetryFakeClock();
    const scope = { studentId: 'student-1', courseId: 'course-1', classroomId: 'classroom-1', version: 'prepared-file' };
    const scenes = [{ id: 'cached-first', title: '第一页', actions: [] }, { id: 'cached-second', title: '第二页', actions: [] }];
    const getScope = vi.fn(() => new Promise<typeof scope>(resolve => setTimeout(() => resolve(scope), 1_000)));
    resourceCache.read.mockImplementation(() => new Promise<NodeBlob>(resolve => setTimeout(() => resolve(new NodeBlob([
      JSON.stringify({ success: true, classroom: { stage: { id: 'classroom-1' }, scenes } }),
    ])), 150)));
    vi.mocked(fetch).mockImplementation(async input => {
      if (String(input).includes('/classroom?')) throw new Error('Prepared classroom must come from the local cache');
      return Response.json({ data: { progress: { 'student-1': { classroomId: 'classroom-1', studentId: 'student-1',
        currentSceneIndex: 1, completedScenes: ['cached-first'], completionModelVersion: 2 } } } });
    });
    const view = render(<StudentResourceCacheProvider value={scope} getScope={getScope}><StudentStageHost classroomId="classroom-1" courseId="course-1"
      studentId="student-1" mode="student" backHref="/student" /></StudentResourceCacheProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(999); });
    expect(getScope).toHaveBeenCalledWith(2_000, expect.any(AbortSignal), true);
    expect(resourceCache.read).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/progress?courseId=course-1&studentId=student-1'), expect.anything());
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(resourceCache.read).toHaveBeenCalledWith('/api/openmaic/classroom?id=classroom-1', expect.objectContaining({ scope, timeoutMs: 200 }));
    expect(view.queryByText('stage-ready')).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(150); });
    expect(view.getByText('stage-ready')).toBeTruthy();
    expect(stageMock.state.currentSceneId).toBe('cached-second');
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/classroom?'))).toHaveLength(0);
  });

  it('keeps the first cold entry within its original 200ms authorization budget before normal HTTP', async () => {
    useTelemetryFakeClock();
    const getScope = vi.fn((timeoutMs: number) => new Promise<null>(resolve => setTimeout(() => resolve(null), timeoutMs)));
    const view = render(<StudentResourceCacheProvider value={null} getScope={getScope}><StudentStageHost classroomId="classroom-1" courseId="course-1"
      studentId="student-1" mode="student" backHref="/student" /></StudentResourceCacheProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(199); });
    expect(getScope).toHaveBeenCalledWith(200, expect.any(AbortSignal), true);
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/classroom?'))).toHaveLength(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(view.getByText('stage-ready')).toBeTruthy();
    expect(resourceCache.read).not.toHaveBeenCalled();
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/classroom?'))).toHaveLength(1);
  });

  it.each(['studentId', 'courseId', 'classroomId', 'expired'] as const)('does not grant a longer wait or borrow cached authorization from a mismatched %s scope', async field => {
    const current = { studentId: 'student-1', courseId: 'course-1', classroomId: 'classroom-1', version: 'old-file' };
    const scope = field === 'expired' ? current : { ...current, [field]: 'foreign' };
    if (field === 'expired') resourceCache.active.mockReturnValue(false);
    const getScope = vi.fn(async () => null);
    const view = render(<StudentResourceCacheProvider value={scope} getScope={getScope}><StudentStageHost classroomId="classroom-1" courseId="course-1"
      studentId="student-1" mode="student" backHref="/student" /></StudentResourceCacheProvider>);
    await waitFor(() => expect(view.getByText('stage-ready')).toBeTruthy());
    expect(getScope).toHaveBeenCalledWith(200, expect.any(AbortSignal), true);
    expect(resourceCache.read).not.toHaveBeenCalled();
    expect(renderedStage.cacheScope).toBeNull();
  });

  it('falls back to HTTP after the prepared authorization deadline without accepting its old scope', async () => {
    useTelemetryFakeClock();
    const scope = { studentId: 'student-1', courseId: 'course-1', classroomId: 'classroom-1', version: 'prepared-file' };
    const getScope = vi.fn((timeoutMs: number) => new Promise<null>(resolve => setTimeout(() => resolve(null), timeoutMs)));
    const view = render(<StudentResourceCacheProvider value={scope} getScope={getScope}><StudentStageHost classroomId="classroom-1" courseId="course-1"
      studentId="student-1" mode="student" backHref="/student" /></StudentResourceCacheProvider>);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_999); });
    expect(view.queryByText('stage-ready')).toBeNull();
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/classroom?'))).toHaveLength(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(view.getByText('stage-ready')).toBeTruthy();
    expect(resourceCache.read).not.toHaveBeenCalled();
    expect(renderedStage.cacheScope).toBeNull();
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/classroom?'))).toHaveLength(1);
  });

  it('ignores fresh authorization that arrives after the learner changes while the prepared scope is waiting', async () => {
    const scope = { studentId: 'student-1', courseId: 'course-1', classroomId: 'classroom-1', version: 'prepared-file' };
    const next = { ...scope, studentId: 'student-2' };
    let finish!: (value: typeof scope) => void;
    const getScope = vi.fn().mockImplementationOnce(() => new Promise<typeof scope>(resolve => { finish = resolve; }))
      .mockResolvedValue(next);
    const view = render(<StudentResourceCacheProvider value={scope} getScope={getScope}><StudentStageHost classroomId="classroom-1" courseId="course-1"
      studentId="student-1" mode="student" backHref="/student" /></StudentResourceCacheProvider>);
    await waitFor(() => expect(getScope).toHaveBeenCalledOnce());
    const previousSignal = getScope.mock.calls[0][1] as AbortSignal;
    view.rerender(<StudentResourceCacheProvider value={next} getScope={getScope}><StudentStageHost classroomId="classroom-1" courseId="course-1"
      studentId="student-2" mode="student" backHref="/student" /></StudentResourceCacheProvider>);
    await waitFor(() => expect(view.getByText('stage-ready')).toBeTruthy());
    expect(previousSignal.aborted).toBe(true);
    await act(async () => { finish(scope); });
    expect(resourceCache.read).toHaveBeenCalledOnce();
    expect(resourceCache.read).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ scope: next }));
    expect(stageMock.state.setStage).toHaveBeenCalledOnce();
    expect(renderedStage.cacheScope).toEqual(next);
  });

  it('retains the normal foreground JSON without delaying hydration or permitting a duplicate background download', async () => {
    const scope = { studentId: 'student-1', courseId: 'course-1', classroomId: 'classroom-1', version: 'current-file' };
    let finish!: () => void;
    resourceCache.retain.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    const view = render(<StudentResourceCacheProvider value={scope}><StudentStageHost classroomId="classroom-1" courseId="course-1"
      studentId="student-1" mode="student" backHref="/student" /></StudentResourceCacheProvider>);
    await waitFor(() => expect(view.getByText('stage-ready')).toBeTruthy());
    const [url, clone, retainedScope] = resourceCache.retain.mock.calls[0];
    expect(url).toBe('/api/openmaic/classroom?id=classroom-1');
    expect(retainedScope).toEqual(scope);
    expect((await clone.json()).classroom.scenes[0].id).toBe('scene-1');
    expect(resourceCache.release).not.toHaveBeenCalled();
    await act(async () => { finish(); });
    expect(resourceCache.release).toHaveBeenCalledOnce();
  });

  it('enables late fresh media only after its manifest matches the loaded HTTP ETag, without resetting playback', async () => {
    const old = { studentId: 'student-1', courseId: 'course-1', classroomId: 'classroom-1', version: 'old-version' };
    const fresh = { ...old, version: 'fresh-version' };
    const getScope = vi.fn(async () => null);
    const player = <StudentStageHost classroomId="classroom-1" courseId="course-1" studentId="student-1" mode="student" backHref="/student" />;
    const view = render(<StudentResourceCacheProvider value={old} getScope={getScope} confirmation={7}>{player}</StudentResourceCacheProvider>);
    await waitFor(() => expect(view.getByText('stage-ready')).toBeTruthy());
    const scenes = stageMock.state.scenes;
    const sceneId = stageMock.state.currentSceneId;
    expect(renderedStage.cacheScope).toBeNull();
    expect(resourceCache.retain).not.toHaveBeenCalled();
    // A prior context value without a new successful authorization is insufficient.
    view.rerender(<StudentResourceCacheProvider value={fresh} getScope={getScope} confirmation={7}>{player}</StudentResourceCacheProvider>);
    await act(async () => undefined);
    expect(renderedStage.cacheScope).toBeNull();
    // A new authorization for different classroom bytes is also insufficient.
    resourceCache.matches.mockReturnValue(false);
    view.rerender(<StudentResourceCacheProvider value={fresh} getScope={getScope} confirmation={8}>{player}</StudentResourceCacheProvider>);
    await act(async () => undefined);
    expect(renderedStage.cacheScope).toBeNull();
    resourceCache.matches.mockReturnValue(true);
    view.rerender(<StudentResourceCacheProvider value={fresh} getScope={getScope} confirmation={9}>{player}</StudentResourceCacheProvider>);
    await waitFor(() => expect(renderedStage.cacheScope).toEqual(fresh));
    expect(resourceCache.matches).toHaveBeenCalledWith(fresh, '/api/openmaic/classroom?id=classroom-1', '"classroom-v1"');
    expect(resourceCache.retain).toHaveBeenCalledOnce();
    expect(stageMock.state.scenes).toBe(scenes);
    expect(stageMock.state.currentSceneId).toBe(sceneId);
    expect(stageMock.state.setStage).toHaveBeenCalledOnce();
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/classroom?'))).toHaveLength(1);
  });

  it('never enables private student resource caching for a teacher preview even inside a student cache provider', async () => {
    const scope = { studentId: 'student-1', courseId: 'course-1', classroomId: 'classroom-1', version: 'current-file' };
    const view = render(<StudentResourceCacheProvider value={scope}><StudentStageHost classroomId="classroom-1" courseId="course-1"
      mode="teacher-preview" backHref="/teacher" /></StudentResourceCacheProvider>);
    await waitFor(() => expect(view.getByText('stage-ready')).toBeTruthy());
    expect(resourceCache.read).not.toHaveBeenCalled();
    expect(renderedStage.cacheScope).toBeNull();
  });

  afterEach(() => {
    cleanup();
    for (const scope of learningWriteScopes()) clearLearningWriteRetry(scope);
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('opens and changes teacher preview deep links without reading or writing student progress', async () => {
    const scenes = [
      { id: 'runtime-1', outlineId: 'outline-1', title: '首页', actions: [] },
      { id: 'runtime-2', outlineId: 'outline-2', title: '第二页', actions: [] },
    ];
    vi.mocked(fetch).mockImplementation(async input => String(input) === '/api/auth/me'
      ? Response.json({ user: { id: 'teacher-1', role: 'teacher' } })
      : Response.json({ success: true, classroom: { stage: { id: 'classroom-1' }, scenes } }));
    const onActiveSceneChange = vi.fn();
    const view = render(<StudentStageHost backHref="/teacher" classroomId="classroom-1" courseId="course-1"
      mode="teacher-preview" initialSceneId="outline-2" onActiveSceneChange={onActiveSceneChange} />);
    await waitFor(() => expect(stageMock.state.currentSceneId).toBe('runtime-2'));
    expect(onActiveSceneChange).toHaveBeenCalledWith(expect.objectContaining({ id: 'runtime-2' }));
    view.rerender(<StudentStageHost backHref="/teacher" classroomId="classroom-1" courseId="course-1"
      mode="teacher-preview" initialSceneId="runtime-1" onActiveSceneChange={onActiveSceneChange} />);
    await waitFor(() => expect(stageMock.state.currentSceneId).toBe('runtime-1'));
    view.rerender(<StudentStageHost backHref="/teacher" classroomId="classroom-1" courseId="course-1"
      mode="teacher-preview" initialSceneId="foreign-scene" onActiveSceneChange={onActiveSceneChange} />);
    expect(stageMock.state.currentSceneId).toBe('runtime-1');
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/api/openmaic/classroom'))).toHaveLength(1);
    expect(telemetryMock.postLearningEvents).not.toHaveBeenCalled();
  });

  it('ignores teacher preview deep links when restoring student progress', async () => {
    vi.mocked(fetch).mockImplementation(async (input) => String(input).includes('/classroom?')
      ? Response.json({ success: true, classroom: { stage: { id: 'classroom-1' }, scenes: [
        { id: 'scene-1', title: '首页', actions: [] }, { id: 'scene-2', title: '第二页', actions: [] },
      ] } })
      : Response.json({ data: { progress: {} } }));
    render(<StudentStageHost backHref="/student" classroomId="classroom-1" courseId="course-1" studentId="student-1" initialSceneId="scene-2" />);
    await waitFor(() => expect(stageMock.state.currentSceneId).toBe('scene-1'));
  });

  it('persists actual scoped control actions and stage exit while rejecting foreign page callbacks', async () => {
    const view = render(<StudentStageHost backHref="#" classroomId="classroom-1" courseId="course-1" studentId="student-1" />);
    await waitFor(() => expect(view.getByText('stage-ready')).toBeTruthy());
    await act(async () => {
      renderedStage.recorder?.('playback-action', 'foreign', { action: 'pause' });
      renderedStage.recorder?.('playback-action', 'scene-1', { action: 'pause', source: 'student-control' });
      renderedStage.recorder?.('interaction-result', 'scene-1', { action: 'change', control: 'slider', source: 'iframe-control' });
    });
    expect(telemetryMock.createLearningEvent.mock.calls.filter(([type]) => type === 'playback-action')).toEqual([
      ['playback-action', expect.objectContaining({ sceneId: 'scene-1', studentId: 'student-1', metadata: expect.objectContaining({ action: 'pause' }) })],
    ]);
    expect(telemetryMock.postLearningEvents.mock.calls.flatMap(([batch]) => batch.events)).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'playback-action', sceneId: 'scene-1' }), expect.objectContaining({ type: 'interaction-result' }),
    ]));
    await act(async () => view.unmount());
    expect(telemetryMock.postLearningEvents.mock.calls.flatMap(([batch]) => batch.events)).toContainEqual(expect.objectContaining({ type: 'stage-exit' }));
  });

  it('retains every edit immediately and batches transfer at a fixed five-second deadline', async () => {
    const view = render(<StudentStageHost backHref="#" classroomId="classroom-1" courseId="course-1" studentId="student-1" />);
    await waitFor(() => expect(view.getByText('stage-ready')).toBeTruthy());
    vi.useFakeTimers();
    const before = telemetryMock.postLearningEvents.mock.calls.length;
    await act(async () => { renderedStage.recorder?.('quiz-evidence', 'scene-1', { kind: 'answer-change', payload: 'first' }); });
    expect(telemetryMock.createLearningEvent).toHaveBeenCalledWith('quiz-evidence', expect.objectContaining({ metadata: expect.objectContaining({ payload: 'first' }) }));
    await act(async () => { await vi.advanceTimersByTimeAsync(4_999); });
    expect(telemetryMock.postLearningEvents).toHaveBeenCalledTimes(before);
    await act(async () => {
      renderedStage.recorder?.('quiz-evidence', 'scene-1', { kind: 'answer-change', payload: 'second' });
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(telemetryMock.postLearningEvents.mock.calls.slice(before).flatMap(([batch]) => batch.events)).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'quiz-evidence', metadata: expect.objectContaining({ payload: 'first' }) }),
      expect.objectContaining({ type: 'quiz-evidence', metadata: expect.objectContaining({ payload: 'second' }) }),
    ]));
    await act(async () => view.unmount());
  });

  it("recovers a transient classroom failure without discarding saved progress", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(new Response('unavailable', { status: 502 }));
    const view = render(<StudentStageHost backHref="#" classroomId="classroom-1" courseId="course-1" studentId="student-1" />);
    await waitFor(() => expect(view.getByText('stage-ready')).toBeTruthy(), { timeout: 2_000 });
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/classroom?'))).toHaveLength(2);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/progress?'))).toBe(true);
  });

  it('automatically recovers a failed initial read when the network returns and restores only this learner progress', async () => {
    vi.useFakeTimers();
    let online = false;
    vi.mocked(fetch).mockImplementation(async input => String(input).includes('/classroom?')
      ? online ? Response.json({ success: true, classroom: { stage: { id: 'classroom-1' }, scenes: [
        { id: 'scene-1', actions: [] }, { id: 'scene-2', actions: [] },
      ] } }) : new Response('temporarily unavailable', { status: 503 })
      : Response.json({ data: { progress: { 'student-1': {
        classroomId: 'classroom-1', currentSceneIndex: 1, completedScenes: ['scene-1'], completionModelVersion: 2,
      } } } }));
    const view = render(<StudentStageHost backHref="#" classroomId="classroom-1" courseId="course-1" studentId="student-1" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(view.getByText('加载失败（HTTP 503）')).toBeTruthy();
    online = true;
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(view.getByText('stage-ready')).toBeTruthy();
    expect(stageMock.state.currentSceneId).toBe('scene-2');
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/classroom?'))).toHaveLength(3);
  });

  it.each([true, false])('recovers a transient campus classroom failure when the browser reports online=%s', async online => {
    vi.useFakeTimers();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);
    let available = false;
    vi.mocked(fetch).mockImplementation(async input => String(input).includes('/classroom?')
      ? available ? classroomResponse() : new Response('temporarily unavailable', { status: 503 })
      : Response.json({ data: { progress: {} } }));
    const view = render(<StudentStageHost backHref="#" classroomId="classroom-1" mode="teacher-preview" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(view.getByText('加载失败（HTTP 503）')).toBeTruthy();
    available = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
    expect(view.getByText('stage-ready')).toBeTruthy();
  });

  it.each(['classroom', 'progress'] as const)('automatically recovers a rate-limited %s read without skipping saved progress', async resource => {
    vi.useFakeTimers();
    let limited = true;
    vi.mocked(fetch).mockImplementation(async input => {
      if (String(input).includes(`/${resource}?`) && limited) return new Response('busy', { status: 429 });
      return String(input).includes('/classroom?')
        ? Response.json({ success: true, classroom: { stage: { id: 'classroom-1' }, scenes: [
          { id: 'scene-1', actions: [] }, { id: 'scene-2', actions: [] },
        ] } })
        : Response.json({ data: { progress: { 'student-1': {
          classroomId: 'classroom-1', currentSceneIndex: 1, completedScenes: ['scene-1'], completionModelVersion: 2,
        } } } });
    });
    const view = render(<StudentStageHost backHref="#" classroomId="classroom-1" courseId="course-1" studentId="student-1" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(view.getByText(resource === 'classroom' ? '加载失败（HTTP 429）' : '学习进度恢复失败（HTTP 429）')).toBeTruthy();
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes(`/${resource}?`))).toHaveLength(1);
    limited = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(view.getByText('stage-ready')).toBeTruthy();
    expect(stageMock.state.currentSceneId).toBe('scene-2');
  });

  it.each([429, 503])('respects seconds and HTTP-date Retry-After for %i even on focus, reconnect or manual retry', async status => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-10T00:00:00.000Z'));
    const retryAfter = status === 429 ? '10' : new Date(Date.now() + 10_000).toUTCString();
    vi.mocked(fetch).mockResolvedValueOnce(new Response('busy', { status, headers: { 'Retry-After': retryAfter } }))
      .mockImplementation(async () => classroomResponse());
    const view = render(<StudentStageHost backHref="#" classroomId="classroom-1" mode="teacher-preview" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(view.getByText(`加载失败（HTTP ${status}）`)).toBeTruthy();
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event('focus'));
      fireEvent.click(view.getByRole('button', { name: '重试' }));
      await vi.advanceTimersByTimeAsync(9_999);
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(501); });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(view.getByText('stage-ready')).toBeTruthy();
  });

  it.each([true, false])('bounds overload retries and cancels on unmount with reported online=%s', async online => {
    vi.useFakeTimers();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);
    vi.mocked(fetch).mockImplementation(async () => new Response('busy', { status: 429, headers: { 'Retry-After': '2' } }));
    const view = render(<StudentStageHost backHref="#" classroomId="classroom-1" mode="teacher-preview" />);
    for (let attempt = 0; attempt < 5; attempt++) {
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    }
    expect(fetch).toHaveBeenCalledTimes(4);
    await act(async () => { fireEvent.click(view.getByRole('button', { name: '重试' })); await vi.advanceTimersByTimeAsync(0); });
    expect(fetch).toHaveBeenCalledTimes(5);
    view.unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it('never restores another classroom cursor or completion into the current classroom', async () => {
    vi.mocked(fetch).mockImplementation(async input => String(input).includes('/classroom?')
      ? Response.json({ success: true, classroom: { stage: { id: 'classroom-1' }, scenes: [
        { id: 'scene-1', actions: [] }, { id: 'scene-2', actions: [] },
      ] } }) : Response.json({ data: { progress: { 'student-1': {
        classroomId: 'previous-classroom', currentSceneIndex: 1, completedScenes: ['scene-1', 'scene-2'], completionModelVersion: 2,
      } } } }));
    render(<StudentStageHost backHref="#" classroomId="classroom-1" courseId="course-1" studentId="student-1" />);
    await waitFor(() => expect(renderedStage.props).toBeTruthy());
    expect(stageMock.state.currentSceneId).toBe('scene-1');
    expect(renderedStage.props?.allowSceneDirectory).toBe(false);
  });

  it('loads progress alongside lesson bytes and waits for both before restoring the saved page', async () => {
    let releaseLesson!: (response: Response) => void;
    let releaseProgress!: (response: Response) => void;
    vi.mocked(fetch).mockImplementation((input) => String(input).includes('/classroom?')
      ? new Promise<Response>((resolve) => { releaseLesson = resolve; })
      : new Promise<Response>((resolve) => { releaseProgress = resolve; }));
    const view = render(<StudentStageHost backHref="#" classroomId="classroom-1" courseId="course-1" studentId="student-1" />);
    await waitFor(() => expect(releaseLesson).toBeTypeOf('function'));
    expect(releaseProgress).toBeTypeOf('function');
    expect(vi.mocked(fetch).mock.calls.find(([url]) => String(url).includes('/classroom?'))?.[1]?.cache).toBe('no-cache');
    await act(async () => { releaseLesson(Response.json({ success: true, classroom: { stage: { id: 'classroom-1' }, scenes: [
      { id: 'scene-1', actions: [] }, { id: 'scene-2', actions: [] },
    ] } })); });
    expect(view.queryByText('stage-ready')).toBeNull();
    await act(async () => { releaseProgress(Response.json({ data: { progress: { 'student-1': {
      classroomId: 'classroom-1', currentSceneIndex: 1, completedScenes: ['scene-1'], completionModelVersion: 2,
    } } } })); });
    expect(stageMock.state.currentSceneId).toBe('scene-2');
    expect(view.getByText('stage-ready')).toBeTruthy();
  });

  it('cancels the outstanding progress read when the lesson fails', async () => {
    let progressSignal: AbortSignal | null | undefined;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).includes('/classroom?')) return new Response('missing', { status: 404 });
      progressSignal = init?.signal;
      return new Promise<Response>(() => undefined);
    });
    const view = render(<StudentStageHost backHref="#" classroomId="classroom-1" courseId="course-1" studentId="student-1" />);
    await waitFor(() => expect(view.getByText('知识讲授课堂不存在或已被移除')).toBeTruthy());
    expect(progressSignal?.aborted).toBe(true);
    expect(view.queryByText('stage-ready')).toBeNull();
  });

  it("does not retry denied classroom reads", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response('denied', { status: 403 }));
    const view = render(<StudentStageHost backHref="#" classroomId="denied" mode="teacher-preview" />);
    await waitFor(() => expect(view.getByText('加载失败（HTTP 403）')).toBeTruthy());
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([401, 403, 404])('never automatically retries denied or missing content (%i) on reconnect or focus', async status => {
    vi.useFakeTimers();
    vi.mocked(fetch).mockResolvedValue(new Response('unavailable', { status }));
    const view = render(<StudentStageHost backHref="#" classroomId="denied" mode="teacher-preview" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(view.getByRole('button', { name: '重试' })).toBeTruthy();
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(view.queryByText('stage-ready')).toBeNull();
  });

  it('bounds background retries during a persistent outage and leaves manual retry available', async () => {
    vi.useFakeTimers();
    vi.mocked(fetch).mockImplementation(async () => new Response('unavailable', { status: 503 }));
    const view = render(<StudentStageHost backHref="#" classroomId="classroom-1" mode="teacher-preview" />);
    for (let attempt = 0; attempt < 5; attempt++) {
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    }
    expect(fetch).toHaveBeenCalledTimes(8);
    expect(view.getByRole('button', { name: '重试' })).toBeTruthy();
    vi.mocked(fetch).mockResolvedValue(classroomResponse());
    await act(async () => { fireEvent.click(view.getByRole('button', { name: '重试' })); await vi.advanceTimersByTimeAsync(0); });
    expect(view.getByText('stage-ready')).toBeTruthy();
  });

  it("bounds a hanging prerequisite body and lets the same classroom be retried", async () => {
    vi.useFakeTimers();
    vi.mocked(fetch).mockImplementation(async (input) => String(input).includes('hung-prerequisite')
      ? new Response(new ReadableStream({ start() {} })) : classroomResponse());
    const view = render(<StudentStageHost backHref="#" classroomId="classroom-1" mode="teacher-preview"
      adaptiveInsertions={[{ id: 'prerequisite', classroomId: 'hung-prerequisite', placement: 'before-current' }]} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(21_000); });
    expect(view.getByText(/服务器响应超时/)).toBeTruthy();
    vi.mocked(fetch).mockImplementation(async () => classroomResponse());
    await act(async () => { fireEvent.click(view.getByRole('button', { name: '重试' })); });
    expect(view.getByText('stage-ready')).toBeTruthy();
  });

  it("evicts a failed prefetched classroom instead of caching its rejection", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response('missing', { status: 404 }));
    await expect(prefetchAdaptiveClassroom('prefetch-retry', { scope: 'retry-learner' })).rejects.toThrow('404');
    await expect(prefetchAdaptiveClassroom('prefetch-retry', { scope: 'retry-learner' })).resolves.toMatchObject({ scenes: [{ id: 'scene-1' }] });
  });

  it('defers prefetch until the main classroom is ready, loads one resource at a time and cancels on unmount', async () => {
    let releaseMain!: (value: Response) => void;
    let releaseFirst!: (value: Response) => void;
    let secondSignal: AbortSignal | null | undefined;
    const requested: string[] = [];
    vi.mocked(fetch).mockImplementation((input, init) => {
      const id = new URL(String(input), 'http://localhost').searchParams.get('id');
      if (!id) return Promise.resolve(Response.json({ data: { progress: {} } }));
      requested.push(id);
      if (id === 'classroom-1') return new Promise(resolve => { releaseMain = resolve; });
      if (id === 'sequential-first') return new Promise(resolve => { releaseFirst = resolve; });
      secondSignal = init?.signal;
      return new Promise(() => undefined);
    });
    const view = render(<StudentStageHost backHref="#" classroomId="classroom-1" courseId="course-1" studentId="student-1"
      prefetchClassroomIds={['sequential-first', 'sequential-second']} />);
    await waitFor(() => expect(releaseMain).toBeTypeOf('function'));
    expect(requested).toEqual(['classroom-1']);
    await act(async () => { releaseMain(classroomResponse()); });
    await waitFor(() => expect(releaseFirst).toBeTypeOf('function'));
    expect(requested).toEqual(['classroom-1', 'sequential-first']);
    await act(async () => { releaseFirst(classroomResponse()); });
    await waitFor(() => expect(secondSignal).toBeTruthy());
    expect(requested).toEqual(['classroom-1', 'sequential-first', 'sequential-second']);
    view.unmount();
    expect(secondSignal?.aborted).toBe(true);
  });

  it('cancels a background consumer without aborting a selected resource sharing that read', async () => {
    let release!: (value: Response) => void;
    let transportSignal: AbortSignal | null | undefined;
    vi.mocked(fetch).mockImplementation((_input, init) => {
      transportSignal = init?.signal;
      return new Promise(resolve => { release = resolve; });
    });
    const background = new AbortController();
    const expectedAbort = expect(prefetchAdaptiveClassroom('shared-selected', { signal: background.signal, scope: 'same-learner' })).rejects.toMatchObject({ name: 'AbortError' });
    const selected = prefetchAdaptiveClassroom('shared-selected', { scope: 'same-learner' });
    background.abort();
    await expectedAbort;
    expect(transportSignal?.aborted).toBe(false);
    release(classroomResponse());
    await expect(selected).resolves.toMatchObject({ scenes: [{ id: 'scene-1' }] });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('cancels a selected resource read when the student leaves the player', async () => {
    let selectedSignal: AbortSignal | null | undefined;
    vi.mocked(fetch).mockImplementation((input, init) => String(input).includes('pending-selected')
      ? new Promise(() => { selectedSignal = init?.signal; }) : Promise.resolve(classroomResponse()));
    const props = { backHref: '#', classroomId: 'classroom-1', mode: 'teacher-preview' as const };
    const view = render(<StudentStageHost {...props} />);
    await waitFor(() => expect(view.getByText('stage-ready')).toBeTruthy());
    view.rerender(<StudentStageHost {...props} adaptiveInsertions={[{ id: 'selected', classroomId: 'pending-selected', placement: 'after-current' }]} />);
    await waitFor(() => expect(selectedSignal).toBeTruthy());
    view.unmount();
    expect(selectedSignal?.aborted).toBe(true);
  });

  it('revalidates prepared resources independently for another learner', async () => {
    await expect(prefetchAdaptiveClassroom('private-prepared', { scope: 'learner-one' })).resolves.toBeTruthy();
    vi.mocked(fetch).mockResolvedValueOnce(new Response('forbidden', { status: 403 }));
    await expect(prefetchAdaptiveClassroom('private-prepared', { scope: 'learner-two' })).rejects.toThrow('403');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('bounds retained prepared lessons at thirty-two entries and keeps recently used content', async () => {
    vi.mocked(fetch).mockImplementation(async () => classroomResponse());
    for (let index = 0; index < 33; index++) {
      await prefetchAdaptiveClassroom(`bounded-prepared-${index}`, { scope: 'bounded-learner' });
    }
    expect(fetch).toHaveBeenCalledTimes(33);
    await prefetchAdaptiveClassroom('bounded-prepared-32', { scope: 'bounded-learner' });
    expect(fetch).toHaveBeenCalledTimes(33);
    await prefetchAdaptiveClassroom('bounded-prepared-0', { scope: 'bounded-learner' });
    expect(fetch).toHaveBeenCalledTimes(34);
  });

  it('does not cancel a foreground request when pending reuse entries reach their bound', async () => {
    const pending: Array<{ signal: AbortSignal; release: (response: Response) => void }> = [];
    vi.mocked(fetch).mockImplementation((_input, init) => new Promise(resolve => {
      pending.push({ signal: init!.signal!, release: resolve });
    }));
    const requests = Array.from({ length: 33 }, (_, index) => prefetchAdaptiveClassroom(`active-bounded-${index}`, { scope: 'active-bounded-learner' }));
    expect(pending).toHaveLength(33);
    expect(pending[0].signal.aborted).toBe(false);
    pending.forEach(request => request.release(classroomResponse()));
    await expect(Promise.all(requests)).resolves.toHaveLength(33);
  });

  it("does not probe audio from future pages when opening a course", async () => {
    const audio = vi.fn(function () { return { removeAttribute: vi.fn(), load: vi.fn() }; });
    vi.stubGlobal('Audio', audio);
    vi.mocked(fetch).mockImplementation(async (input) => String(input).includes('/classroom?')
      ? Response.json({ success: true, classroom: { stage: { id: 'classroom-1' }, scenes: [
        { id: 'scene-1', actions: [] },
        { id: 'future', actions: [{ id: 'speech', type: 'speech', text: '后续页', audioUrl: '/future.mp3' }] },
      ] } }) : Response.json({ data: { progress: {} } }));
    const view = render(<StudentStageHost backHref="#" classroomId="classroom-1" courseId="course-1" studentId="student-1" />);
    await waitFor(() => expect(view.getByText('stage-ready')).toBeTruthy());
    expect(audio).not.toHaveBeenCalled();
    await act(async () => { stageMock.setState({ currentSceneId: 'future' }); });
    expect(audio).toHaveBeenCalledOnce();
  });

  it.each([
    { mode: "student" as const, allowSceneDirectory: false },
    { mode: "teacher-preview" as const, allowSceneDirectory: true },
  ])("sets scene directory access for $mode", async ({ mode, allowSceneDirectory }) => {
    render(<StudentStageHost backHref="#" classroomId="classroom-1" mode={mode} />);
    await waitFor(() => expect(renderedStage.props?.allowSceneDirectory).toBe(allowSceneDirectory));
  });

  it("opens every review page without changing progress, queued writes, completion or local review access", async () => {
    const progressScope = 'progress:course-1:student-1:classroom-1';
    enqueueLearningWrite(progressScope, { currentSceneIndex: 0, completedScenes: [] }, 'pending-before-review');
    const localBefore = { ...localStorage };
    const onSceneComplete = vi.fn();
    const view = render(<StudentStageHost backHref="#" classroomId="classroom-1" courseId="course-1" studentId="student-1"
      readOnly onSceneComplete={onSceneComplete} />);
    await waitFor(() => expect(stageMock.state.scenes).toHaveLength(1));
    expect(renderedStage.props?.allowSceneDirectory).toBe(true);
    expect(renderedStage.props?.sidebarCollapsed).toBe(false);
    expect(stageMock.state).toMatchObject({ persistenceReadOnly: true });
    act(() => {
      stageMock.setState({ scenes: [...stageMock.state.scenes, { id: 'new-page', title: '第二页', actions: [] }] });
      stageMock.setState({ currentSceneId: 'new-page' });
      renderedStage.props?.onPlaybackStateChange?.({ engineMode: 'idle', snapshot: { sceneIndex: 0, actionIndex: 0, consumedDiscussions: [] } });
      renderedStage.props?.onLearningSceneComplete?.('new-page');
      renderedStage.props?.onCourseReviewStart?.();
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(renderedStage.props?.allowSceneDirectory).toBe(true);
    view.unmount();
    expect(onSceneComplete).not.toHaveBeenCalled();
    expect(telemetryMock.createLearningEvent).not.toHaveBeenCalled();
    expect(readLearningWrites(progressScope)).toHaveLength(1);
    expect({ ...localStorage }).toEqual(localBefore);
    expect(vi.mocked(fetch).mock.calls.every(([, init]) => init?.method !== 'POST')).toBe(true);
  });

  it("persists review access without changing progress, resets on changed pages and isolates students", async () => {
    const props = { backHref: '#', classroomId: 'classroom-1', courseId: 'course-1', studentId: 'student-1' };
    const first = render(<StudentStageHost {...props} />);
    await waitFor(() => expect(renderedStage.props?.allowSceneDirectory).toBe(false));
    const before = vi.mocked(fetch).mock.calls.length;
    act(() => renderedStage.props?.onCourseReviewStart?.());
    expect(renderedStage.props?.allowSceneDirectory).toBe(true);
    expect(renderedStage.props?.sidebarCollapsed).toBe(false);
    act(() => renderedStage.props?.onSidebarCollapsedChange?.(true));
    expect(renderedStage.props?.sidebarCollapsed).toBe(true);
    act(() => renderedStage.props?.onCourseReviewStart?.());
    expect(renderedStage.props?.sidebarCollapsed).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(before);
    expect(stageMock.state.currentSceneId).toBe('scene-1');
    first.unmount();

    const second = render(<StudentStageHost {...props} />);
    await waitFor(() => expect(stageMock.state.setStage).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(renderedStage.props?.allowSceneDirectory).toBe(true));
    expect(renderedStage.props?.sidebarCollapsed).toBe(true);
    act(() => stageMock.setState({ scenes: [...stageMock.state.scenes, { id: 'new-page', title: '新增页', actions: [] }] }));
    expect(renderedStage.props?.allowSceneDirectory).toBe(false);
    second.rerender(<StudentStageHost {...props} studentId="student-2" />);
    await waitFor(() => expect(renderedStage.props?.allowSceneDirectory).toBe(false));
    await waitFor(() => expect(stageMock.state.scenes).toHaveLength(1));
    second.unmount();
  });

  it.each([
    { classroomId: 'classroom-1', completedScenes: ['scene-1'], version: 2, allowed: true },
    { classroomId: 'other-classroom', completedScenes: ['scene-1'], version: 2, allowed: false },
    { classroomId: 'classroom-1', completedScenes: ['unrelated-page'], version: 2, allowed: false },
    { classroomId: 'classroom-1', completedScenes: ['scene-1'], version: 1, allowed: false },
  ])("restores review from reliable matching server completion: $classroomId/$version/$allowed", async ({ classroomId, completedScenes, version, allowed }) => {
    vi.mocked(fetch).mockImplementation(async (input) => String(input).includes('/api/openmaic/classroom') ? classroomResponse()
      : Response.json({ data: { progress: { 'student-1': { classroomId, currentSceneIndex: 0, totalScenes: 1,
        completedScenes, completionModelVersion: version } } } }));
    render(<StudentStageHost backHref="#" classroomId="classroom-1" courseId="course-1" studentId="student-1" />);
    await waitFor(() => expect(renderedStage.props?.allowSceneDirectory).toBe(allowed));
  });

  it("allows review in memory if local storage cannot save the preference", async () => {
    render(<StudentStageHost backHref="#" classroomId="classroom-1" courseId="course-1" studentId="student-1" />);
    await waitFor(() => expect(renderedStage.props?.allowSceneDirectory).toBe(false));
    const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    act(() => renderedStage.props?.onCourseReviewStart?.());
    expect(renderedStage.props?.allowSceneDirectory).toBe(true);
    expect(renderedStage.props?.sidebarCollapsed).toBe(false);
    storage.mockRestore();
  });

  it.each(['deadline', 'pagehide', 'unmount'])("preserves every rapid review event and flushes on %s", async (trigger) => {
    const scenes = [
      { id: 'scene-1', title: '第一页', actions: [] },
      { id: 'scene-2', title: '第二页', actions: [] },
    ];
    vi.mocked(fetch).mockImplementation(async (input) => String(input).includes('/api/openmaic/classroom')
      ? Response.json({ success: true, classroom: { stage: { id: 'classroom-1' }, scenes } })
      : Response.json({ data: { progress: { 'student-1': { classroomId: 'classroom-1', currentSceneIndex: 0,
        totalScenes: 2, completedScenes: scenes.map(scene => scene.id), completionModelVersion: 2 } } } }));
    const view = render(<StudentStageHost backHref="#" classroomId="classroom-1" courseId="course-1" studentId="student-1" />);
    await waitFor(() => expect(renderedStage.props?.allowSceneDirectory).toBe(true));
    await act(async () => {});
    telemetryMock.postLearningEvents.mockClear();
    useTelemetryFakeClock();
    act(() => stageMock.setState({ currentSceneId: 'scene-2' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    act(() => stageMock.setState({ currentSceneId: 'scene-1' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(399); });
    act(() => stageMock.setState({ currentSceneId: 'scene-2' }));
    const scope = `learning-events:${JSON.stringify(['course-1', 'student-1'])}`;
    const queuedEntries = readLearningWrites(scope);
    const queued = queuedEntries.map(entry => entry.value);
    const queuedIds = new Set(queuedEntries.map(entry => entry.id));
    expect(queued.length).toBeGreaterThanOrEqual(6);
    expect(telemetryMock.postLearningEvents).not.toHaveBeenCalled();
    if (trigger === 'deadline') {
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(telemetryMock.postLearningEvents).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    }
    else if (trigger === 'pagehide') await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    else await act(async () => view.unmount());
    const expectedBatches = trigger === 'unmount' ? 2 : 1;
    expect(telemetryMock.postLearningEvents).toHaveBeenCalledTimes(expectedBatches);
    const sent = telemetryMock.postLearningEvents.mock.calls.flatMap(([request]) => request.events);
    // The exit audit drains in its own envelope ahead of analysis events.
    // Original review facts must retain their exact bodies and relative order.
    expect(sent.filter(event => queuedIds.has(event.id))).toEqual(queued);
    expect(new Set(sent.map(event => event.id)).size).toBe(sent.length);
    if (trigger === 'unmount') {
      expect(sent.filter(event => !queuedIds.has(event.id)).map(event => event.type)).toEqual(['stage-exit', 'scene-leave']);
    }
    expect(readLearningWrites(scope)).toEqual([]);
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(telemetryMock.postLearningEvents).toHaveBeenCalledTimes(expectedBatches);
  });

  it("wakes an owned review batch immediately on pagehide", async () => {
    const scenes = [{ id: 'scene-1', title: '第一页', actions: [] }, { id: 'scene-2', title: '第二页', actions: [] }];
    vi.mocked(fetch).mockImplementation(async (input) => String(input).includes('/api/openmaic/classroom')
      ? Response.json({ success: true, classroom: { stage: { id: 'classroom-1' }, scenes } })
      : Response.json({ data: { progress: { 'student-1': { classroomId: 'classroom-1', currentSceneIndex: 0,
        totalScenes: 2, completedScenes: scenes.map(scene => scene.id), completionModelVersion: 2 } } } }));
    render(<StudentStageHost backHref="#" classroomId="classroom-1" courseId="course-1" studentId="student-1" />);
    await waitFor(() => expect(renderedStage.props?.allowSceneDirectory).toBe(true));
    await act(async () => {});
    telemetryMock.postLearningEvents.mockClear();
    useTelemetryFakeClock();
    act(() => stageMock.setState({ currentSceneId: 'scene-2' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(telemetryMock.postLearningEvents).not.toHaveBeenCalled();
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    expect(telemetryMock.postLearningEvents).toHaveBeenCalledTimes(1);
    expect(readLearningWrites(`learning-events:${JSON.stringify(['course-1', 'student-1'])}`)).toEqual([]);
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(telemetryMock.postLearningEvents).toHaveBeenCalledTimes(1);
  });

  it("sends ordinary learning page events immediately before review is unlocked", async () => {
    render(<StudentStageHost backHref="#" classroomId="classroom-1" courseId="course-1" studentId="student-1" />);
    await waitFor(() => expect(renderedStage.props?.allowSceneDirectory).toBe(false));
    await act(async () => {});
    telemetryMock.postLearningEvents.mockClear();
    vi.useFakeTimers();
    await act(async () => stageMock.setState({ currentSceneId: 'scene-2' }));
    expect(telemetryMock.postLearningEvents).toHaveBeenCalledTimes(1);
  });

  it("updates same-ID assets, preserves the selected page, and stops polling when generation ends", async () => {
    vi.useFakeTimers();
    const makePayload = (ready: boolean) => ({
      stage: { id: "preview", name: "预览" },
      scenes: ["scene-1", "scene-2"].map((id) => ({
        id, title: id, type: "slide", actions: [{ id: `${id}-speech`, type: "speech", text: "讲解",
          ...(ready ? { audioUrl: `/audio/${id}.mp3`, audioDurationSec: 1 } : {}) }],
      })),
      generationPreview: { contentVersion: ready ? "2" : "1", active: !ready, jobStatus: ready ? "completed" : "running",
        scenes: { "scene-1": { status: ready ? "ready" : "preparing" }, "scene-2": { status: ready ? "ready" : "preparing" } } },
    });
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(Response.json({ success: true, classroom: makePayload(false) }));
    fetchMock.mockImplementation(async () => Response.json({ success: true, classroom: makePayload(true) }));
    await act(async () => { render(<StudentStageHost backHref="/teacher" classroomId="preview" mode="teacher-preview" />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(stageMock.state.scenes).toHaveLength(2);
    act(() => stageMock.setState({ currentSceneId: "scene-2" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(stageMock.state.currentSceneId).toBe("scene-2");
    expect(stageMock.state.scenes[1].actions[0]).toMatchObject({ audioUrl: "/audio/scene-2.mp3" });
    expect(stageMock.state.setStage).toHaveBeenCalledTimes(1);
    const calls = fetchMock.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(9_000); });
    expect(fetchMock).toHaveBeenCalledTimes(calls);
  });

  it.each([
    { mode: "teacher-preview" as const, nextCourse: "course-1", keepScene: true, includePrevious: true },
    { mode: "teacher-preview" as const, nextCourse: "course-2", keepScene: false, includePrevious: true },
    { mode: "teacher-preview" as const, nextCourse: "course-1", keepScene: false, includePrevious: false },
    { mode: "student" as const, nextCourse: "course-1", keepScene: false, includePrevious: true },
  ])("preserves only the same-course teacher cursor when replacing a classroom: $mode / $nextCourse / $includePrevious", async ({ mode, nextCourse, keepScene, includePrevious }) => {
    vi.mocked(fetch).mockImplementation(async (input) => {
      const replacement = String(input).includes("classroom-new");
      return Response.json({ success: true, classroom: {
        stage: { id: replacement ? "classroom-new" : "classroom-old" },
        scenes: [{ id: "scene-1", title: "首页", actions: [] },
          ...(!replacement || includePrevious ? [{ id: "scene-2", title: "当前页", actions: [] }] : [])],
      } });
    });
    const view = render(<StudentStageHost backHref="/teacher" classroomId="classroom-old" courseId="course-1" mode={mode} />);
    await waitFor(() => expect(stageMock.state.scenes).toHaveLength(2));
    act(() => stageMock.setState({ currentSceneId: "scene-2" }));
    view.rerender(<StudentStageHost backHref="/teacher" classroomId="classroom-new" courseId={nextCourse} mode={mode} />);
    await waitFor(() => expect(stageMock.state.setStage).toHaveBeenCalledWith({ id: "classroom-new" }));
    expect(stageMock.state.currentSceneId).toBe(keepScene ? "scene-2" : "scene-1");
  });

  it("wakes a completed preview on the parent job lifecycle change and restarts polling without remounting", async () => {
    vi.useFakeTimers();
    let active = false;
    let ready = true;
    vi.mocked(fetch).mockImplementation(async () => Response.json({ success: true, classroom: {
      stage: { id: "preview" }, scenes: [{ id: "scene-1", title: "预览", actions: [] }],
      generationPreview: { active, contentVersion: String(active), jobStatus: active ? "running" : "completed",
        scenes: { "scene-1": { status: ready ? "ready" : "preparing" } } },
    } }));
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(<StudentStageHost backHref="/teacher" classroomId="preview" mode="teacher-preview" previewRefreshKey="job:completed" />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
    expect(fetch).toHaveBeenCalledTimes(1);
    active = true;
    ready = false;
    await act(async () => { view.rerender(<StudentStageHost backHref="/teacher" classroomId="preview" mode="teacher-preview" previewRefreshKey="job:running" />); });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(view.getByRole("status").textContent).toContain("音频准备中");
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(stageMock.state.setStage).toHaveBeenCalledTimes(1);
    expect(stageMock.state.currentSceneId).toBe("scene-1");
  });

  it("refreshes a failed standalone preview on window focus and resumes only active polling", async () => {
    vi.useFakeTimers();
    let active = false;
    vi.mocked(fetch).mockImplementation(async () => Response.json({ success: true, classroom: {
      stage: { id: "preview" }, scenes: [{ id: "scene-1", title: "预览", actions: [] }],
      generationPreview: { active, contentVersion: String(active), jobStatus: active ? "running" : "failed",
        scenes: { "scene-1": { status: active ? "preparing" : "failed" } } },
    } }));
    await act(async () => { render(<StudentStageHost backHref="/teacher" classroomId="preview" mode="teacher-preview" />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
    expect(fetch).toHaveBeenCalledTimes(1);
    active = true;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(fetch).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(stageMock.state.setStage).toHaveBeenCalledTimes(1);
  });

  it("keeps the active scene engine stable during playback and applies new assets before the next start", async () => {
    vi.useFakeTimers();
    let ready = false;
    vi.mocked(fetch).mockImplementation(async () => Response.json({ success: true, classroom: {
      stage: { id: "preview" }, scenes: [{ id: "scene-1", title: "预览", actions: [{ id: "speech", type: "speech", text: "讲解",
        audioUrl: ready ? "/audio/updated.mp3" : "/audio/original.mp3", audioDurationSec: 1 }] }],
      generationPreview: { active: !ready, contentVersion: ready ? "2" : "1", jobStatus: ready ? "completed" : "running",
        scenes: { "scene-1": { status: "ready" } } },
    } }));
    await act(async () => { render(<StudentStageHost backHref="/teacher" classroomId="preview" mode="teacher-preview" />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const playingScene = stageMock.state.scenes[0];
    act(() => renderedStage.props?.onPlaybackStateChange?.({ engineMode: "playing", snapshot: { sceneIndex: 0, actionIndex: 0, consumedDiscussions: [] } }));
    ready = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(stageMock.state.scenes[0]).toBe(playingScene);
    act(() => renderedStage.props?.onPlaybackStateChange?.({ engineMode: "idle", snapshot: { sceneIndex: 0, actionIndex: 1, consumedDiscussions: [] } }));
    await act(async () => { expect(await renderedStage.prepare?.("scene-1")).toBe(true); });
    expect(stageMock.state.scenes[0]).not.toBe(playingScene);
    expect(stageMock.state.scenes[0].actions[0]).toMatchObject({ audioUrl: "/audio/updated.mp3" });
  });

  it("refreshes before playback and refuses unfinished narration without replacing the classroom", async () => {
    const classroom = { stage: { id: "preview" }, scenes: [{ id: "scene-1", title: "预览", actions: [{ id: "speech", type: "speech", text: "讲解" }] }],
      generationPreview: { contentVersion: "1", active: false, jobStatus: "failed", scenes: { "scene-1": { status: "failed" } } } };
    vi.mocked(fetch).mockImplementation(async () => Response.json({ success: true, classroom }));
    const view = render(<StudentStageHost backHref="/teacher" classroomId="preview" mode="teacher-preview" />);
    await waitFor(() => expect(renderedStage.prepare).toBeTypeOf("function"));
    let allowed: boolean | undefined;
    await act(async () => { allowed = await renderedStage.prepare?.("scene-1"); });
    expect(allowed).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(view.getByRole("status").textContent).toContain("音频生成未完成");
    expect(stageMock.state.setStage).toHaveBeenCalledTimes(1);
  });

  it("plays a completed student lesson without downloading it again on each page or focus", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ success: true, classroom: {
      stage: { id: 'published' }, scenes: [
        { id: 'scene-1', actions: [] }, { id: 'scene-2', actions: [] },
      ],
      generationPreview: { contentVersion: '1', active: false, jobStatus: 'completed',
        scenes: { 'scene-1': { status: 'ready' }, 'scene-2': { status: 'ready' } } },
    } })).mockRejectedValue(new TypeError('offline'));
    render(<StudentStageHost backHref="#" classroomId="published" mode="student" />);
    await waitFor(() => expect(renderedStage.prepare).toBeTypeOf('function'));
    await act(async () => {
      expect(await renderedStage.prepare?.('scene-1')).toBe(true);
      expect(await renderedStage.prepare?.('scene-2')).toBe(true);
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("emits initial learning events in student mode", async () => {
    render(
      <StudentStageHost
        backHref="/student"
        classroomId="classroom-1"
        courseId="course-1"
        studentId="student-1"
      />,
    );

    await waitFor(() => expect(telemetryMock.postLearningEvents).toHaveBeenCalled());
    const payload = telemetryMock.postLearningEvents.mock.calls[0]?.[0];
    expect(payload?.events.map((item) => item.type)).toEqual(["stage-enter", "scene-enter"]);
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining("/api/openmaic/progress"), expect.anything());
  });

  it("gives the embedded interactive canvas priority over persisted side panels", async () => {
    render(
      <StudentStageHost
        backHref="/student"
        classroomId="classroom-1"
        courseId="course-1"
        studentId="student-1"
        variant="embedded"
      />,
    );

    await waitFor(() => {
      expect(settingsMock.setState).toHaveBeenCalledWith({
        sidebarCollapsed: true,
        chatAreaCollapsed: true,
      });
    });
  });

  it("splices a prepared adaptive classroom into the mounted main scene queue", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("resource-classroom")) {
        return Response.json({
            success: true,
            classroom: {
              stage: { id: "resource-classroom", title: "拓展资源" },
              scenes: [{ id: "resource-1", title: "应用拓展", actions: [] }],
            },
          }, { status: 200 });
      }
      if (url.includes("/api/openmaic/classroom")) return classroomResponse();
      if (url.includes("/api/openmaic/progress")) {
        return Response.json({ data: { progress: {} } }, { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }));

    render(
      <StudentStageHost
        adaptiveInsertions={[{
          id: "run-1",
          classroomId: "resource-classroom",
          placement: "before-current",
        }]}
        backHref="/student"
        classroomId="classroom-1"
        courseId="course-1"
        studentId="student-1"
      />,
    );

    await waitFor(() =>
      expect(stageMock.state.currentSceneId).toBe("adaptive:run-1:resource-1"),
    );
    expect(stageMock.state.scenes.map((scene) => scene.id)).toEqual([
      "adaptive:run-1:resource-1",
      "scene-1",
    ]);
    expect(stageMock.currentSceneHistory[0]).toBe("adaptive:run-1:resource-1");
    expect(stageMock.currentSceneHistory).not.toContain("scene-1");
    expect(renderedStage.props?.autoplaySceneId).toBe("adaptive:run-1:resource-1");
  });

  it.each([null, 'lecture-chat', 'learning-display'])("returns from an adaptive segment unless an overlay has paused it (%s)", async (blocker) => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("resource-classroom")) {
        return Response.json({
            success: true,
            classroom: {
              stage: { id: "resource-classroom", title: "Adaptive resource" },
              scenes: [{ id: "resource-1", title: "Extension", actions: [] }],
            },
          }, { status: 200 });
      }
      if (url.includes("/api/openmaic/classroom")) {
        return Response.json({
            success: true,
            classroom: {
              stage: { id: "classroom-1", title: "AI classroom" },
              scenes: [
                { id: "quiz-1", title: "Checkpoint", actions: [] },
                { id: "scene-2", title: "Original successor", actions: [] },
              ],
            },
          }, { status: 200 });
      }
      if (url.includes("/api/openmaic/progress")) {
        return Response.json({ data: { progress: {} } }, { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }));

    render(
      <StudentStageHost
        adaptiveInsertions={[{
          id: "run-after-quiz",
          classroomId: "resource-classroom",
          placement: "after-current",
          anchorSceneId: "quiz-1",
        }]}
        backHref="/student"
        classroomId="classroom-1"
        courseId="course-1"
        studentId="student-1"
      />,
    );

    await waitFor(() => {
      expect(stageMock.state.currentSceneId).toBe("adaptive:run-after-quiz:resource-1");
      expect(renderedStage.props?.autoplaySceneId).toBe("adaptive:run-after-quiz:resource-1");
    });
    expect(stageMock.state.scenes.map((scene) => scene.id)).toEqual([
      "quiz-1",
      "adaptive:run-after-quiz:resource-1",
      "scene-2",
    ]);
    expect(stageMock.state.scenes[1]).toMatchObject({
      openpblAdaptiveReturnSceneId: "scene-2",
    });

    vi.useFakeTimers();
    await act(async () => {
      renderedStage.props?.onLearningSceneComplete?.("adaptive:run-after-quiz:resource-1");
    });

    if (blocker) act(() => dispatchPlaybackModalBlock({ blocked: true, source: blocker }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1_499); });
    expect(stageMock.state.currentSceneId).toBe("adaptive:run-after-quiz:resource-1");
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    if (blocker) {
      expect(stageMock.state.currentSceneId).toBe("adaptive:run-after-quiz:resource-1");
      act(() => dispatchPlaybackModalBlock({ blocked: false, source: blocker }));
      await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
      expect(stageMock.state.currentSceneId).toBe("adaptive:run-after-quiz:resource-1");
      return;
    }
    expect(stageMock.state.currentSceneId).toBe("scene-2");
    expect(renderedStage.props?.autoplaySceneId).toBe("scene-2");
  });

  it("teacher preview never reads or writes student progress or telemetry", async () => {
    render(
      <StudentStageHost
        backHref="#"
        classroomId="classroom-1"
        courseId="course-1"
        mode="teacher-preview"
      />,
    );

    await waitFor(() => expect(fetch).toHaveBeenCalledWith(expect.stringContaining("/api/openmaic/classroom"), expect.anything()));
    await waitFor(() => expect(stageMock.state.scenes).toHaveLength(1));
    expect(telemetryMock.postLearningEvents).not.toHaveBeenCalled();
    expect((fetch as ReturnType<typeof vi.fn>).mock.calls.some(([url]) => String(url).includes("/api/openmaic/progress"))).toBe(false);
    expect(shouldTrackStudentLearning("teacher-preview")).toBe(false);
    await waitFor(() => expect(renderedStage.chatScope).toMatchObject({ teacherPreview: true, studentId: 'teacher-preview:teacher-1', courseId: 'course-1', classroomId: 'classroom-1' }));
  });

  it("filters every explicit teacher-only PBL scene before playback", () => {
    const scenes = [
      { id: "launch", type: "slide", stageKey: "launch", audience: "teacher" },
      { id: "knowledge", type: "interactive", stageKey: "ai-learning", audience: "student", generationPurpose: "knowledge-teaching" },
      { id: "proposal", type: "slide", stageKey: "proposal", audience: "teacher", generationPurpose: "facilitation-scaffold" },
    ] as unknown as import("@openmaic/lib/types/stage").Scene[];

    expect(selectStudentLearningScenes(scenes).map((scene) => scene.id)).toEqual(["knowledge"]);
  });

  it("reads submitted scores from interactive scenes that contain a quiz", () => {
    localStorage.setItem("quizAnswers:interactive-quiz", JSON.stringify({ q1: "A", q2: "B" }));
    localStorage.setItem("quizResults:interactive-quiz", JSON.stringify([
      { questionId: "q1", status: "correct", earned: 15, points: 15 },
      { questionId: "q2", status: "incorrect", earned: 0, points: 10 },
    ]));

    expect(quizScoreForScene({
      id: "interactive-quiz",
      type: "interactive",
      title: "节点小测",
    } as import("@openmaic/lib/types/stage").Scene)).toBe(60);
  });

  it("uses the quiz's authored points, includes AI credit, and waits for missing grades", () => {
    const sceneId = "weighted-quiz";
    const scene = { id: sceneId, type: "quiz", content: { type: "quiz", questions: [
      { id: "choice", points: 15 }, { id: "blank", points: 10 }, { id: "judge", points: 10 },
    ] } } as import("@openmaic/lib/types/stage").Scene;
    localStorage.setItem(`quizAnswers:${sceneId}`, JSON.stringify({ choice: "A", blank: "答案", judge: "true" }));
    const results = [
      { questionId: "choice", status: "correct", earned: 15 },
      { questionId: "blank", status: "graded", earned: 10 },
      { questionId: "judge", status: "correct", earned: 10 },
    ];
    localStorage.setItem(`quizResults:${sceneId}`, JSON.stringify(results));
    expect(quizScoreForScene(scene)).toBe(100);
    localStorage.setItem(`quizResults:${sceneId}`, JSON.stringify([results[0], { ...results[1], status: "pending", earned: 0 }, results[2]]));
    expect(quizScoreForScene(scene)).toBeUndefined();
  });

  it("replays an unacknowledged final progress write after the player remounts", async () => {
    let offline = true;
    const sent: unknown[] = [];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).includes('/api/openmaic/classroom')) return classroomResponse();
      if (init?.method === 'POST') {
        sent.push(JSON.parse(String(init.body)));
        if (offline) throw new TypeError('offline');
      }
      if (init?.method === "POST") return Response.json({ success: true, data: { progress: JSON.parse(String(init.body)) } });
      return Response.json({ data: { progress: {} } });
    });
    const props = { backHref: '/student', classroomId: 'classroom-1', courseId: 'course-1', studentId: 'student-1' };
    const view = render(<StudentStageHost {...props} />);
    await waitFor(() => expect(renderedStage.props?.onPlaybackStateChange).toBeTypeOf('function'));
    await act(async () => {
      renderedStage.props?.onLearningSceneComplete?.('scene-1');
    });
    expect(readLearningWrites('progress:course-1:student-1:classroom-1')).toMatchObject([{ value: { completedScenes: ['scene-1'] } }]);
    view.unmount();
    offline = false;
    render(<StudentStageHost {...props} />);
    await waitFor(() => expect(readLearningWrites('progress:course-1:student-1:classroom-1')).toEqual([]));
    expect(sent.at(-1)).toMatchObject({ completedScenes: ['scene-1'], studentId: 'student-1', requestId: expect.any(String) });
    expect(sent.at(-1)).toEqual(sent[0]);
  });

  it("saves recovered exploration evidence through the usual progress receipt", async () => {
    const save = vi.fn();
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).includes('/api/openmaic/classroom')) return classroomResponse();
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        save(body);
        return Response.json({ success: true, data: { progress: body } });
      }
      return Response.json({ data: {
        progress: { 'student-1': { classroomId: 'classroom-1', currentSceneIndex: 0, totalScenes: 1,
          completedScenes: [], completionModelVersion: 2 } },
        recoveredCompletedScenes: ['scene-1', 'stale-page'],
      } });
    });
    render(<StudentStageHost backHref="/student" classroomId="classroom-1" courseId="course-1" studentId="student-1" />);
    await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      classroomId: 'classroom-1', studentId: 'student-1', completedScenes: ['scene-1'], requestId: expect.any(String),
    })));
    await waitFor(() => expect(readLearningWrites('progress:course-1:student-1:classroom-1')).toHaveLength(0));
  });

  it.each(['accepted-only', 'missing-body', 'foreign-student', 'foreign-classroom', 'broken-json', 'short-coverage', 'empty-coverage', 'missing-credit'])(
    'retains a progress write with a %s receipt and recovers after the player leaves', async failure => {
      const scope = 'progress:course-1:student-1:classroom-1';
      const body = { courseId: 'course-1', studentId: 'student-1', classroomId: 'classroom-1',
        completedScenes: ['scene-1'], playbackCoverage: { 'scene-1': [[0, 800000]] } };
      enqueueLearningWrite(scope, body, 'receipt-test');
      let recovered = false;
      const sent: unknown[] = [];
      const saved = vi.fn();
      window.addEventListener('openpbl:learning-progress-saved', saved);
      vi.mocked(fetch).mockImplementation(async (input, init) => {
        if (String(input).includes('/classroom?')) return classroomResponse();
        if (init?.method !== 'POST') return Response.json({ data: { progress: {} } });
        const request = JSON.parse(String(init.body));
        sent.push(request);
        if (recovered) return Response.json({ success: true, data: { progress: request } });
        if (failure === 'broken-json') return new Response('{');
        const progress = failure === 'foreign-student' ? { ...request, studentId: 'other' }
          : failure === 'foreign-classroom' ? { ...request, classroomId: 'other' }
          : failure === 'missing-credit' ? { ...request, completedScenes: [] }
          : failure === 'empty-coverage' ? { ...request, playbackCoverage: { 'scene-1': [] } }
          : failure === 'short-coverage' ? { ...request, playbackCoverage: { 'scene-1': [[0, 799999]] } } : request;
        return Response.json(failure === 'missing-body' ? {} : { success: true, data: { progress } },
          { status: failure === 'accepted-only' ? 202 : 200 });
      });
      const view = render(<StudentStageHost backHref="/student" classroomId="classroom-1" courseId="course-1" studentId="student-1" />);
      await waitFor(() => expect(sent.length).toBeGreaterThan(0));
      await act(async () => { await Promise.resolve(); });
      expect(readLearningWrites(scope)).toHaveLength(1);
      expect(saved).not.toHaveBeenCalled();
      view.unmount();
      await act(async () => { await Promise.resolve(); });
      recovered = true;
      await act(async () => { window.dispatchEvent(new Event('online')); });
      await waitFor(() => expect(readLearningWrites(scope)).toEqual([]));
      expect(saved).toHaveBeenCalledTimes(1);
      expect(sent.every(request => JSON.stringify(request) === JSON.stringify({ ...body, requestId: 'receipt-test' }))).toBe(true);
      window.removeEventListener('openpbl:learning-progress-saved', saved);
    },
  );

  it("upgrades a previously persisted queue entry with its stable entry ID", async () => {
    const body = { courseId: 'course-1', studentId: 'student-1', classroomId: 'classroom-1', currentSceneIndex: 0, totalScenes: 1, completedScenes: ['scene-1'] };
    enqueueLearningWrite('progress:course-1:student-1:classroom-1', body, 'old-entry-id');
    const sent: unknown[] = [];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).includes('/api/openmaic/classroom')) return classroomResponse();
      if (String(input).includes('/api/openmaic/progress') && init?.method === 'POST') sent.push(JSON.parse(String(init.body)));
      if (init?.method === "POST") return Response.json({ success: true, data: { progress: JSON.parse(String(init.body)) } });
      return Response.json({ data: { progress: {} } });
    });
    render(<StudentStageHost backHref="/student" classroomId="classroom-1" courseId="course-1" studentId="student-1" />);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ ...body, requestId: 'old-entry-id' });
  });

  it.each(["pagehide", "exit", "navigation", "unmount"])("captures the 80% boundary before %s", async reason => {
    const scenes = [{ id: "a", type: "slide", title: "教学页", actions: [
      { id: "audio", type: "speech", text: "示例", audioDurationSec: 10 },
    ] }, { id: "b", type: "slide", title: "第二页", actions: [] }];
    const posts: { completedScenes: string[]; playbackCoverage?: unknown }[] = [];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).includes("/classroom?")) return Response.json({
        success: true, classroom: { stage: { id: "classroom-1" }, scenes },
      });
      if (init?.method !== "POST") return Response.json({ data: { progress: {} } });
      const body = JSON.parse(String(init.body));
      posts.push(body);
      return Response.json({ success: true, data: { progress: body } });
    });
    const listen = vi.spyOn(window, "addEventListener");
    const view = render(<StudentStageHost backHref="/student" classroomId="classroom-1" courseId="course-1" studentId="student-1" />);
    await view.findByText("stage-ready");
    // React can commit the stage before its passive effects subscribe to
    // navigation, exit and pagehide. Start playback after those effects run.
    await waitFor(() => expect(listen).toHaveBeenCalledWith("pagehide", expect.any(Function)));
    listen.mockRestore();
    const stage = renderedStage.props!;
    const capture = vi.fn<(pause?: boolean) => void>(() => stage.onSpeechRange?.("a", 0, 0.7999, 0.8));
    stage.playbackCaptureRef!.current = capture;
    await act(async () => {
      stage.onSpeechRange?.("a", 0, 0, 0.7999);
      expect(posts).toHaveLength(0);
      if (reason === "pagehide") window.dispatchEvent(new Event("pagehide"));
      else if (reason === "exit") await saveStudentPlaybackBeforeExit();
      else if (reason === "navigation") stageMock.setState({ currentSceneId: "b" });
      else view.unmount();
    });
    if (reason === "exit") expect(capture).toHaveBeenCalledWith(true);
    await waitFor(() => expect(posts[0]).toMatchObject({ completedScenes: ["a"], playbackCoverage: { a: [[0, 800000]] } }));
    expect(Object.keys(localStorage).some(key => key.startsWith("openpbl.playback-draft."))).toBe(false);
  });

  it("combines a crash checkpoint with saved intervals and credits the recovered page precisely once", async () => {
    const scope = "progress:course-1:student-1:classroom-1";
    const draftKey = `openpbl.playback-draft.v1:${encodeURIComponent(scope)}:crash`;
    localStorage.setItem(draftKey, JSON.stringify({ a: [[300000, 800000]], unknown: [[0, 1000000]] }));
    const posts: unknown[] = [];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).includes("/classroom?")) return Response.json({ success: true,
        classroom: { stage: { id: "classroom-1" }, scenes: [
          { id: "a", type: "slide", title: "教学页", actions: [{ id: "audio", type: "speech", text: "讲解" }] },
          { id: "b", type: "slide", title: "下一页", actions: [] },
        ] },
      });
      if (init?.method !== "POST") return Response.json({ data: { progress: { "student-1": {
        classroomId: "classroom-1", completionModelVersion: 2, completedScenes: [], currentSceneIndex: 1,
        playbackCoverage: { a: [[0, 400000]] },
      } } } });
      const body = JSON.parse(String(init.body));
      posts.push(body);
      return Response.json({ success: true, data: { progress: body } });
    });
    const view = render(<StudentStageHost backHref="/student" classroomId="classroom-1" courseId="course-1" studentId="student-1" />);
    await view.findByText("stage-ready");
    await waitFor(() => expect(renderedStage.completion?.savedSceneIds.has("a")).toBe(true));
    expect(renderedStage.completion?.playbackPercentByScene?.get("a")).toBe(80);
    expect(posts).toEqual([expect.objectContaining({
      currentSceneIndex: 1, completedScenes: ["a"], playbackCoverage: { a: [[0, 800000]] },
    })]);
    expect(localStorage.getItem(draftKey)).toBeNull();
    expect(readLearningWrites(scope)).toHaveLength(0);
  });

  it.each(["loading", "ready"])("applies an earlier player's delayed ACK to a %s replacement", async phase => {
    const scope = "progress:course-1:student-1:classroom-1";
    const body = { courseId: "course-1", studentId: "student-1", classroomId: "classroom-1",
      currentSceneIndex: 0, totalScenes: 1, completedScenes: ["scene-1"] };
    enqueueLearningWrite(scope, body, "in-flight");
    let finishPost!: () => void;
    let releaseRead!: () => void;
    let reads = 0;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).includes("/classroom?")) return classroomResponse();
      if (init?.method === "POST") {
        await new Promise<void>(resolve => { finishPost = resolve; });
        return Response.json({ success: true, data: { progress: body } });
      }
      if (++reads === 2 && phase === "loading") await new Promise<void>(resolve => { releaseRead = resolve; });
      return Response.json({ data: { progress: {} } });
    });
    const host = <StudentStageHost backHref="/student" classroomId="classroom-1" courseId="course-1" studentId="student-1" />;
    const first = render(host);
    await first.findByText("stage-ready");
    await waitFor(() => expect(finishPost).toBeDefined());
    first.unmount();
    const second = render(host);
    await waitFor(() => expect(reads).toBe(2));
    if (phase === "ready") {
      await second.findByText("stage-ready");
      expect(renderedStage.completion?.savedSceneIds.size).toBe(0);
    }
    await act(async () => { finishPost(); });
    await waitFor(() => expect(readLearningWrites(scope)).toHaveLength(0));
    if (phase === "loading") await act(async () => { releaseRead(); });
    await second.findByText("stage-ready");
    await waitFor(() => expect(renderedStage.completion?.savedSceneIds.has("scene-1")).toBe(true));
  });

  it("persists partial playback on leave, restores gaps, and credits 80% before the engine ends", async () => {
    const onSceneComplete = vi.fn();
    const posts: Array<{ completedScenes: string[]; playbackCoverage?: unknown }> = [];
    const scenes = [{ id: "a", type: "slide", title: "教学页", actions: [
      { id: "audio", type: "speech", text: "请观察", audioDurationSec: 10 },
    ] }, { id: "b", type: "slide", title: "第二页", actions: [] }];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).includes("/api/openmaic/classroom")) {
        return Response.json({ success: true, classroom: { stage: { id: "classroom-1" }, scenes } });
      }
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        posts.push(body);
        return Response.json({ success: true, data: { progress: body } });
      }
      return Response.json({ data: { progress: { "student-1": posts.at(-1) } } });
    });
    const host = <StudentStageHost backHref="/student" classroomId="classroom-1" courseId="course-1"
      studentId="student-1" onSceneComplete={onSceneComplete} />;
    const view = render(host);
    await view.findByText("stage-ready");
    act(() => {
      renderedStage.props?.onSpeechRange?.("a", 0, 0, 0.4);
      renderedStage.props?.onSpeechRange?.("a", 0, 0.9, 1);
      renderedStage.props?.onLearningSceneComplete?.("a");
    });
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ completedScenes: [], playbackCoverage: { a: [[0, 400000], [900000, 1000000]] } });
    view.unmount();
    await render(host).findByText("stage-ready");
    act(() => {
      renderedStage.props?.onSpeechRange?.("a", 0, 0.2, 0.699);
      renderedStage.props?.onSpeechRange?.("b", 0, 0, 1);
    });
    expect(onSceneComplete).not.toHaveBeenCalled();
    act(() => renderedStage.props?.onSpeechRange?.("a", 0, 0.699, 0.7));
    expect(onSceneComplete).toHaveBeenCalledOnce();
    expect(stageMock.state.currentSceneId).toBe("a");
    await waitFor(() => expect(posts.at(-1)?.completedScenes).toEqual(["a"]));
    act(() => renderedStage.props?.onLearningSceneComplete?.("a"));
    expect(onSceneComplete).toHaveBeenCalledOnce();
  });

  it("reports completion from the active scene's completion signal, even when the idle cursor already points past its last action", async () => {
    render(
      <StudentStageHost
        backHref="/student"
        classroomId="classroom-1"
        courseId="course-1"
        studentId="student-1"
      />,
    );
    await waitFor(() => expect(renderedStage.props?.onPlaybackStateChange).toBeTypeOf("function"));

    await act(async () => {
      renderedStage.props?.onPlaybackStateChange?.({
        engineMode: "idle",
        snapshot: { sceneIndex: 0, actionIndex: 1, consumedDiscussions: [], sceneId: "scene-1" },
      });
      renderedStage.props?.onLearningSceneComplete?.("previous-scene");
    });
    const progressPostsBeforeCompletion = (fetch as ReturnType<typeof vi.fn>).mock.calls.filter(
      ([url, init]) => String(url).includes("/api/openmaic/progress") && (init as RequestInit | undefined)?.method === "POST",
    );
    expect(progressPostsBeforeCompletion).toHaveLength(0);

    await act(async () => {
      renderedStage.props?.onLearningSceneComplete?.("scene-1");
    });

    await waitFor(() => {
      const post = (fetch as ReturnType<typeof vi.fn>).mock.calls.find(
        ([url, init]) => String(url).includes("/api/openmaic/progress") && (init as RequestInit | undefined)?.method === "POST",
      );
      expect(post).toBeTruthy();
      expect(JSON.parse(String((post?.[1] as RequestInit).body))).toMatchObject({
        completedScenes: ["scene-1"],
      });
    });
  });

  it("keeps a legacy quiz incomplete until the learner confirms its review", async () => {
    const onSceneComplete = vi.fn();
    render(
      <StudentStageHost
        backHref="/student"
        classroomId="classroom-1"
        courseId="course-1"
        onSceneComplete={onSceneComplete}
        studentId="student-1"
      />,
    );
    await waitFor(() => expect(renderedStage.props?.onPlaybackStateChange).toBeTypeOf("function"));
    act(() => stageMock.setState({
      scenes: [{ ...stageMock.state.scenes[0], type: "quiz" }],
    }));
    act(() => renderedStage.props?.onLearningSceneComplete?.("scene-1"));
    expect(onSceneComplete).not.toHaveBeenCalled();

    dispatchPlaybackActivityComplete({ sceneId: "scene-1", purpose: "quiz" });
    act(() => renderedStage.props?.onLearningSceneComplete?.("scene-1"));
    await waitFor(() => expect(onSceneComplete).toHaveBeenCalledOnce());
    dispatchPlaybackActivityReset({ sceneId: "scene-1", purpose: "quiz" });
  });

  it("settles a submitted assessment when the student changes page manually", async () => {
    const onSceneComplete = vi.fn();
    render(
      <StudentStageHost
        backHref="/student"
        classroomId="classroom-1"
        courseId="course-1"
        onSceneComplete={onSceneComplete}
        studentId="student-1"
      />,
    );
    await waitFor(() => expect(renderedStage.props?.onPlaybackStateChange).toBeTypeOf("function"));

    localStorage.setItem("quizAnswers:scene-1", JSON.stringify({ q1: "A" }));
    localStorage.setItem("quizResults:scene-1", JSON.stringify([{ questionId: "q1", status: "correct", earned: 1, points: 1 }]));
    const scenes = [
      { ...stageMock.state.scenes[0], type: "quiz" },
      { id: "scene-2", title: "下一页", type: "slide", actions: [] },
    ];
    act(() => stageMock.setState({ scenes }));
    act(() => stageMock.setState({ currentSceneId: "scene-2" }));

    await waitFor(() => expect(onSceneComplete).toHaveBeenCalledWith(
      expect.objectContaining({
        scene: expect.objectContaining({ id: "scene-1" }),
        quizScore: 100,
      }),
    ));
  });
});
