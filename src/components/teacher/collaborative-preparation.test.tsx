import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CollaborativePreparation } from "./collaborative-preparation";
import { FastCourseGenerator } from "./fast-course-generator";
import type { PreparationPlan, PreparationSessionSnapshot } from "@/lib/collaborative-preparation/types";
import { preparationGenerationSettingsFixture as generationSettings } from "@/lib/collaborative-preparation/fixtures.test-support";
import type { Course } from "@/lib/session/types";
import { emptyResourcePackageDraft } from "@/lib/resource-package/types";
import { createPblTemplateCourse } from "@/lib/platform/pbl-template";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

function plan(): PreparationPlan {
  return {
    courseName: "校园数据分析", subject: "信息科技", grade: "初一", totalMinutes: 45,
    learnerContext: "学生会读取简单表格，尚未学习比较图表。", learningObjectives: ["根据数据选择合适图表并解释原因"],
    knowledgePoints: [{ id: "k1", name: "图表选择", depth: "能说明比较数量与观察变化的区别", teachingApproach: "比较校园用水量的两种图表" }],
    teachingApproach: "先比较实例，再独立选择并说明理由", teacherRequirements: ["保留校园生活情境"],
    stagePlan: { source: "collaborative-preparation", schemaVersion: 2, totalMinutes: 45, lessonCount: 1, minutesPerLesson: 45,
      drivingQuestion: "如何向同学解释校园用水变化？", projectTask: "制作带有解释的图表",
      stages: emptyResourcePackageDraft().stages.map((stage) => ({ ...stage, durationMin: 9, requirements: "分析校园数据", outputs: "图表与解释", teacherActions: "组织比较", aiActions: "追问选择依据" })),
      evaluationCriteria: "图表与数据一致，解释有依据", reflectionQuestions: ["图表选择如何影响理解？"],
      finalDeliverables: [{ id: "d1", name: "校园用水图表", format: "图片和文字", requirements: "包含数据来源与解释", required: true }],
    },
  };
}
function snapshot(patch: Partial<PreparationSessionSnapshot> = {}): PreparationSessionSnapshot {
  return {
    id: "session-1", revision: 2, status: "discussing", turns: [{ id: "turn-1", role: "user", content: "想让学生比较校园用水量", createdAt: "2026-10-23T00:00:00Z" }],
    currentQuestion: { id: "depth", prompt: "这节课希望学生解释到什么程度？", reason: "这会影响案例和检测的安排。", options: [
      { id: "basic", label: "读出图表信息", description: "重点识别数量，适合首次接触图表。" },
      { id: "compare", label: "比较并解释选择", description: "要求说明选择依据，需要更多讨论时间。" },
    ] },
    plan: plan(), fieldOrigins: { grade: "teacher-stated", teachingApproach: "ai-proposed" }, readyToConfirm: false, missingFields: [], suggestions: [],
    referenceIds: [], referenceMaterials: [], textbookSelections: [], confirmed: null, error: null, ...patch,
  };
}
function props() {
  return { courseId: "course-1", teacherId: "teacher-1", referenceMaterials: [], textbookSelections: [], sourceControls: <div>参考资料选择区</div>, generationSettings, generationSettingsControls: () => <div>生成设置区</div>, onRestoreSources: vi.fn(), onConfirmed: vi.fn(async () => undefined) };
}

async function chooseGenerationSetting(name: string, option: string) {
  fireEvent.keyDown(screen.getByRole("combobox", { name }), { key: "Enter" });
  fireEvent.keyDown(await screen.findByRole("option", { name: option }), { key: "Enter" });
}

async function openPackageImport() {
  fireEvent.keyDown(await screen.findByRole("button", { name: "更多备课操作" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "导入交接包" }));
}

