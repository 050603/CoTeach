import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Course } from "@/lib/session/types";
import { DEFAULT_PBL_RUBRIC, type PblEvaluationSnapshot } from "@/lib/evaluation/pbl-contract";
import type { ProcessEvaluationSnapshot, RawPblProcessReport } from "@/lib/evaluation/process-contract";
import { ProcessEvaluationPanel } from "./process-evaluation-panel";

const mocks = vi.hoisted(() => ({ hook: vi.fn(), fetch: vi.fn() }));
vi.mock("./use-evaluation", () => ({ useEvaluation: mocks.hook }));
vi.mock("@/lib/browser/bounded-fetch", () => ({ boundedFetch: mocks.fetch }));
vi.mock("@/components/teacher/rich-document-preview", () => ({ RichDocumentPreview: () => null }));
const now = "2026-10-25T03:00:00Z";
const report: RawPblProcessReport = { schemaVersion: 1, id: "r1", instanceId: "class", participationId: "p1", studentId: "s1", stageKey: "make", generatedAt: now, snapshotAt: now, evidenceThrough: now, fingerprint: "f1", summary: "旧报告保留", dimensions: [{ dimensionId: "iteration", name: "迭代", score: null, rationale: "仅发现一次保存", evidenceIds: ["edit"], evidenceGaps: [], improvements: [] }], evidence: [{ id: "edit", kind: "saved-version", stageKey: "make", occurredAt: now, title: "作品第二版", actor: "student", content: "增加对照条件", relatedEvidenceIds: ["dialogue"], limitations: [] }, { id: "dialogue", kind: "practice-dialogue", stageKey: "make", occurredAt: "2026-10-25T02:00:00Z", title: "AI 协作建议", actor: "ai", content: "建议比较同一时段", relatedEvidenceIds: [], limitations: ["AI 建议本身不代表学生掌握"] }], evidenceGaps: ["缺少知识测验记录"], confidence: "low", source: "insufficient-evidence" };
function authorizedSnapshot(): PblEvaluationSnapshot {
  return { contractVersion: 2, role: "teacher", instanceId: "class", stage: "make", canWrite: true, canConfigureRubric: false, canPublish: false,
    config: { version: 0, rubric: DEFAULT_PBL_RUBRIC, peerMode: "off", reviewsPerStudent: 1, anonymous: true }, assignments: [],
    completion: { total: 1, selfSubmitted: 0, peerAssigned: 0, peerSubmitted: 0, teacherSubmitted: 0, published: 0 },
    participants: [{ participationId: "p1", studentId: "s1", name: "小林", artifacts: [], selfEvaluation: null, peerEvaluations: [], teacherEvaluation: null, published: null,
      processReport: { id: "r1", generatedAt: now, summary: report.summary, dimensions: [], evidenceThrough: now, evidenceGaps: report.evidenceGaps, confidence: report.confidence, source: report.source } }] };
}
describe("teacher process evaluation status and evidence", () => {
  beforeEach(() => { vi.clearAllMocks(); mocks.hook.mockReturnValue({ snapshot: authorizedSnapshot(), refresh: vi.fn().mockResolvedValue(undefined) }); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
  it("replaces first-read loading with a recoverable error and retries the authorized read", async () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    mocks.hook.mockReturnValue({ snapshot: undefined, error: "暂时无法读取评价。", refresh });
    const view = render(<ProcessEvaluationPanel course={{ id: "class" } as Course} />);
    expect(screen.getByRole("alert")).toHaveTextContent("暂时无法读取评价。");
    expect(screen.queryByText("正在加载学生过程档案…")).not.toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "重新读取过程档案" })); });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(mocks.fetch).not.toHaveBeenCalled();
    mocks.hook.mockReturnValue({ snapshot: undefined, error: "", refresh });
    view.rerender(<ProcessEvaluationPanel course={{ id: "class" } as Course} />);
    expect(screen.getByRole("status")).toHaveTextContent("正在加载学生过程档案…");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
  it("shows global gaps, preserves the report on failure and retries with teacher authorization", async () => {
    let status = "FAILED";
    mocks.fetch.mockImplementation(async (_url: string, init: RequestInit) => {
      if (init.method === "POST") { status = "PENDING"; return Response.json({ queued: 1 }); }
      return Response.json({ reports: [report], jobs: [{ id: "job", participationId: "p1", status, error: "MODEL_TIMEOUT", updatedAt: now }], participants: [] } satisfies ProcessEvaluationSnapshot);
    });
    render(<ProcessEvaluationPanel course={{ id: "class" } as Course} />);
    await screen.findByRole("button", { name: "重试此人报告" });
    expect(screen.getByText("旧报告保留")).toBeTruthy();
    expect(screen.getByText("缺少知识测验记录")).toBeTruthy();
    expect(screen.getByText("证据支持程度：有限")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试此人报告" }));
    await screen.findByText("已排队，等待生成过程报告…");
    expect(screen.getByRole("button", { name: "生成或更新此人报告" })).toBeDisabled();
    const post = mocks.fetch.mock.calls.find(([, init]) => init.method === "POST")!;
    for (const [, init] of mocks.fetch.mock.calls) expect(new Headers(init.headers).get("X-OpenPBL-Role")).toBe("teacher");
    expect(JSON.parse(post[1].body)).toEqual({ participationId: "p1", retryFailed: true, failedJobId: "job" });
    expect(screen.getByText("旧报告保留")).toBeTruthy();
  });
  it("can update one student's current evidence without retrying an earlier failed request", async () => {
    mocks.fetch.mockImplementation(async (_url: string, init: RequestInit) => init.method === "POST" ? Response.json({ queued: 0 }) :
      Response.json({ reports: [], jobs: [{ id: "old", participationId: "p1", status: "FAILED", updatedAt: now }], participants: [] }));
    render(<ProcessEvaluationPanel course={{ id: "class" } as Course} />);
    fireEvent.click(await screen.findByRole("button", { name: "按此人最新证据更新" }));
    await waitFor(() => expect(mocks.fetch.mock.calls.find(([, init]) => init.method === "POST")).toBeTruthy());
    const post = mocks.fetch.mock.calls.find(([, init]) => init.method === "POST")!;
    expect(JSON.parse(post[1].body)).toEqual({ participationId: "p1" });
  });
  it("expands the timeline and verified source association with their limitations", async () => {
    mocks.fetch.mockImplementation(async () => Response.json({ reports: [report], jobs: [], participants: [] }));
    render(<ProcessEvaluationPanel course={{ id: "class" } as Course} />);
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalled());
    expect(mocks.fetch.mock.calls.every(([url]) => url.endsWith("participationId=p1&includeReports=false"))).toBe(true);
    expect(screen.queryByText("增加对照条件")).toBeNull();
    fireEvent.click(screen.getByText("过程证据时间线"));
    await screen.findByText("过程证据时间线（2）");
    fireEvent.click(screen.getByText("作品第二版", { exact: true }));
    fireEvent.click(screen.getByText("关联依据：AI 协作建议"));
    expect(screen.getAllByText("建议比较同一时段")).toHaveLength(2);
    expect(screen.getByText(/ · 实践 · 作品修改 · 学生$/)).toBeTruthy();
    expect(screen.getByText("AI 建议本身不代表学生掌握", { exact: true })).toBeTruthy();
    expect(mocks.fetch.mock.calls.some(([url]) => url.endsWith("?participationId=p1"))).toBe(true);
    for (const [, init] of mocks.fetch.mock.calls) expect(new Headers(init.headers).get("X-OpenPBL-Role")).toBe("teacher");
    expect(mocks.hook.mock.results[0].value.refresh).not.toHaveBeenCalled();
  });
  it("groups students with a documented gap by dimension and opens the selected dossier", async () => {
    const snapshot = authorizedSnapshot();
    snapshot.participants.push({ ...snapshot.participants[0], participationId: "p2", studentId: "s2", name: "小陈", processReport: { id: "r2", generatedAt: now, summary: "小陈的过程反馈", confidence: "high", dimensions: [{ id: "iteration-improvement", name: "迭代与改进", score: 90, judgment: "有迭代证据", evidence: [], gaps: ["待核对效果"], suggestion: "补充控制条件的解释" }] } }, { ...snapshot.participants[0], participationId: "p3", studentId: "s3", name: "小张", processReport: null });
    mocks.hook.mockReturnValue({ snapshot, refresh: vi.fn().mockResolvedValue(undefined) });
    mocks.fetch.mockImplementation(async () => Response.json({ reports: [], jobs: [], participants: [] }));
    render(<ProcessEvaluationPanel course={{ id: "class" } as Course} />);
    const focus = screen.getByRole("region", { name: "班级关注点" });
    fireEvent.click(within(focus).getByText("迭代与改进 · 待核对 1 人"));
    expect(within(focus).getAllByRole("button").map(button => button.getAttribute("aria-label"))).toEqual(["查看 小陈 的过程报告"]);
    fireEvent.click(within(focus).getByRole("button", { name: "查看 小陈 的过程报告" }));
    expect(screen.getByLabelText("查看学生")).toHaveValue("p2");
    expect(screen.getByText("小陈的过程反馈")).toBeTruthy();
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalled());
  });

  it("groups evidence-supported teaching questions under the actual course goal", async () => {
    const snapshot = authorizedSnapshot();
    snapshot.participants[0].processReport!.dimensions.push({ id: "inquiry-validation", name: "求证",
      judgment: "已提出问题", score: null, level: "observed", evidence: [], gaps: [], suggestion: "对照测量条件",
      guidance: { goal: "解释控制变量", question: "两次测量的时长相同吗？" } });
    mocks.hook.mockReturnValue({ snapshot, refresh: vi.fn().mockResolvedValue(undefined) });
    mocks.fetch.mockResolvedValue(Response.json({ reports: [], jobs: [], participants: [] }));
    render(<ProcessEvaluationPanel course={{ id: "class" } as Course} />);
    const focus = screen.getByRole("region", { name: "班级关注点" });
    fireEvent.click(within(focus).getByText("解释控制变量 · 建议指导 1 人"));
    expect(within(focus).getByText("两次测量的时长相同吗？")).toBeVisible();
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalled());
  });

  it.each([{ participationId: "missing" }, { studentId: "missing" }])("does not substitute a different student for a missing fixed scope %j", async scope => {
    render(<ProcessEvaluationPanel course={{ id: "class" } as Course} {...scope} />);
    expect(screen.getByText("该学生的过程档案暂不可用，请返回名单核对。")).toBeTruthy();
    expect(screen.queryByText("旧报告保留")).toBeNull();
    expect(screen.queryByRole("region", { name: "班级关注点" })).toBeNull();
    expect(screen.queryByLabelText("查看学生")).toBeNull();
    expect(screen.queryByRole("button", { name: "更新全班报告" })).toBeNull();
    expect(screen.getByRole("button", { name: "生成或更新此人报告" })).toBeDisabled();
    await act(async () => { await new Promise(resolve => window.setTimeout(resolve, 0)); });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("pins the exact participation, reuses its evaluation context and generates only that student", async () => {
    const snapshot = authorizedSnapshot();
    snapshot.participants.unshift({ ...snapshot.participants[0], participationId: "other", studentId: "other", name: "另一位学生", processReport: null });
    const evaluation = { snapshot, refresh: vi.fn().mockResolvedValue(snapshot), error: "" };
    mocks.fetch.mockImplementation(async (_url: string, init: RequestInit) => Response.json(init.method === "POST" ? { queued: 1 } : { reports: [], jobs: [], participants: [] }));
    render(<ProcessEvaluationPanel course={{ id: "class" } as Course} participationId="p1" evaluation={evaluation} />);
    expect(mocks.hook).toHaveBeenCalledWith("class", false, "teacher", { polling: false });
    expect(screen.getByText("小林 · 本次课堂过程评价")).toBeTruthy();
    expect(screen.queryByText("另一位学生")).toBeNull();
    expect(screen.queryByLabelText("查看学生")).toBeNull();
    expect(screen.queryByRole("button", { name: "更新全班报告" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "生成或更新此人报告" }));
    await waitFor(() => expect(evaluation.refresh).toHaveBeenCalled());
    const post = mocks.fetch.mock.calls.find(([, init]) => init.method === "POST")!;
    expect(JSON.parse(post[1].body)).toEqual({ participationId: "p1" });
  });

  it("pauses 15-second status reads when inactive or hidden", async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    mocks.fetch.mockImplementation(async () => Response.json({ reports: [], jobs: [], participants: [] }));
    const view = render(<ProcessEvaluationPanel course={{ id: "class", status: "teaching" } as Course} active={false} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(mocks.fetch).not.toHaveBeenCalled();
    view.rerender(<ProcessEvaluationPanel course={{ id: "class", status: "teaching" } as Course} active />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(14_999); });
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    hidden.mockReturnValue(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    hidden.mockReturnValue(false);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(mocks.fetch).toHaveBeenCalledTimes(3);
  });

  it("discards a prior student's delayed evidence after selection changes", async () => {
    const snapshot = authorizedSnapshot();
    snapshot.participants.push({ ...snapshot.participants[0], participationId: "p2", studentId: "s2", name: "小陈", processReport: { ...snapshot.participants[0].processReport!, id: "r2", summary: "小陈的过程反馈" } });
    mocks.hook.mockReturnValue({ snapshot, refresh: vi.fn().mockResolvedValue(undefined) });
    let finish: (response: Response) => void = () => undefined;
    mocks.fetch.mockImplementation(async (url: string) => url.endsWith("?participationId=p1") ? new Promise<Response>(resolve => { finish = resolve; }) : Response.json({ reports: [], jobs: [], participants: [] }));
    render(<ProcessEvaluationPanel course={{ id: "class" } as Course} />);
    fireEvent.click(screen.getByText("过程证据时间线"));
    await waitFor(() => expect(mocks.fetch.mock.calls.some(([url]) => url.endsWith("?participationId=p1"))).toBe(true));
    fireEvent.change(screen.getByLabelText("查看学生"), { target: { value: "p2" } });
    await act(async () => finish(Response.json({ reports: [report], jobs: [], participants: [] })));
    expect(screen.getByText("小陈的过程反馈")).toBeTruthy();
    expect(screen.queryByText("增加对照条件")).toBeNull();
  });
});
