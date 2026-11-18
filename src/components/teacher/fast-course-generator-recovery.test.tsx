import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Course } from "@/lib/session/types";

const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: navigation.push }) }));
vi.mock("@/components/teacher/resource-package-form", () => ({ ResourcePackageForm: ({ displayStep, disabled }: {displayStep:string;disabled:boolean}) => <section aria-label="来源资料核对"><input aria-label="可编辑的课程来源" disabled={disabled} /><p>{displayStep}</p></section> }));
vi.mock("@/components/teacher/collaborative-preparation", () => ({ CollaborativePreparation: ({disabled}:{disabled:boolean}) => <textarea aria-label="协同方案修改" disabled={disabled} /> }));
vi.mock("@/components/teacher/course-textbook-selector", () => ({ CourseTextbookSelector: () => null }));
vi.mock("@/components/teacher/quick-generation-stage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./quick-generation-stage")>();
  return { ...actual, QuickGenerationStage: ({ failed, failureMessage, message, onRetry, recoveryAvailable, recoveryAction, configurationHref, onConfirmSource, onInspectRecovery, onReturnToPreparation }: Parameters<typeof actual.QuickGenerationStage>[0]) => (
    <div><p>{message}</p>{failed && <><p role="alert">{failureMessage}</p><actual.GenerationRecoveryAction action={recoveryAction} configurationHref={configurationHref!} onConfirmSource={onConfirmSource!} onInspect={onInspectRecovery!} /><button disabled={!recoveryAvailable} onClick={onRetry}>从已完成页面继续</button>{onReturnToPreparation && <button onClick={onReturnToPreparation}>返回备课</button>}</>}</div>
  ) };
});
import { FastCourseGenerator } from "./fast-course-generator";

async function settleInitialStatus(milliseconds: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(milliseconds); });
  // Reading the completed design mounts the content-status hook on the next
  // React commit. Flush its initial read before asserting recovery controls.
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
}

