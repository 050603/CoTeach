import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

vi.mock("@/components/platform/teacher-shell", () => ({
  TeacherPlatformHeader: () => <div data-testid="platform-header" />,
  TeacherPlatformPage: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));

const location = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(location.query) }));

vi.mock("./teacher-profile-panel", () => ({
  TeacherProfilePanel: () => <div>账号设置内容</div>,
}));

vi.mock("./generation-scheduling-panel", () => ({
  GenerationSchedulingPanel: () => <div>独立课程生成调度面板</div>,
}));

vi.mock("@/components/platform/survey-keyword-settings", () => ({
  SurveyKeywordSettings: () => <div>教学偏好内容</div>,
}));

vi.mock("@openmaic/components/server-providers-init", () => ({
  ServerProvidersInit: () => null,
}));

vi.mock("@openmaic/lib/hooks/use-i18n", () => ({
  I18nProvider: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("@openmaic/lib/hooks/use-theme", () => ({
  ThemeProvider: ({ children }: { children: ReactNode }) => children,
}));

import TeacherSettingsPage from "./page";

describe("TeacherSettingsPage navigation", () => {
  beforeEach(() => {
    location.query = "";
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ providers: {} }));
  });

  it("opens the actual AI model configuration from a recovery deep link without saving or testing providers", async () => {
    location.query = "section=ai&tab=llm&returnTo=%2Fteacher%2Fprepare%2Fcourse-1%2Fverify";
    render(<TeacherSettingsPage />);
    expect(await screen.findByRole("heading", { name: "AI 大模型" })).toBeInTheDocument();
    expect(screen.queryByText("账号设置内容")).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "切换 AI 服务功能" })).toHaveValue("llm");
    expect(vi.mocked(fetch).mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
  });

  it("shows one settings category at a time", () => {
    render(<TeacherSettingsPage />);

    expect(screen.getByRole("heading", { name: "个人中心" })).toBeInTheDocument();
    expect(screen.getByText("账号设置内容")).toBeInTheDocument();
    expect(screen.queryByText("教学偏好内容")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /账号与安全/ })).toHaveAttribute("aria-current", "page");

    fireEvent.click(screen.getByRole("button", { name: /教学偏好/ }));

    expect(screen.queryByText("账号设置内容")).not.toBeInTheDocument();
    expect(screen.getByText("教学偏好内容")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /教学偏好/ })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("heading", { name: "教学偏好" })).toBeInTheDocument();
  });

  it("starts AI settings with a grouped overview and drills into one service", async () => {
    render(<TeacherSettingsPage />);

    fireEvent.click(screen.getByRole("button", { name: /^AI 服务/ }));

    expect(await screen.findByRole("heading", { name: "配置概览" })).toBeInTheDocument();
    expect(screen.getByText("直接查看当前服务商、模型和默认策略")).toBeInTheDocument();
    expect(await screen.findByText("系统默认模型 · 跟随系统语音配置")).toBeInTheDocument();
    expect(screen.getByText("使用每门课程锁定的生成模型")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "课程设计与质量" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "语音与智能体" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "素材与信息处理" })).toBeInTheDocument();
    expect(screen.queryByText("选择接入服务")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "导出配置" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /AI 大模型/ }));

    expect(await screen.findByRole("button", { name: "返回服务总览" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "AI 大模型" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "AI 服务设置" })).not.toBeInTheDocument();
    expect(screen.getByText("关联功能")).toBeInTheDocument();
    expect(screen.getByText("选择接入服务")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "OpenAI 配置" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "连接认证" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "模型配置" })).toBeInTheDocument();
    expect(screen.getByText("应用场景思考深度")).toBeInTheDocument();
    expect(screen.queryByText("配置工作台")).not.toBeInTheDocument();
  });

  it("opens personal settings when the teacher has just left the organization", async () => {
    vi.mocked(fetch).mockImplementation(async (url) => {
      if (url === "/api/auth/me") return Response.json({ user: { role: "teacher" }, organization: { id: "north" } });
      if (url === "/api/teacher/organization-ai") return Response.json({ settings: null });
      return Response.json({ providers: {} });
    });
    render(<TeacherSettingsPage />);
    fireEvent.click(screen.getByRole("button", { name: /^AI 服务/ }));

    expect(await screen.findByRole("heading", { name: "配置概览" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("provides administrators a dedicated course generation category separate from the AI overview", async () => {
    vi.mocked(fetch).mockImplementation(async (url) => String(url) === "/api/auth/me"
      ? Response.json({ user: { role: "admin" } })
      : Response.json({ providers: {} }));
    render(<TeacherSettingsPage />);

    const generation = await screen.findByRole("button", { name: "课程生成" });
    fireEvent.click(screen.getByRole("button", { name: /^AI 服务/ }));
    expect(await screen.findByRole("heading", { name: "配置概览" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "导出配置" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "导入配置" })).toBeInTheDocument();
    expect(screen.queryByText("独立课程生成调度面板")).not.toBeInTheDocument();

    fireEvent.click(generation);
    expect(await screen.findByText("独立课程生成调度面板")).toBeInTheDocument();
    expect(generation).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("heading", { name: "配置概览" })).not.toBeInTheDocument();
    expect(screen.queryByText("账号设置内容")).not.toBeInTheDocument();
  });

  it("opens the generation deep link only after confirming the administrator role", async () => {
    location.query = "section=generation";
    let resolveRole!: (response: Response) => void;
    const role = new Promise<Response>((resolve) => { resolveRole = resolve; });
    vi.mocked(fetch).mockImplementation(async (url) => String(url) === "/api/auth/me"
      ? role : Response.json({ providers: {} }));
    render(<TeacherSettingsPage />);

    expect(screen.queryByText("独立课程生成调度面板")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "课程生成" })).not.toBeInTheDocument();
    resolveRole(Response.json({ user: { role: "admin" } }));
    expect(await screen.findByText("独立课程生成调度面板")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "课程生成" })).toHaveAttribute("aria-current", "page");
    expect(vi.mocked(fetch).mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);
  });

  it("keeps generation controls and administrator requests out of an ordinary teacher deep link", async () => {
    location.query = "section=generation";
    vi.mocked(fetch).mockImplementation(async (url) => String(url) === "/api/auth/me"
      ? Response.json({ user: { role: "teacher" } })
      : Response.json({ providers: {} }));
    render(<TeacherSettingsPage />);

    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url) === "/api/auth/me")).toBe(true));
    expect(await screen.findByText("账号设置内容")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "课程生成" })).not.toBeInTheDocument();
    expect(screen.queryByText("独立课程生成调度面板")).not.toBeInTheDocument();
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).startsWith("/api/admin/"))).toBe(false);
  });
});
