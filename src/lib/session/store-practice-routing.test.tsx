import { act, cleanup, render } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ usePathname: () => "/teacher/teach/course/classroom" }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
import { SessionProvider, useSession } from "./store";
import { PROJECT_PRACTICE_INVALIDATION_EVENT, notifyProjectPracticeScopeStale } from "@/lib/browser/project-practice-invalidation";

const at = "2026-10-29T00:00:00.000Z";
const cursor = (version: number) => `${at}~11111111-1111-4111-8111-${String(version).padStart(12, "0")}`;
const course = { id: "course", name: "课堂", status: "teaching", version: 1, updatedAt: at, students: [],
  stages: [{ key: "make" }], currentStageIndex: 0, resources: [], groups: [], submissions: [], activityLog: [], uiState: {},
  content: { lessonOutline: [], evaluationPlan: { dimensions: [], overallRubric: "" } } };
class Socket {
  static CONNECTING = 0; static OPEN = 1; static current: Socket;
  readyState = 0; onopen?: () => void; onmessage?: (event: { data: string }) => void;
  constructor() { Socket.current = this; }
  send() {} close() { this.readyState = 3; }
  emit(event: unknown) { this.onmessage?.({ data: JSON.stringify(event) }); }
}
let api: ReturnType<typeof useSession>;
function Probe() {
  const session = useSession();
  useEffect(() => { api = session; }, [session]);
  useEffect(() => { session.connectWebSocket("course"); return () => session.disconnectWebSocket();
    // Session transports read live state and retain callback ownership.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}
const settle = async () => { await act(async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); }); };
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState({}, "", "/"); });

it("routes drafts to practice readers, retains a separate delivery watermark, and fully reconciles unknown changes", async () => {
  vi.useFakeTimers(); vi.spyOn(Math, "random").mockReturnValue(0.5);
  window.history.replaceState({}, "", "/teacher/teach/course/classroom"); vi.stubGlobal("WebSocket", Socket);
  let version = 1; let events: unknown[] = []; let following: unknown[] = []; let hasMore = false;
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/api/courses?")) return Response.json({ courses: [course], user: { role: "teacher", name: "teacher" },
      updatedAt: at, bootstrap: { courseId: "course", eventCursor: cursor(1) } });
    if (url.endsWith("/state")) return Response.json({ course: { ...course, version }, eventCursor: cursor(version) });
    if (url.endsWith("/projection")) return Response.json({ courseId: "course", courseVersion: 1, projectionVersion: 0, projectionUpdatedAt: at, serverTime: at });
    if (url.includes("/events?")) {
      const page = events; const more = hasMore;
      events = following; following = []; hasMore = false;
      return Response.json({ events: page, nextCursor: cursor(more ? version - 2 : version), hasMore: more, requiresReconciliation: true, courseVersion: version });
    }
    throw new Error(url);
  });
  vi.stubGlobal("fetch", fetcher);
  const listener = vi.fn(); window.addEventListener(PROJECT_PRACTICE_INVALIDATION_EVENT, listener);
  try {
    render(<SessionProvider><Probe /></SessionProvider>); await settle();
    act(() => { Socket.current.readyState = 1; Socket.current.onopen?.(); Socket.current.emit({ type: "subscribed", courseId: "course" }); }); await settle();
    const stateReads = () => fetcher.mock.calls.filter(([url]) => String(url).endsWith("/state")).length;
    expect(stateReads()).toBe(0);
    version = 4;
    events = [2, 3, 4].map(v => ({ type: "COURSE_ACTION", cursor: cursor(v), courseVersion: 4,
      payload: { scope: "student", studentId: "student", projectPractice: { studentId: "student", immediate: false, mutationVersion: v } } }));
    act(() => { Socket.current.emit({ type: "course-event", courseId: "course", event: { type: "course-updated",
      payload: { scope: "student", studentId: "student", actionType: "UPSERT_SUBMISSION", stageKey: "make", mutationVersion: 4 } } }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); }); await settle();
    expect(listener).toHaveBeenCalled(); expect(stateReads()).toBe(0);
    expect(api.courses[0].version).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); }); await settle();
    expect(stateReads()).toBe(0);
    version = 5; events = [{ type: "UNKNOWN_MUTATION", cursor: cursor(5), courseVersion: 5 }];
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); }); await settle();
    expect(stateReads()).toBe(1); expect(api.courses[0].version).toBe(5);
    // A missing version cannot be explained by one later practice event.
    version = 7; events = [{ type: "COURSE_ACTION", cursor: cursor(7), courseVersion: 7,
      payload: { scope: "student", studentId: "student", projectPractice: { studentId: "student", immediate: false, mutationVersion: 7 } } }];
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); }); await settle();
    expect(stateReads()).toBe(2);
    version = 10;
    const draftEvent = (v: number) => ({ type: "COURSE_ACTION", cursor: cursor(v), courseVersion: 10,
      payload: { scope: "student", studentId: "student", projectPractice: { studentId: "student", immediate: false, mutationVersion: v } } });
    events = [draftEvent(8)]; following = [draftEvent(9), draftEvent(10)]; hasMore = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); }); await settle();
    expect(stateReads()).toBe(2); // Both pages explain the canonical version.
    // Projection versions describe controls, not a complete classroom read.
    version = 12;
    act(() => Socket.current.emit({ type: "course-event", courseId: "course", event: { type: "projection-changed",
      payload: { courseVersion: 12, projectionVersion: 4, projectionUpdatedAt: at, serverTime: at,
        resourceProjection: null, teacherResourceProjection: null } } }));
    await settle(); expect(api.courses[0].version).toBe(12);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); }); await settle();
    expect(stateReads()).toBe(3); // Missing version 11 still requires a full read.
    act(() => notifyProjectPracticeScopeStale("course")); await settle();
    expect(stateReads()).toBe(4);
  } finally { window.removeEventListener(PROJECT_PRACTICE_INVALIDATION_EVENT, listener); }
});
