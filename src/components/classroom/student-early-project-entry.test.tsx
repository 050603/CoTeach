import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Course } from "@/lib/session/types";
import { StudentEarlyProjectEntry } from "./student-early-project-entry";

const state = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn<() => Promise<void>>() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: state.push }) }));
vi.mock("@/lib/session/store", () => ({ useSession: () => ({ refresh: state.refresh }) }));

function classroom(): Course {
  return {
    id: "course-1", status: "teaching", currentStageIndex: 1,
    stages: [{ key: "launch" }, { key: "ai-learning" }, { key: "make" }, { key: "showcase" }, { key: "reflection" }],
    students: [{ id: "student-1" }], aiLearningClassroomId: "knowledge-1",
    earlyProjectAccess: { enabled: true, windowId: "window-1" },
    content: { knowledgeLectureSections: [{ id: "section-1", quizOutlineId: "quiz-1" }] },
    aiLearningProgress: { "student-1": {
      studentId: "student-1", classroomId: "knowledge-1", completionModelVersion: 2, totalScenes: 2,
      completedScenes: ["slide-1", "quiz-1"],
      knowledgeLectureAttempts: [{ sectionId: "section-1", quizOutlineId: "quiz-1", submittedAt: "2026-11-09T01:00:00Z", score: 0, gradingStatus: "pending" }],
    } },
  } as unknown as Course;
}
beforeEach(() => {
  state.push.mockReset();
  state.refresh.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ access: { enabled: true, windowId: "window-1" }, entry: { windowId: "window-1" } })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("completion report early project entry", () => {
  it("stays hidden unless the teacher enables early practice in knowledge learning", () => {
    const course = classroom();
    course.earlyProjectAccess = undefined;
    const view = render(<StudentEarlyProjectEntry course={course} studentId="student-1" />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(state.refresh).not.toHaveBeenCalled();
    course.earlyProjectAccess = { enabled: true, windowId: "window-1" };
    course.currentStageIndex = 0;
    view.rerender(<StudentEarlyProjectEntry course={course} studentId="student-1" />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("requires saved completion and quizzes while allowing zero scores and pending grading", () => {
    const course = classroom();
    const progress = course.aiLearningProgress!["student-1"];
    const complete = progress.completedScenes;
    progress.completedScenes = ["slide-1"];
    const view = render(<StudentEarlyProjectEntry course={course} studentId="student-1" />);
    expect(screen.getByRole("button", { name: "提前开始项目" })).toBeDisabled();
    progress.completedScenes = complete;
    const attempts = progress.knowledgeLectureAttempts;
    progress.knowledgeLectureAttempts = [];
    view.rerender(<StudentEarlyProjectEntry course={course} studentId="student-1" />);
    expect(screen.getByRole("button", { name: "提前开始项目" })).toBeDisabled();
    progress.knowledgeLectureAttempts = attempts;
    view.rerender(<StudentEarlyProjectEntry course={course} studentId="student-1" />);
    expect(screen.getByRole("button", { name: "提前开始项目" })).toBeEnabled();
  });

  it("waits for the authoritative personal entry before navigating after admission", async () => {
    const course = classroom();
    const view = render(<StudentEarlyProjectEntry course={course} studentId="student-1" />);
    fireEvent.click(screen.getByRole("button", { name: "提前开始项目" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "同步后进入项目" })).toBeEnabled());
    expect(fetch).toHaveBeenCalledWith("/api/courses/course-1/early-project-access/enter", expect.objectContaining({
      method: "POST", headers: { "Content-Type": "application/json", "X-OpenPBL-Role": "student" }, body: JSON.stringify({ windowId: "window-1" }),
    }));
    expect(state.refresh).toHaveBeenCalledWith("student");
    expect(state.push).not.toHaveBeenCalled();
    expect(course.currentStageIndex).toBe(1);
    course.students[0].earlyProjectEntry = { windowId: "window-1", classroomId: "knowledge-1", enteredAt: "2026-11-09T01:01:00Z" };
    view.rerender(<StudentEarlyProjectEntry course={course} studentId="student-1" />);
    await waitFor(() => expect(state.push).toHaveBeenCalledWith("/student/ai-collaboration/course-1"));
  });

  it("keeps the report available after rejection and can resume an existing entry", async () => {
    const course = classroom();
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ message: "教师已切换阶段，请重新进入课堂。" }, { status: 409 }));
    const view = render(<StudentEarlyProjectEntry course={course} studentId="student-1" />);
    fireEvent.click(screen.getByRole("button", { name: "提前开始项目" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("教师已切换阶段"));
    expect(state.push).not.toHaveBeenCalled();
    course.students[0].earlyProjectEntry = { windowId: "window-1", classroomId: "knowledge-1", enteredAt: "2026-11-09T01:01:00Z" };
    view.rerender(<StudentEarlyProjectEntry course={course} studentId="student-1" />);
    fireEvent.click(screen.getByRole("button", { name: "继续项目实践" }));
    expect(state.push).toHaveBeenCalledWith("/student/ai-collaboration/course-1");
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each(["confirmed", "pending"] as const)("admits the new window again when the previous %s admission was not synchronized", async priorAdmission => {
    const course = classroom();
    let resolvePrevious!: (response: Response) => void;
    const previousResponse = Response.json({ access: { enabled: true, windowId: "window-1" }, entry: { windowId: "window-1" } });
    vi.mocked(fetch)
      .mockReturnValueOnce(priorAdmission === "pending" ? new Promise<Response>(resolve => { resolvePrevious = resolve; }) : Promise.resolve(previousResponse))
      .mockResolvedValueOnce(Response.json({ access: { enabled: true, windowId: "window-2" }, entry: { windowId: "window-2" } }));
    const view = render(<StudentEarlyProjectEntry course={course} studentId="student-1" />);
    fireEvent.click(screen.getByRole("button", { name: "提前开始项目" }));
    if (priorAdmission === "confirmed") {
      await waitFor(() => expect(screen.getByRole("button", { name: "同步后进入项目" })).toBeEnabled());
    } else {
      await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    }
    expect(state.push).not.toHaveBeenCalled();

    // A fast teacher 2 -> 3 -> 2 cycle can arrive as one final snapshot,
    // leaving this report mounted while its previous admission becomes stale.
    course.earlyProjectAccess = { enabled: true, windowId: "window-2" };
    course.students[0].earlyProjectEntry = { windowId: "window-1", classroomId: "knowledge-1", enteredAt: "2026-11-09T01:01:00Z" };
    view.rerender(<StudentEarlyProjectEntry course={course} studentId="student-1" />);
    if (priorAdmission === "pending") await act(async () => { resolvePrevious(previousResponse); });
    await waitFor(() => expect(screen.getByRole("button", { name: "提前开始项目" })).toBeEnabled());
    expect(state.push).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "同步后进入项目" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "提前开始项目" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "同步后进入项目" })).toBeEnabled());
    expect(vi.mocked(fetch).mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { windowId: "window-1" }, { windowId: "window-2" },
    ]);
    expect(state.push).not.toHaveBeenCalled();
    course.students[0].earlyProjectEntry = { windowId: "window-2", classroomId: "knowledge-1", enteredAt: "2026-11-09T01:02:00Z" };
    view.rerender(<StudentEarlyProjectEntry course={course} studentId="student-1" />);
    await waitFor(() => expect(state.push).toHaveBeenCalledWith("/student/ai-collaboration/course-1"));
  });
});