describe("CollaborativePreparation", () => {
  beforeEach(() => { vi.clearAllMocks(); window.sessionStorage.clear(); window.localStorage.clear(); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("starts from natural language and saves the submitted intent without starting generation", async () => {
    const calls: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init?: RequestInit) => {
      if (!init?.method) return Response.json({ session: null });
      calls.push(JSON.parse(String(init.body)));
      return Response.json({ session: snapshot() });
    }));
    const input = props(); render(<CollaborativePreparation {...input} />);
    expect(await screen.findByLabelText("课程想法")).toBeEnabled();
    expect(screen.queryByRole("dialog", { name: "生成设置" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /更多生成设置/ }));
    expect(screen.getByRole("dialog", { name: "生成设置" })).toHaveTextContent("生成设置区");
    expect(calls).toEqual([]);
    fireEvent.change(screen.getByLabelText("课程想法"), { target: { value: "我想上校园数据分析课" } });
    fireEvent.click(screen.getByRole("button", { name: "开始协同备课" }));
    expect(await screen.findByText("这节课希望学生解释到什么程度？")).toBeTruthy();
    expect(calls).toEqual([expect.objectContaining({ revision: 0, requestId: expect.any(String), message: "我想上校园数据分析课", referenceIds: [], generationSettings })]);
    expect(screen.queryByText("生成设置区")).toBeNull();
    expect(input.onConfirmed).not.toHaveBeenCalled();
  });

  it("keeps the saved idea unsent while settings change before the first discussion", async () => {
    const mutations: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init?: RequestInit) => {
      if (!init?.method) return Response.json({ session: null });
      mutations.push(JSON.parse(String(init.body)));
      return Response.json({ session: snapshot() });
    }));
    const input = props();
    window.sessionStorage.setItem("openpbl:preparation-message:v1:teacher-1:course-1", "用校园用水数据认识图表");
    const view = render(<CollaborativePreparation {...input} />);
    expect(await screen.findByLabelText("课程想法")).toHaveValue("用校园用水数据认识图表");
    const chosen = { ...input.generationSettings, studentTimeReservePercent: 0 };
    view.rerender(<CollaborativePreparation {...input} generationSettings={chosen} />);
    expect(mutations).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "开始协同备课" }));
    await screen.findByRole("heading", { name: "这节课希望学生解释到什么程度？" });
    expect(mutations).toEqual([expect.objectContaining({ revision: 0, message: "用校园用水数据认识图表", generationSettings: chosen })]);
    expect(screen.getByLabelText("备课想法")).toHaveValue("");
    expect(input.onConfirmed).not.toHaveBeenCalled();
  });

  it("keeps an entry idea unsent when a server discussion already exists", async () => {
    const mutations: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init?: RequestInit) => {
      if (init?.method) mutations.push(JSON.parse(String(init.body)));
      return Response.json({ session: snapshot() });
    }));
    window.sessionStorage.setItem("openpbl:preparation-message:v1:teacher-1:course-1", "可能重复输入的首轮想法");
    render(<CollaborativePreparation {...props()} />);
    await screen.findByRole("heading", { name: "这节课希望学生解释到什么程度？" });
    expect(screen.getByLabelText("备课想法")).toHaveValue("可能重复输入的首轮想法");
    expect(window.sessionStorage.getItem("openpbl:preparation-message:v1:teacher-1:course-1")).toBe("可能重复输入的首轮想法");
    expect(mutations).toEqual([]);
  });

  it("retains a failed initial idea and retries the same request identity without an automatic retry", async () => {
    const mutations: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init?: RequestInit) => {
      if (!init?.method) return Response.json({ session: null });
      mutations.push(JSON.parse(String(init.body)));
      if (mutations.length === 1) throw new Error("首轮网络中断");
      return Response.json({ session: snapshot() });
    }));
    const input = props();
    const view = render(<CollaborativePreparation {...input} />);
    fireEvent.change(await screen.findByLabelText("课程想法"), { target: { value: "从校园观察开始这节课" } });
    fireEvent.click(screen.getByRole("button", { name: "开始协同备课" }));
    expect(await screen.findByText("首轮网络中断")).toBeVisible();
    expect(screen.getByLabelText("课程想法")).toHaveValue("从校园观察开始这节课");
    expect(window.sessionStorage.getItem("openpbl:preparation-message:v1:teacher-1:course-1")).toBe("从校园观察开始这节课");
    view.rerender(<CollaborativePreparation {...input} generationSettings={{ ...input.generationSettings, studentTimeReservePercent: 0 }} />);
    expect(mutations).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "重试本次提交" }));
    await screen.findByRole("heading", { name: "这节课希望学生解释到什么程度？" });
    expect(mutations).toHaveLength(2);
    expect(mutations[1]).toEqual(mutations[0]);
    expect(screen.getByLabelText("备课想法")).toHaveValue("");
    expect(input.onConfirmed).not.toHaveBeenCalled();
  });

  it("supports choosing an option with a personal explanation and a freeform alternative", async () => {
    const calls: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init?: RequestInit) => {
      if (init?.method) calls.push(JSON.parse(String(init.body)));
      return Response.json({ session: snapshot({ revision: calls.length + 2 }) });
    }));
    render(<CollaborativePreparation {...props()} />);
    fireEvent.click(await screen.findByRole("radio", { name: /比较并解释选择/ }));
    fireEvent.change(screen.getByLabelText("备课想法"), { target: { value: "但不涉及公式推导" } });
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ revision: 2, selectedOptionId: "compare", message: "比较并解释选择\n补充：但不涉及公式推导" });
    await waitFor(() => expect(screen.getByRole("radio", { name: "其他／自己输入" })).toBeEnabled());
    fireEvent.click(screen.getByRole("radio", { name: "其他／自己输入" }));
    fireEvent.change(screen.getByLabelText("备课想法"), { target: { value: "我更希望学生先找出误导性的图表" } });
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toMatchObject({ revision: 3, message: "我更希望学生先找出误导性的图表" });
    expect(calls[1]).not.toHaveProperty("selectedOptionId");
  });

  it("lets the teacher review and start a restored plan without starting it on load", async () => {
    const ready = snapshot({ status: "ready", readyToConfirm: true, currentQuestion: null });
    const confirmed = { sessionId: ready.id, revision: 3, confirmedAt: "2026-10-23T01:00:00Z", confirmedBy: "teacher-1", plan: plan(), referenceIds: [], textbookSelections: [] };
    const mutations: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init?: RequestInit) => {
      if (!init?.method) return Response.json({ session: ready });
      mutations.push(JSON.parse(String(init.body)));
      return Response.json({ session: { ...ready, revision: 3, status: "confirmed", confirmed } });
    }));
    const input = props(); render(<CollaborativePreparation {...input} />);
    await screen.findByRole("button", { name: "方案与设置" });
    expect(input.onConfirmed).not.toHaveBeenCalled();
    expect(screen.queryByRole("timer")).toBeNull();
    expect(screen.queryByRole("button", { name: "确认方案并开始生成" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "方案与设置" }));
    expect(screen.getByLabelText("完整课程方案")).toHaveTextContent("45 分钟");
    expect(screen.getByLabelText("完整课程方案")).toHaveTextContent("图表与数据一致，解释有依据");
    expect(screen.getByLabelText("完整课程方案")).toHaveTextContent("校园用水图表");
    expect(input.onConfirmed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认方案并开始生成" }));
    await waitFor(() => expect(input.onConfirmed).toHaveBeenCalledWith(confirmed));
    expect(mutations).toEqual([expect.objectContaining({ action: "confirm", revision: 2 })]);
  });

  it("starts once after fifteen visible seconds when a saved discussion finishes", async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const discussing = snapshot();
    const processing = snapshot({ revision: 3, status: "processing", currentQuestion: null });
    const ready = { ...processing, status: "ready" as const, readyToConfirm: true, turns: [
      ...processing.turns, { id: "ready-assistant", role: "assistant" as const, content: "方案已整理好。", createdAt: "2026-10-23T00:01:00Z" },
    ] };
    const confirmed = { sessionId: ready.id, revision: 4, confirmedAt: "2026-10-23T00:02:00Z", confirmedBy: "teacher-1", plan: plan(), referenceIds: [], textbookSelections: [] };
    const confirm = vi.fn();
    let session = discussing;
    let polls = 0;
    vi.stubGlobal("fetch", vi.fn(async (_url, init?: RequestInit) => {
      if (init?.method === "POST") {
        session = ready;
        return Response.json({ session: processing }, { status: 202 });
      }
      if (init?.method === "PATCH") {
        confirm(JSON.parse(String(init.body)));
        return Response.json({ session: { ...ready, revision: 4, status: "confirmed", confirmed } });
      }
      const key = new Headers(init?.headers).get("X-Preparation-Processing");
      if (key) {
        expect(key).toBe(`${processing.id}:3`);
        if (++polls === 1) return new Response(null, { status: 204 });
      }
      return Response.json({ session });
    }));

    const input = props();
    input.onConfirmed.mockRejectedValueOnce(new Error("课程生成暂不可用"));
    render(<CollaborativePreparation {...input} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    fireEvent.change(screen.getByLabelText("备课想法"), { target: { value: "保留学校用水案例" } });
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.queryByRole("timer")).toBeNull();

    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(polls).toBe(1);
    expect(screen.queryByRole("timer")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    const actions = screen.getByRole("region", { name: "课程生成操作" });
    expect(within(actions).getByRole("timer")).toHaveTextContent("15 秒后自动开始生成");
    expect(within(screen.getByRole("region", { name: "当前备课问题" })).queryByRole("button", { name: "开始生成" })).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(14_000); });
    visibility.mockReturnValue("hidden");
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(within(actions).getByRole("timer")).toHaveTextContent("1 秒后自动开始生成");
    expect(confirm).not.toHaveBeenCalled();

    visibility.mockReturnValue("visible");
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: "confirm", revision: 3 }));
    expect(input.onConfirmed).toHaveBeenCalledExactlyOnceWith(confirmed);
    expect(screen.getByRole("alert")).toHaveTextContent("课程生成暂不可用");
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(input.onConfirmed).toHaveBeenCalledTimes(1);
    fireEvent.click(within(actions).getByRole("button", { name: "开始生成" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(input.onConfirmed).toHaveBeenCalledTimes(2);
  });

  it("locks generation settings while confirmation is pending and preserves the selection after failure", async () => {
    const ready = snapshot({ status: "ready", readyToConfirm: true, currentQuestion: null });
    const mutations: Record<string, unknown>[] = [];
    let finishConfirmation!: (response: Response) => void;
    const pendingConfirmation = new Promise<Response>((resolve) => { finishConfirmation = resolve; });
    vi.stubGlobal("fetch", vi.fn(async (_url, init?: RequestInit) => {
      if (!init?.method) return Response.json({ session: ready });
      mutations.push(JSON.parse(String(init.body)));
      return pendingConfirmation;
    }));
    const input = props();
    render(<CollaborativePreparation {...input} generationSettingsControls={(disabled) => <fieldset disabled={disabled}><legend>生成范围</legend>
      <label><input type="radio" name="test-generation-scope" value="full-course" defaultChecked />完整课程</label>
      <label><input type="radio" name="test-generation-scope" value="test-lesson" />测试首小节</label>
    </fieldset>} />);
    fireEvent.click(await screen.findByRole("button", { name: "方案与设置" }));
    const fullCourse = screen.getByRole("radio", { name: "完整课程" });
    const testLesson = screen.getByRole("radio", { name: "测试首小节" });
    expect(testLesson).toBeEnabled();
    fireEvent.click(testLesson);
    expect(testLesson).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "确认方案并开始生成" }));

    await waitFor(() => expect(mutations).toEqual([expect.objectContaining({ action: "confirm", revision: 2 })]));
    expect(fullCourse).toBeDisabled();
    expect(testLesson).toBeDisabled();
    expect(screen.getByRole("button", { name: "确认方案并开始生成" })).toBeDisabled();
    expect(input.onConfirmed).not.toHaveBeenCalled();

    await act(async () => { finishConfirmation(Response.json({ error: "确认保存失败，请稍后重试" }, { status: 503 })); });
    expect(await screen.findByText(/暂时无法保存备课信息。请联系管理员/)).toBeVisible();
    expect(fullCourse).toBeEnabled();
    expect(testLesson).toBeEnabled();
    expect(testLesson).toBeChecked();
    expect(fullCourse).not.toBeChecked();
    expect(screen.getByRole("button", { name: "确认方案并开始生成" })).toBeEnabled();
    expect(input.onConfirmed).not.toHaveBeenCalled();
  });

  it("replays the frozen confirmation after a lost response with an empty answer", async () => {
    const ready = snapshot({ status: "ready", readyToConfirm: true, currentQuestion: null });
    const confirmed = { sessionId: ready.id, revision: ready.revision + 1, confirmedAt: "2026-10-23T00:03:00Z",
      confirmedBy: "teacher-1", plan: plan(), referenceIds: [], textbookSelections: [] };
    const mutations: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init?: RequestInit) => {
      if (!init?.method) return Response.json({ session: ready });
      mutations.push(JSON.parse(String(init.body)));
      if (mutations.length === 1) throw new Error("确认响应丢失");
      return Response.json({ session: { ...ready, revision: confirmed.revision, status: "confirmed", confirmed } });
    }));
    const input = props();
    render(<CollaborativePreparation {...input} />);
    fireEvent.click(await screen.findByRole("button", { name: "开始生成" }));
    fireEvent.click(await screen.findByRole("button", { name: "重试本次提交" }));
    await waitFor(() => expect(input.onConfirmed).toHaveBeenCalledExactlyOnceWith(confirmed));
    expect(mutations).toEqual([expect.objectContaining({ action: "confirm" }), mutations[0]]);
  });

  it("keeps the plan concise and opens complete read-only details without losing the answer", async () => {
    const saved = snapshot();
    const mutations: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init?: RequestInit) => {
      if (init?.method) mutations.push(JSON.parse(String(init.body)));
      return Response.json({ session: saved });
    }));
    const input = props();
    render(<CollaborativePreparation {...input} />);
    const sidebar = await screen.findByRole("complementary", { name: "课程方案摘要" });
    expect(await within(sidebar).findByText("校园数据分析")).toBeVisible();
    expect(within(sidebar).getByText("信息科技 · 初一 · 45 分钟")).toBeVisible();
    expect(within(sidebar).queryByText(saved.plan.stagePlan!.drivingQuestion!)).toBeNull();
    expect(within(sidebar).queryByText(saved.plan.learnerContext!)).toBeNull();
    fireEvent.change(screen.getByLabelText("备课想法"), { target: { value: "保留待提交的想法" } });
    fireEvent.click(screen.getByRole("radio", { name: /比较并解释选择/ }));
    fireEvent.click(within(sidebar).getByRole("button", { name: "查看阶段与成果" }));
    const dialog = screen.getByRole("dialog", { name: "课程方案详情" });
    const stageGroup = within(dialog).getByText("阶段与成果").closest("details")!;
    const overview = within(dialog).getByText("课程概况").closest("details")!;
    expect(stageGroup).toHaveAttribute("open");
    expect(overview).not.toHaveAttribute("open");
    expect(within(dialog).getByText(/图表与数据一致，解释有依据/)).toBeVisible();
    expect(within(dialog).getByText(/包含数据来源与解释/)).toBeVisible();
    expect(within(dialog).getAllByText(/教师行动：组织比较/)).toHaveLength(5);
    expect(within(dialog).queryByRole("button", { name: "确认方案并开始生成" })).toBeNull();
    fireEvent.click(within(dialog).getByText("课程概况"));
    expect(overview).toHaveAttribute("open");
    expect(stageGroup).not.toHaveAttribute("open");
    expect(within(overview).getByText("教师已明确")).toBeVisible();
    expect(within(overview).getAllByText("AI 建议 · 待确认")).toHaveLength(4);
    fireEvent.click(within(dialog).getByRole("button", { name: "返回备课" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByLabelText("备课想法")).toHaveValue("保留待提交的想法");
    expect(screen.getByRole("radio", { name: /比较并解释选择/ })).toBeChecked();
    expect(mutations).toEqual([]);
    expect(input.onConfirmed).not.toHaveBeenCalled();
  });

  it.each([
    { requirements: undefined, description: "这部分还在讨论中，明确后会显示在这里。" },
    { requirements: [], description: "尚未提出特别要求，可在讨论中随时补充。" },
  ])("shows partial and optional information accurately: $description", async ({ requirements, description }) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ session: snapshot({ plan: { courseName: "尚在讨论的课", teacherRequirements: requirements }, missingFields: ["grade", "totalMinutes", "stagePlan"] }) })));
    render(<CollaborativePreparation {...props()} />);
    const sidebar = await screen.findByRole("complementary", { name: "课程方案摘要" });
    expect(await within(sidebar).findByText("尚在讨论的课")).toBeVisible();
    expect(within(sidebar).getByText("时长待明确")).toBeVisible();
    const missing = within(sidebar).getByText("还需明确 3 项").closest("details")!;
    expect(missing).not.toHaveAttribute("open");
    expect(within(missing).getByText("教学阶段与时间安排")).not.toBeVisible();
    fireEvent.click(within(sidebar).getByRole("button", { name: "查看教师要求" }));
    const dialog = screen.getByRole("dialog", { name: "课程方案详情" });
    const group = within(dialog).getByText("教师要求").closest("details")!;
    expect(group).toHaveAttribute("open");
    expect(within(group).getByText(description)).toBeVisible();
    expect(within(group).queryByText("教师已确认")).toBeNull();
  });

  it("restores saved sources and allows correcting the plan without losing the history", async () => {
    const saved = snapshot({ referenceIds: ["ref-1"], referenceMaterials: [{ id: "ref-1", fileName: "教材节选.md" }] });
    const mutations: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init?: RequestInit) => {
      if (init?.method) mutations.push(JSON.parse(String(init.body)));
      return Response.json({ session: saved });
    }));
    const input = props(); render(<CollaborativePreparation {...input} referenceMaterials={saved.referenceMaterials} />);
    await waitFor(() => expect(screen.getByRole("button", { name: /沟通记录/ })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: /沟通记录/ }));
    expect(await screen.findByText("想让学生比较校园用水量")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "返回当前问题" }));
    expect(input.onRestoreSources).toHaveBeenCalledWith(saved.referenceMaterials, []);
    fireEvent.click(screen.getByRole("button", { name: "修改已有理解" }));
    fireEvent.change(screen.getByLabelText("修改课程设想"), { target: { value: "实际是初二学生，请提高比较难度" } });
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));
    await waitFor(() => expect(mutations).toHaveLength(1));
    expect(mutations[0]).toMatchObject({ action: "revise", message: "实际是初二学生，请提高比较难度", referenceIds: ["ref-1"] });
    await waitFor(() => expect(screen.getByRole("button", { name: "提交回答" })).toBeDisabled());
    fireEvent.click(screen.getByRole("button", { name: /沟通记录/ }));
    expect(screen.getByText("想让学生比较校园用水量")).toBeTruthy();
  });

  it("keeps the active question separate from the transcript and restores historical question choices", async () => {
    const saved = snapshot();
    saved.turns.push({ id: "assistant-1", role: "assistant", content: "先讨论教学深度。", createdAt: "2026-10-23T00:01:00Z", question: saved.currentQuestion });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ session: saved })));
    render(<CollaborativePreparation {...props()} />);
    const current = await screen.findByRole("region", { name: "当前备课问题" });
    expect(await within(current).findByRole("heading", { name: saved.currentQuestion!.prompt })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "备课讨论记录" })).toBeNull();
    fireEvent.change(screen.getByLabelText("备课想法"), { target: { value: "保留我的补充" } });
    fireEvent.click(screen.getByRole("button", { name: /沟通记录/ }));
    const history = screen.getByRole("dialog", { name: "沟通记录" });
    expect(within(history).getByText("想让学生比较校园用水量")).toBeTruthy();
    expect(within(history).getByText(saved.currentQuestion!.prompt)).toBeTruthy();
    fireEvent.click(within(history).getByText("查看当时的选项"));
    expect(within(history).getByText("比较并解释选择")).toBeVisible();
    fireEvent.click(within(history).getByRole("button", { name: "返回当前问题" }));
    expect(screen.getByLabelText("备课想法")).toHaveValue("保留我的补充");
    expect(screen.getByRole("radio", { name: /比较并解释选择/ })).toBeEnabled();
  });

  it("retries a lost response with the same request identity and preserves the typed answer", async () => {
    const mutations: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init?: RequestInit) => {
      if (!init?.method) return Response.json({ session: snapshot() });
      mutations.push(JSON.parse(String(init.body)));
      if (mutations.length === 1) throw new Error("网络中断");
      return Response.json({ session: snapshot({ revision: 3 }) });
    }));
    render(<CollaborativePreparation {...props()} />);
    await screen.findByRole("radio", { name: "其他／自己输入" });
    fireEvent.change(screen.getByLabelText("备课想法"), { target: { value: "先比较错误图表" } });
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));
    await screen.findByText("网络中断");
    expect(screen.getByLabelText("备课想法")).toHaveValue("先比较错误图表");
    fireEvent.click(screen.getByRole("button", { name: "重试本次提交" }));
    await waitFor(() => expect(mutations).toHaveLength(2));
    expect(mutations[1]).toEqual(mutations[0]);
  });

  it("accepts restored JSONB textbook objects with reordered keys, books, chapters, and references", async () => {
    const saved = snapshot({ status: "ready", readyToConfirm: true, currentQuestion: null,
      referenceIds: ["ref-b", "ref-a"], textbookSelections: [
        { sectionIds: ["s2", "s1"], primary: true, revisionId: "book-b" },
        { sectionIds: [], primary: false, revisionId: "book-a" },
      ],
    });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ session: saved })));
    render(<CollaborativePreparation {...props()}
      referenceMaterials={[{ id: "ref-a", fileName: "A.md" }, { id: "ref-b", fileName: "B.md" }]}
      textbookSelections={[{ revisionId: "book-a", primary: false, sectionIds: [] }, { revisionId: "book-b", primary: true, sectionIds: ["s1", "s2"] }]} />);
    expect(await screen.findByRole("button", { name: "方案与设置" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "根据新资料更新方案" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "方案与设置" }));
    expect(screen.getByRole("button", { name: "确认方案并开始生成" })).toBeEnabled();
  });

  it.each(["primary", "chapters"])("requires discussion when the selected textbook %s actually changes", async (change) => {
    const selections = [{ revisionId: "book-a", primary: true, sectionIds: ["s1", "s2"] }, { revisionId: "book-b", primary: false, sectionIds: [] }];
    const saved = snapshot({ status: "ready", readyToConfirm: true, currentQuestion: null, textbookSelections: selections });
    const mutations: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init?: RequestInit) => {
      if (init?.method) mutations.push(JSON.parse(String(init.body)));
      return Response.json({ session: saved });
    }));
    const changed = change === "primary" ? selections.map(book => ({ ...book, primary: !book.primary })) : selections.map(book => book.revisionId === "book-a" ? { ...book, sectionIds: ["s1", "s3"] } : book);
    render(<CollaborativePreparation {...props()} textbookSelections={changed} />);
    expect(await screen.findByRole("button", { name: "方案与设置" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "根据新资料更新方案" }));
    await waitFor(() => expect(mutations).toHaveLength(1));
    expect(mutations[0]).toMatchObject({ action: "revise", textbookSelections: changed });
  });

  it("requires updating the plan when selected source materials change", async () => {
    const ready = snapshot({ status: "ready", readyToConfirm: true, currentQuestion: null });
    const mutations: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init?: RequestInit) => {
      if (init?.method) mutations.push(JSON.parse(String(init.body)));
      return Response.json({ session: ready });
    }));
    render(<CollaborativePreparation {...props()} referenceMaterials={[{ id: "new-source", fileName: "新增资料.md" }]} />);
    expect(await screen.findByRole("button", { name: "方案与设置" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "根据新资料更新方案" }));
    await waitFor(() => expect(mutations).toHaveLength(1));
    expect(mutations[0]).toMatchObject({ action: "revise", referenceIds: ["new-source"] });
  });
});

