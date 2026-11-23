import { expect, test, type Page } from "@playwright/test";
import packageJson from "../package.json";
import { DEFAULT_STAGES } from "../src/lib/session/types";

const routes = ["/", "/teacher/login", "/teacher/register", "/student/login", "/student/register", "/student/reset-password"];
const resetUrl = "**/api/platform/auth/password-reset-request";
const layoutOrganization = { id: "00000000-0000-4000-8000-000000000023", name: "示例组织", acceptsJoinKey: true };

// Public-page acceptance must never create an account or change a real password.
async function isolateAuth(page: Page) {
  await page.route("**/api/platform/auth/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== "GET") {
      await route.fulfill({ status: 418, json: { message: "Unexpected auth write blocked by visual acceptance" } });
    } else if (path.endsWith("/teacher-register")) {
      await route.fulfill({ json: { available: true, organizations: [layoutOrganization] } });
    } else if (path.endsWith("/password-reset-request")) {
      await route.fulfill({ json: { request: null } });
    } else {
      await route.continue();
    }
  });
}

async function expectUsableForm(page: Page, mobile: boolean) {
  await expect(page.locator(".pbl-auth-content")).toBeVisible();
  await expect(page.locator(".pbl-auth-content input:not(.sr-only)").first()).toBeVisible();
  const controls = page.locator(".pbl-auth-content input:not(.sr-only), .pbl-auth-content button, .pbl-auth-content select:not([aria-hidden=true])");
  const geometry = await controls.evaluateAll((elements) => elements.filter((element) => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }).map((element) => ({
    name: element.getAttribute("aria-label") || element.textContent || element.tagName,
    height: element.getBoundingClientRect().height,
    fontSize: Number.parseFloat(getComputedStyle(element).fontSize),
    input: ["INPUT", "SELECT"].includes(element.tagName) || element.getAttribute("role") === "combobox",
  })));
  for (const control of geometry) {
    expect(control.height, `${control.name} touch target`).toBeGreaterThanOrEqual(44);
    if (mobile && control.input) expect(control.fontSize, `${control.name} mobile input text`).toBeGreaterThanOrEqual(16);
  }
  await page.locator(".pbl-auth-content button[type=submit]").scrollIntoViewIfNeeded();
  await expect(page.locator(".pbl-auth-content button[type=submit]")).toBeInViewport();
}

