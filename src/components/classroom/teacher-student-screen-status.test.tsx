import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Course } from "@/lib/session/types";
import type { useShowcasePresentation } from "@/hooks/use-showcase-presentation";
import { TeacherStudentScreenStatus } from "./teacher-student-screen-status";

const mocks = vi.hoisted(() => ({ setUiState: vi.fn(), flushSaves: vi.fn(), fetch: vi.fn() }));
vi.mock("@/lib/session/store", () => ({ useSession: () => mocks }));
vi.mock("@/lib/browser/bounded-fetch", () => ({ boundedFetch: mocks.fetch }));
vi.mock("@/lib/realtime/projection-controller", () => ({ ownsProjection: (state: { projectionController?: { clientId: string } }) => state?.projectionController?.clientId === "mine" }));
const course = { id: "course", status: "teaching", uiState: { projectionVersion: 3, projectionController: { clientId: "mine" }, teacherResourceProjection: { title: "观察证据", sceneId: "slide" } } } as Course;
const showcase = { data: undefined, needsTakeover: false, runAction: vi.fn() } as unknown as ReturnType<typeof useShowcasePresentation>;

describe("student screen status", () => {
  beforeEach(() => { vi.clearAllMocks(); mocks.flushSaves.mockResolvedValue(true); });
  it("keeps the shared screen visible and returns to its local view without writing", () => {
    const onReveal = vi.fn();
    render(<TeacherStudentScreenStatus course={course} showcase={showcase} onReveal={onReveal} />);
    expect(screen.getByText("学生正在看：观察证据")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "查看画面" }));
    expect(onReveal).toHaveBeenCalledWith("courseware");
    expect(mocks.setUiState).not.toHaveBeenCalled();
  });
  it("confirms stopped projection with the authoritative version", async () => {
    mocks.fetch.mockResolvedValue(new Response(JSON.stringify({ courseId: "course", projectionVersion: 4, resourceProjection: null, teacherResourceProjection: null })));
    render(<TeacherStudentScreenStatus course={course} showcase={showcase} onReveal={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "停止学生投屏" }));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText("正在确认学生画面…")).not.toBeInTheDocument());
    expect(mocks.setUiState).toHaveBeenCalledWith("course", { resourceProjection: null, teacherResourceProjection: null });
  });
  it("shows a persistent stop failure and respects another window's control", async () => {
    mocks.flushSaves.mockResolvedValue(false);
    const view = render(<TeacherStudentScreenStatus course={course} showcase={showcase} onReveal={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "停止学生投屏" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("停止投屏尚未保存");
    view.rerender(<TeacherStudentScreenStatus course={{ ...course, uiState: { ...course.uiState, projectionController: { clientId: "other", teacherId: "teacher" } } }} showcase={showcase} onReveal={vi.fn()} />);
    expect(screen.getByRole("button", { name: "重试停止" })).toBeDisabled();
  });
  it("retries only the receipt after a successful stop releases control", async () => {
    mocks.fetch.mockRejectedValueOnce(new Error("状态读取失败"));
    const view = render(<TeacherStudentScreenStatus course={course} showcase={showcase} onReveal={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "停止学生投屏" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("状态读取失败");
    view.rerender(<TeacherStudentScreenStatus course={{ ...course, uiState: { projectionVersion: 4, projectionController: null, resourceProjection: null, teacherResourceProjection: null } }} showcase={showcase} onReveal={vi.fn()} />);
    mocks.fetch.mockResolvedValueOnce(new Response(JSON.stringify({ courseId: "course", projectionVersion: 4, resourceProjection: null, teacherResourceProjection: null })));
    fireEvent.click(screen.getByRole("button", { name: "重新确认" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(screen.queryByLabelText("学生画面")).not.toBeInTheDocument();
    expect(mocks.setUiState).toHaveBeenCalledOnce();
  });
});
