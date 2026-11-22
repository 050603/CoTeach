import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LearningProfileClassroom, LearningProfileSummary, LearningProfileTimeline, LearningProfileTimelineItem } from "@/lib/platform/learning-profile-contract";
import { LearningProfile } from "./learning-profile";

const at = "2026-11-05T02:00:00.000Z";
const teachersUrl = "/teacher/classes/offering/students?student=member&q=%E6%9E%97&tab=progress";
let measuredWidth = 420;
let resizeCallbacks: ResizeObserverCallback[] = [];

function classroom(patch: Partial<LearningProfileClassroom> = {}): LearningProfileClassroom {
  return {
    instanceId: "classroom", participationId: "participation", activityId: "activity", title: "观察与推理", runNo: 1,
    status: "finished", firstEnteredAt: at, lastLearningAt: at, completedAt: at,
    stages: [
      { key: "launch", label: "项目启动", status: "completed", progress: 100 },
      { key: "ai-learning", label: "知识讲授", status: "in_progress", progress: 0 },
      { key: "make", label: "项目实践", status: "in_progress", progress: 40 },
      { key: "showcase", label: "成果汇报", status: "no_record", progress: null },
      { key: "reflection", label: "项目评价", status: "no_record", progress: null },
    ],
    knowledge: [{ id: "knowledge", name: "完整保留的长知识点名称与定义条件", earned: 0, possible: 10, percentage: 0, questionCount: 1,
      questions: [{ id: "question", sectionId: "section", sectionTitle: "第一节", submittedAt: at, question: "当时的题目：为什么需要对照条件？", answer: "保存的原始答案", feedback: "请控制观察时长", earned: 0, possible: 10 }] }],
    evaluation: { teacherStatus: "none", publishedAt: null, teacherEvaluation: null,
      processReport: { id: "report", generatedAt: at, summary: "根据已有证据分别判断。", dimensions: [
        { id: "knowledge", name: "知识理解与应用", score: 0, judgment: "本次验证没有解释条件。", evidence: [{ id: "saved", label: "作品第一版", detail: "保存版本中未描述观察条件。" }], gaps: [], suggestion: "补充条件解释" },
        { id: "problem", name: "问题分析与求证", score: 60, judgment: "有分析记录。", evidence: [], gaps: [], suggestion: "补充验证依据" },
        { id: "iteration", name: "迭代与改进", score: null, judgment: "仅有一次保存，无法判断。", evidence: [], gaps: ["缺少后续作品版本"], suggestion: "记录修改原因" },
        { id: "ai", name: "AI 协作与自主判断", score: null, judgment: "暂无可核验的 AI 协作记录。", evidence: [], gaps: ["没有协作证据"], suggestion: "说明自主判断依据" },
      ] }, classDistribution: { sampleCount: 3, scores: [0, 70, 90] } },
    href: "/teacher/participations/participation", evaluationHref: "/teacher/participations/participation?tab=evaluation", ...patch,
  };
}

function summary(patch: Partial<LearningProfileSummary> = {}): LearningProfileSummary {
  return { view: "summary", role: "teacher", offering: { id: "offering", name: "科学探究教学班", term: "2026秋" },
    student: { id: "student", enrollmentId: "member", displayName: "小林", username: "lin", status: "active" },
    metrics: { participatedClassrooms: 1, completedOpenActivities: 2, openActivityCount: 3, submittedArtifacts: 4, publishedEvaluations: 0 },
    classrooms: [classroom()], defaultInstanceId: "classroom", todos: [{ id: "todo", kind: "incomplete_activity", title: "调查问卷尚未完成", detail: "本周开放活动", instanceId: null, href: "/student/activities/survey" }], updatedAt: at, ...patch };
}

function timeline(items: LearningProfileTimelineItem[], nextCursor: string | null = null): LearningProfileTimeline { return { view: "timeline", items, nextCursor, pageSize: 50, updatedAt: at }; }
function event(id: string, title: string): LearningProfileTimelineItem {
  return { id, kind: "artifact_version", at, title, detail: "正式提交的第二个版本", instanceId: "classroom", classroomTitle: "观察与推理", stageKey: "make", href: "/teacher/participations/participation?tab=project", evidence: "原始记录中的修改原因" };
}
function respond(data: unknown, status = 200) { return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } }); }
function mockSummary(data = summary()) { const fetcher = vi.fn().mockImplementation(async () => respond(data)); vi.stubGlobal("fetch", fetcher); return fetcher; }