test.beforeEach(async ({ page }) => {
  await isolateAuth(page);
  await page.addLocatorHandler(page.getByRole("dialog", { name: "更新公告", exact: true }), async (announcement) => {
    await announcement.getByRole("button", { name: "关闭公告", exact: true }).click();
  });
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 820, height: 1180 },
  { width: 320, height: 740 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
]) {
  test(`public pages remain usable at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const route of routes) {
      await page.goto(route);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const brandAnimation = page.locator("[data-brand-scene] [data-coteach-animation]").filter({ visible: true });
      if (route === "/teacher/register" && viewport.width <= 560) {
        await expect(brandAnimation).toHaveCount(0);
      } else {
        await expect(brandAnimation).toBeVisible();
      }
      if (route === "/") {
        const versionText = `Vision ${packageJson.version}`;
        const hero = page.getByRole("main").locator('section[aria-labelledby="home-title"]');
        const versionLabel = hero.getByText(versionText, { exact: true });
        await expect(versionLabel).toBeVisible();
        await expect(versionLabel).toBeInViewport({ ratio: 1 });
        await expect(page.getByRole("banner").getByText(versionText, { exact: true })).toHaveCount(0);
        const teacherEntry = page.getByRole("navigation", { name: "首页导航" }).getByRole("link", { name: "教师入口", exact: true });
        await expect(teacherEntry).toHaveAttribute("href", "/teacher/login");
        await expect(teacherEntry).toBeInViewport();
        await expect(page.getByRole("main").locator("#workflow li h3")).toHaveText(DEFAULT_STAGES.map(stage => stage.label));
        const entry = page.getByRole("link", { name: "开始学习", exact: true }).first();
        await expect(entry).toHaveAttribute("href", "/student/login");
        if (viewport.height >= 740) await expect(entry).toBeInViewport();
        await expect(page.locator("footer").getByRole("link", { name: /教师/ })).toHaveAttribute("href", "/teacher/login");
        await expect(page.locator("#community [data-coteach-animation]")).toHaveCount(0);
      } else {
        if (route === "/teacher/register") {
          await page.getByRole("combobox", { name: "加入组织" }).click();
          await page.getByRole("option", { name: layoutOrganization.name, exact: true }).click();
          await page.getByLabel("组织加入密钥", { exact: true }).fill("123456");
        }
        await expectUsableForm(page, viewport.width < 900);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), route).toBe(true);
    }
  });
}

test("reduced motion keeps the scene complete and entry immediately usable", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const scene = page.getByRole("main").locator("[data-brand-scene]");
  await expect(scene).toHaveAttribute("data-running", "false");
  expect(await scene.evaluate((element) => element.getAnimations({ subtree: true }).length)).toBe(0);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.getByRole("link", { name: "开始学习", exact: true }).first().click();
  await expect(page).toHaveURL(/\/student\/login$/);
  await page.getByLabel("学号", { exact: true }).fill("visual-student");
  await expect(page.getByLabel("学号", { exact: true })).toHaveValue("visual-student");
});

async function expectHomepageTextPainted(page: Page) {
  const invisibleText = await page.getByRole("main").locator("h1, h2, h3, p").evaluateAll((elements) => elements.filter((element) => {
    for (let current: Element | null = element; current; current = current.parentElement) {
      const style = getComputedStyle(current);
      if (style.opacity === "0" || style.visibility === "hidden" || style.display === "none") return true;
    }
    return false;
  }).map((element) => element.textContent));
  expect(invisibleText).toEqual([]);
}

test("missing IntersectionObserver keeps the complete scene and every section readable", async ({ page }) => {
  await page.addInitScript(() => { Reflect.deleteProperty(window, "IntersectionObserver"); });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  const main = page.getByRole("main");
  await expect(main).toBeVisible();
  await expect(page.locator("[data-brand-scene]")).toHaveCount(1);
  const scene = main.locator("[data-brand-scene]");
  await expect(scene).toBeVisible();
  expect(await scene.evaluate((element) => element.getAnimations({ subtree: true }).length)).toBe(0);
  for (const part of ["pages", "figures", "spark", "word-co", "word-teach"]) {
    await expect(scene.locator(`[data-coteach-part="${part}"]`)).toHaveCSS("opacity", "1");
  }
  await expect(page.locator('[data-reveal="waiting"]')).toHaveCount(0);
  for (const id of ["community", "features", "workflow", "entry"]) {
    await main.locator(`#${id}`).scrollIntoViewIfNeeded();
    await expect(main.locator(`#${id} h2`)).toBeVisible();
  }
  await expectHomepageTextPainted(page);
});

test("switching to reduced motion reveals waiting sections without scrolling or replay", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  const main = page.getByRole("main");
  await expect(main).toBeVisible();
  await expect(page.locator("[data-brand-scene]")).toHaveCount(1);
  const waitingHeading = main.locator("#workflow h2").locator("..");
  await expect(waitingHeading).toHaveAttribute("data-reveal", "waiting");
  await expect(waitingHeading).toHaveCSS("opacity", "0");
  expect(await page.evaluate(() => scrollY)).toBe(0);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator('[data-reveal="waiting"]')).toHaveCount(0);
  await expect(waitingHeading).toHaveCSS("opacity", "1");
  await expectHomepageTextPainted(page);
  expect(await waitingHeading.evaluate((element) => element.getAnimations().length)).toBe(0);
  expect(await page.evaluate(() => scrollY)).toBe(0);

  await page.emulateMedia({ reducedMotion: "no-preference" });
  await main.locator("#workflow").scrollIntoViewIfNeeded();
  await expect(waitingHeading).toHaveCSS("opacity", "1");
  expect(await waitingHeading.evaluate((element) => element.getAnimations().length)).toBe(0);
});

