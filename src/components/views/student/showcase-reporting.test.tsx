import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Course } from "@/lib/session/types";
import type { ShowcaseData, ShowcaseQueueItem } from "@/lib/showcase/types";
import { getStagesForSystemMode } from "@/lib/system-mode";

type MockState = { loading: boolean; error?: string; data: ShowcaseData; reload?: () => Promise<void> };

const mocks = vi.hoisted(() => ({ state: undefined as MockState | undefined, runAction: vi.fn() }));

vi.mock("@/hooks/use-showcase-presentation", () => ({ useShowcasePresentation: () => ({ ...mocks.state, runAction: mocks.runAction }) }));
vi.mock("@/lib/session/store", () => ({ useSession: () => ({ studentId: "s1", studentName: "小林" }) }));
vi.mock("@/components/showcase/showcase-artifact-viewer", () => ({
  ShowcaseArtifactViewer: ({ artifact, displayMode }: { artifact: { versionId: string }; displayMode?: string }) => (
    <div data-display-mode={displayMode} data-testid="artifact-viewer" data-version-id={artifact.versionId} />
  ),
}));

import { NewShowcaseStudentView } from "./showcase-reporting";

const now = "2026-09-05T10:00:00.000Z";
const artifact = { kind: "document" as const, versionId: "a1", title: "校园节水方案", sequence: 1, submittedAt: now, displayModes: ["continuous" as const] };
const pdfArtifact = { kind: "pdf" as const, versionId: "pdf-1", title: "节水成果汇报演示稿.pdf", sequence: 2, submittedAt: now, displayModes: ["continuous" as const, "slides" as const], mimeType: "application/pdf" };
const course: Course = {
  id: "course-1", name: "测试课", subject: "科学", grade: "六年级", hours: 2, summary: "", drivingQuestion: "", status: "teaching",
  stages: getStagesForSystemMode("new"), currentStageIndex: 3,
  students: [{ id: "s1", name: "小林", joinedAt: now, stageProgress: {} }],
  content: { pblOutline: "", knowledgePoints: [], lessonOutline: [], evaluationPlan: { dimensions: [], overallRubric: "" } },
  createdAt: now, updatedAt: now,
};

function state(): MockState {
  const mine: ShowcaseQueueItem = { studentId: "s1", studentName: "小林", position: 1, status: "called", artifacts: [artifact], primaryArtifactTitle: artifact.title };
  return {
    loading: false,
    error: undefined,
    data: { courseId: "course-1", stageKey: "showcase", students: [], ownArtifacts: [artifact], activePresentation: null, presentations: [], queue: [mine], minutesPerStudent: 5, currentQueueItem: mine, nextQueueItem: null },
  };
}