beforeEach(() => {
  measuredWidth = 420;
  resizeCallbacks = [];
  window.history.replaceState({}, "", teachersUrl);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ width: measuredWidth, height: 300, top: 0, left: 0, right: measuredWidth, bottom: 300, x: 0, y: 0, toJSON: () => ({}) }));
  vi.stubGlobal("ResizeObserver", class { constructor(callback: ResizeObserverCallback) { resizeCallbacks.push(callback); } observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("learning profile", () => {
  it("reads the selected teacher student once, preserves actual zero scores and opens saved question evidence", async () => {
    const fetcher = mockSummary();
    render(<LearningProfile offeringId="offering" enrollmentId="member" role="teacher" />);
    expect(await screen.findByText("科学探究教学班 · 小林")).toBeVisible();
    expect(fetcher.mock.calls[0][0]).toBe("/api/platform/offerings/offering/students/member/learning-profile");
    expect(screen.queryByRole("navigation", { name: "学习档案导航" })).not.toBeInTheDocument();
    const metric = screen.getByText("开放活动完成").parentElement!;
    expect(metric).toHaveTextContent("2/3项");
    expect(screen.getByRole("list", { name: "知识点已核验得分率" })).toHaveTextContent("0%");
    expect(screen.getByRole("button", { name: /知识讲授，已记录 0%/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /完整保留的长知识点名称与定义条件，0\/10/ }));
    const evidence = screen.getByLabelText("完整保留的长知识点名称与定义条件的保存答案");
    fireEvent.click(within(evidence).getByText("第 1 题 · 第一节"));
    expect(within(evidence).getByText("保存的原始答案")).toBeVisible();
    expect(within(evidence).getByText("当时的题目：为什么需要对照条件？")).toBeVisible();
    expect(fetcher).toHaveBeenCalledTimes(1);
    for (const [, options] of fetcher.mock.calls) expect(options.method ?? "GET").toBe("GET");
  });

  it("keeps each complete knowledge label, value and evidence together in a native button row", async () => {
    const lesson = classroom();
    lesson.knowledge.push({ ...lesson.knowledge[0], id: "second", name: "第二个知识点", percentage: 70, earned: 7 });
    mockSummary(summary({ classrooms: [lesson] }));
    render(<LearningProfile offeringId="offering" enrollmentId="member" role="teacher" />);
    const rows = await screen.findByRole("list", { name: "知识点已核验得分率" });
    expect(within(rows).getAllByRole("button")).toHaveLength(2);
    const first = within(rows).getByRole("button", { name: /完整保留的长知识点名称与定义条件，0\/10.*得分率 0%/ });
    expect(first).toHaveAttribute("type", "button");
    first.focus();
    expect(first).toHaveFocus();
    fireEvent.click(first);
    expect(first).toHaveAttribute("aria-expanded", "true");
    const evidence = document.getElementById(first.getAttribute("aria-controls")!);
    expect(evidence).toBeVisible();
    expect(first.closest("li")).toContainElement(evidence);
    expect(within(evidence!).getByText("第 1 题 · 第一节")).toBeVisible();
    fireEvent.click(first);
    expect(first).toHaveAttribute("aria-expanded", "false");
    expect(evidence).not.toBeVisible();
    expect(within(rows).getByText("第二个知识点")).toBeVisible();
  });

  it("keeps unassessable dimensions separate from a reference score of zero and exposes evidence gaps", async () => {
    mockSummary();
    render(<LearningProfile offeringId="offering" enrollmentId="member" role="teacher" />);
    await screen.findByText("科学探究教学班 · 小林");
    expect(screen.getByRole("img", { name: /四维过程评价参考分.*知识理解与应用：0分.*迭代与改进：无法判断/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "迭代与改进，无法判断" }));
    expect(screen.getByText("缺少后续作品版本")).toBeVisible();
    expect(screen.getByText("记录修改原因")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "知识理解与应用，0 分" }));
    fireEvent.click(screen.getByText("报告采用的证据"));
    expect(screen.getByText("保存版本中未描述观察条件。")).toBeVisible();
    expect(screen.getByText("有效样本 3 人")).toBeVisible();
    expect(screen.getByText("已核验得分率 · 每名学生计一次")).toBeVisible();
  });

  it("shows the published action and later facts without deriving a score from the observation level", async () => {
    window.history.replaceState({}, "", "/student/offerings/offering");
    const lesson = classroom();
    const report = lesson.evaluation.processReport!;
    report.schemaVersion = 2;
    report.nextStep = "在第二次测量中保持光照时间相同";
    report.dimensions = [{ id: "inquiry-validation", name: "问题分析与求证", level: "explained", score: null, judgment: "引用了第一组测量值", evidence: [], gaps: [], suggestion: "" }];
    report.laterFacts = [{ id: "v2", stageKey: "make", occurredAt: at, label: "保存了第二组测量", detail: "补充了光照时长", canInformJudgment: true }];
    lesson.evaluation.publishedAt = at;
    const fetcher = mockSummary(summary({ role: "student", classrooms: [lesson] }));
    render(<LearningProfile offeringId="offering" role="student" initialView="evaluation" />);
    expect(await screen.findByText(report.nextStep)).toBeVisible();
    expect(screen.getByText("使用数据或测试检验自己的解释")).toBeVisible();
    expect(screen.getByRole("region", { name: "报告截止后的学习记录" })).toHaveTextContent("保存了第二组测量");
    expect(screen.queryByText(/历史参考分|0 分/)).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("keeps roster filters in teacher links and selects the exact classroom stage without changing the outer view", async () => {
    mockSummary();
    render(<LearningProfile offeringId="offering" enrollmentId="member" role="teacher" />);
    fireEvent.click(await screen.findByRole("button", { name: "观察与推理，项目实践，40%" }));
    const href = screen.getByRole("link", { name: "查看本阶段记录" }).getAttribute("href")!;
    const url = new URL(href, window.location.origin);
    expect(url.pathname).toBe("/teacher/participations/participation");
    expect(url.searchParams.get("stage")).toBe("make");
    expect(url.searchParams.get("tab")).toBe("process");
    const returnUrl = new URL(url.searchParams.get("returnTo")!, window.location.origin);
    expect(returnUrl.searchParams.get("q")).toBe("林");
    expect(returnUrl.searchParams.get("student")).toBe("member");
    expect(returnUrl.searchParams.get("classroom")).toBe("classroom");
    expect(window.location.search).not.toContain("profileView");
  });

  it("uses the student's own route, published feedback labels and the live activity entry", async () => {
    window.history.replaceState({}, "", "/student/courses/offering?tab=records");
    const live = classroom({ status: "teaching", href: "/student/activities/activity", evaluationHref: "/student/activities/activity", evaluation: { teacherStatus: "none", publishedAt: null, teacherEvaluation: null, processReport: null } });
    const fetcher = mockSummary(summary({ role: "student", classrooms: [live] }));
    render(<LearningProfile offeringId="offering" role="student" />);
    const link = await screen.findByRole("link", { name: "进入课堂" });
    expect(fetcher.mock.calls[0][0]).toBe("/api/platform/offerings/offering/me/learning-profile");
    const url = new URL(link.getAttribute("href")!, window.location.origin);
    expect(url.pathname).toBe("/student/activities/activity");
    expect(url.searchParams.get("returnTo")).toBe("/student/courses/offering?tab=records&profileView=overview&classroom=classroom");
    fireEvent.click(screen.getByRole("button", { name: "评价反馈" }));
    expect(await screen.findByText("暂无已发布评价")).toBeVisible();
    expect(screen.getByText("暂无已发布的过程报告。")).toBeVisible();
    expect(screen.queryByText("教师可见 · 当前报告")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /生成|发布|更新报告/ })).not.toBeInTheDocument();
    expect(window.location.search).toContain("profileView=evaluation");
  });

  it("opens the corresponding student record for each classroom stage", async () => {
    window.history.replaceState({}, "", "/student/courses/offering?tab=records");
    mockSummary(summary({ role: "student", classrooms: [classroom({ href: "/student/participations/participation" })] }));
    render(<LearningProfile offeringId="offering" role="student" />);
    await screen.findByText("科学探究教学班 · 小林");
    for (const [label, tab] of [["项目启动", "answers"], ["知识讲授", "lesson"], ["项目实践", "project"], ["成果汇报", "project"], ["项目评价", "evaluation"]]) {
      fireEvent.click(screen.getByRole("button", { name: new RegExp(`观察与推理，${label}，`) }));
      const href = screen.getByRole("link", { name: "查看本阶段记录" }).getAttribute("href")!;
      expect(new URL(href, window.location.origin).searchParams.get("tab")).toBe(tab);
    }
  });

  it("loads a filtered timeline by cursor, deduplicates overlap, and retries pagination without losing evidence", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(respond(summary()))
      .mockResolvedValueOnce(respond(timeline([event("first", "作品第一版")], "cursor /+")))
      .mockResolvedValueOnce(respond({ message: "暂时无法读取下一页" }, 503))
      .mockResolvedValueOnce(respond(timeline([event("first", "作品第一版"), event("second", "作品第二版")])));
    vi.stubGlobal("fetch", fetcher);
    render(<LearningProfile offeringId="offering" enrollmentId="member" role="teacher" initialView="timeline" />);
    expect(await screen.findByText("作品第一版")).toBeVisible();
    expect(new URL(fetcher.mock.calls[1][0], window.location.origin).searchParams.get("instanceId")).toBe("classroom");
    fireEvent.click(screen.getByText("查看原始记录"));
    expect(screen.getByText("原始记录中的修改原因")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "加载更多记录" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("暂时无法读取下一页");
    expect(screen.getByText("作品第一版")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
    expect(await screen.findByText("作品第二版")).toBeVisible();
    expect(screen.getAllByText("作品第一版")).toHaveLength(1);
    expect(screen.getByText("已显示当前范围的全部记录")).toBeVisible();
    for (const index of [2, 3]) expect(new URL(fetcher.mock.calls[index][0], window.location.origin).searchParams.get("cursor")).toBe("cursor /+");
  });

  it("does not expose stale student data after a quick roster switch even if an old request resolves", async () => {
    let resolveOld: (value: Response) => void = () => undefined;
    const old = new Promise<Response>(resolve => { resolveOld = resolve; });
    vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(old).mockResolvedValue(respond(summary({ student: { id: "second", enrollmentId: "other", displayName: "小陈", username: "chen", status: "active" }, todos: [] }))));
    const view = render(<LearningProfile offeringId="offering" enrollmentId="member" role="teacher" />);
    await act(async () => { await Promise.resolve(); });
    view.rerender(<LearningProfile offeringId="offering" enrollmentId="other" role="teacher" />);
    expect(await screen.findByText("科学探究教学班 · 小陈")).toBeVisible();
    await act(async () => { resolveOld(respond(summary())); });
    expect(screen.queryByText("科学探究教学班 · 小林")).not.toBeInTheDocument();
    expect(screen.getByText("科学探究教学班 · 小陈")).toBeVisible();
  });

  it("restores measured charts when a hidden parent becomes visible", async () => {
    measuredWidth = 0;
    mockSummary();
    const { container } = render(<LearningProfile offeringId="offering" enrollmentId="member" role="teacher" />);
    await screen.findByText("科学探究教学班 · 小林");
    expect(container.querySelector(".recharts-surface")).toBeNull();
    measuredWidth = 360;
    act(() => { for (const callback of resizeCallbacks) callback([], {} as ResizeObserver); });
    await waitFor(() => expect(container.querySelectorAll(".recharts-surface")).toHaveLength(1));
    expect(container.querySelector(".recharts-surface")).toHaveAttribute("width", "360");
  });

  it("restores the student's view and shared classroom filter on browser navigation", async () => {
    window.history.replaceState({}, "", "/student/courses/offering?tab=records&profileView=evaluation&classroom=classroom");
    mockSummary(summary({ role: "student", classrooms: [classroom({ href: "/student/participations/participation", evaluationHref: "/student/participations/participation?tab=evaluation", evaluation: { teacherStatus: "none", publishedAt: at, teacherEvaluation: null, processReport: null } })] }));
    render(<LearningProfile offeringId="offering" role="student" />);
    expect(await screen.findByText("已发布快照")).toBeVisible();
    expect(screen.getByRole("button", { name: "评价反馈" })).toHaveAttribute("aria-pressed", "true");
    window.history.replaceState({}, "", "/student/courses/offering?tab=records&profileView=overview&classroom=all");
    act(() => { window.dispatchEvent(new PopStateEvent("popstate")); });
    expect(screen.getByRole("button", { name: "成长概览" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("combobox", { name: "课堂" })).toHaveValue("");
    expect(screen.queryByRole("list", { name: "知识点已核验得分率" })).not.toBeInTheDocument();
  });

  it("shows a recoverable read error instead of fabricated zeros", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(respond({ message: "无权查看该学生" }, 403)).mockResolvedValueOnce(respond(summary({ classrooms: [], defaultInstanceId: null, todos: [] })));
    vi.stubGlobal("fetch", fetcher);
    render(<LearningProfile offeringId="offering" enrollmentId="member" role="teacher" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("无权查看该学生");
    expect(screen.queryByText("已参与课堂")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
    expect(await screen.findByText("暂无已参与课堂。课程活动和提交仍可在学习历程中查看。")).toBeVisible();
  });

  it("distinguishes an unsupported historical stage from a missing record and a real zero", async () => {
    const legacy = classroom();
    legacy.stages[4] = { key: "reflection", label: "项目评价", status: "not_applicable", progress: null };
    mockSummary(summary({ classrooms: [legacy] }));
    render(<LearningProfile offeringId="offering" enrollmentId="member" role="teacher" />);
    expect(await screen.findByRole("button", { name: "观察与推理，知识讲授，已记录 0%" })).toBeVisible();
    expect(screen.getByRole("button", { name: "观察与推理，成果汇报，暂无记录" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "观察与推理，项目评价，不适用" }));
    expect(screen.getByText("本次课堂未采用该阶段")).toBeVisible();
    expect(screen.queryByRole("link", { name: "查看本阶段记录" })).not.toBeInTheDocument();
  });

  it("refreshes an active classroom on one schedule and pauses while the page is hidden", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    let visible: DocumentVisibilityState = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visible);
    const fetcher = mockSummary(summary({ classrooms: [classroom({ status: "teaching" })] }));
    render(<LearningProfile offeringId="offering" enrollmentId="member" role="teacher" />);
    await screen.findByText("科学探究教学班 · 小林");
    expect(fetcher).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(15_000); });
    expect(fetcher).toHaveBeenCalledTimes(2);
    visible = "hidden";
    await act(async () => { vi.advanceTimersByTime(45_000); });
    expect(fetcher).toHaveBeenCalledTimes(2);
    visible = "visible";
    await act(async () => { vi.advanceTimersByTime(15_000); });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("persists the all-classrooms choice and does not send the URL sentinel to the timeline API", async () => {
    const fetcher = vi.fn().mockImplementation(async (url: string) => respond(url.includes("view=timeline") ? timeline([]) : summary()));
    vi.stubGlobal("fetch", fetcher);
    const view = render(<LearningProfile offeringId="offering" enrollmentId="member" role="teacher" />);
    await screen.findByText("科学探究教学班 · 小林");
    fireEvent.change(screen.getByRole("combobox", { name: "课堂" }), { target: { value: "" } });
    expect(new URLSearchParams(window.location.search).get("classroom")).toBe("all");
    view.rerender(<LearningProfile offeringId="offering" enrollmentId="member" role="teacher" initialView="timeline" />);
    await screen.findByText("当前范围暂无学习记录。可切换到“全部课堂与活动”查看其他活动。");
    expect(screen.getByRole("combobox", { name: "课堂" })).toHaveValue("");
    expect(new URL(fetcher.mock.lastCall![0], window.location.origin).searchParams.has("instanceId")).toBe(false);
  });

  it("rejects an unexpected identity and shows an invalid classroom explicitly without silently using another", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(respond(summary({ student: { id: "other", enrollmentId: "other-member", displayName: "其他学生", username: "other", status: "active" } })))
      .mockResolvedValueOnce(respond(summary()));
    vi.stubGlobal("fetch", fetcher);
    window.history.replaceState({}, "", `${teachersUrl}&classroom=missing-classroom`);
    render(<LearningProfile offeringId="offering" enrollmentId="member" role="teacher" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("档案身份与当前选择不一致");
    expect(screen.queryByText(/其他学生/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
    expect(await screen.findByText("未找到所选课堂的学习记录。")).toBeVisible();
    expect(screen.queryByRole("list", { name: "知识点已核验得分率" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "查看最近课堂" }));
    expect(screen.getByRole("list", { name: "知识点已核验得分率" })).toBeInTheDocument();
  });

  it("links a timeline work version to that saved version", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(respond(summary())).mockResolvedValueOnce(respond(timeline([event("version:saved-version", "作品原始版本")]))));
    render(<LearningProfile offeringId="offering" enrollmentId="member" role="teacher" initialView="timeline" />);
    const link = await screen.findByRole("link", { name: "查看完整记录" });
    const url = new URL(link.getAttribute("href")!, window.location.origin);
    expect(url.searchParams.get("tab")).toBe("project");
    expect(url.searchParams.get("versionId")).toBe("saved-version");
  });
});