for (const role of ["student", "teacher"]) {
  test(`${role} login preserves busy and error feedback`, async ({ page }) => {
    let finishResponse!: () => void;
    const responseGate = new Promise<void>((resolve) => { finishResponse = resolve; });
    await page.route(`**/api/platform/auth/${role === "teacher" ? "teacher-login" : "login"}`, async (route) => {
      expect(route.request().postDataJSON()).toEqual({ username: "visual-user", password: "visual-password" });
      await responseGate;
      await route.fulfill({ status: 401, json: { message: "账号或密码不正确，请重试" } });
    });
    await page.goto(`/${role}/login`);
    await page.getByLabel(role === "teacher" ? "账号" : "学号", { exact: true }).fill("visual-user");
    await page.getByLabel("密码", { exact: true }).fill("visual-password");
    await page.getByRole("button", { name: "登录", exact: true }).click();
    try {
      await expect(page.getByRole("button", { name: /登录中/ })).toBeDisabled();
    } finally {
      finishResponse();
    }
    await expect(page.locator(".pbl-auth-content").getByRole("alert")).toHaveText("账号或密码不正确，请重试");
    await expect(page.getByRole("button", { name: "登录", exact: true })).toBeEnabled();
    await expect(page.getByLabel(role === "teacher" ? "账号" : "学号", { exact: true })).toHaveValue("visual-user");
  });
}

test("student registration keeps invitation, account details and change action usable on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.route("**/api/platform/auth/invite", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ code: "ABC123" });
    await route.fulfill({ json: { invitation: {
      code: "ABC123",
      offering: { id: "visual-only", name: "视觉验收示例课程", description: null, term: "示例学期", status: "ACTIVE", teacher: { displayName: "示例教师" } },
    } } });
  });
  await page.goto("/student/register");
  await page.getByLabel("课程邀请码", { exact: true }).fill("abc123");
  await page.getByRole("button", { name: "下一步：填写信息" }).click();
  await expect(page.getByText("视觉验收示例课程", { exact: true })).toBeVisible();
  await expect(page.getByLabel("学号", { exact: true })).toBeFocused();
  await expectUsableForm(page, true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole("button", { name: "修改", exact: true }).click();
  await expect(page.getByLabel("课程邀请码", { exact: true })).toHaveValue("abc123");
  await expect(page.getByRole("button", { name: "下一步：填写信息" })).toBeEnabled();
});

const resetRequest = {
  id: "visual01-request", username: "visual-student", displayName: "示例学生",
  createdAt: "2026-10-28T01:00:00.000Z", expiresAt: "2026-10-28T02:00:00.000Z", approvedAt: null as string | null,
  state: "pending" as "pending" | "approved" | "expired" | "used",
};

test("password reset shows pending, approval and completed states without real writes", async ({ page }) => {
  let request: typeof resetRequest | null = null;
  await page.route(resetUrl, async (route) => {
    if (route.request().method() === "POST") {
      expect(route.request().postDataJSON()).toEqual({ username: "visual-student", displayName: "示例学生" });
      request = { ...resetRequest };
    }
    await route.fulfill({ json: { request } });
  });
  await page.route("**/api/platform/auth/reset-password", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ password: "visual-password" });
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto("/student/reset-password");
  await page.getByLabel("学号", { exact: true }).fill("visual-student");
  await page.getByLabel("姓名", { exact: true }).fill("示例学生");
  await page.getByRole("button", { name: "提交重置申请" }).click();
  await expect(page.getByRole("status")).toContainText("等待任课教师");
  await expect(page.getByLabel("新密码", { exact: true })).toHaveCount(0);
  request = { ...resetRequest, state: "approved", approvedAt: "2026-10-28T01:05:00.000Z" };
  await page.getByRole("button", { name: "检查申请状态", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("设置新密码");
  await page.getByLabel("新密码", { exact: true }).fill("visual-password");
  await page.getByLabel("确认新密码", { exact: true }).fill("visual-password");
  await page.getByRole("button", { name: "保存新密码" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("密码已更新");
  await expect(page.getByRole("status")).toHaveText("密码已更新，请使用新密码登录。");
  await expect(page.getByRole("link", { name: "返回登录" })).toHaveAttribute("href", "/student/login");
  await expect(page.locator("input[type=password]")).toHaveCount(0);
});

test("expired password requests retain a readable notice and reapplication form", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.route(resetUrl, (route) => route.fulfill({ json: { request: { ...resetRequest, state: "expired" } } }));
  await page.goto("/student/reset-password");
  await expect(page.getByRole("status")).toHaveText("申请已过期，请重新提交。");
  await expectUsableForm(page, true);
  await expect(page.getByLabel("学号", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "提交重置申请" })).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