describe("FastCourseGenerator collaborative entry", () => {
  beforeEach(() => { vi.clearAllMocks(); window.sessionStorage.clear(); window.localStorage.clear(); });
  afterEach(() => vi.unstubAllGlobals());

  it("opens the composer by default and restores the idea, compact settings and textbooks on refresh", async () => {
    let saved: PreparationSessionSnapshot | null = null;
    const mutations: Record<string, unknown>[] = [];
    const requests: string[] = [];
    const textbook = { id: "book", title: "校园数据分析教材", currentRevision: { id: "book-v1", version: 1, status: "WAITING_EMBEDDING" } };
    const section = { id: "water-analysis", title: "校园用水分析", level: 1 };
    const subsection = { id: "water-records", title: "记录用水量", level: 2, parentId: section.id };
    const selections = [{ revisionId: "book-v1", sectionIds: [section.id, subsection.id], primary: true }];
    vi.stubGlobal("fetch", vi.fn(async (url, init?: RequestInit) => {
      requests.push(String(url));
      if (String(url).endsWith("/collaborative-preparation")) {
        if (init?.method === "POST") {
          mutations.push(JSON.parse(String(init.body)));
          saved = snapshot({ textbookSelections: selections, resolvedTextbooks: [{ ...selections[0], title: textbook.title }] });
        }
        return Response.json({ session: saved });
      }
      if (String(url).includes("?view=sections")) return Response.json({ sections: [section, subsection] });
      if (String(url).includes("?view=section-preview")) return Response.json({ excerpts: [] });
      return Response.json({ backgroundEnabled: true, job: null, textbooks: [textbook] });
    }));
    const input = { course: { id: "entry-course", content: {} } as Course, teacherId: "teacher-1", onOpenDetailed: vi.fn(), simplified: true };
    window.localStorage.setItem("openpbl:generation-settings:v1:teacher-1:entry-course:collaborative-preparation", JSON.stringify({
      ...generationSettings, generationScope: "full-course", options: { ...generationSettings.options, enableVideoGeneration: true },
    }));
    const first = render(<FastCourseGenerator {...input} />);
    const idea = await screen.findByRole("textbox", { name: "课程想法" });
    expect(idea).toBeVisible();
    expect(screen.getByRole("button", { name: "视频" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("dialog", { name: "生成设置" })).toBeNull();
    expect(requests.some((url) => url.endsWith("/resource-package"))).toBe(false);
    expect(screen.getByRole("button", { name: "开始协同备课" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("课程想法"), { target: { value: "  " } });
    expect(screen.getByRole("button", { name: "开始协同备课" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("课程想法"), { target: { value: "我想带学生分析校园用水量" } });
    fireEvent.click(screen.getByRole("button", { name: "更多生成设置" }));
    await chooseGenerationSetting("生成范围", "测试首小节");
    fireEvent.click(screen.getByRole("button", { name: "引用教材" }));
    fireEvent.click(await screen.findByRole("button", { name: new RegExp(`^${textbook.title}`) }));
    expect(screen.queryByRole("radio", { name: `设为主参考：${textbook.title}` })).toBeNull();
    fireEvent.click(await screen.findByRole("checkbox", { name: section.title }));
    expect(screen.getByRole("checkbox", { name: subsection.title })).toBeChecked();
    expect(screen.getByRole("radio", { name: `设为主参考：${textbook.title}` })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "完成" }));
    expect(window.sessionStorage.getItem("openpbl:preparation-message:v1:teacher-1:entry-course")).toBe("我想带学生分析校园用水量");
    first.unmount();

    const second = render(<FastCourseGenerator {...input} />);
    expect(await screen.findByRole("textbox", { name: "课程想法" })).toHaveValue("我想带学生分析校园用水量");
    expect(screen.getByRole("button", { name: /生成设置.*测试首小节/ })).toBeVisible();
    expect(screen.getByRole("button", { name: /引用教材.*1 本/ })).toBeVisible();
    expect(mutations).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "开始协同备课" }));
    await screen.findByRole("heading", { name: "这节课希望学生解释到什么程度？" });
    expect(mutations).toEqual([expect.objectContaining({ revision: 0, message: "我想带学生分析校园用水量", textbookSelections: selections,
      generationSettings: expect.objectContaining({ generationScope: "test-lesson",
        options: { ...generationSettings.options, enableVideoGeneration: false } }) })]);
    expect(screen.getByText(textbook.title, { exact: false, selector: "li" })).toBeVisible();
    expect(screen.getByLabelText("备课想法")).toHaveValue("");
    expect(window.sessionStorage.getItem("openpbl:preparation-message:v1:teacher-1:entry-course")).toBe("");
    second.unmount();

    render(<FastCourseGenerator {...input} />);
    await screen.findByRole("heading", { name: "这节课希望学生解释到什么程度？" });
    expect(mutations).toHaveLength(1);
    expect(screen.queryByLabelText("课程想法")).toBeNull();
  });

  it("persists independent settings across mode switches, remounts, and a new browser session", async () => {
    const draft = emptyResourcePackageDraft();
    vi.stubGlobal("fetch", vi.fn(async (url) => {
      if (String(url).endsWith("/collaborative-preparation")) return Response.json({ session: null });
      if (String(url).endsWith("/resource-package")) return Response.json({ job: { id: "package-job", status: "ready", package: {
        schemaVersion: 1, id: "package-1", revision: 1, confirmedAt: "2026-10-23T00:00:00Z", source: { id: "upload", fileName: "资料.zip", url: "/upload" }, documents: {},
        draft: { ...draft, courseName: "校园数据", grade: "初一", totalMinutes: 45 },
      } } });
      return Response.json({ backgroundEnabled: true, job: null, textbooks: [] });
    }));
    const input = { course: { id: "settings-course", content: {} } as Course, teacherId: "teacher-1", onOpenDetailed: vi.fn(), simplified: true };
    const first = render(<FastCourseGenerator {...input} />);
    const deepInteraction = await screen.findByRole("button", { name: "深度交互" });
    const voice = screen.getByRole("button", { name: "语音" });
    for (const toggle of within(screen.getByRole("group", { name: "生成选项" })).getAllByRole("button", { pressed: false })) expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(within(screen.getByRole("group", { name: "生成选项" })).getAllByRole("button", { pressed: false })).toHaveLength(5);
    fireEvent.click(deepInteraction);
    expect(deepInteraction).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(voice);
    fireEvent.click(screen.getByRole("button", { name: "更多生成设置" }));
    const settings = screen.getByRole("dialog", { name: "生成设置" });
    expect(within(settings).getByRole("combobox", { name: "生成范围" })).toHaveTextContent("完整课程");
    expect(within(settings).getByRole("combobox", { name: "课堂检测" })).toHaveTextContent("普通检测");
    expect(within(settings).queryByRole("combobox", { name: "学生机动时间" })).toBeNull();
    await chooseGenerationSetting("生成范围", "测试首小节");
    await openPackageImport();
    await screen.findByRole("button", { name: "开始生成课程" });
    fireEvent.click(screen.getByText("生成设置", { selector: "summary", exact: false }));
    expect(screen.getByRole("button", { name: "开启深度交互模式" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "开启首小节测试模式" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /语音：/ })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "开启深度作答模式" }));
    fireEvent.click(screen.getByRole("button", { name: "返回协同备课" }));
    fireEvent.click(await screen.findByRole("button", { name: /生成设置.*测试首小节/ }));
    expect(screen.getByRole("combobox", { name: "生成范围" })).toHaveTextContent("测试首小节");
    expect(screen.getByRole("combobox", { name: "课堂检测" })).toHaveTextContent("普通检测");
    expect(screen.getByRole("button", { name: "语音" })).toHaveAttribute("aria-pressed", "true");
    first.unmount();
    window.sessionStorage.clear();
    render(<FastCourseGenerator {...input} />);
    fireEvent.click(await screen.findByRole("button", { name: /生成设置.*测试首小节/ }));
    expect(screen.getByRole("combobox", { name: "生成范围" })).toHaveTextContent("测试首小节");
    expect(screen.getByRole("button", { name: "深度交互" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "语音" })).toHaveAttribute("aria-pressed", "true");
    await openPackageImport();
    await screen.findByRole("button", { name: "开始生成课程" });
    expect(screen.getByText("生成设置", { selector: "summary", exact: false })).toHaveTextContent("完整课程 · 综合简答 · 讲授模式");
  });

  it("prioritizes the current course source over browser memory and isolates an older package task's settings", async () => {
    window.localStorage.setItem("openpbl:preparation-mode:v1:teacher-1:source-course", "resource-package");
    vi.stubGlobal("fetch", vi.fn(async (url) => {
      if (String(url).endsWith("/collaborative-preparation")) return Response.json({ session: snapshot({ status: "ready", readyToConfirm: true, currentQuestion: null }) });
      if (String(url).endsWith("/design-generation")) return Response.json({ backgroundEnabled: true, job: {
        id: "old-package-job", status: "failed", step: "knowledgePoints", progress: 0, trace: [],
        requestPreview: { resourcePackageId: "old-package", generationMode: "deep-interaction", generationScope: "test-lesson" },
      } });
      return Response.json({ job: null, textbooks: [] });
    }));
    render(<FastCourseGenerator course={{ id: "source-course", content: { preparationSource: "collaborative-preparation" } } as Course} teacherId="teacher-1" onOpenDetailed={vi.fn()} simplified />);
    fireEvent.click(await screen.findByRole("button", { name: "方案与设置" }));
    expect(screen.getByRole("heading", { name: "AI 协同备课" })).toBeVisible();
    expect(screen.getByRole("combobox", { name: "生成范围" })).toHaveTextContent("完整课程");
    expect(screen.getByRole("combobox", { name: "课堂检测" })).toHaveTextContent("普通检测");
    expect(screen.getByRole("button", { name: "深度交互" })).toHaveAttribute("aria-pressed", "false");
  });

  it("resumes a failed collaborative first draft without creating a task or reconfirming the plan", async () => {
    const confirmed = { sessionId: "session-1", revision: 3, confirmedAt: "2026-10-23T01:00:00Z", confirmedBy: "teacher-1", plan: plan(), referenceIds: [], textbookSelections: [] };
    const mutations: Array<{ url: string; method: string; body: unknown }> = [];
    const job = { id: "saved-collaborative-job", status: "failed", version: 3, step: "teachingOutline", stepIndex: 2, progress: 45, trace: [],
      requestPreview: { preparationSessionId: confirmed.sessionId, preparationRevision: confirmed.revision, confirmedPreparation: confirmed },
    };
    vi.stubGlobal("fetch", vi.fn(async (url, init?: RequestInit) => {
      if (init?.method && init.method !== "GET") mutations.push({ url: String(url), method: init.method, body: JSON.parse(String(init.body)) });
      if (String(url).endsWith("/collaborative-preparation")) return Response.json({ session: snapshot({ status: "confirmed", revision: 3, confirmed, readyToConfirm: true, currentQuestion: null }) });
      if (String(url).endsWith("/design-generation")) return Response.json({ backgroundEnabled: true, job: init?.method === "PATCH" ? { ...job, status: "queued" } : job });
      return Response.json({ job: null, textbooks: [] });
    }));
    const course = createPblTemplateCourse("resume-course");
    course.content.preparationSource = "collaborative-preparation";
    course.content.confirmedPreparation = confirmed;
    render(<FastCourseGenerator course={course} teacherId="teacher-1" onOpenDetailed={vi.fn()} simplified />);
    const resume = await screen.findByRole("button", { name: "恢复生成" });
    await screen.findByRole("button", { name: "方案与设置" });
    expect(screen.getByRole("button", { name: "修改已有理解" })).toBeEnabled();
    fireEvent.click(resume);
    await waitFor(() => expect(mutations).toEqual([{ url: "/api/courses/resume-course/design-generation", method: "PATCH", body: { action: "recover", requestId: expect.any(String), expectedVersion: 3 } }]));
    await waitFor(() => expect(screen.queryByRole("button", { name: "恢复生成" })).toBeNull());
    expect(confirmed.revision).toBe(3);
  });

  it("generates with the saved settings and textbook revisions after opening a restored plan", async () => {
    const textbookSelections = [{ revisionId: "main-book", primary: true, sectionIds: [] }, { revisionId: "secondary-book", primary: false, sectionIds: [] }];
    const ready = snapshot({ status: "ready", readyToConfirm: true, currentQuestion: null, generationSettings,
      resolvedTextbooks: [{ ...textbookSelections[0], title: "数据实践" }, { ...textbookSelections[1], title: "图表案例" }] });
    const confirmed = { sessionId: ready.id, revision: 3, confirmedAt: "2026-10-23T01:00:00Z", confirmedBy: "teacher-1", plan: plan(), generationSettings, referenceIds: [], textbookSelections };
    const requests: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url, init?: RequestInit) => {
      const request = { url: String(url), method: init?.method ?? "GET", body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined }; requests.push(request);
      if (String(url).endsWith("/collaborative-preparation")) return Response.json({ session: init?.method === "PATCH" ? { ...ready, status: "confirmed", confirmed } : ready });
      if (String(url).endsWith("/design-generation")) return Response.json({ backgroundEnabled: true, job: null });
      if (String(url).endsWith("/resource-package")) return Response.json({ job: null });
      if (String(url).startsWith("/api/textbooks")) return Response.json({ textbooks: [] });
      throw new Error(`Unexpected request ${url}`);
    }));
    window.sessionStorage.setItem("openpbl:preparation-message:v1:teacher-1:course-1", "从校园生活开始讨论");
    render(<FastCourseGenerator course={{ id: "course-1", content: {} } as Course} teacherId="teacher-1" onOpenDetailed={vi.fn()} simplified />);
    await screen.findByRole("button", { name: "方案与设置" });
    expect(screen.getByLabelText("备课想法")).toHaveValue("从校园生活开始讨论");
    expect(requests.some((request) => request.url.endsWith("/collaborative-preparation") && request.method === "POST")).toBe(false);
    fireEvent.click(await screen.findByRole("button", { name: "方案与设置" }));
    const sources = screen.getByRole("region", { name: "采用资料" });
    expect(sources).toHaveTextContent("主参考 数据实践");
    expect(sources).toHaveTextContent("补充参考 图表案例");
    const settings = screen.getByRole("region", { name: "已确认的生成设置" });
    expect(settings).toHaveTextContent("测试首小节 · 综合简答 · 深度交互");
    expect(settings).toHaveTextContent("生成图片、互动白板");
    expect(screen.queryByRole("radio", { name: "测试首小节" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "确认方案并开始生成" }));
    await waitFor(() => expect(requests.some((request) => request.url.endsWith("/design-generation") && request.method === "POST")).toBe(true));
    const generated = requests.find((request) => request.url.endsWith("/design-generation") && request.method === "POST")!;
    expect(generated.body).toMatchObject({ preparationSessionId: "session-1", preparationRevision: 3, referenceIds: [], textbookSelections, ...generationSettings });
    expect(generated.body).not.toHaveProperty("resourcePackageId");
    expect(generated.body).not.toHaveProperty("resourcePackageRevision");
  });
});
