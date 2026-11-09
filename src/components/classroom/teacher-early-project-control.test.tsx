import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_STAGES, type Course } from "@/lib/session/types";
import { TeacherEarlyProjectControl } from "./teacher-early-project-control";

const mocks = vi.hoisted(() => ({ refresh: vi.fn(), fetch: vi.fn() }));
vi.mock("@/lib/session/store", () => ({ useSession: () => ({ refresh: mocks.refresh }) }));
const at = "2026-11-09T00:00:00Z";
const course = (): Course => ({ id: "course", status: "teaching", stages: DEFAULT_STAGES, currentStageIndex: 1,
  earlyProjectAccess: { enabled: false, windowId: "window" }, students: [], aiLearningClassroomId: "lecture", content: {},
} as unknown as Course);

describe("teacher early project controls", () => {
  beforeEach(() => { vi.resetAllMocks(); vi.stubGlobal("fetch", mocks.fetch); });

  it("uses one bottom-bar entry and saves a concrete toggle through the teacher endpoint", async () => {
    let enabled = false;
    mocks.fetch.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") enabled = JSON.parse(String(init.body)).enabled;
      return Response.json({ access: { enabled, windowId: "window" }, students: [], enteredCount: 0, eligibleCount: 1 });
    });
    render(<TeacherEarlyProjectControl course={course()} />);
    fireEvent.click(screen.getByRole("button", { name: /提前项目/ }));
    expect(await screen.findByText("已完成学习 1 人")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "开启" }));
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledWith("teacher"));
    expect(await screen.findByRole("button", { name: "关闭" })).toBeEnabled();
    expect(mocks.fetch).toHaveBeenCalledWith("/api/courses/course/early-project-access", expect.objectContaining({
      method: "POST", body: JSON.stringify({ enabled: true }), headers: expect.objectContaining({ "X-OpenPBL-Role": "teacher" }),
    }));
  });

  it("keeps the switch locked after the first student enters and shows saved project evidence", async () => {
    const saved = course();
    saved.earlyProjectAccess = { enabled: true, windowId: "window", lockedAt: at };
    saved.students = [{ id: "student", name: "小林", joinedAt: at, stageProgress: {}, earlyProjectEntry: { windowId: "window", enteredAt: at, classroomId: "lecture" } }];
    saved.submissions = [{ studentId: "student", stageKey: "make", type: "document", content: "<p>草稿</p>" }] as Course["submissions"];
    mocks.fetch.mockResolvedValue(Response.json({ access: saved.earlyProjectAccess, enteredCount: 1, eligibleCount: 1,
      students: [{ id: "student", name: "小林", entered: true, eligible: true, progress: 100 }] }));
    render(<TeacherEarlyProjectControl course={saved} />);
    fireEvent.click(screen.getByRole("button", { name: /提前项目.*1 人/ }));
    expect(await screen.findByText("小林")).toBeInTheDocument();
    expect(screen.getByText("草稿已保存")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "关闭" })).toBeDisabled();
  });

  it("does not expose the control outside the second-to-third-stage boundary", () => {
    const saved = course(); saved.currentStageIndex = 2;
    render(<TeacherEarlyProjectControl course={saved} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});
