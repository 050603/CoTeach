import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CourseDesignGenerationArtifact } from "@/lib/session/types";
import { QuickGenerationStage } from "./quick-generation-stage";
import { buildQuickClassroomArtifacts, type QuickClassroomGenerationSnapshot } from "@/lib/course-generation/quick-artifacts";

const motionPreference = vi.hoisted(() => ({ reduced: false }));
vi.mock("motion/react", async (importOriginal) => ({
  ...await importOriginal<typeof import("motion/react")>(),
  useReducedMotion: () => motionPreference.reduced,
}));

const outlineArtifact: CourseDesignGenerationArtifact = {
  id: "course-outline",
  kind: "pages",
  eyebrow: "主课脚本 · 页面与资源",
  title: "课程大纲",
  summary: "按课程阶段排列，展示各阶段的页面和资源。",
  accent: "blue",
  items: [
    { label: "launch", value: "认识项目任务", meta: "教师资源 · 5 分钟" },
    { label: "ai-learning", value: "理解核心概念", meta: "学生页面 · 6 分钟" },
    { label: "ai-learning", value: "判断典型案例", meta: "互动页面 · 5 分钟" },
    { label: "proposal", value: "形成初步方案", meta: "学生页面 · 8 分钟" },
    { label: "make", value: "制作项目成果", meta: "学生页面 · 20 分钟" },
  ],
};

afterEach(() => {
  vi.useRealTimers();
  motionPreference.reduced = false;
});

