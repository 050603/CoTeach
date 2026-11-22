import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Course } from "@/lib/session/types";
import { DEFAULT_PBL_RUBRIC, emptyPblAnswers, type PblEvaluationRecord, type PblEvaluationSnapshot, type PblProcessReport } from "@/lib/evaluation/pbl-contract";
import { PROCESS_DIMENSIONS } from "@/lib/evaluation/process-contract";
import { ProcessEvaluationOverview, ProcessEvaluationSummary } from "./process-evaluation-overview";
import { EvaluationDashboard } from "./evaluation-dashboard";
import { ProcessDimensionChart } from "./evaluation-record";

const mocks = vi.hoisted(() => ({ hook: vi.fn(), entry: vi.fn() }));
vi.mock("./use-evaluation", () => ({ useEvaluation: mocks.hook }));
vi.mock("./process-evaluation-panel", () => ({ ProcessEvaluationEntry: (props: { participationId?: string }) => { mocks.entry(props); return <button type="button">查看过程报告</button>; } }));
vi.mock("@/components/teacher/rich-document-preview", () => ({ RichDocumentPreview: () => null }));

const now = "2026-11-05T03:00:00Z";
const course = { id: "class", evaluationContractVersion: 2 } as Course;
function processReport(id: string, score: number | null, confidence?: PblProcessReport["confidence"]): PblProcessReport {
  return { id, generatedAt: now, summary: id, confidence, dimensions: PROCESS_DIMENSIONS.map(dimension => ({ id: dimension.id, name: dimension.name, score, judgment: "基于已保存依据", evidence: [], gaps: [], suggestion: "结合现场核对" })) };
}
function submitted(participationId: string, source: PblEvaluationRecord["source"]): PblEvaluationRecord {
  return { id: `evaluation-${participationId}`, participationId, source, assignmentId: null, version: 1, status: "submitted", rubric: DEFAULT_PBL_RUBRIC, answers: emptyPblAnswers(DEFAULT_PBL_RUBRIC), score: null, suggestedScore: null, submittedAt: now, returnedReason: null, updatedAt: now, history: [] };
}
function snapshot(): PblEvaluationSnapshot {
  const reports = [processReport("report-1", 0, "low"), processReport("report-2", 80, "high"), processReport("report-3", null), null];
  const participants = reports.map((process, index) => ({ participationId: `p${index + 1}`, studentId: `s${index + 1}`, name: ["小林", "小陈", "小周", "小吴"][index], artifacts: [], selfEvaluation: index === 1 ? submitted("p2", "self") : null, peerEvaluations: [], teacherEvaluation: index === 1 ? submitted("p2", "teacher") : null, processReport: process, published: index === 1 ? { at: now, teacherEvaluation: submitted("p2", "teacher"), processReport: process } : null }));
  return { contractVersion: 2, role: "teacher", instanceId: "class", stage: "reflection", canWrite: true, canConfigureRubric: false, canPublish: true, config: { version: 1, rubric: DEFAULT_PBL_RUBRIC, peerMode: "balanced", reviewsPerStudent: 1, anonymous: true }, participants, assignments: [
    { id: "a1", reviewerParticipationId: "p1", targetParticipationId: "p2", targetName: "小陈", artifact: { versionId: "v1", title: "作品", sequence: 1, sourceHtml: null, mimeType: null, submittedAt: now, fileUrl: null }, evaluation: submitted("p2", "peer") },
    { id: "a2", reviewerParticipationId: "p2", targetParticipationId: "p1", targetName: "小林", artifact: { versionId: "v2", title: "作品", sequence: 1, sourceHtml: null, mimeType: null, submittedAt: now, fileUrl: null }, evaluation: null },
  ], completion: { total: 4, selfSubmitted: 1, peerAssigned: 2, peerSubmitted: 1, teacherSubmitted: 1, published: 1 } };
}

