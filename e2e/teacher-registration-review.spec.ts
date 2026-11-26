import { authCookieName, authTokenAudience, isSecureCookieDeployment } from "../src/lib/auth/deployment";
import { workspaceReminderFixture } from "../scripts/lib/workspace-reminder-fixture.mjs";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { SignJWT } from "jose";
import { readFileSync } from "node:fs";

const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL || "http://localhost:3000";
const password = "application-e2e-password";
const username = "application-e2e-teacher";
const applicantName = "示例申请教师";
const adminName = "示例管理员";
const organization = { id: "00000000-0000-4000-8000-000000000021", name: "示例教研组织", acceptsJoinKey: true };
test.use({ baseURL });

async function token(role: "admin" | "teacher" | "student", name: string) {
  const secret = process.env.OPENPBL_E2E_JWT_SECRET_FILE
    ? readFileSync(process.env.OPENPBL_E2E_JWT_SECRET_FILE, "utf8").trim()
    : process.env.JWT_SECRET || readFileSync("deploy/secrets/jwt_secret.txt", "utf8").trim();
  return new SignJWT({ role, sv: 1, username: role === "teacher" ? username : `application-e2e-${role}`, displayName: name,
    ...(role === "student" ? { userId: "application-e2e-student", studentName: name } : {}),
  })
    .setProtectedHeader({ alg: "HS256" }).setSubject(`application-e2e-${role}`)
    .setIssuer("openpbl").setAudience(authTokenAudience()).setIssuedAt().setExpirationTime("1h")
    .sign(new TextEncoder().encode(secret));
}

async function credentials(page: Page, login = false) {
  await page.getByLabel(login ? "账号" : "登录账号", { exact: true }).fill(username);
  await page.getByLabel(login ? "密码" : "登录密码", { exact: true }).fill(password);
}

