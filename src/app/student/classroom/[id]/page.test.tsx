import { useEffect, type PropsWithChildren } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Course, TeacherResourceProjection } from "@/lib/session/types";
import StudentClassroomPage from "./page";

const lifecycle = vi.hoisted(() => ({ mounts: 0, unmounts: 0, replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useParams: () => ({ id: "course" }), useRouter: () => ({ replace: lifecycle.replace }) }));
vi.mock("@/hooks/use-realtime-sync", () => ({ useRealtimeSync: vi.fn() }));
vi.mock("@/hooks/use-course-presence", () => ({ useCoursePresence: vi.fn() }));
vi.mock("@/lib/session/store", () => ({
  useCourse: () => course, useHydrated: () => true,
  useSession: () => ({ user: { name: "Student" }, studentId: "student", studentName: "Student", joinedCourseId: "course" }),
}));
vi.mock("@/components/dashboard-shell", () => ({ DashboardShell: ({ children, headerSlot }: PropsWithChildren<{ headerSlot?: React.ReactNode }>) => <main>{headerSlot}{children}</main> }));
vi.mock("@/components/ui", () => ({ Pill: ({ children }: PropsWithChildren) => <span>{children}</span>, PrimaryButton: ({ children, onClick }: PropsWithChildren<{ onClick?: () => void }>) => <button onClick={onClick}>{children}</button> }));
vi.mock("@/components/openmaic-bridge/teacher-stage-resources", () => ({ StudentProjectedTeacherResource: ({ onClose }: { onClose?: () => void }) => <div>教师投屏播放器{onClose ? <button onClick={onClose}>收起投屏</button> : null}</div> }));
vi.mock("@/components/views/student/stage-dispatcher", () => ({ StudentStageView: function PersonalPlayer() {
  useEffect(() => { lifecycle.mounts++; return () => { lifecycle.unmounts++; }; }, []);
  return <div>个人学习播放器</div>;
} }));
vi.mock("@/components/classroom/simple-stage-resources", () => ({ StudentProjectionPrecache: () => null, StudentResourceProjection: () => <div>上传资源投屏</div> }));
vi.mock("@/components/classroom/classroom-ui", () => ({ StageEmptyState: () => null }));
vi.mock("@/components/classroom/student-classroom-header-status", () => ({ StudentClassroomHeaderStatus: () => null }));
vi.mock("@/components/classroom/student-classroom-finished-state", () => ({ StudentClassroomFinishedState: () => <div>课后只读回看</div> }));

const course = {
  id: "course", status: "teaching", currentStageIndex: 0,
  stages: [{ key: "ai-learning", label: "知识讲授", view: "ai-learning" }], uiState: {}, resources: [],
} as unknown as Course;
const projection = (mode: "forced" | "optional"): TeacherResourceProjection => ({
  classroomId: "classroom", sceneId: "teacher-slide", sceneType: "slide", stageKey: "ai-learning", title: "Teacher", startedAt: "2026-09-26T00:00:00Z", mode,
});