describe("classroom process evaluation charts", () => {
  beforeEach(() => { vi.clearAllMocks(); mocks.hook.mockReturnValue({ snapshot: snapshot(), error: "", refresh: vi.fn() }); });

  it("keeps the distribution anonymous until a bucket is selected and counts actual zero separately from unknown", () => {
    const evaluation = { snapshot: snapshot(), error: "", refresh: vi.fn() };
    render(<ProcessEvaluationOverview course={course} evaluation={evaluation} distribution />);
    const chart = screen.getByRole("region", { name: "知识理解与应用分布" });
    expect(within(chart).getByText("N=2")).toBeTruthy();
    expect(within(chart).getByRole("button", { name: "知识理解与应用 0–<40 分：1 人" })).toBeTruthy();
    expect(within(chart).getByRole("button", { name: "知识理解与应用未判断 1 人" })).toBeTruthy();
    expect(screen.queryByText("小林")).toBeNull();
    fireEvent.click(within(chart).getByRole("button", { name: "知识理解与应用 0–<40 分：1 人" }));
    const results = screen.getByRole("region", { name: "过程评价筛选结果" });
    expect(within(results).getByText("小林")).toBeTruthy();
    expect(within(results).queryByText("小周")).toBeNull();
    expect(mocks.entry.mock.lastCall?.[0]).toMatchObject({ participationId: "p1", evaluation });
    fireEvent.click(within(chart).getByRole("button", { name: "知识理解与应用未判断 1 人" }));
    expect(within(results).getByText("小周")).toBeTruthy();
    expect(within(results).queryByText("小吴")).toBeNull();
    expect(within(results).queryByText("小林")).toBeNull();
  });

  it("scopes pending reports by published report identity and filters peer tasks by reviewer", () => {
    render(<EvaluationDashboard course={course} />);
    fireEvent.click(screen.getByRole("button", { name: "过程报告待发布 2 人" }));
    const results = screen.getByRole("region", { name: "过程评价筛选结果" });
    expect(within(results).getByText("小林")).toBeTruthy();
    expect(within(results).getByText("小周")).toBeTruthy();
    expect(within(results).queryByText("小陈")).toBeNull();
    expect(within(results).queryByText("小吴")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "筛选同伴互评待完成：1/2" }));
    expect(within(results).getByText("小陈")).toBeTruthy();
    expect(within(results).queryByText("小林")).toBeNull();
  });

  it("shows no-data distributions without inventing a score or an average", () => {
    const empty = snapshot(); empty.participants = []; empty.assignments = [];
    render(<ProcessEvaluationOverview course={course} evaluation={{ snapshot: empty, error: "", refresh: vi.fn() }} distribution />);
    expect(screen.queryByRole("region", { name: "同场四维参考分分布" })).toBeNull();
    expect(screen.getByRole("button", { name: "过程报告覆盖 0/0" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "尚无过程报告 0 人" }));
    expect(screen.getByText("当前没有符合条件的学生。")).toBeTruthy();
    expect(screen.queryByText(/平均/)).toBeNull();
  });

  it("keeps the compact stage summary paused outside the active overview and gates legacy contracts", () => {
    const view = render(<ProcessEvaluationSummary course={course} active={false} />);
    expect(mocks.hook).toHaveBeenCalledWith("class", false, "teacher", { polling: false });
    expect(screen.getByRole("region", { name: "课堂过程评价" })).toBeTruthy();
    view.rerender(<ProcessEvaluationSummary course={{ ...course, evaluationContractVersion: undefined }} />);
    expect(screen.queryByRole("region", { name: "课堂过程评价" })).toBeNull();
  });

  it("drills down to observed behavior and keeps historical scores out of the level counts", () => {
    const data = snapshot();
    const current = data.participants[0].processReport!;
    current.schemaVersion = 2;
    current.dimensions = current.dimensions.map(item => ({ ...item, score: null, level: item.id === "ai-judgment" ? "not-applicable" : "explained" }));
    render(<ProcessEvaluationOverview course={course} evaluation={{ snapshot: data, error: "", refresh: vi.fn() }} distribution />);
    expect(screen.getByRole("button", { name: "AI 协作与自主判断 · 本阶段不适用 1 人" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "问题分析与求证 · 能说明或运用 1 人" }));
    const rows = screen.getByRole("region", { name: "过程评价筛选结果" });
    expect(within(rows).getByText("小林")).toBeVisible();
    expect(within(rows).queryByText("小陈")).toBeNull();
    expect(within(screen.getByRole("region", { name: "知识理解与应用分布" })).getByText("N=1")).toBeVisible();
  });

  it("labels unknown dimensions and preserves a supported zero in personal charts", () => {
    const report = processReport("r1", null);
    report.dimensions[0].score = 0;
    render(<ProcessDimensionChart report={report} />);
    expect(screen.getByRole("figure", { name: "本次课堂过程维度参考分" })).toBeTruthy();
    expect(screen.getByText("0 分")).toBeTruthy();
    expect(screen.getAllByText("未判断")).toHaveLength(3);
    expect(screen.queryByText(/平均|总分/)).toBeNull();
  });
});