describe("explicit failed-stage regeneration", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); window.sessionStorage.clear(); window.localStorage.clear(); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it.each([
    { phase: "design", mode: "resource-package" }, { phase: "content", mode: "resource-package" },
    { phase: "design", mode: "collaborative-preparation" }, { phase: "content", mode: "collaborative-preparation" },
  ] as const)("opens configuration, editable source confirmation and inspection without retrying $phase / $mode", async ({ phase, mode }) => {
    let action = "configure";
    const mutations: string[] = [];
    const failed = { id: phase + "-job", version: 3, status: "failed", step: "failed", progress: 50, trace: [], artifacts: [], reviewStatus: "auto-continued", stepIndex: 2, message: "原稿已保存", requestPreview: { teacherBrief: "保留全部条件" }, recovery: { available: false, action, reason: "请先处理服务条件", remainingContentCalls: 0 } };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method && init.method !== "GET") mutations.push(init.method);
      const design = phase === "design" ? { ...failed, recovery: { ...failed.recovery, action } } : { ...failed, status: "completed" };
      return Response.json({ backgroundEnabled: true, job: String(input).endsWith("/design-generation") ? design : phase === "content" ? { ...failed, recovery: { ...failed.recovery, action }, totalScenes: 3, scenesGenerated: 1, activePages: [], stageProgress: [], events: [] } : null });
    }));
    const props = { course: { id: "course-1", content: { knowledgePoints: [], preparationSource: mode } } as unknown as Course, onOpenDetailed: vi.fn(), simplified: true };
    let mounted = render(<FastCourseGenerator {...props} />);
    await settleInitialStatus(100);
    expect(screen.getByRole("alert")).toHaveTextContent("请联系管理员协助排查");
    expect(screen.queryByText("请先处理服务条件")).toBeNull();
    if (phase === "content") {
      fireEvent.click(screen.getByRole("button", { name: "返回备课" }));
      expect(screen.getByRole("alert")).toHaveTextContent("请联系管理员协助排查");
      expect(screen.getByRole("button", { name: "恢复生成" })).toBeDisabled();
      mounted.unmount();
      mounted = render(<FastCourseGenerator {...props} />);
      await settleInitialStatus(100);
    }
    const link = screen.getByRole("link", { name: "检查 AI 服务配置" });
    expect(link).toHaveAttribute("href", "/teacher/settings?returnTo=%2Fteacher%2Fprepare%2Fcourse-1%2Fverify&section=ai&tab=llm");
    expect(screen.getByRole("button", { name: phase === "design" ? "恢复生成" : "从已完成页面继续" })).toBeDisabled();
    fireEvent.click(link); expect(mutations).toEqual([]);
    mounted.unmount(); action = "confirm-source";
    mounted = render(<FastCourseGenerator {...props} />);
    await settleInitialStatus(100);
    fireEvent.click(screen.getByRole("button", { name: "核对并确认来源" }));
    expect(screen.getByRole("alert")).toHaveTextContent("请核对并确认最新资料后继续");
    if (mode === "resource-package") {
      expect(screen.getByRole("region", { name: "来源资料核对" })).toBeVisible();
      expect(screen.getByRole("textbox", { name: "可编辑的课程来源" })).toBeEnabled();
      expect(screen.getByText("review")).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "上一步：资源包" }));
      expect(screen.getByText("upload")).toBeVisible();
      expect(screen.getByRole("textbox", { name: "可编辑的课程来源" })).toBeEnabled();
    } else expect(screen.getByRole("textbox", { name: "协同方案修改" })).toBeEnabled();
    expect(mutations).toEqual([]);
    mounted.unmount(); action = "inspect";
    mounted = render(<FastCourseGenerator {...props} />);
    await settleInitialStatus(100);
    fireEvent.click(screen.getByRole("button", { name: "查看已保存内容" }));
    expect(navigation.push).toHaveBeenCalledWith("/teacher/prepare/course-1/preview?view=overview");
    expect(mutations).toEqual([]);
  });

  it.each([true, false])("continues the original blueprint only after the saved-draft action, accepted=%s", async (accepted) => {
    const requests: Array<{ method: string; action?: string }> = [];
    const failedDesign = { id: "design-1", version: 3, recovery: { available: true, action: "recover", reason: "复用首稿", remainingContentCalls: 2 }, status: "failed", progress: 70, trace: [],
      step: "failed", stepIndex: 2, message: "蓝图已保存", error: "首次编译未通过", reviewStatus: "auto-continued",
      estimatedRemainingSeconds: 0, requestPreview: { teacherBrief: "保留全部流程" } };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const action = typeof init?.body === "string" ? JSON.parse(init.body).action as string : undefined;
      requests.push({ method: init?.method ?? "GET", action });
      if (url.endsWith("/design-generation")) {
        if (action === "recover") return accepted
          ? Response.json({ backgroundEnabled: true, job: { ...failedDesign, status: "queued", error: null, message: "正在继续原稿" } })
          : Response.json({ error: "SAVED_FIRST_DRAFT_INVALID", detail: "教材缺失内容仍需补齐，原稿已保留。" }, { status: 422 });
        return Response.json({ backgroundEnabled: true, job: failedDesign });
      }
      if (url.endsWith("/generation")) return Response.json({ backgroundEnabled: true, job: null });
      throw new Error(`Unexpected request: ${url}`);
    }));
    render(<FastCourseGenerator course={{ id: "course-1", content: { knowledgePoints: [] } } as unknown as Course}
      onOpenDetailed={vi.fn()} simplified />);
    await settleInitialStatus(8_000);
    expect(requests.filter((request) => request.action)).toHaveLength(0);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "恢复生成" })); });
    expect(requests.filter((request) => request.action === "recover")).toHaveLength(1);
    expect(requests.filter((request) => request.method === "POST")).toHaveLength(0);
    if (accepted) expect(screen.getByText("正在继续原稿")).toBeTruthy();
    else expect(screen.getByText("教材缺失内容仍需补齐，原稿已保留。")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    expect(requests.filter((request) => request.action === "recover")).toHaveLength(1);
  });

  it.each([true, false])("starts a new request only after a teacher action, background=%s", async (background) => {
    const requests: Array<{ url: string; action?: string }> = [];
    let regenerating = false;
    const savedDesign = { id: "design-1", status: "completed", progress: 100, trace: [],
      step: "lessonOutline", stepIndex: 2, message: "设计已完成", reviewStatus: "approved",
      estimatedRemainingSeconds: 0, artifacts: [] };
    const failedContent = { id: "content-1", version: 4, recovery: { available: true, action: "recover", reason: "修复失败部分", remainingContentCalls: 2 }, status: "failed", progress: 0, totalScenes: 3, scenesGenerated: 0,
      message: "首稿未通过质量验收", error: "教材条目缺失", activePages: [], stageProgress: [], events: [],
      requestPreview: { sceneOutlines: [] }, estimatedRemainingSeconds: null };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const action = typeof init?.body === "string" ? JSON.parse(init.body).action as string : undefined;
      requests.push({ url, action });
      if (url.endsWith("/design-generation")) return Response.json({ backgroundEnabled: background, job: savedDesign });
      if (action === "recover") regenerating = true;
      if (url.endsWith("/generation")) return Response.json({ backgroundEnabled: background,
        job: regenerating ? { ...failedContent, status: "running", error: null, message: "正在生成失败阶段" } : failedContent });
      throw new Error(`Unexpected request: ${url}`);
    }));
    render(<FastCourseGenerator course={{ id: "course-1", content: { knowledgePoints: [] } } as unknown as Course}
      onOpenDetailed={vi.fn()} simplified />);
    await settleInitialStatus(8_000);
    expect(requests.filter((request) => request.action === "recover")).toHaveLength(0);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "从已完成页面继续" })); });
    expect(requests.filter((request) => request.action === "recover")).toHaveLength(1);
    expect(requests.filter((request) => request.action === "resume-from-checkpoints")).toHaveLength(0);
    expect(requests.filter((request) => request.url.endsWith("/design-generation") && request.action)).toHaveLength(0);
    expect(screen.getByText("正在生成失败阶段")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    expect(requests.filter((request) => request.action === "recover")).toHaveLength(1);
  });
});
