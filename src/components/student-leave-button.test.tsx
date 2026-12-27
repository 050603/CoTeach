import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerStudentPlaybackExit } from "@/lib/browser/student-playback-exit";
import { DEFAULT_STAGES, type Course } from "@/lib/session/types";

const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
  leaveClass: vi.fn(),
  fetch: vi.fn(),
  joinedCourseId: "classroom-1" as string | undefined,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/student/classroom/classroom-1",
  useRouter: () => ({ replace: mocks.replace }),
}));
vi.mock("@/lib/session/store", () => ({
  useSession: () => ({
    courses: [],
    user: { role: "student", name: "学生" },
    studentId: "student-1",
    studentName: "学生",
    joinedCourseId: mocks.joinedCourseId,
    leaveClass: mocks.leaveClass,
    saveState: "saved",
  }),
}));

import { DashboardShell } from "./dashboard-shell";
import { StudentLeaveButton } from "./student-leave-button";

describe("student classroom exit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.joinedCourseId = "classroom-1";
    mocks.fetch.mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", mocks.fetch);
    localStorage.clear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("returns to the classroom's course directory without logging out or clearing student identity", () => {
    const course = {
      id: "classroom-1", stages: DEFAULT_STAGES, currentStageIndex: 0,
      content: {}, uiState: {}, platformContext: { offeringId: "offering/1" },
    } as Course;
    render(<DashboardShell role="student" studentClassroomCourse={course}>课堂</DashboardShell>);

    fireEvent.click(screen.getByRole("button", { name: "离开课堂" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("离开后将返回课程目录");
    fireEvent.click(screen.getByRole("button", { name: "确认离开" }));

    expect(mocks.replace).toHaveBeenCalledWith("/student/courses/offering%2F1");
    expect(mocks.leaveClass).not.toHaveBeenCalled();
    expect(mocks.fetch.mock.calls.map(([url]) => url)).toEqual(["/api/courses/classroom-1/presence"]);
    expect(mocks.fetch).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ method: "DELETE", keepalive: true }));
  });

  it.each(["saved", "offline"])("gives playback a bounded chance to save before student logout (%s)", async result => {
    vi.useFakeTimers();
    let finish!: () => void;
    const save = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const unregister = registerStudentPlaybackExit(save);
    mocks.fetch.mockResolvedValue(new Response("{}", { status: 500 }));
    try {
      render(<DashboardShell role="student">课堂</DashboardShell>);
      fireEvent.click(screen.getByRole("button", { name: "个人信息" }));
      fireEvent.click(screen.getByRole("button", { name: "退出登录" }));
      expect(save).toHaveBeenCalledOnce();
      expect(mocks.fetch).not.toHaveBeenCalled();
      if (result === "saved") await act(async () => { finish(); });
      else await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
      expect(mocks.fetch).toHaveBeenCalledWith("/api/auth/logout", expect.objectContaining({ method: "POST" }));
    } finally {
      unregister();
      vi.useRealTimers();
    }
  });

  it("continues learning when the student cancels leaving", () => {
    render(<StudentLeaveButton redirectTo="/student/courses/offering-1" />);
    fireEvent.click(screen.getByRole("button", { name: "离开课堂" }));
    fireEvent.click(screen.getByRole("button", { name: "继续学习" }));
    expect(mocks.replace).not.toHaveBeenCalled();
    expect(mocks.leaveClass).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("returns immediately even when the presence request is still pending", () => {
    const save = vi.fn(async () => {});
    const unregister = registerStudentPlaybackExit(save);
    mocks.fetch.mockReturnValue(new Promise(() => {}));
    render(<StudentLeaveButton redirectTo="/student/courses/offering-1" />);
    fireEvent.click(screen.getByRole("button", { name: "离开课堂" }));
    fireEvent.click(screen.getByRole("button", { name: "确认离开" }));
    unregister();
    expect(save).toHaveBeenCalledBefore(mocks.replace);
    expect(mocks.replace).toHaveBeenCalledWith("/student/courses/offering-1");
  });

  it("falls back to the student course space for a legacy classroom without an offering", () => {
    mocks.joinedCourseId = undefined;
    const course = { stages: DEFAULT_STAGES, currentStageIndex: 0, content: {}, uiState: {} } as Course;
    render(<DashboardShell role="student" studentClassroomCourse={course}>课堂</DashboardShell>);
    fireEvent.click(screen.getByRole("button", { name: "离开课堂" }));
    fireEvent.click(screen.getByRole("button", { name: "确认离开" }));
    expect(mocks.replace).toHaveBeenCalledWith("/student");
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.leaveClass).not.toHaveBeenCalled();
  });
});