describe("NewShowcaseStudentView", () => {
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.state = state();
    mocks.runAction.mockResolvedValue(state().data);
  });

  it("keeps the callout with the controls and opens the full queue only on request", () => {
    render(<NewShowcaseStudentView course={course} />);
    const status = screen.getByRole("region", { name: "当前汇报状态" });
    expect(status.textContent).toContain("轮到你汇报，请到讲台准备");
    expect(status.textContent).toContain("当前：小林");
    expect(status.getAttribute("data-my-turn")).toBe("true");
    expect(within(screen.getByRole("complementary", { name: "汇报操作" })).getByRole("region", { name: "当前汇报状态" })).toBe(status);
    expect(screen.queryByRole("region", { name: "汇报顺序" })).toBeNull();
    const queueButton = screen.getByRole("button", { name: "汇报顺序 · 1 人" });
    queueButton.focus();
    fireEvent.click(queueButton);
    const queue = within(screen.getByRole("complementary", { name: "汇报操作" })).getByRole("region", { name: "汇报顺序" });
    expect(queue.textContent).toContain("小林 · 我");
    expect(queueButton.getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByRole("dialog", { name: "汇报顺序" })).toBeNull();
    fireEvent.click(queueButton);
    expect(queueButton.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("region", { name: "汇报顺序" })).toBeNull();
    expect(document.activeElement).toBe(queueButton);
    expect(screen.queryByRole("button", { name: /申请.*投屏|发起.*投屏/ })).toBeNull();
    expect(mocks.runAction).not.toHaveBeenCalled();
  });

  it("defers the class roster until it is opened and keeps its expanded state after hiding", () => {
    const snapshot = state();
    snapshot.data.queue = Array.from({ length: 80 }, (_, index) => ({
      ...snapshot.data.queue[0], position: index + 1, studentId: `s${index + 1}`, studentName: `汇报学生${index + 1}`,
    }));
    mocks.state = snapshot;
    render(<NewShowcaseStudentView course={course} />);
    const toggle = screen.getByRole("button", { name: "汇报顺序 · 80 人" });
    const roster = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(roster.childElementCount).toBe(0);
    fireEvent.click(toggle);
    expect(within(roster).getAllByText(/^汇报学生\d+/)).toHaveLength(80);
    fireEvent.click(within(roster).getByText(/查看完整汇报流程/));
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(roster.querySelector("details")?.open).toBe(true);
  });

  it("groups upload and material selection beside the document", () => {
    render(<NewShowcaseStudentView course={course} />);
    const status = screen.getByRole("region", { name: "当前汇报状态" });
    expect(status.textContent).toContain("下一位：待安排");
    const controls = within(screen.getByRole("complementary", { name: "汇报操作" }));
    expect(controls.getByText("上传材料")).toBeTruthy();
    expect(controls.getByRole("button", { name: "选择主汇报资料" })).toBeTruthy();
    expect(screen.queryByText("成果准备区")).toBeNull();
    expect(within(screen.getByRole("region", { name: "我的汇报材料" })).getByTestId("artifact-viewer")).toBeTruthy();
  });

  it("switches between the main document and a PDF presentation preview", () => {
    const withPdf = state();
    withPdf.data = {
      ...withPdf.data,
      ownArtifacts: [artifact, pdfArtifact],
      queue: [{ ...withPdf.data.queue[0], artifacts: [artifact, pdfArtifact] }],
    };
    mocks.state = withPdf;
    render(<NewShowcaseStudentView course={course} />);

    fireEvent.click(screen.getByRole("button", { name: "选择主汇报资料" }));
    fireEvent.click(screen.getByRole("option", { name: /节水成果汇报演示稿/ }));
    expect(screen.getByTestId("artifact-viewer").getAttribute("data-version-id")).toBe("pdf-1");
    expect(screen.getByTestId("artifact-viewer").getAttribute("data-display-mode")).toBe("continuous");

    fireEvent.click(screen.getByRole("button", { name: "逐页演示" }));
    expect(screen.getByTestId("artifact-viewer").getAttribute("data-display-mode")).toBe("slides");
    expect(screen.getByRole("button", { name: "选择主汇报资料" }).textContent).toContain("节水成果汇报演示稿");
  });

  it("filters long material lists and returns focus after selecting one", () => {
    const withPdf = state();
    withPdf.data = { ...withPdf.data, ownArtifacts: [artifact, pdfArtifact] };
    mocks.state = withPdf;
    render(<NewShowcaseStudentView course={course} />);
    const picker = screen.getByRole("button", { name: "选择主汇报资料" });
    fireEvent.click(picker);
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索材料" }), { target: { value: "演示稿" } });
    expect(screen.getAllByRole("option")).toHaveLength(1);
    fireEvent.click(screen.getByRole("option", { name: /节水成果汇报演示稿/ }));
    expect(document.activeElement).toBe(picker);
    expect(screen.getByTestId("artifact-viewer").getAttribute("data-version-id")).toBe("pdf-1");
  });

  it("keeps the selected material after a new upload changes list order", async () => {
    const initial = state();
    const added = { ...pdfArtifact, versionId: "new-pdf", title: "新上传成果.pdf", sequence: 3 };
    initial.data = { ...initial.data, ownArtifacts: [artifact, pdfArtifact] };
    initial.reload = async () => { mocks.state = { ...initial, data: { ...initial.data, ownArtifacts: [added, artifact, pdfArtifact] } }; };
    mocks.state = initial;
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => Response.json({ sequence: 3, versionId: "new-pdf", uploadId: "uploaded-pdf" }, { status: 201 })));
    const view = render(<NewShowcaseStudentView course={course} />);
    fireEvent.click(screen.getByRole("button", { name: "选择主汇报资料" }));
    fireEvent.click(screen.getByRole("option", { name: /节水成果汇报演示稿/ }));
    const input = screen.getByText("上传材料").closest("label")?.querySelector("input[type=file]");
    expect(input).toBeTruthy();
    fireEvent.change(input!, { target: { files: [new File(["sample"], "新上传成果.pdf", { type: "application/pdf" })] } });
    await waitFor(() => expect(mocks.state?.data.ownArtifacts[0]?.versionId).toBe("new-pdf"));
    view.rerender(<NewShowcaseStudentView course={course} />);
    expect(screen.getByTestId("artifact-viewer").getAttribute("data-version-id")).toBe("pdf-1");
  });

  it("shows submitted work as awaiting teacher selection", () => {
    const submitted = state();
    submitted.data = { ...submitted.data, queue: [], currentQueueItem: null, queueConfig: { schemaVersion: 2, selectionMode: "teacher-selected", selectedStudentIds: [], orderedStudentIds: [], minutesPerStudent: 5, presentationSec: 180, discussionSec: 60, transitionSec: 20, updatedAt: now } };
    mocks.state = submitted;
    render(<NewShowcaseStudentView course={course} />);
    expect(screen.getByRole("region", { name: "当前汇报状态" }).textContent).toContain("作品已提交，等待教师选择");
    fireEvent.click(screen.getByRole("button", { name: "汇报顺序 · 0 人" }));
    expect(screen.getByRole("region", { name: "汇报顺序" }).textContent).not.toContain("成果未就绪");
    expect(screen.getByText("查看完整汇报流程 · 第 2/5 步")).toBeTruthy();
  });

  it("does not describe missing materials as uploaded", () => {
    mocks.state = { ...state(), data: { ...state().data, ownArtifacts: [], queue: [], currentQueueItem: null } };
    render(<NewShowcaseStudentView course={course} />);
    expect(screen.getByRole("region", { name: "当前汇报状态" }).textContent).toContain("请先上传汇报材料");
    fireEvent.click(screen.getByRole("button", { name: "汇报顺序 · 0 人" }));
    fireEvent.click(screen.getByText("查看完整汇报流程 · 第 1/5 步"));
    expect(screen.queryByText("材料已上传")).toBeNull();
    expect(within(screen.getByRole("list", { name: "汇报流程" })).getByText("上传材料")).toBeTruthy();
  });

  it("updates next-student and called status without changing the selected work", () => {
    const waiting = { ...state().data.queue[0], position: 2, status: "waiting" as const };
    const current = { ...waiting, studentId: "s2", studentName: "小周", position: 1, status: "presenting" as const };
    mocks.state = { ...state(), data: { ...state().data, queue: [current, waiting], currentQueueItem: current, nextQueueItem: waiting } };
    const view = render(<NewShowcaseStudentView course={course} />);
    expect(screen.getByRole("region", { name: "当前汇报状态" }).textContent).toContain("下一位是你，请准备汇报");
    expect(screen.getByTestId("artifact-viewer").getAttribute("data-version-id")).toBe("a1");
    mocks.state = state();
    view.rerender(<NewShowcaseStudentView course={course} />);
    expect(screen.getByRole("region", { name: "当前汇报状态" }).textContent).toContain("轮到你汇报");
    expect(screen.getByTestId("artifact-viewer").getAttribute("data-version-id")).toBe("a1");
  });

  it("treats a legacy evaluation as completed without a classroom evaluation step", () => {
    const evaluation = { ...state().data.queue[0], status: "evaluating" as const };
    mocks.state = { ...state(), data: { ...state().data, queue: [evaluation], currentQueueItem: evaluation, presentations: [{ id: "p1", courseId: "course-1", groupId: "g1", studentId: "s1", artifactKind: "document" as const, artifactVersionId: "a1", artifactTitle: artifact.title, displayMode: "continuous" as const, status: "evaluating" as const, revision: 2, requestedAt: now, endedAt: now, updatedAt: now }] } };
    render(<NewShowcaseStudentView course={course} />);
    expect(screen.getByText("本次汇报已完成")).toBeTruthy();
    expect(screen.queryByText(/教师正在进行.*点评/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "汇报顺序 · 1 人" }));
    fireEvent.click(screen.getByText("查看完整汇报流程 · 第 5/5 步"));
    expect(screen.getByRole("list", { name: "汇报流程" }).children).toHaveLength(5);
  });
});
