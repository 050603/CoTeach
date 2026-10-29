import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ search: new URLSearchParams() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => mocks.search }));
vi.mock("@/components/platform/teacher-auth-shell", () => ({ TeacherAuthShell: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
import TeacherRegisterPage from "./page";

const fetcher = vi.fn();
const application = { id: "application-1", version: 1, status: "PENDING", displayName: "王老师", school: "示例学校", contact: "teacher@example.test", history: [] };
function json(data: unknown, status = 200) { return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } }); }

beforeEach(() => {
  mocks.search = new URLSearchParams();
  fetcher.mockReset();
  fetcher.mockImplementation(async (_url: string, init?: RequestInit) => init?.method === "POST" ? json({ application }, 201) : json({ available: true, mode: "application" }));
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => vi.unstubAllGlobals());

describe("teacher application", () => {
  it("requires school and contact and keeps the submitted teacher pending without entering a teaching session", async () => {
    render(<TeacherRegisterPage/>);
    fireEvent.change(await screen.findByLabelText("登录账号"), { target: { value: "teacher.one" } });
    fireEvent.change(screen.getByLabelText("真实姓名"), { target: { value: "王老师" } });
    fireEvent.change(screen.getByLabelText("登录密码"), { target: { value: "teacher-password" } });
    fireEvent.change(screen.getByLabelText("确认密码"), { target: { value: "teacher-password" } });
    expect(screen.getByRole("button", { name: "提交注册申请" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("学校或单位"), { target: { value: "示例学校" } });
    fireEvent.change(screen.getByLabelText("联系方式"), { target: { value: "teacher@example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "提交注册申请" }));
    expect(await screen.findByText("待审核")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "查看审核状态" })).toHaveAttribute("aria-selected", "true");
    expect(fetcher).toHaveBeenCalledWith("/api/platform/auth/teacher-register", expect.objectContaining({ method: "POST", body: JSON.stringify({ username: "teacher.one", password: "teacher-password", displayName: "王老师", school: "示例学校", contact: "teacher@example.test", confirmPassword: "teacher-password" }) }));
    expect(fetcher.mock.calls.some(([url]) => url === "/api/auth/me")).toBe(false);
    expect(screen.getByLabelText("登录密码")).toHaveValue("teacher-password");
  });

  it("queries rejected applications and resubmits corrected details with the displayed application version", async () => {
    mocks.search = new URLSearchParams("mode=status");
    fetcher.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") return json({ application: { ...application, status: "REJECTED", version: 3, reason: "请填写完整学校名称", history: [{ version: 3, status: "REJECTED", reason: "请填写完整学校名称", reviewerName: "管理员", reviewedAt: "2026-10-29T01:00:00.000Z" }] } });
      if (init?.method === "PATCH") return json({ application: { ...application, version: 4, school: "示例学校完整名称" } });
      return json({ available: true, mode: "application" });
    });
    render(<TeacherRegisterPage/>);
    fireEvent.change(screen.getByLabelText("登录账号"), { target: { value: "teacher.one" } });
    fireEvent.change(screen.getByLabelText("登录密码"), { target: { value: "teacher-password" } });
    fireEvent.click(screen.getByRole("button", { name: "查询审核状态" }));
    expect(await screen.findByText("拒绝原因：请填写完整学校名称")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("学校或单位"), { target: { value: "示例学校完整名称" } });
    fireEvent.click(screen.getByRole("button", { name: "修改资料并重新提交" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith("/api/platform/auth/teacher-application", expect.objectContaining({ method: "PATCH", body: JSON.stringify({ username: "teacher.one", password: "teacher-password", version: 3, displayName: "王老师", school: "示例学校完整名称", contact: "teacher@example.test" }) })));
    expect(await screen.findByText("待审核")).toBeTruthy();
  });

  it("shows credential errors and clears a previous result when querying another account", async () => {
    mocks.search = new URLSearchParams("mode=status");
    fetcher.mockImplementation(async (_url: string, init?: RequestInit) => init?.method === "POST" ? json({ message: "账号或密码错误" }, 401) : json({ available: true }));
    render(<TeacherRegisterPage/>);
    fireEvent.change(screen.getByLabelText("登录账号"), { target: { value: "teacher.one" } });
    fireEvent.change(screen.getByLabelText("登录密码"), { target: { value: "wrong-password" } });
    fireEvent.click(screen.getByRole("button", { name: "查询审核状态" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("账号或密码错误");
    expect(screen.queryByRole("region", { name: "审核结果" })).toBeNull();
  });
});


describe("registration panels", () => {
  it("connects the selected tab to its panel and switches the visible form", async () => {
    render(<TeacherRegisterPage/>);
    const registerTab = screen.getByRole("tab", { name: "申请注册" });
    const statusTab = screen.getByRole("tab", { name: "查看审核状态" });
    expect(screen.getByRole("tablist", { name: "教师注册与审核" })).toBeVisible();
    expect(registerTab).toHaveAttribute("aria-selected", "true");
    const initialPanel = screen.getByRole("tabpanel", { name: "申请注册" });
    expect(registerTab).toHaveAttribute("aria-controls", initialPanel.id);
    expect(initialPanel).toHaveAttribute("aria-labelledby", registerTab.id);
    fireEvent.change(await screen.findByLabelText("登录账号"), { target: { value: "teacher.one" } });
    fireEvent.change(screen.getByLabelText("登录密码"), { target: { value: "teacher-password" } });
    fireEvent.mouseDown(registerTab, { button: 0, ctrlKey: false });
    expect(screen.getByLabelText("登录密码")).toHaveValue("teacher-password");
    fireEvent.mouseDown(statusTab, { button: 0, ctrlKey: false });
    const statusPanel = screen.getByRole("tabpanel", { name: "查看审核状态" });
    expect(statusTab).toHaveAttribute("aria-selected", "true");
    expect(registerTab).toHaveAttribute("aria-selected", "false");
    expect(screen.queryByRole("tabpanel", { name: "申请注册" })).toBeNull();
    expect(within(statusPanel).getByRole("button", { name: "查询审核状态" })).toBeVisible();
    expect(screen.queryByLabelText("学校或单位")).toBeNull();
    expect(screen.getByLabelText("登录账号")).toHaveValue("teacher.one");
    expect(screen.getByLabelText("登录密码")).toHaveValue("");
  });

  it("supports keyboard selection and the direct status-panel link", async () => {
    mocks.search = new URLSearchParams("mode=status");
    render(<TeacherRegisterPage/>);
    const statusTab = screen.getByRole("tab", { name: "查看审核状态" });
    const registerTab = screen.getByRole("tab", { name: "申请注册" });
    expect(statusTab).toHaveAttribute("aria-selected", "true");
    statusTab.focus();
    fireEvent.keyDown(statusTab, { key: "ArrowLeft" });
    await waitFor(() => expect(registerTab).toHaveFocus());
    expect(registerTab).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(registerTab, { key: "End" });
    await waitFor(() => expect(statusTab).toHaveFocus());
    expect(statusTab).toHaveAttribute("aria-selected", "true");
  });
});
