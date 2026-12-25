import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Course } from "@/lib/session/types";

const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: navigation.push }) }));
vi.mock("@/components/teacher/resource-package-form", () => ({ ResourcePackageForm: ({ displayStep, disabled }: {displayStep:string;disabled:boolean}) => <section aria-label="来源资料核对"><input aria-label="可编辑的课程来源" disabled={disabled} /><p>{displayStep}</p></section> }));
vi.mock("@/components/teacher/collaborative-preparation", () => ({ CollaborativePreparation: ({disabled}:{disabled:boolean}) => <textarea aria-label="协同方案修改" disabled={disabled} /> }));
vi.mock("@/components/teacher/course-textbook-selector", () => ({ CourseTextbookSelector: () => null }));
import { FastCourseGenerator } from "./fast-course-generator";

async function settleInitialStatus(milliseconds: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(milliseconds); });
  // Reading the completed design mounts the content-status hook on the next
  // React commit. Flush its initial read before asserting recovery controls.
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
}

describe("teacher generation interruption", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); window.sessionStorage.clear(); window.localStorage.clear(); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  function mountGeneration(phase: "design" | "content", recovery: object, mode: "collaborative-preparation" | "resource-package" = "resource-package",
    accepted = true) {
    const mutations: { path: string; method: string; body: unknown }[] = [];
    const task = { id: phase + "-job", version: 3, status: "failed", step: "knowledgePoints", progress: 50, trace: [],
      reviewStatus: "auto-continued", stepIndex: 2, message: "PRIVATE_MESSAGE", error: "PRIVATE_ERROR", recovery,
      requestPreview: { teacherBrief: "保留全部条件" } };
    let resumed = false;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (init?.method && init.method !== "GET") {
        mutations.push({ path, method: init.method, body: JSON.parse(String(init.body)) });
        if (!accepted) return Response.json({ error: "SAVED_FIRST_DRAFT_INVALID", detail: "PRIVATE_DIAGNOSTIC" }, { status: 422 });
        resumed = true;
      }
      const job = resumed ? { ...task, message: "正在生成", status: "running", error: null } : task;
      const design = phase === "design" ? job : { ...task, status: "completed", message: "设计已完成" };
      return Response.json({ backgroundEnabled: true, job: path.endsWith("/design-generation") ? design
        : { ...job, totalScenes: 3, scenesGenerated: 1, activePages: [], stageProgress: [], events: [] } });
    }));
    render(<FastCourseGenerator course={{ id: "course-1", content: { knowledgePoints: [], preparationSource: mode } } as unknown as Course}
      onOpenDetailed={vi.fn()} simplified />);
    return mutations;
  }

  it.each(["design", "content"] as const)("silently checks the %s worker handoff and stops at a final failure", async phase => {
    const methods: string[] = [];
    let reads = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      methods.push(init?.method ?? "GET");
      const design = String(input).endsWith("/design-generation");
      if (design && phase === "content") return Response.json({ backgroundEnabled: true, job: {
        id: "design", status: "completed", step: "completed", progress: 100, trace: [], requestPreview: {} } });
      return Response.json({ backgroundEnabled: true, job: {
        id: phase, status: "failed", step: "failed", progress: 68, trace: [], requestPreview: {}, totalScenes: 4,
        scenesGenerated: 2, events: [], checkingProgress: ++reads === 1, message: "PRIVATE_RECOVERY" } });
    }));
    render(<FastCourseGenerator course={{ id: "course-1", content: { knowledgePoints: [] } } as unknown as Course}
      onOpenDetailed={vi.fn()} simplified />);
    await settleInitialStatus(100);
    expect(screen.getByRole("heading", { name: "正在确认课程进度" })).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: /中断生成|继续生成|恢复生成/ })).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(screen.getByRole("alert")).toHaveTextContent("请联系管理员处理");
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(reads).toBe(2);
    expect(methods.every(method => method === "GET")).toBe(true);
  });

  it.each(["design", "content"] as const)("keeps %s failures and legacy diagnostics on the canvas without a retry", async phase => {
    const mutations = mountGeneration(phase, { available: true, action: "recover", reason: "PRIVATE_REASON", category: "invalid-output" });
    await settleInitialStatus(8_000);
    expect(screen.getByTestId("quick-generation-main-card-stage")).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("课程生成异常中断，已保存当前进度，请联系管理员处理。");
    expect(document.body).not.toHaveTextContent(/PRIVATE_|等待重试|恢复生成|继续生成|检查 AI 服务配置|查看已保存内容/);
    expect(screen.queryByRole("textbox", { name: "可编辑的课程来源" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "返回备课" }));
    expect(screen.getByRole("alert")).toHaveTextContent("请联系管理员处理");
    expect(screen.queryByRole("button", { name: "恢复生成" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "查看生成状态" }));
    expect(screen.getByTestId("quick-generation-main-card-stage")).toBeVisible();
    expect(mutations).toEqual([]);
  });

  it.each([
    { phase: "design", mode: "resource-package" }, { phase: "content", mode: "resource-package" },
    { phase: "design", mode: "collaborative-preparation" }, { phase: "content", mode: "collaborative-preparation" },
  ] as const)("opens editable confirmed sources for $phase / $mode without retrying", async ({ phase, mode }) => {
    const mutations = mountGeneration(phase, { available: false, action: "confirm-source", notice: "source" }, mode);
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
  });

  it.each([
    { phase: "design", notice: "quota", accepted: true },
    { phase: "content", notice: "service", accepted: true },
    { phase: "design", notice: "queue", accepted: false },
    { phase: "content", notice: "queue", accepted: false },
  ] as const)("only resumes the saved $phase for $notice after an explicit click", async ({ phase, notice, accepted }) => {
    const mutations = mountGeneration(phase, { available: true, action: "recover", notice }, "resource-package", accepted);
    await settleInitialStatus(8_000);
    expect(mutations).toEqual([]);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "继续生成" })); });
    expect(mutations).toEqual([{ path: `/api/courses/course-1/${phase === "design" ? "design-generation" : "generation"}`, method: "PATCH",
      body: { action: "recover", requestId: expect.any(String), expectedVersion: 3 } }]);
    if (accepted) expect(screen.getByRole("button", { name: "中断生成" })).toBeEnabled();
    else {
      expect(screen.queryByText(/PRIVATE_DIAGNOSTIC/)).toBeNull();
      expect(screen.queryByRole("button", { name: "继续生成" })).toBeNull();
      expect(screen.getByRole("alert")).toHaveTextContent("请联系管理员处理");
    }
    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    expect(mutations).toHaveLength(1);
  });
});
