import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useImperativeHandle, type Ref } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Course } from "@/lib/session/types";
import { DEFAULT_PBL_RUBRIC, type PblEvaluationSnapshot, type PblProcessReport } from "@/lib/evaluation/pbl-contract";
import { StudentPblEvaluation } from "./student-evaluation";
import type { EvaluationFormNavigation } from "./evaluation-form";

const mocks = vi.hoisted(() => ({ hook: vi.fn(), saveBeforeLeave: vi.fn() }));
vi.mock("./use-evaluation", () => ({ useEvaluation: mocks.hook }));
vi.mock("./evaluation-form", () => ({ EvaluationForm: ({ source, navigationRef }: { source: string; navigationRef?: Ref<EvaluationFormNavigation> }) => {
  useImperativeHandle(navigationRef, () => ({ saveBeforeLeave: mocks.saveBeforeLeave }), []);
  return <div>表单：{source}</div>;
} }));
vi.mock("@/components/teacher/rich-document-preview", () => ({ RichDocumentPreview: () => <div>作品正文</div> }));
const report = (summary: string): PblProcessReport => ({ id: summary, generatedAt: "2026-10-25T00:00:00Z", summary, dimensions: [{ id: "ai", name: "AI 协作与自主判断", judgment: "未使用 AI", score: null, evidence: [], gaps: ["未发现 AI 协作记录"], suggestion: "继续通过作品与解释展示独立思考" }] });
function data(): PblEvaluationSnapshot { return { contractVersion: 2, role: "student", instanceId: "class", stage: "reflection", canWrite: true, canConfigureRubric: false, canPublish: false, config: { version: 0, rubric: DEFAULT_PBL_RUBRIC, peerMode: "off", reviewsPerStudent: 2, anonymous: true }, participants: [{ participationId: "p1", studentId: "s1", name: "小明", artifacts: [], selfEvaluation: null, peerEvaluations: [], teacherEvaluation: null, processReport: report("仅教师可见的后续修订"), published: { at: "2026-10-25T00:00:00Z", teacherEvaluation: null, processReport: report("已发布的过程反馈") } }], assignments: [], completion: { total: 1, selfSubmitted: 0, peerAssigned: 0, peerSubmitted: 0, teacherSubmitted: 0, published: 1 } }; }
describe("student evaluation results", () => {
  beforeEach(() => { sessionStorage.clear(); mocks.saveBeforeLeave.mockReset().mockResolvedValue(true); });
  it("shows the published process snapshot and does not replace it with a newer private report", async () => {
    mocks.hook.mockReturnValue({ snapshot: data(), refresh: vi.fn(), command: vi.fn() });
    render(<StudentPblEvaluation course={{ id: "class" } as Course} />);
    fireEvent.click(screen.getByRole("tab", { name: "已发布反馈" }));
    expect(await screen.findByText("已发布的过程反馈")).toBeTruthy();
    expect(screen.queryByText("仅教师可见的后续修订")).toBeNull();
    expect(screen.getByText("本项暂不计分")).toBeTruthy();
    expect(screen.queryByText("参考分：0")).toBeNull();
  });
  it("renders the frozen next action, stage references, and later facts with the judgment cutoff", () => {
    const snapshot = data();
    const published = snapshot.participants[0].published!.processReport!;
    Object.assign(published, {
      schemaVersion: 2, summary: "根据第一版说明选择对照组", nextStep: "在第二版补充重复测试",
      judgmentThrough: "2026-10-25T03:00:00Z", evidenceThrough: "2026-10-25T04:00:00Z", pendingJudgment: true,
      laterFacts: [{ id: "reflection-2", stageKey: "reflection", occurredAt: "2026-10-25T05:00:00Z", label: "提交反思", detail: "补充复测计划", canInformJudgment: true }],
      dimensions: [{ id: "inquiry-validation", name: "问题分析与求证", level: "observed", score: null, judgment: "提出了可测量的问题", gaps: [], suggestion: "", evidence: [{ id: "e1", label: "第一版", stageKey: "make", detail: "比较两个观察时段" }] }],
    });
    mocks.hook.mockReturnValue({ snapshot, refresh: vi.fn(), command: vi.fn() });
    render(<StudentPblEvaluation course={{ id: "class" } as Course} initialTab="results" />);
    expect(screen.getByText("在第二版补充重复测试")).toBeVisible();
    expect(screen.getByText("指出可检验的问题")).toBeVisible();
    expect(screen.getByText("已引用的学习阶段：项目实践")).toBeVisible();
    expect(screen.getByText(/本次判断依据截至/)).toHaveTextContent(new Date("2026-10-25T03:00:00Z").toLocaleString("zh-CN"));
    expect(screen.getByRole("region", { name: "报告截止后的学习记录" })).toHaveTextContent("补充复测计划");
    expect(screen.queryByText(/历史参考分|仅教师可见/)).toBeNull();
  });

  it("distinguishes disabled peer review from outstanding work", async () => {
    mocks.hook.mockReturnValue({ snapshot: data(), refresh: vi.fn(), command: vi.fn() });
    render(<StudentPblEvaluation course={{ id: "class" } as Course} />);
    fireEvent.click(screen.getByRole("tab", { name: /同伴互评/ }));
    expect(await screen.findByText("本次未安排同伴互评。")).toBeTruthy();
  });
  it("shows each distinct limitation once and preserves the published dimension", () => {
    const snapshot = data();
    const dimension = snapshot.participants[0].published!.processReport!.dimensions[0];
    dimension.gaps = [" 未使用 AI ", "缺少独立核验记录", "缺少独立核验记录"];
    const savedGaps = [...dimension.gaps];
    mocks.hook.mockReturnValue({ snapshot, refresh: vi.fn(), command: vi.fn() });
    render(<StudentPblEvaluation course={{ id: "class" } as Course} initialTab="results" />);
    expect(screen.getByText(dimension.judgment)).toBeVisible();
    expect(screen.getByText("证据限制：缺少独立核验记录")).toBeVisible();
    expect(dimension.gaps).toEqual(savedGaps);
  });

  it("retains the current task when navigation cannot save and waits for a successful retry", async () => {
    const snapshot = data();
    mocks.hook.mockReturnValue({ snapshot, refresh: vi.fn(), command: vi.fn() });
    let finish: (success: boolean) => void = () => undefined;
    mocks.saveBeforeLeave.mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve; }));
    render(<StudentPblEvaluation course={{ id: "class" } as Course} />);
    fireEvent.click(screen.getByRole("tab", { name: /同伴互评/ }));
    expect(screen.getByText("表单：self")).toBeTruthy();
    await act(async () => finish(false));
    expect(screen.getByRole("alert").textContent).toContain("当前输入已保留");
    expect(screen.getByText("表单：self")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: /同伴互评/ }));
    await waitFor(() => expect(screen.getByRole("tab", { name: /同伴互评/ }).getAttribute("aria-selected")).toBe("true"));
  });

  it("keeps ended-classroom evaluation read-only even if the snapshot allows writing", () => {
    mocks.hook.mockReturnValue({ snapshot: data(), refresh: vi.fn(), command: vi.fn() });
    render(<StudentPblEvaluation course={{ id: "class", status: "finished" } as Course} />);
    expect(screen.queryByText("表单：self")).toBeNull();
    expect(screen.getByText("我的自评尚未提交。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /保存|提交/ })).toBeNull();
  });
});
