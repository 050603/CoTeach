import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createRef, useImperativeHandle, type Ref } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Course } from "@/lib/session/types";
import { DEFAULT_PBL_RUBRIC, type PblEvaluationSnapshot } from "@/lib/evaluation/pbl-contract";
import { TeacherEvaluationWorkspace, TeacherPblEvaluation } from "./teacher-evaluation";
import type { EvaluationFormNavigation } from "./evaluation-form";

const mocks = vi.hoisted(() => ({ snapshot: undefined as PblEvaluationSnapshot | undefined, read: vi.fn(), command: vi.fn(), refresh: vi.fn(), form: vi.fn(), saveBeforeLeave: vi.fn() }));
vi.mock("./use-evaluation", () => ({ useEvaluation: (...args: unknown[]) => { mocks.read(...args); return { snapshot: mocks.snapshot, error: "", command: mocks.command, refresh: mocks.refresh }; } }));
vi.mock("./process-evaluation-panel", () => ({ ProcessEvaluationEntry: () => null }));
vi.mock("./evaluation-export", () => ({ EvaluationExport: () => <button>导出全班评价</button> }));
vi.mock("@/components/classroom/teacher-operation-details", () => ({ TeacherOperationDrawer: () => null }));
vi.mock("./evaluation-form", () => ({ EvaluationForm: (props: { navigationRef?: Ref<EvaluationFormNavigation>; participationId: string; command: (input: unknown) => Promise<unknown> }) => {
  useImperativeHandle(props.navigationRef, () => ({ saveBeforeLeave: mocks.saveBeforeLeave }), []);
  mocks.form(props);
  return <button type="button" onClick={() => void props.command({ action: "save", source: "teacher", participationId: props.participationId })}>保存目标评价</button>;
} }));
const course = { id: "course", status: "finished" } as Course;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.saveBeforeLeave.mockResolvedValue(true);
  mocks.snapshot = { contractVersion: 2, role: "teacher", instanceId: "course", stage: "reflection", canWrite: true, canConfigureRubric: false, canPublish: true,
    config: { version: 0, rubric: DEFAULT_PBL_RUBRIC, peerMode: "off", reviewsPerStudent: 2, anonymous: true },
    participants: ["first", "target"].map(id => ({ participationId: id, studentId: `student-${id}`, name: id === "first" ? "首位学生" : "目标学生", artifacts: [], selfEvaluation: null, peerEvaluations: [], teacherEvaluation: null, processReport: null, published: null })),
    assignments: [], completion: { total: 2, selfSubmitted: 0, peerAssigned: 0, peerSubmitted: 0, teacherSubmitted: 0, published: 0 } };
  mocks.command.mockImplementation(async () => mocks.snapshot);
});
afterEach(cleanup);
describe("teacher evaluation student scope", () => {
  it("opens the classroom overview without replacing the mounted draft form and keeps historical reads on demand", async () => {
    render(<TeacherEvaluationWorkspace course={course} />);
    expect(mocks.read).toHaveBeenCalledWith("course", true, "teacher", { polling: false });
    const before = screen.getByRole("button", { name: "保存目标评价" });
    fireEvent.click(screen.getByText("班级评价概况"));
    expect(await screen.findByRole("region", { name: "评价任务完成状态" })).toBeVisible();
    expect(screen.getByRole("button", { name: "尚无过程报告 2 人" })).toBeVisible();
    expect(screen.getByRole("button", { name: "保存目标评价" })).toBe(before);
    fireEvent.click(screen.getByText("班级评价概况"));
    expect(screen.getByRole("button", { name: "保存目标评价" })).toBe(before);
    expect(mocks.saveBeforeLeave).not.toHaveBeenCalled();
  });

  it("does not poll an individual historical dossier even when its classroom is still teaching", () => {
    render(<TeacherEvaluationWorkspace course={{ ...course, status: "teaching" }} participationId="target" />);
    expect(mocks.read).toHaveBeenCalledWith("course", true, "teacher", { polling: false });
    expect(screen.queryByText("班级评价概况")).not.toBeInTheDocument();
  });
  it("pins the requested student, scopes publication and reports successful changes", async () => {
    const changed = vi.fn();
    render(<TeacherEvaluationWorkspace course={course} participationId="target" onEvaluationChange={changed} />);
    expect(screen.getByText("目标学生")).toBeVisible();
    expect(screen.queryByText("首位学生")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("选择学生")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "评价设置与互评分配" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "导出全班评价" })).not.toBeInTheDocument();
    expect(mocks.form.mock.lastCall?.[0]).toMatchObject({ participationId: "target" });
    fireEvent.click(screen.getByRole("button", { name: "保存目标评价" }));
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByText("发布评价结果"));
    fireEvent.click(screen.getByRole("button", { name: "发布给当前学生" }));
    await waitFor(() => expect(mocks.command).toHaveBeenLastCalledWith({ action: "publish", participationIds: ["target"], includeTeacher: true, includeProcess: true }));
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
  });
  it("pins an edited next step to the one published report and keeps it out of batch publication", async () => {
    const target = mocks.snapshot!.participants[1];
    target.processReport = { schemaVersion: 2, id: "r2", generatedAt: "2026-11-05T00:00:00Z", summary: "第二版修改了控制条件", nextStep: "再做一次对照", dimensions: [] };
    render(<TeacherEvaluationWorkspace course={course} />);
    fireEvent.click(screen.getByText("发布评价结果"));
    fireEvent.click(screen.getByRole("checkbox", { name: "目标学生" }));
    const field = screen.getByLabelText(/目标学生的下一步行动/);
    expect(field).toHaveValue("再做一次对照");
    fireEvent.change(field, { target: { value: "先注明两次测试的水温" } });
    fireEvent.click(screen.getByRole("button", { name: "发布给已选 1 人" }));
    await waitFor(() => expect(mocks.command).toHaveBeenLastCalledWith(expect.objectContaining({ participationIds: ["target"], nextStep: "先注明两次测试的水温", reportId: "r2" })));
    fireEvent.click(screen.getByRole("checkbox", { name: "首位学生" }));
    expect(screen.queryByLabelText(/目标学生的下一步行动/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "发布给已选 2 人" }));
    await waitFor(() => expect(mocks.command).toHaveBeenLastCalledWith({ action: "publish", participationIds: ["target", "first"], includeTeacher: true, includeProcess: true }));
  });
  it("never falls back to a different student when the requested record is missing", () => {
    render(<TeacherEvaluationWorkspace course={course} participationId="missing" />);
    expect(screen.getByText("未找到该学生的评价档案")).toBeVisible();
    expect(mocks.form).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("发布评价结果"));
    expect(screen.getByRole("button", { name: "发布给当前学生" })).toBeDisabled();
  });
  it("does not carry an earlier student's pending publication status into a new dossier", async () => {
    let finish: (result: PblEvaluationSnapshot) => void = () => undefined;
    mocks.command.mockImplementationOnce(() => new Promise<PblEvaluationSnapshot>(resolve => { finish = resolve; }));
    const view = render(<TeacherEvaluationWorkspace course={course} participationId="target" />);
    fireEvent.click(screen.getByText("发布评价结果"));
    fireEvent.click(screen.getByRole("button", { name: "发布给当前学生" }));
    expect(screen.getByRole("button", { name: "发布给当前学生" })).toBeDisabled();
    view.rerender(<TeacherEvaluationWorkspace course={course} participationId="first" />);
    expect(screen.getByText("首位学生")).toBeVisible();
    fireEvent.click(screen.getByText("发布评价结果"));
    expect(screen.getByRole("button", { name: "发布给当前学生" })).toBeEnabled();
    finish(mocks.snapshot!);
    await waitFor(() => expect(mocks.form.mock.lastCall?.[0]).toMatchObject({ participationId: "first" }));
    expect(screen.queryByText(/已向 .* 位学生发布评价结果/)).not.toBeInTheDocument();
  });
  it("preserves the class-wide selection and settings outside a student dossier", async () => {
    render(<TeacherEvaluationWorkspace course={course} />);
    expect(screen.getByLabelText("选择学生")).toHaveValue("first");
    expect(screen.getByRole("button", { name: "评价设置与互评分配" })).toBeVisible();
    fireEvent.change(screen.getByLabelText("选择学生"), { target: { value: "target" } });
    await waitFor(() => expect(mocks.form.mock.lastCall?.[0]).toMatchObject({ participationId: "target" }));
  });

  it("keeps the current student selected until saving succeeds and allows retry after failure", async () => {
    let finish: (success: boolean) => void = () => undefined;
    mocks.saveBeforeLeave.mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve; }));
    render(<TeacherEvaluationWorkspace course={course} />);
    fireEvent.click(screen.getByRole("button", { name: "下一位" }));
    expect(screen.getByLabelText("选择学生")).toHaveValue("first");
    expect(screen.getByRole("button", { name: "下一位" })).toBeDisabled();
    await act(async () => { finish(false); });
    expect(screen.getByRole("alert")).toHaveTextContent("当前评价尚未保存");
    expect(screen.getByLabelText("选择学生")).toHaveValue("first");
    fireEvent.click(screen.getByRole("button", { name: "下一位" }));
    await waitFor(() => expect(screen.getByLabelText("选择学生")).toHaveValue("target"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("filters publication candidates without changing the student currently being evaluated", () => {
    mocks.snapshot!.participants[1].processReport = { id: "new-report", generatedAt: "2026-10-28T00:00:00Z", summary: "新的过程证据", dimensions: [] };
    render(<TeacherEvaluationWorkspace course={course} />);
    fireEvent.change(screen.getByLabelText("评价进度筛选"), { target: { value: "publishable" } });
    const queue = screen.getByRole("complementary", { name: "评价学生队列" });
    expect(within(queue).queryByText("首位学生")).toBeNull();
    expect(within(queue).getByText("目标学生")).toBeTruthy();
    expect(screen.getByLabelText("选择学生")).toHaveValue("first");
    expect(mocks.form.mock.lastCall?.[0]).toMatchObject({ participationId: "first" });
  });

  it("keeps the selected student mounted while switching between teacher work and presentation instructions", async () => {
    const view = render(<TeacherPblEvaluation course={course} presentation="workspace" />);
    fireEvent.change(screen.getByLabelText("选择学生"), { target: { value: "target" } });
    await waitFor(() => expect(screen.getByLabelText("选择学生")).toHaveValue("target"));
    const selector = screen.getByLabelText("选择学生");
    view.rerender(<TeacherPblEvaluation course={course} presentation="teaching" />);
    expect(selector).not.toBeVisible();
    view.rerender(<TeacherPblEvaluation course={course} presentation="workspace" />);
    expect(screen.getByLabelText("选择学生")).toBe(selector);
    expect(selector).toHaveValue("target");
  });

  it("exposes the current form's pending save and failure to classroom navigation, including while instructions are visible", async () => {
    const navigation = createRef<EvaluationFormNavigation>();
    let finish: (success: boolean) => void = () => undefined;
    mocks.saveBeforeLeave.mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve; }));
    const view = render(<TeacherPblEvaluation course={course} navigationRef={navigation} />);
    let completed = false;
    const leaving = navigation.current!.saveBeforeLeave().then(saved => { completed = true; return saved; });
    expect(mocks.saveBeforeLeave).toHaveBeenCalledTimes(1);
    expect(completed).toBe(false);
    await act(async () => { finish(false); expect(await leaving).toBe(false); });
    expect(screen.getByLabelText("选择学生")).toHaveValue("first");

    view.rerender(<TeacherPblEvaluation course={course} presentation="teaching" navigationRef={navigation} />);
    expect(screen.getByLabelText("选择学生")).not.toBeVisible();
    await expect(navigation.current!.saveBeforeLeave()).resolves.toBe(true);
    expect(mocks.saveBeforeLeave).toHaveBeenCalledTimes(2);
  });
});