describe("student classroom player ownership", () => {
  beforeEach(() => {
    lifecycle.mounts = 0; lifecycle.unmounts = 0; lifecycle.replace.mockReset();
    course.uiState = {}; course.status = "teaching"; course.currentStageIndex = 0;
    course.stages = [{ key: "ai-learning", label: "知识讲授", description: "", view: "ai-learning" }];
    course.earlyProjectAccess = undefined;
    window.history.replaceState({}, "", "/");
  });
  afterEach(cleanup);

  it("keeps knowledge learning available without public discussion overlays or polling", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      render(<StudentClassroomPage />);
      expect(screen.getByText("个人学习播放器")).toBeVisible();
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(screen.queryByRole("dialog", { name: "回答课堂提问", hidden: true })).toBeNull();
      expect(screen.queryByText(/公开讨论/)).toBeNull();
      expect(fetchMock.mock.calls.filter(([url]) => String(url).includes("/public-discussion"))).toEqual([]);
      expect(lifecycle.mounts).toBe(1);
      expect(lifecycle.unmounts).toBe(0);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("shows review after the classroom ends and ignores stale live projections", async () => {
    course.status = "finished";
    course.resources = [{ id: "upload" }] as Course["resources"];
    course.uiState = { teacherResourceProjection: projection("forced"), resourceProjection: { resourceId: "upload", title: "Old projection", stageKey: "ai-learning", startedAt: "2026-09-26T00:00:00Z" } };
    render(<StudentClassroomPage />);
    expect(await screen.findByText("课后只读回看")).toBeVisible();
    expect(screen.getByText("只读回看")).toBeVisible();
    expect(screen.queryByText("上传资源投屏")).toBeNull();
    expect(screen.queryByText("教师投屏播放器")).toBeNull();
    expect(lifecycle.mounts).toBe(0);
  });

  it("unmounts personal learning during forced projection and remounts it only when projection ends", () => {
    const view = render(<StudentClassroomPage />);
    expect(lifecycle.mounts).toBe(1);
    course.uiState = { projectionVersion: 1, teacherResourceProjection: projection("forced") };
    view.rerender(<StudentClassroomPage />);
    expect(screen.queryByText("个人学习播放器")).toBeNull();
    expect(screen.getByText("教师投屏播放器")).toBeTruthy();
    expect(view.container.querySelector("section")).toBeNull();
    expect(screen.queryByRole("button", { name: "收起投屏" })).toBeNull();
    expect(lifecycle.unmounts).toBe(1);
    course.uiState = { ...course.uiState, projectionVersion: 2 };
    view.rerender(<StudentClassroomPage />);
    expect(lifecycle.mounts).toBe(1);
    course.uiState = { projectionVersion: 3, teacherResourceProjection: null };
    view.rerender(<StudentClassroomPage />);
    expect(screen.getByText("个人学习播放器")).toBeTruthy();
    expect(view.container.querySelector("section")).toContainElement(screen.getByText("个人学习播放器"));
    expect(screen.queryByText("教师投屏播放器")).toBeNull();
    expect(lifecycle.mounts).toBe(2);
    course.uiState = { projectionVersion: 4 };
    view.rerender(<StudentClassroomPage />);
    expect(lifecycle.mounts).toBe(2);
  });

  it("keeps personal learning mounted until optional projection is opened, and restores it on collapse", () => {
    course.uiState = { teacherResourceProjection: projection("optional") };
    render(<StudentClassroomPage />);
    expect(screen.getByText("个人学习播放器")).toBeTruthy();
    expect(screen.queryByText("教师投屏播放器")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "查看投屏" }));
    expect(screen.getByText("教师投屏播放器")).toBeTruthy();
    expect(screen.queryByText("个人学习播放器")).toBeNull();
    expect(lifecycle.unmounts).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "收起投屏" }));
    expect(screen.getByText("个人学习播放器")).toBeTruthy();
    expect(lifecycle.mounts).toBe(2);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "查看投屏" }));
  });

  it.each([true, false])("asks before following a new optional broadcast after joining the previous one (stop seen: %s)", (sawStop) => {
    const first = projection("optional");
    course.uiState = { teacherResourceProjection: first };
    const view = render(<StudentClassroomPage />);
    fireEvent.click(screen.getByRole("button", { name: "查看投屏" }));
    course.uiState = { teacherResourceProjection: { ...first, sceneId: "next-slide", version: 2 } };
    view.rerender(<StudentClassroomPage />);
    expect(screen.getByText("教师投屏播放器")).toBeTruthy();
    if (sawStop) {
      course.uiState = { teacherResourceProjection: null };
      view.rerender(<StudentClassroomPage />);
      expect(screen.getByText("个人学习播放器")).toBeTruthy();
    }
    course.uiState = { teacherResourceProjection: { ...first, startedAt: "2026-09-26T00:05:00Z" } };
    view.rerender(<StudentClassroomPage />);
    expect(screen.queryByText("教师投屏播放器")).toBeNull();
    expect(screen.getByText("个人学习播放器")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "查看投屏" }));
    expect(screen.getByText("教师投屏播放器")).toBeTruthy();
  });

  it("preserves uploaded resource projection and ignores teacher projection from a different stage", () => {
    course.uiState = { teacherResourceProjection: { ...projection("forced"), stageKey: "launch" } };
    const view = render(<StudentClassroomPage />);
    expect(screen.getByText("个人学习播放器")).toBeTruthy();
    course.resources = [{ id: "upload" }] as Course["resources"];
    course.uiState = { resourceProjection: { resourceId: "upload", title: "Uploaded resource", stageKey: "ai-learning", startedAt: "2026-09-26T00:00:00Z" } };
    view.rerender(<StudentClassroomPage />);
    expect(screen.getByText("上传资源投屏")).toBeTruthy();
    expect(screen.queryByText("个人学习播放器")).toBeNull();
  });

  it.each([false, true])("restores an entered student's project unless they voluntarily return for review (%s)", reviewing => {
    course.stages.push({ key: "make", label: "项目实践", description: "", view: "ai-collaboration" });
    course.content = {} as Course["content"];
    course.aiLearningClassroomId = "knowledge";
    course.earlyProjectAccess = { enabled: true, windowId: "window" };
    course.students = [{ id: "student", earlyProjectEntry: { windowId: "window", classroomId: "knowledge", enteredAt: "2026-11-09T01:00:00Z" } }] as Course["students"];
    if (reviewing) window.history.replaceState({}, "", "/#knowledge-review");
    render(<StudentClassroomPage />);
    if (reviewing) {
      expect(lifecycle.replace).not.toHaveBeenCalled();
      expect(screen.getByText("个人学习播放器")).toBeVisible();
    } else {
      expect(lifecycle.replace).toHaveBeenCalledWith("/student/ai-collaboration/course");
    }
  });
});
