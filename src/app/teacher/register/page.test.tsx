import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ search: new URLSearchParams() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => mocks.search }));
vi.mock("@/components/platform/teacher-auth-shell", () => ({ TeacherAuthShell: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
import TeacherRegisterPage from "./page";
import { applicationPath, registerPath, registerCheckPath } from "./registration-request";

const fetcher = vi.fn();
const scrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
const application = { id: "application-1", version: 1, status: "PENDING", displayName: "王老师", school: "示例学校", contact: "teacher@example.test", history: [] };
const organization = { id: "00000000-0000-4000-8000-000000000001", name: "北区", acceptsJoinKey: true };
const manualOnly = { id: "00000000-0000-4000-8000-000000000002", name: "南区", acceptsJoinKey: false };
const password = "teacher-password";
const details = {
  登录账号: "teacher.one", 真实姓名: "王老师", 学校或单位: "示例学校", 联系方式: "teacher@example.test",
  登录密码: password, 确认密码: password,
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}
function body(init?: RequestInit) { return JSON.parse(init?.body as string); }
function matchingRequests(path: string, method: "POST" | "PATCH" = "POST") {
  return fetcher.mock.calls.filter(([url, init]) => url === path && init?.method === method).map(([, init]) => body(init));
}
function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
}
function fillProfile(values = details) {
  for (const [label, value] of Object.entries(values)) fill(label, value);
}
function click(label: string) { fireEvent.click(screen.getByRole("button", { name: label })); }
async function selectOrganization(id = organization.id) {
  const selector = await screen.findByRole("combobox", { name: "加入组织" });
  fireEvent.keyDown(selector, { key: "ArrowDown" });
  const option = await screen.findByRole("option", { name: id === organization.id ? organization.name : manualOnly.name });
  fireEvent.click(option);
}

beforeAll(() => {
  if (!scrollIntoView) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
});
afterAll(() => {
  if (!scrollIntoView) Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

beforeEach(() => {
  mocks.search = new URLSearchParams();
  fetcher.mockReset();
  fetcher.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === registerCheckPath) return body(init).action === "organization" ? json({ ok: true }) : json({ available: true });
    if (init?.method === "POST") return json({ application }, 201);
    return json({ available: true, organizations: [] });
  });
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => vi.unstubAllGlobals());

describe("teacher registration", () => {
  it("confirms the manual path before requesting required profile fields and clears the password after submitting", async () => {
    render(<TeacherRegisterPage/>);
    const next = await screen.findByRole("button", { name: "下一步" });
    expect(screen.queryByLabelText("登录账号")).toBeNull();
    fireEvent.click(next);
    await screen.findByLabelText("登录账号");
    expect(matchingRequests(registerCheckPath)).toEqual([{ action: "organization" }]);
    expect(matchingRequests(registerPath)).toEqual([]);
    expect(screen.getByText("填写资料")).toHaveFocus();

    click("提交注册申请");
    expect(screen.getByLabelText("登录账号")).toHaveFocus();
    expect(screen.getByLabelText("学校或单位")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("联系方式")).toHaveAttribute("aria-invalid", "true");
    expect(matchingRequests(registerPath)).toEqual([]);
    fillProfile();
    click("提交注册申请");
    expect(await screen.findByText("待审核")).toBeVisible();
    expect(screen.getByRole("tab", { name: "查看审核状态" })).toHaveAttribute("aria-selected", "true");
    expect(matchingRequests(registerPath)).toEqual([{
      username: "teacher.one", password, displayName: "王老师", school: "示例学校", contact: "teacher@example.test", confirmPassword: password,
    }]);
    expect(screen.getByLabelText("登录密码")).toHaveValue("");
    expect(screen.getByLabelText("登录账号")).toHaveValue("teacher.one");
  });

  it("defaults to the masked key, verifies it before showing profile fields, and shows the join result", async () => {
    fetcher.mockImplementation(async (url: string, init?: RequestInit) => {
      if (!init?.method) return json({ available: true, organizations: [organization] });
      if (url === registerCheckPath) {
        const input = body(init);
        if (input.action === "username") return json({ available: true });
        return input.joinKey === "641205" ? json({ ok: true }) : json({ code: "INVALID_ORGANIZATION_KEY", message: "组织加入密钥无效，请核对后重试。" }, 400);
      }
      return json({ application: { ...application, status: "APPROVED", organization } }, 201);
    });
    render(<TeacherRegisterPage/>);
    await selectOrganization();
    expect(screen.getByRole("radio", { name: "密钥验证" })).toBeChecked();
    const key = screen.getByLabelText("组织加入密钥");
    expect(key).toHaveAttribute("type", "password");
    click("显示组织加入密钥");
    expect(key).toHaveAttribute("type", "text");
    click("隐藏组织加入密钥");
    expect(key).toHaveAttribute("type", "password");

    fill("组织加入密钥", "wrong-key");
    click("下一步");
    expect(await screen.findByRole("alert")).toHaveTextContent("组织加入密钥无效");
    expect(screen.queryByLabelText("登录账号")).toBeNull();
    expect(key).toHaveValue("");
    expect(matchingRequests(registerPath)).toEqual([]);
    fill("组织加入密钥", "641205");
    click("下一步");
    await screen.findByLabelText("登录账号");
    expect(screen.getByText("密钥验证通过")).toBeVisible();
    fillProfile();
    click("注册并加入组织");
    expect(await screen.findByRole("link", { name: "前往教师登录" })).toHaveAttribute("href", "/teacher/login");
    expect(screen.getByRole("status")).toHaveTextContent("已加入北区");
    expect(screen.queryByLabelText("登录密码")).toBeNull();
    expect(matchingRequests(registerPath)[0]).toMatchObject({ organizationId: organization.id, joinKey: "641205" });
  });

  it("accepts manual review for a key-enabled organization and returns to a fresh key field on a new selection", async () => {
    fetcher.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === registerCheckPath) return json({ ok: true });
      if (!init?.method) return json({ available: true, organizations: [organization, manualOnly] });
      return json({ application }, 201);
    });
    render(<TeacherRegisterPage/>);
    await selectOrganization();
    fill("组织加入密钥", "will-not-be-sent");
    fireEvent.click(screen.getByRole("radio", { name: "管理员审核" }));
    expect(screen.queryByLabelText("组织加入密钥")).toBeNull();
    await selectOrganization(manualOnly.id);
    expect(screen.getByText(/此组织由管理员审核/)).toBeVisible();
    await selectOrganization();
    expect(screen.getByRole("radio", { name: "密钥验证" })).toBeChecked();
    expect(screen.getByLabelText("组织加入密钥")).toHaveValue("");
    fireEvent.click(screen.getByRole("radio", { name: "管理员审核" }));
    click("下一步");
    await screen.findByLabelText("登录账号");
    fillProfile();
    click("提交注册申请");
    await screen.findByText("待审核");
    expect(matchingRequests(registerCheckPath)[0]).toEqual({ action: "organization", organizationId: organization.id });
    expect(matchingRequests(registerPath)[0]).toMatchObject({ organizationId: organization.id });
    expect(matchingRequests(registerPath)[0]).not.toHaveProperty("joinKey");
  });

  it("preserves the profile when going back or when the key changes during registration", async () => {
    fetcher.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === registerCheckPath) return json({ ok: true });
      if (!init?.method) return json({ available: true, organizations: [organization] });
      if (body(init).joinKey === "641205") return json({ code: "INVALID_ORGANIZATION_KEY", message: "组织加入密钥无效，请核对后重试。" }, 400);
      return json({ application: { ...application, status: "APPROVED", organization } }, 201);
    });
    render(<TeacherRegisterPage/>);
    await selectOrganization();
    fill("组织加入密钥", "641205");
    click("下一步");
    await screen.findByLabelText("登录账号");
    fillProfile();
    click("上一步");
    expect(screen.queryByLabelText("真实姓名")).toBeNull();
    click("下一步");
    expect(await screen.findByLabelText("登录账号")).toHaveValue("teacher.one");
    click("注册并加入组织");
    expect(await screen.findByRole("alert")).toHaveTextContent("组织加入密钥无效");
    expect(screen.queryByLabelText("真实姓名")).toBeNull();
    fill("组织加入密钥", "112233");
    click("下一步");
    expect(await screen.findByLabelText("学校或单位")).toHaveValue("示例学校");
    expect(screen.getByLabelText("登录密码")).toHaveValue(password);
    click("注册并加入组织");
    expect(await screen.findByRole("link", { name: "前往教师登录" })).toBeVisible();
  });

  it("normalizes and checks the username, ignores a stale response, and explains a final conflict", async () => {
    let finishSlow!: (response: Response) => void;
    const slow = new Promise<Response>((resolve) => { finishSlow = resolve; });
    fetcher.mockImplementation(async (url: string, init?: RequestInit) => {
      if (!init?.method) return json({ available: true, organizations: [] });
      const input = body(init);
      if (url === registerCheckPath) {
        if (input.action === "organization") return json({ ok: true });
        if (input.username === "slow.account") return slow;
        return json({ available: input.username !== "taken.account" });
      }
      return json({ code: "USERNAME_TAKEN", message: "该账号已被使用，请换一个。" }, 409);
    });
    render(<TeacherRegisterPage/>);
    fireEvent.click(await screen.findByRole("button", { name: "下一步" }));
    await screen.findByLabelText("登录账号");
    fillProfile({ ...details, 登录账号: " SLOW.Account " });
    await waitFor(() => expect(matchingRequests(registerCheckPath)).toContainEqual({ action: "username", username: "slow.account" }));
    fill("登录账号", "taken.account");
    expect(await screen.findByText("该账号已被使用，请换一个。")).toBeVisible();
    finishSlow(json({ available: true }));
    click("提交注册申请");
    expect(screen.getByLabelText("登录账号")).toHaveAttribute("aria-invalid", "true");
    expect(matchingRequests(registerPath)).toEqual([]);
    fill("登录账号", " new.account ");
    expect(await screen.findByText("账号可用")).toBeVisible();
    click("提交注册申请");
    expect(await screen.findByRole("alert")).toHaveTextContent("该账号已被使用，请换一个。");
    expect(screen.getByLabelText("登录账号")).toHaveFocus();
    expect(screen.getByLabelText("学校或单位")).toHaveValue("示例学校");
    expect(matchingRequests(registerPath)[0]).toMatchObject({ username: "new.account" });
  });
});