async function expectCenteredRegistrationSteps(page: Page) {
  const steps = page.getByRole("list", { name: "注册步骤" });
  const offset = await steps.evaluate((list) => {
    const bounds = list.getBoundingClientRect();
    const first = list.firstElementChild!.getBoundingClientRect();
    const last = list.lastElementChild!.getBoundingClientRect();
    return Math.abs((first.left + last.right - bounds.left - bounds.right) / 2);
  });
  expect(offset).toBeLessThanOrEqual(1);
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 640 }]) {
  test(`teacher application, rejection, resubmission and approval at ${viewport.width}x${viewport.height}`, async ({ page, browser, context }, info) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport);
    const adminContext = await browser.newContext({ baseURL, viewport });
    const adminPage = await adminContext.newPage();
    const teacherToken = await token("teacher", applicantName);
    const studentToken = await token("student", "示例学生");
    await context.addCookies([{ name: authCookieName("student"), value: studentToken, domain: new URL(baseURL).hostname, path: "/", secure: isSecureCookieDeployment(), httpOnly: true, sameSite: "Lax" }]);
    await adminContext.addCookies([{ name: authCookieName("teacher"), value: await token("admin", adminName), domain: new URL(baseURL).hostname, path: "/", secure: isSecureCookieDeployment(), httpOnly: true, sameSite: "Lax" }]);
    const errors: string[] = [], unexpected: string[] = [], reviewVersions: number[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    adminPage.on("pageerror", (error) => errors.push(error.message));
    type Application = {
      id: string; version: number; status: "PENDING" | "APPROVED" | "REJECTED"; username: string; displayName: string;
      school: string; contact: string; createdAt: string; updatedAt: string; reason: string | null;
      history: Array<{ version: number; status: string; reason: string | null; reviewedAt: string; reviewerName: string }>;
    };
    let application: Application | null = null;
    let loggedIn = false;

    // Every API request is intercepted: the UI flow cannot create or review real accounts.
    async function isolate(target: BrowserContext, admin: boolean) {
      await target.route("**/api/**", async (route) => {
        const request = route.request(), url = new URL(request.url()), path = url.pathname;
        const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
        if (request.method() === "GET" && path === workspaceReminderFixture.path) {
          return json({ ...workspaceReminderFixture.empty, teacherApplicationCount: admin && application?.status === "PENDING" ? 1 : 0 });
        }
        if (path === "/api/auth/me" && request.method() === "GET") return json({ user: admin ? { role: "admin", id: "application-e2e-admin", username: "application-e2e-admin", displayName: adminName } : loggedIn ? { role: "teacher", id: "application-e2e-teacher", username, displayName: applicantName } : null });
        if (path === "/api/platform/auth/teacher-register/check") {
          const body = request.postDataJSON();
          if (body.action === "username") return json({ available: body.username !== username || !application });
          expect(body).toEqual({ action: "organization", organizationId: organization.id });
          return json({ ok: true });
        }
        if (path === "/api/platform/auth/teacher-register") {
          if (request.method() === "GET") return json({ available: true, mode: "application", organizations: [organization] });
          const body = request.postDataJSON();
          expect(body).toMatchObject({ username, password, confirmPassword: password, displayName: applicantName, school: "示例学校", contact: "teacher@example.test", organizationId: organization.id });
          expect(body).not.toHaveProperty("joinKey");
          application = { id: "application-e2e-1", version: 1, status: "PENDING", username, displayName: applicantName, school: body.school, contact: body.contact, reason: null, createdAt: "2026-10-29T01:00:00.000Z", updatedAt: "2026-10-29T01:00:00.000Z", history: [] };
          return json({ application, message: "申请已提交" }, 201);
        }
        if (path === "/api/platform/auth/teacher-application") {
          expect(request.postDataJSON()).toMatchObject({ username, password });
          if (!application) return json({ message: "申请不存在" }, 401);
          if (request.method() === "PATCH") {
            const body = request.postDataJSON();
            expect(body.version).toBe(application.version);
            expect(application.status).toBe("REJECTED");
            application = { ...application, version: application.version + 1, status: "PENDING", school: body.school, contact: body.contact, displayName: body.displayName, reason: null };
          }
          return json({ application });
        }
        if (path === "/api/platform/admin/teacher-applications" && request.method() === "GET" && admin) return json({ applications: application?.status === url.searchParams.get("status") ? [application] : [] });
        if (path === "/api/platform/admin/teacher-applications/application-e2e-1" && request.method() === "PATCH" && admin && application) {
          const body = request.postDataJSON();
          expect(body.version).toBe(application.version);
          expect(application.status).toBe("PENDING");
          reviewVersions.push(body.version);
          const reason = body.decision === "REJECTED" ? body.reason : null;
          application = { ...application, status: body.decision, reason, history: [...application.history, { version: body.version, status: body.decision, reason, reviewedAt: "2026-10-29T02:00:00.000Z", reviewerName: adminName }] };
          return json({ application });
        }
        if (path === "/api/platform/auth/teacher-login" && request.method() === "POST") {
          expect(request.postDataJSON()).toEqual({ username, password });
          if (application?.status !== "APPROVED") return json({ code: application?.status === "REJECTED" ? "TEACHER_REJECTED" : "TEACHER_PENDING", message: "教师申请尚未通过" }, 403);
          loggedIn = true;
          await target.addCookies([{ name: authCookieName("teacher"), value: teacherToken, domain: new URL(baseURL).hostname, path: "/", secure: isSecureCookieDeployment(), httpOnly: true, sameSite: "Lax" }]);
          return json({ user: { role: "teacher", username, displayName: applicantName } });
        }
        if (path === "/api/platform/offerings" && request.method() === "GET") return json({ offerings: [] });
        unexpected.push(`${request.method()} ${path}`);
        return json({ message: "Unexpected API blocked by application acceptance" }, 418);
      });
    }
    await isolate(context, false);
    await isolate(adminContext, true);

    try {
      await page.goto("/teacher/register");
      const registerTab = page.getByRole("tab", { name: "申请注册", exact: true });
      const statusTab = page.getByRole("tab", { name: "查看审核状态", exact: true });
      await expect(page.getByRole("tablist", { name: "教师注册与审核" })).toBeVisible();
      await expect(registerTab).toHaveAttribute("aria-selected", "true");
      await expect(page.getByRole("tabpanel", { name: "申请注册" })).toBeVisible();
      await registerTab.focus();
      await page.keyboard.press("ArrowRight");
      await expect(statusTab).toBeFocused();
      await expect(statusTab).toHaveAttribute("aria-selected", "true");
      await expect(page.getByRole("tabpanel", { name: "查看审核状态" })).toBeVisible();
      await expect(page.getByLabel("学校或单位", { exact: true })).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect((await statusTab.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await page.screenshot({ path: info.outputPath("application-status-panel.png"), fullPage: true });
      await page.keyboard.press("ArrowLeft");
      await expect(registerTab).toBeFocused();
      await expect(registerTab).toHaveAttribute("aria-selected", "true");
      await expect(page.getByLabel("学校或单位", { exact: true })).toHaveCount(0);
      await expectCenteredRegistrationSteps(page);
      await page.getByRole("combobox", { name: "加入组织" }).click();
      await page.getByRole("option", { name: organization.name, exact: true }).click();
      await expect(page.getByRole("radio", { name: "密钥验证" })).toBeChecked();
      await page.getByText("管理员审核", { exact: true }).click();
      await expect(page.getByLabel("组织加入密钥", { exact: true })).toHaveCount(0);
      await page.getByRole("button", { name: "下一步" }).click();
      await expect(page.getByLabel("学校或单位", { exact: true })).toBeVisible();
      await expectCenteredRegistrationSteps(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: info.outputPath("application-register-panel.png"), fullPage: true });
      await credentials(page);
      await page.getByLabel("真实姓名", { exact: true }).fill(applicantName);
      await page.getByLabel("学校或单位", { exact: true }).fill("示例学校");
      await page.getByLabel("联系方式", { exact: true }).fill("teacher@example.test");
      await page.getByLabel("确认密码", { exact: true }).fill(password);
      await page.getByRole("button", { name: "提交注册申请", exact: true }).click();
      await expect(page.getByRole("region", { name: "审核结果" })).toContainText("待审核");
      await expect(statusTab).toHaveAttribute("aria-selected", "true");
      await expect(page.getByLabel("登录密码", { exact: true })).toHaveValue("");
      const cookies = (await context.cookies()).filter(cookie => cookie.domain === new URL(baseURL).hostname);
      expect(cookies.some(cookie => cookie.name === authCookieName("student") && cookie.value === studentToken)).toBe(true);
      expect(cookies.some((cookie) => cookie.name === authCookieName("teacher"))).toBe(false);
      expect(await page.evaluate((secret) => [...Object.values(localStorage), ...Object.values(sessionStorage)].some((value) => value.includes(secret)), password)).toBe(false);
      await expect(page).not.toHaveURL(new RegExp(password));

      await page.goto("/teacher/login");
      await credentials(page, true);
      await page.getByRole("button", { name: "登录", exact: true }).click();
      await expect(page.getByRole("link", { name: "查看审核状态或修改申请资料" })).toBeVisible();
      await expect(page).toHaveURL(/\/teacher\/login$/);

      await adminPage.goto("/teacher/reviews");
      await expect(adminPage.getByRole("heading", { name: applicantName, exact: true })).toBeVisible();
      await adminPage.getByRole("button", { name: "已通过", exact: true }).click();
      if (viewport.width === 390) {
        await adminPage.setViewportSize({ width: 320, height: 640 });
        const controls = adminPage.locator(".pbl-platform-topbar-actions").locator("nav a, button");
        await expect(controls).toHaveCount(5);
        const boxes = await controls.evaluateAll(items => items.map(item => item.getBoundingClientRect().toJSON()));
        for (const [i, box] of boxes.entries()) {
          expect(box.left).toBeGreaterThanOrEqual(0);
          expect(box.right).toBeLessThanOrEqual(320);
          for (const other of boxes.slice(i + 1)) {
            const overlapWidth = Math.min(box.right, other.right) - Math.max(box.left, other.left);
            const overlapHeight = Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top);
            expect(Math.min(overlapWidth, overlapHeight)).toBeLessThanOrEqual(0.5);
          }
        }
      }
      await adminPage.getByRole("button", { name: /待办提醒.*1 项待处理/ }).click();
      const reminder = adminPage.getByRole("link", { name: /教师注册申请.*1 份待审核/ });
      await expect(reminder).toBeInViewport({ ratio: 1 });
      if (viewport.width === 390) {
        await expect(adminPage.getByRole("dialog", { name: "待办提醒" })).toBeInViewport({ ratio: 1 });
        await adminPage.screenshot({ path: info.outputPath("admin-reminder-320px.png") });
        await adminPage.setViewportSize(viewport);
        await expect(reminder).toBeInViewport({ ratio: 1 });
      }
      await reminder.click();
      await expect(adminPage.getByRole("button", { name: "待审核", exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect(adminPage.getByRole("heading", { name: applicantName, exact: true })).toBeVisible();
      await adminPage.getByRole("button", { name: `教师账号：${adminName}` }).click();
      await expect(adminPage.getByRole("menuitem", { name: "教师审核" })).toBeVisible();
      await adminPage.keyboard.press("Escape");
      await adminPage.getByRole("button", { name: "拒绝申请", exact: true }).click();
      await expect(adminPage.getByRole("button", { name: "确认拒绝" })).toBeDisabled();
      await adminPage.getByLabel("拒绝原因", { exact: true }).fill("请填写完整学校名称");
      await adminPage.getByRole("button", { name: "确认拒绝", exact: true }).click();
      await expect(adminPage.getByRole("status").filter({ hasText: "已拒绝" })).toBeVisible();
      await expect(adminPage.getByRole("button", { name: "待办提醒", exact: true })).toBeVisible();

      await page.getByRole("link", { name: "查看审核状态或修改申请资料" }).click();
      await credentials(page);
      await page.getByRole("button", { name: "查询审核状态", exact: true }).click();
      await expect(page.getByRole("region", { name: "审核结果" })).toContainText("拒绝原因：请填写完整学校名称");
      await page.getByLabel("学校或单位", { exact: true }).fill("示例学校完整名称");
      await page.getByRole("button", { name: "修改资料并重新提交", exact: true }).click();
      await expect(page.getByRole("region", { name: "审核结果" })).toContainText("待审核");

      await adminPage.getByRole("button", { name: /待办提醒/ }).click();
      await adminPage.getByRole("link", { name: /教师注册申请.*1 份待审核/ }).click();
      await expect(adminPage.getByText("示例学校完整名称", { exact: true })).toBeVisible();
      await adminPage.getByRole("button", { name: "刷新", exact: true }).click();
      await expect(adminPage.getByText(/第 2 次申请/).first()).toBeVisible();
      await adminPage.getByRole("button", { name: "通过申请", exact: true }).click();
      await expect(adminPage.getByRole("status").filter({ hasText: "已通过" })).toBeVisible();
      await adminPage.getByRole("button", { name: "已通过", exact: true }).click();
      await expect(adminPage.getByRole("heading", { name: applicantName, exact: true })).toBeVisible();
      await adminPage.getByText("审核历史", { exact: true }).click();
      await expect(adminPage.getByText(/请填写完整学校名称/)).toBeVisible();
      await adminPage.screenshot({ path: info.outputPath("admin-application-history.png"), fullPage: true });

      await page.getByRole("button", { name: "刷新审核状态", exact: true }).click();
      await expect(page.getByRole("link", { name: "审核已通过，前往教师登录" })).toBeVisible();
      await page.getByRole("link", { name: "审核已通过，前往教师登录" }).click();
      await credentials(page, true);
      await page.getByRole("button", { name: "登录", exact: true }).click();
      await expect(page).toHaveURL(/\/teacher\/classes$/);
      await expect(page.getByRole("heading", { name: "教学班", exact: true })).toBeVisible();
      expect(reviewVersions).toEqual([1, 2]);
      expect(unexpected).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await adminContext.close();
    }
  });
}

test("key verification and account availability guide the teacher on a narrow phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const joinKey = "521068";
  let submitted = false;
  await page.route("**/api/platform/auth/teacher-register**", async (route) => {
    const request = route.request();
    if (request.method() === "GET") return route.fulfill({ json: { available: true, organizations: [organization] } });
    const body = request.postDataJSON();
    if (new URL(request.url()).pathname.endsWith("/check")) {
      if (body.action === "username") return route.fulfill({ json: { available: body.username !== "existing.teacher" } });
      expect(body.organizationId).toBe(organization.id);
      return body.joinKey === joinKey
        ? route.fulfill({ json: { ok: true } })
        : route.fulfill({ status: 400, json: { code: "INVALID_ORGANIZATION_KEY", message: "组织加入密钥无效，请核对后重试。" } });
    }
    expect(body).toMatchObject({ username, joinKey, organizationId: organization.id, password });
    submitted = true;
    return route.fulfill({ status: 201, json: { application: { status: "APPROVED", organization } } });
  });

  await page.goto("/teacher/register");
  const organizationSelect = page.getByRole("combobox", { name: "加入组织" });
  const triggerBounds = await organizationSelect.boundingBox();
  await organizationSelect.focus();
  await page.keyboard.press("ArrowDown");
  const option = page.getByRole("option", { name: organization.name, exact: true });
  await expect(option).toBeFocused();
  const menuBounds = await page.getByRole("listbox").boundingBox();
  expect(Math.abs(triggerBounds!.width - menuBounds!.width)).toBeLessThanOrEqual(1);
  await page.keyboard.press("Escape");
  await expect(organizationSelect).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(option).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(organizationSelect).toHaveText(organization.name);
  const keyField = page.getByLabel("组织加入密钥", { exact: true });
  await expect(page.getByRole("radio", { name: "密钥验证" })).toBeChecked();
  expect((await keyField.boundingBox())!.height).toBeGreaterThanOrEqual(60);
  await keyField.fill("incorrect");
  await page.getByRole("button", { name: "下一步" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "组织加入密钥无效" })).toBeVisible();
  await expect(page.getByLabel("登录账号", { exact: true })).toHaveCount(0);
  await keyField.fill(joinKey);
  await page.getByRole("button", { name: "下一步" }).click();
  const currentStep = page.getByRole("list", { name: "注册步骤" }).locator('[aria-current="step"]');
  await expect(currentStep).toContainText("填写资料");
  await expect(currentStep).toBeFocused();
  const account = page.getByLabel("登录账号", { exact: true });
  await expect(account).not.toHaveAttribute("placeholder", /./);
  await account.fill("Existing.Teacher");
  await expect(account).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("alert").filter({ hasText: "该账号已被使用" })).toBeVisible();
  await account.fill(username);
  await expect(page.getByText("账号可用", { exact: true })).toBeVisible();
  await page.getByLabel("真实姓名", { exact: true }).fill(applicantName);
  await page.getByLabel("学校或单位", { exact: true }).fill("示例学校");
  await page.getByLabel("联系方式", { exact: true }).fill("teacher@example.test");
  await page.getByLabel("登录密码", { exact: true }).fill(password);
  await page.getByLabel("确认密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "上一步" }).click();
  await expect(currentStep).toContainText("选择组织");
  await expect(currentStep).toBeFocused();
  await page.getByRole("button", { name: "下一步" }).click();
  await expect(page.getByLabel("学校或单位", { exact: true })).toHaveValue("示例学校");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.getByRole("button", { name: "注册并加入组织" }).click();
  await expect(page.getByRole("link", { name: "前往教师登录" })).toBeVisible();
  expect(submitted).toBe(true);
  expect(await page.evaluate(() => [location.href, ...Object.values(localStorage), ...Object.values(sessionStorage)]).then(
    (values) => values.some((value) => value.includes(joinKey) || value.includes(password)),
  )).toBe(false);
  expect(errors).toEqual([]);
});