describe("QuickGenerationStage", () => {
  it('updates the admission position and leaves the waiting screen when the course starts', () => {
    const props = { artifacts: [], brief: '课程要求', message: '等待', backgroundEnabled: true, cancelling: false,
      completed: false, confirmCancel: false, onCancel: vi.fn(), onOpenCourse: vi.fn(), onReview: vi.fn(),
      paused: false, progress: 0, reviewAvailable: false, startedAt: null };
    const queue = { reason: 'admission' as const, position: 3, ahead: 2, running: 8,
      submittedAt: '2026-09-24T08:30:00Z', updatedAt: '2026-09-24T08:31:06Z' };
    const view = render(<QuickGenerationStage {...props} queue={queue} courseName="水的蒸发" />);
    expect(screen.getByRole('heading', { name: '水的蒸发' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('当前排第 3 位');
    expect(screen.getByRole('timer')).toHaveTextContent('1 分 06 秒');
    expect(screen.getByRole('status')).not.toContainElement(screen.getByRole('timer'));
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.queryByTestId('course-generation-token-usage')).not.toBeInTheDocument();
    expect(screen.getByText('排队等候')).toHaveAttribute('aria-current', 'step');
    expect(screen.queryByText('正在确认课程定位')).not.toBeInTheDocument();
    view.rerender(<QuickGenerationStage {...props} queue={{ ...queue, position: 1, ahead: 0 }} />);
    expect(screen.getByRole('status')).toHaveTextContent('当前排第 1 位');
    expect(screen.getByText('前方等候').nextElementSibling).toHaveTextContent('0 门');
    expect(screen.getByText('正在生成').nextElementSibling).toHaveTextContent('8 门');
    view.rerender(<QuickGenerationStage {...props} />);
    expect(screen.queryByRole('list', { name: '生成流程' })).not.toBeInTheDocument();
    expect(screen.getByText('正在确认课程定位')).toBeInTheDocument();
  });
  it('counts from the server sample, freezes a stale queue and leaves the durable job alone', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2032-01-01T00:00:00Z'));
    const props = { artifacts: [], brief: '', message: '等待', backgroundEnabled: true, cancelling: false,
      completed: false, confirmCancel: false, onCancel: vi.fn(), onOpenCourse: vi.fn(), onReview: vi.fn(),
      onLeave: vi.fn(), paused: false, progress: 0, reviewAvailable: false, startedAt: null };
    const queue = { reason: 'admission' as const, position: 3, ahead: 2, running: 4,
      submittedAt: '2026-09-24T08:30:00Z', updatedAt: '2026-09-24T08:30:58.500Z' };
    const view = render(<QuickGenerationStage {...props} queue={queue} />);
    expect(screen.getByText(/离开后保留排位/)).toBeVisible();
    act(() => vi.advanceTimersByTime(1_500));
    expect(screen.getByRole('timer')).toHaveTextContent('1 分 00 秒');
    view.rerender(<QuickGenerationStage {...props} queue={queue} syncError="离线" />);
    expect(screen.getByText(/上次同步时/)).toBeVisible();
    expect(screen.queryByText(/离开后保留排位/)).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(10_000));
    expect(screen.getByRole('timer')).toHaveTextContent('58 秒');
    view.rerender(<QuickGenerationStage {...props} queue={{ ...queue, updatedAt: '2026-09-24T08:31:25Z' }} />);
    expect(screen.getByRole('timer')).toHaveTextContent('1 分 25 秒');
    fireEvent.click(screen.getByRole('button', { name: '返回课程库' }));
    expect(props.onLeave).toHaveBeenCalledOnce();
    expect(props.onCancel).not.toHaveBeenCalled();
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('shows a retry window, keeps saved work browsable and stops announcing a queue on cancellation', () => {
    const props = { artifacts: [outlineArtifact], brief: '课程要求', message: '等待', backgroundEnabled: false, cancelling: false,
      completed: false, confirmCancel: false, onCancel: vi.fn(), onOpenCourse: vi.fn(), onReview: vi.fn(),
      onLeave: vi.fn(), paused: false, progress: 60, reviewAvailable: false, startedAt: null };
    const updatedAt = new Date().toISOString();
    const queue = { reason: 'retry' as const, retryAt: new Date(Date.now() + 15_000).toISOString(), resource: '配音' as const, updatedAt };
    const view = render(<QuickGenerationStage {...props} queue={queue} />);
    expect(screen.getByText('正在等待配音名额')).toBeVisible();
    expect(screen.getByText(/原排号已保留.*后重试/)).toBeVisible();
    expect(screen.getByRole('navigation', { name: '生成记录' })).toBeVisible();
    expect(screen.queryByText(/离开后保留排位/)).not.toBeInTheDocument();
    view.rerender(<QuickGenerationStage {...props} queue={{ reason: 'resource', resource: '模型生成、配音', updatedAt }} />);
    expect(screen.getByRole('status')).toHaveTextContent('部分步骤正在等待模型生成、配音');
    view.rerender(<QuickGenerationStage {...props} queued artifacts={[]} />);
    expect(screen.getByText('等待生成课程')).toBeVisible();
    expect(screen.queryByText(/离开后保留排位/)).not.toBeInTheDocument();
    expect(screen.queryByRole('timer')).not.toBeInTheDocument();
    expect(screen.queryByText('前方等候')).not.toBeInTheDocument();
    view.rerender(<QuickGenerationStage {...props} queue={queue} cancelling />);
    expect(screen.queryByText(/等待配音/)).not.toBeInTheDocument();
  });
  it.each([
    { planning: "first-section-v1" as const, label: "查看首小节大纲", inspectOnly: true },
    { planning: undefined, label: "选择测试小节", inspectOnly: false },
  ])("keeps test outline review compatible with planning=$planning", ({ planning, label, inspectOnly }) => {
    const onReview = vi.fn(), onViewOutline = vi.fn();
    render(<QuickGenerationStage artifacts={[outlineArtifact]} backgroundEnabled brief="课程要求" cancelling={false}
      completed={false} confirmCancel={false} message="大纲已保存" onCancel={vi.fn()} onOpenCourse={vi.fn()}
      onReview={onReview} onViewOutline={onViewOutline} outlineDetailsAvailable progress={60} paused={false}
      reviewAvailable reviewKind="outline" testMode testLessonPlanning={planning} startedAt={null} />);
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(onViewOutline).toHaveBeenCalledTimes(inspectOnly ? 1 : 0);
    expect(onReview).toHaveBeenCalledTimes(inspectOnly ? 0 : 1);
  });

  it.each(["configure", "confirm-source", "inspect"] as const)("exposes the %s remedy without retrying a blocked task", (action) => {
    const retry = vi.fn(), source = vi.fn(), inspect = vi.fn();
    render(<QuickGenerationStage artifacts={[]} backgroundEnabled brief="课程要求" cancelling={false} completed={false}
      confirmCancel={false} failed failureMessage="已保存原稿" message="课程生成未完成" onCancel={vi.fn()}
      onOpenCourse={vi.fn()} onReview={vi.fn()} onRetry={retry} recoveryAvailable={false} recoveryAction={action}
      configurationHref="/teacher/settings?section=ai&tab=llm" onConfirmSource={source} onInspectRecovery={inspect}
      progress={50} paused={false} reviewAvailable={false} startedAt={null} />);
    expect(screen.getByRole("button", { name: "恢复生成" })).toBeDisabled();
    if (action === "configure") expect(screen.getByRole("link", { name: "检查 AI 服务配置" })).toHaveAttribute("href", "/teacher/settings?section=ai&tab=llm");
    if (action === "confirm-source") { fireEvent.click(screen.getByRole("button", { name: "核对并确认来源" })); expect(source).toHaveBeenCalledOnce(); }
    if (action === "inspect") { fireEvent.click(screen.getByRole("button", { name: "查看已保存内容" })); expect(inspect).toHaveBeenCalledOnce(); }
    fireEvent.click(screen.getByRole("button", { name: "恢复生成" }));
    expect(retry).not.toHaveBeenCalled();
  });
  it("lets the teacher leave without cancelling the persisted task", () => {
    const onLeave = vi.fn();
    const onCancel = vi.fn();
    render(<QuickGenerationStage artifacts={[]} backgroundEnabled brief="课程要求" cancelling={false} completed={false}
      confirmCancel={false} message="正在生成" onCancel={onCancel} onLeave={onLeave} onOpenCourse={vi.fn()}
      onReview={vi.fn()} progress={20} paused={false} reviewAvailable={false} startedAt={null} />);
    fireEvent.click(screen.getByRole("button", { name: "返回课程库" }));
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "中断生成" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("explains when the current environment still needs the page open", () => {
    render(<QuickGenerationStage artifacts={[]} backgroundEnabled={false} brief="课程要求" cancelling={false}
      completed={false} confirmCancel={false} message="正在生成" onCancel={vi.fn()} onOpenCourse={vi.fn()}
      onReview={vi.fn()} progress={20} paused={false} reviewAvailable={false} startedAt={null} />);
    expect(screen.getByText(/当前环境请保持页面打开/)).toBeVisible();
  });

  it.each([
    { completed: false, failed: false, paused: false, recovering: false },
    { completed: false, failed: false, paused: true, recovering: false },
    { completed: true, failed: false, paused: false, recovering: false },
    { completed: false, failed: true, paused: false, recovering: false },
    { completed: false, failed: false, paused: false, recovering: true },
  ])("keeps saved design details available across generation states: %j", (state) => {
    const onViewOutline = vi.fn();
    const onReview = vi.fn();
    render(<QuickGenerationStage
      {...state} artifacts={[outlineArtifact]} backgroundEnabled brief="课程设计" cancelling={false}
      confirmCancel={false} message="课程生成" onCancel={vi.fn()} onOpenCourse={vi.fn()}
      onReview={onReview} onViewOutline={onViewOutline} outlineDetailsAvailable progress={72}
      reviewAvailable={false} startedAt={null}
    />);
    fireEvent.click(within(screen.getByTestId("quick-generation-command-bar")).getByRole("button", { name: "查看大纲与蓝图" }));
    expect(onViewOutline).toHaveBeenCalledTimes(1);
    expect(onReview).not.toHaveBeenCalled();
  });

  it("waits for saved design data before enabling the details entry", () => {
    const onViewOutline = vi.fn();
    render(<QuickGenerationStage
      artifacts={[]} backgroundEnabled brief="课程设计" cancelling={false} completed={false}
      confirmCancel={false} message="课程生成" onCancel={vi.fn()} onOpenCourse={vi.fn()}
      onReview={vi.fn()} onViewOutline={onViewOutline} progress={5}
      paused={false} reviewAvailable={false} startedAt={null}
    />);
    const button = screen.getByRole("button", { name: "查看大纲与蓝图" });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onViewOutline).not.toHaveBeenCalled();
  });

  it("shows the actual textbook teaching sequence and explains local adjustments", () => {
    render(<QuickGenerationStage
      artifacts={[{
        id: "knowledge-graph", kind: "graph", eyebrow: "知识图谱", title: "知识讲授知识图谱",
        summary: "课堂顺序", accent: "blue", items: [],
        visualization: {
          knowledgeGraph: { nodes: [], edges: [] },
          knowledgePoints: [
            { id: "base", name: "基础概念", description: "先理解对象" },
            { id: "application", name: "应用判断", description: "随后进行判断" },
          ],
          knowledgeScopePlan: {
            schemaVersion: 1, planningDurationMin: 30, durationRangeMin: 30, durationRangeMax: 30,
            durationSource: "course-range", assessmentReserveMin: 3, explanationAndActivityMin: 27,
            sourcePointCount: 0, targetPointCount: 2, rationale: "按教材组织", decisions: [],
            teachingOrder: {
              primaryRevisionId: "main", baselineKnowledgePointIds: ["application", "base"],
              knowledgePointIds: ["base", "application"],
              anchors: [
                { knowledgePointId: "base", status: "primary-textbook", sectionPath: ["第一章", "基础"] },
                { knowledgePointId: "application", status: "primary-textbook", sectionPath: ["第一章", "应用"] },
              ],
              adjustments: [{ knowledgePointId: "base", beforeKnowledgePointId: "application",
                kind: "necessary-dependency", obstacle: "需要先建立对象", basis: "教材关系" }],
            },
          },
        },
      }]}
      backgroundEnabled brief="课堂设计" cancelling={false} completed={false} confirmCancel={false}
      message="知识图谱已生成" onCancel={vi.fn()} onOpenCourse={vi.fn()} onReview={vi.fn()}
      paused={false} progress={55} reviewAvailable={false} startedAt={null}
    />);
    const sequence = screen.getByRole("list", { name: "教材教学顺序" });
    expect(within(sequence).getAllByRole("listitem").map((item) => item.querySelector("p")?.textContent))
      .toEqual(["基础概念", "应用判断"]);
    expect(within(sequence).getByText(/需要先建立对象/)).toBeTruthy();
    expect(within(sequence).getByText(/第一章 › 基础/)).toBeTruthy();
  });
  it("shows a quiet approximate token counter in the generation header", () => {
    render(
      <QuickGenerationStage
        artifacts={[outlineArtifact]}
        backgroundEnabled
        brief="设计一节项目课"
        cancelling={false}
        completed={false}
        confirmCancel={false}
        message="正在制作课堂页面"
        onCancel={vi.fn()}
        onOpenCourse={vi.fn()}
        onReview={vi.fn()}
        paused={false}
        progress={72}
        reviewAvailable={false}
        startedAt={null}
        tokenUsage={12_640}
      />,
    );

    const commandBar = within(screen.getByTestId("quick-generation-command-bar"));
    const usage = commandBar.getByTestId("course-generation-token-usage");
    expect(usage.textContent).toContain("AI 用量");
    expect(usage.textContent).toContain("≈ 12.6k tokens");
    expect(usage.getAttribute("title")).toContain("仅供参考");
    expect(commandBar.getByRole("button", { name: "预览生成" }).hasAttribute("disabled")).toBe(true);
    expect(commandBar.getByRole("button", { name: "中断生成" })).toBeTruthy();
    expect(commandBar.queryByText("正在制作课堂页面")).toBeNull();
    expect(screen.getByText("72%")).toBeTruthy();
    expect(screen.getByTestId("quick-generation-progress-flow")).toBeTruthy();
    expect(screen.getByTestId("quick-generation-main-card-stage").getAttribute("style")).toBeNull();
  });

  it("lets the teacher preview completed pages before generation finishes", () => {
    const onPreviewGenerated = vi.fn();
    render(
      <QuickGenerationStage
        artifacts={[outlineArtifact]}
        backgroundEnabled
        brief="设计一节项目课"
        cancelling={false}
        completed={false}
        confirmCancel={false}
        message="正在制作课堂页面"
        onCancel={vi.fn()}
        onOpenCourse={vi.fn()}
        onPreviewGenerated={onPreviewGenerated}
        onReview={vi.fn()}
        paused={false}
        previewScenesCount={3}
        progress={72}
        reviewAvailable={false}
        startedAt={null}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "预览已生成 3 页" }));
    expect(onPreviewGenerated).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "中断生成" })).toBeTruthy();
  });

  it("groups live page work into stage queues with independent progress", () => {
    render(
      <QuickGenerationStage
        activeArtifactId="ai-learning-page-production"
        artifacts={[{
          id: "ai-learning-page-production",
          kind: "timeline",
          eyebrow: "课程生成 · 页面制作",
          title: "正在制作课堂页面",
          summary: "4 个课堂页面，将知识讲解、互动练习与节点检测编排成完整学习链路",
          accent: "blue",
          items: [
            { label: "知识讲解", value: "2 个页面" },
            { label: "互动练习", value: "1 个页面" },
            { label: "节点检测", value: "1 个页面" },
          ],
          visualization: {
            generationPlan: {
              scope: "ai-learning",
              totalScenes: 4,
              estimatedDuration: 960,
              completedScenes: 0,
              status: "running",
              phaseIndex: 1,
              message: "正在制作课堂页面",
              scenes: [
                { id: "1", title: "认识生成模型", type: "slide", typeLabel: "课件页面", estimatedDuration: 240 },
                { id: "2", title: "观察模型如何预测", type: "interactive", typeLabel: "互动页面", estimatedDuration: 300 },
                { id: "3", title: "检查核心概念", type: "quiz", typeLabel: "测验页面", estimatedDuration: 180 },
                { id: "4", title: "理解使用边界", type: "slide", typeLabel: "课件页面", estimatedDuration: 240 },
              ],
              assets: { images: true, videos: false, tts: true },
              activePages: [
                { index: 2, title: "观察模型如何预测", stage: "reviewed-content", startedAt: 1, executionMs: 12_000 },
                { index: 3, title: "检查核心概念", stage: "actions", startedAt: 2, executionMs: 8_000 },
                { index: 4, title: "理解使用边界", stage: "narration", startedAt: 3 },
              ],
              stageProgress: [
                { stage: "content", total: 4, completedPages: [1, 2], activePages: [{ index: 3, title: "检查核心概念" }], failedPages: [] },
                { stage: "narration", total: 3, completedPages: [1], activePages: [{ index: 2, title: "观察模型如何预测", retryCount: 1 }], failedPages: [] },
                { stage: "actions", total: 4, completedPages: [1], activePages: [], failedPages: [{ index: 2, title: "观察模型如何预测", retryCount: 2 }] },
                { stage: "assembling", total: 4, completedPages: [], activePages: [], failedPages: [] },
              ],
            },
          },
        }]}
        backgroundEnabled
        brief="生成一节知识讲授课"
        cancelling={false}
        completed={false}
        confirmCancel={false}
        message="准备制作课堂页面"
        onCancel={vi.fn()}
        onOpenCourse={vi.fn()}
        onReview={vi.fn()}
        paused={false}
        progress={64}
        reviewAvailable={false}
        startedAt={null}
      />,
    );

    expect(screen.getByRole("heading", { name: "正在制作课堂页面" })).toBeTruthy();
    expect(screen.getByLabelText("页面制作阶段进度")).toBeTruthy();
    expect(screen.getByText("页面正文与版式")).toBeTruthy();
    expect(screen.getByText("整节连贯讲稿")).toBeTruthy();
    expect(screen.getByText("讲授动作")).toBeTruthy();
    expect(screen.getByText("组装保存")).toBeTruthy();
    expect(screen.getByText("正在重试")).toBeTruthy();
    expect(screen.getByText("有失败")).toBeTruthy();
    expect(screen.getByText(/预计授课 约 16 分钟/)).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "页面正文与版式进度" }).getAttribute("aria-valuenow")).toBe("2");
    expect(screen.getByRole("progressbar", { name: "整节连贯讲稿进度" }).getAttribute("aria-valuenow")).toBe("1");
    expect(screen.getByRole("progressbar", { name: "讲授动作进度" }).getAttribute("aria-valuenow")).toBe("1");
    expect(screen.getAllByText("第 2 页").length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText("每一行均来自后台正在执行的真实步骤")).toBeNull();
    expect(screen.getByTestId("quick-generation-card-content")).toContainElement(screen.getByLabelText("页面制作阶段进度"));
  });

  it("switches through generated cards one page at a time from the side cards", () => {
    const cards: CourseDesignGenerationArtifact[] = [
      {
        id: "positioning",
        kind: "facts",
        eyebrow: "课程生成 · 课程定位",
        title: "确认课程定位",
        summary: "第一张卡片",
        accent: "orange",
        items: [{ label: "对象", value: "七年级学生" }],
      },
      {
        id: "knowledge-graph",
        kind: "graph",
        eyebrow: "课程生成 · 知识图谱",
        title: "构建知识图谱",
        summary: "第二张卡片",
        accent: "blue",
        items: [{ label: "核心", value: "生成式人工智能" }],
      },
      outlineArtifact,
    ];
    const commonProps = {
      backgroundEnabled: true,
      brief: "设计一节项目课",
      cancelling: false,
      completed: false,
      confirmCancel: false,
      message: "正在制作课堂页面",
      onCancel: vi.fn(),
      onOpenCourse: vi.fn(),
      onReview: vi.fn(),
      paused: false,
      progress: 72,
      reviewAvailable: false,
      startedAt: null,
    };
    const { rerender } = render(
      <QuickGenerationStage
        {...commonProps}
        activeArtifactId="course-outline"
        artifacts={cards}
      />,
    );

    expect(screen.getByRole("heading", { name: "课程大纲" })).toBeTruthy();
    const records = within(screen.getByRole("navigation", { name: "生成记录" }));
    expect(records.getByRole("button", { name: "课程大纲" })).toHaveAttribute("data-latest", "true");
    expect(screen.getByTestId("quick-generation-main-card-stage").getAttribute("aria-label")).toBe("第 3 张，共 3 张");
    expect(screen.getByRole("button", { name: "查看下一张" })).toHaveAttribute("aria-disabled", "true");

    fireEvent.click(screen.getByRole("button", { name: "查看上一张：构建知识图谱" }));
    expect(screen.getByRole("heading", { name: "构建知识图谱" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "查看上一张：确认课程定位" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "查看下一张：课程大纲" })).toBeTruthy();

    const newestCard: CourseDesignGenerationArtifact = {
      id: "page-production",
      kind: "timeline",
      eyebrow: "课程生成 · 页面制作",
      title: "制作课堂页面",
      summary: "第四张卡片",
      accent: "violet",
      items: [{ label: "进度", value: "正在生成" }],
    };
    rerender(
      <QuickGenerationStage
        {...commonProps}
        activeArtifactId="page-production"
        artifacts={[...cards, newestCard]}
      />,
    );
    expect(screen.getByRole("heading", { name: "构建知识图谱" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "查看下一张：课程大纲" })).toBeTruthy();
    expect(records.getByRole("button", { name: "构建知识图谱" })).toHaveAttribute("aria-current", "step");
    const latestRecord = records.getByRole("button", { name: "制作课堂页面" });
    expect(latestRecord).toHaveAttribute("data-latest", "true");
    expect(latestRecord).toHaveAccessibleDescription("最新进展");

    fireEvent.click(screen.getByRole("button", { name: "查看上一张：确认课程定位" }));
    expect(screen.getByRole("heading", { name: "确认课程定位" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "查看上一张" })).toHaveAttribute("aria-disabled", "true");

    fireEvent.click(screen.getByRole("button", { name: "查看下一张：构建知识图谱" }));
    fireEvent.click(screen.getByRole("button", { name: "查看下一张：课程大纲" }));
    expect(screen.getByRole("heading", { name: "课程大纲" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "查看下一张：制作课堂页面" }));
    expect(screen.getByRole("heading", { name: "制作课堂页面" })).toBeTruthy();
    expect(screen.getByTestId("quick-generation-main-card-stage").getAttribute("aria-label")).toBe("第 4 张，共 4 张");

    const next = screen.getByRole("button", { name: "查看下一张" });
    fireEvent.keyDown(next, { key: "ArrowLeft" });
    expect(screen.getByRole("heading", { name: "课程大纲" })).toBeTruthy();
    fireEvent.keyDown(next, { key: "ArrowRight" });
    expect(screen.getByRole("heading", { name: "制作课堂页面" })).toBeTruthy();
  });

  it("updates stage counters across recovery and reduced motion", () => {
    const snapshot: QuickClassroomGenerationSnapshot = {
      status: "running", step: "generating_scenes", progress: 40,
      message: "正在制作课堂页面", scenesGenerated: 0, totalScenes: 4, events: [],
      activePages: [{ index: 1, title: "第一节课", stage: "actions", startedAt: 1 }],
      requestPreview: {
        sceneOutlines: [{ id: "p1", title: "第一节课", type: "slide", estimatedDuration: 180 }],
        enableImageGeneration: false, enableVideoGeneration: false, enableTTS: false,
      },
    };
    const props = {
      activeArtifactId: "ai-learning-page-production", backgroundEnabled: true,
      brief: "生成知识讲授课", cancelling: false, completed: false, confirmCancel: false,
      message: snapshot.message, onCancel: vi.fn(), onOpenCourse: vi.fn(), onReview: vi.fn(),
      paused: false, progress: 70, reviewAvailable: false, startedAt: null,
    };
    const artifacts = (completed: number) => buildQuickClassroomArtifacts({
      ...snapshot,
      scenesGenerated: completed,
      stageProgress: [
        { stage: "content", total: 4, completedPages: Array.from({ length: completed }, (_, index) => index + 1), activePages: [], failedPages: [] },
        { stage: "narration", total: 3, completedPages: [], activePages: [], failedPages: [] },
        { stage: "actions", total: 4, completedPages: [], activePages: [{ index: 1, title: "第一节课" }], failedPages: [] },
        { stage: "assembling", total: 4, completedPages: [], activePages: [], failedPages: [] },
      ],
    }, { aiLearningOnly: true });
    const { rerender } = render(<QuickGenerationStage {...props} artifacts={artifacts(0)} />);
    expect(screen.getByRole("progressbar", { name: "课堂页面阶段任务进度" }).getAttribute("aria-valuenow")).toBe("0");
    rerender(<QuickGenerationStage {...props} artifacts={artifacts(2)} />);
    expect(screen.getByRole("progressbar", { name: "课堂页面阶段任务进度" }).getAttribute("aria-valuenow")).toBe("2");
    const contentProgress = screen.getByRole("progressbar", { name: "页面正文与版式进度" });
    expect(contentProgress.getAttribute("aria-valuenow")).toBe("2");
    expect(contentProgress.getAttribute("aria-valuetext")).toBe("已完成 2 / 4 页");

    rerender(<QuickGenerationStage {...props} artifacts={artifacts(2)} recovering />);
    expect(screen.getAllByText("正在恢复").length).toBeGreaterThan(0);

    motionPreference.reduced = true;
    rerender(<QuickGenerationStage {...props} artifacts={artifacts(2)} />);
    expect(screen.getByRole("progressbar", { name: "课堂页面阶段任务进度" }).getAttribute("aria-valuenow")).toBe("2");
  });

  it("keeps the course outline, elapsed time and review action readable together", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-10T10:01:05.000Z"));
    const onReview = vi.fn();
    render(
      <QuickGenerationStage
        artifacts={[outlineArtifact]}
        backgroundEnabled
        brief="设计一节项目课"
        cancelling={false}
        completed={false}
        confirmCancel={false}
        message="正在等待教师审阅课程大纲"
        onCancel={vi.fn()}
        onOpenCourse={vi.fn()}
        onReview={onReview}
        paused={false}
        progress={80}
        reviewAvailable
        startedAt="2026-08-10T10:00:00.000Z"
      />,
    );

    expect(screen.getByRole("heading", { name: "课程大纲" })).toBeTruthy();
    expect(screen.getByText("项目启动")).toBeTruthy();
    expect(screen.getByText("知识讲授")).toBeTruthy();
    expect(screen.getByText("已用时 1 分 05 秒")).toBeTruthy();
    expect(screen.getByTestId("quick-generation-progress-flow")).toBeTruthy();
    expect(within(screen.getByTestId("quick-generation-card-content")).getByText("制作项目成果")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /查看课程大纲并确认/ }));
    expect(onReview).toHaveBeenCalledTimes(1);
  });

  it("offers a timed knowledge-graph checkpoint before generating the outline", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-10T10:00:00.000Z"));
    const onReview = vi.fn();
    render(
      <QuickGenerationStage
        artifacts={[{
          id: "knowledge-graph",
          kind: "graph",
          eyebrow: "知识图谱",
          title: "知识讲授知识图谱",
          summary: "大纲将采用这份知识结构。",
          accent: "blue",
          items: [{ label: "核心", value: "机器学习" }],
        }]}
        backgroundEnabled
        brief="设计一节 AI 课程"
        cancelling={false}
        completed={false}
        confirmCancel={false}
        message="知识图谱已生成"
        onCancel={vi.fn()}
        onOpenCourse={vi.fn()}
        onReview={onReview}
        paused={false}
        progress={55}
        reviewAvailable
        reviewAvailableUntil="2026-08-10T10:00:20.000Z"
        reviewKind="knowledge"
        startedAt="2026-08-10T09:59:00.000Z"
      />,
    );

    expect(screen.getByText("20 秒后自动继续")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /查看知识图谱并确认/ }));
    expect(onReview).toHaveBeenCalledTimes(1);
  });

  it("shows concrete evaluation dimensions with the same 40/60 evaluator split", () => {
    render(
      <QuickGenerationStage
        artifacts={[{
          id: "evaluation-dimensions",
          kind: "rubric",
          eyebrow: "成功标准 · 正在审校",
          title: "作品评价标准",
          summary: "正在核对可观察的评价依据。",
          accent: "green",
          items: [
            { label: "24%", value: "概念理解", meta: "能准确解释 AI 误判的原因。", evaluator: "ai" },
            { label: "30%", value: "证据质量", meta: "案例来源可靠且经过事实核验。", evaluator: "teacher" },
            { label: "30%", value: "成果表达", meta: "结构完整、表达清楚。", evaluator: "teacher" },
            { label: "16%", value: "反思改进", meta: "说明修改依据与使用边界。", evaluator: "ai" },
          ],
        }]}
        backgroundEnabled
        brief="设计 AI 项目课"
        cancelling={false}
        completed={false}
        confirmCancel={false}
        message="正在审校评价标准"
        onCancel={vi.fn()}
        onOpenCourse={vi.fn()}
        onReview={vi.fn()}
        paused={false}
        progress={42}
        reviewAvailable={false}
        startedAt={null}
      />,
    );

    expect(screen.getByText("概念理解")).toBeTruthy();
    expect(screen.getByText("证据质量")).toBeTruthy();
    expect(screen.getByText("成果表达")).toBeTruthy();
    expect(screen.getByText("反思改进")).toBeTruthy();
    expect(screen.getByTestId("rubric-evaluation-ring")).toBeTruthy();
    expect(screen.getAllByText(/教师评/)).toHaveLength(3);
    expect(screen.getAllByText(/AI 评/)).toHaveLength(3);
    expect(screen.getByText(/教师评\s*60%/)).toBeTruthy();
    expect(screen.getByText(/AI 评\s*40%/)).toBeTruthy();
  });

  it("switches to the live adaptive-resource card and never falls back after artifacts shrink", () => {
    const { rerender } = render(
      <QuickGenerationStage
        activeArtifactId="course-outline"
        artifacts={[outlineArtifact]}
        backgroundEnabled
        brief="设计一节项目课"
        cancelling={false}
        completed={false}
        confirmCancel={false}
        message="正在制作课堂页面"
        onCancel={vi.fn()}
        onOpenCourse={vi.fn()}
        onReview={vi.fn()}
        paused={false}
        progress={94}
        reviewAvailable={false}
        startedAt={null}
      />,
    );

    const adaptiveArtifact: CourseDesignGenerationArtifact = {
      id: "classroom-adaptive-resources",
      kind: "branches",
      eyebrow: "课堂内容生成 · 分层学习资源",
      title: "诊断补缺与达标拓展",
      summary: "正在生成分层学习资源：模块拓展（已完成 8 / 12）",
      accent: "violet",
      items: [{ label: "当前资源", value: "如何选择合适的学习方法 · 模块拓展" }],
    };
    rerender(
      <QuickGenerationStage
        activeArtifactId="classroom-adaptive-resources"
        artifacts={[adaptiveArtifact]}
        backgroundEnabled
        brief="设计一节项目课"
        cancelling={false}
        completed={false}
        confirmCancel={false}
        message="正在生成分层学习资源"
        onCancel={vi.fn()}
        onOpenCourse={vi.fn()}
        onReview={vi.fn()}
        paused={false}
        progress={97}
        reviewAvailable={false}
        startedAt={null}
      />,
    );

    expect(screen.getByRole("heading", { name: "诊断补缺与达标拓展" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "拆解教师输入" })).toBeNull();
  });

  it("shows an explicit recoverable failure instead of pretending generation is still running", () => {
    const onRetry = vi.fn();
    render(
      <QuickGenerationStage
        artifacts={[outlineArtifact]}
        backgroundEnabled
        brief="设计一节项目课"
        cancelling={false}
        completed={false}
        confirmCancel={false}
        failed
        failureMessage="已完成 15 / 16 个课堂页面，最后一页生成超时。"
        message="课程生成未完成"
        onCancel={vi.fn()}
        onOpenCourse={vi.fn()}
        onRetry={onRetry}
        onReview={vi.fn()}
        paused={false}
        progress={86}
        reviewAvailable={false}
        startedAt="2026-08-10T10:00:00.000Z"
      />,
    );

    expect(screen.getAllByText("课程生成未完成").length).toBeGreaterThan(0);
    expect(screen.getByText(/已完成 15 \/ 16/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /恢复生成/ }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("shows automatic recovery and stops presenting stale progress as live", () => {
    render(
      <QuickGenerationStage
        artifacts={[outlineArtifact]}
        backgroundEnabled
        brief="设计一节项目课"
        cancelling={false}
        completed={false}
        confirmCancel={false}
        message="正在规划诊断补缺与达标拓展路径"
        onCancel={vi.fn()}
        onOpenCourse={vi.fn()}
        onReview={vi.fn()}
        paused={false}
        progress={82}
        recovering
        reviewAvailable={false}
        startedAt="2026-08-24T05:00:17.018Z"
      />,
    );

    expect(screen.getAllByText("正在自动恢复").length).toBeGreaterThan(0);
    expect(screen.getByText(/任务心跳暂时中断/)).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "课程生成总进度" })).toHaveAttribute("aria-valuenow", "82");
  });

  it.each([{ completed: false, failed: true }, { completed: true, failed: false }])("keeps saved pages available after generation stops: %j", (state) => {
    const preview = vi.fn(), retry = vi.fn();
    render(<QuickGenerationStage {...state} artifacts={[outlineArtifact]} backgroundEnabled brief="课程要求"
      cancelling={false} confirmCancel={false} message="已有页面已保存" onCancel={vi.fn()} onOpenCourse={vi.fn()}
      onReview={vi.fn()} onRetry={retry} onPreviewGenerated={preview} previewScenesCount={3}
      paused={false} progress={80} reviewAvailable={false} startedAt={null} />);
    fireEvent.click(screen.getByRole("button", { name: "预览已生成 3 页" }));
    expect(preview).toHaveBeenCalledOnce();
    expect(retry).not.toHaveBeenCalled();
  });

  it("separates a disconnected progress read from task failure and keeps saved-page access", () => {
    const refresh = vi.fn(), preview = vi.fn();
    render(<QuickGenerationStage artifacts={[outlineArtifact]} backgroundEnabled brief="课程要求" completed={false}
      cancelling={false} confirmCancel={false} message="正在制作课堂页面" onCancel={vi.fn()} onOpenCourse={vi.fn()}
      onReview={vi.fn()} onRefreshSync={refresh} syncError="网络暂时不可用" lastSyncedAt={Date.now()}
      onPreviewGenerated={preview} previewScenesCount={2} paused={false} progress={70}
      reviewAvailable={false} startedAt={null} />);
    expect(screen.getByText(/暂时无法同步生成进度/)).toBeVisible();
    const toolbar = within(screen.getByTestId("quick-generation-command-bar"));
    expect(toolbar.getByRole("progressbar", { name: "课程生成总进度" })).toHaveAttribute("aria-valuenow", "70");
    expect(screen.queryByRole("heading", { name: "正在生成课程" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "恢复生成" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重新同步" }));
    expect(refresh).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "预览已生成 2 页" }));
    expect(preview).toHaveBeenCalledOnce();
  });
});