describe("teacher application status", () => {
  it("queries rejected applications and resubmits corrected details with the displayed application version", async () => {
    mocks.search = new URLSearchParams("mode=status");
    fetcher.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") return json({ application: { ...application, status: "REJECTED", version: 3, reason: "请填写完整学校名称" } });
      return json({ application: { ...application, version: 4, school: "示例学校完整名称" } });
    });
    render(<TeacherRegisterPage/>);
    fill("登录账号", "teacher.one");
    fill("登录密码", password);
    click("查询审核状态");
    expect(await screen.findByText("拒绝原因：请填写完整学校名称")).toBeVisible();
    fill("学校或单位", "示例学校完整名称");
    click("修改资料并重新提交");
    expect(await screen.findByText("待审核")).toBeVisible();
    expect(matchingRequests(applicationPath, "PATCH")).toEqual([{
      username: "teacher.one", password, version: 3, displayName: "王老师", school: "示例学校完整名称", contact: "teacher@example.test",
    }]);
  });

  it("clears the displayed result when the account changes and shows credential errors", async () => {
    mocks.search = new URLSearchParams("mode=status");
    fetcher.mockImplementation(async (_url: string, init?: RequestInit) =>
      body(init).username === "teacher.one" ? json({ application }) : json({ message: "账号或密码错误" }, 401));
    render(<TeacherRegisterPage/>);
    fill("登录账号", "teacher.one");
    fill("登录密码", password);
    click("查询审核状态");
    expect(await screen.findByRole("region", { name: "审核结果" })).toBeVisible();
    fill("登录账号", "teacher.two");
    expect(screen.queryByRole("region", { name: "审核结果" })).toBeNull();
    click("查询审核状态");
    expect(await screen.findByRole("alert")).toHaveTextContent("账号或密码错误");
  });
});

describe("registration panels", () => {
  it("connects the selected tab to its panel and switches the visible form", async () => {
    render(<TeacherRegisterPage/>);
    const registerTab = screen.getByRole("tab", { name: "申请注册" });
    const statusTab = screen.getByRole("tab", { name: "查看审核状态" });
    expect(screen.getByRole("tablist", { name: "教师注册与审核" })).toBeVisible();
    const initialPanel = screen.getByRole("tabpanel", { name: "申请注册" });
    expect(registerTab).toHaveAttribute("aria-controls", initialPanel.id);
    expect(initialPanel).toHaveAttribute("aria-labelledby", registerTab.id);
    fireEvent.click(await screen.findByRole("button", { name: "下一步" }));
    await screen.findByLabelText("登录账号");
    fill("登录账号", "teacher.one");
    fill("登录密码", password);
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
