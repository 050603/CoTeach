import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { SignJWT } from "jose";

const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL || "http://127.0.0.1:3000";
if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseURL).hostname)) {
  throw new Error("Learning display fixtures require a local acceptance service");
}
test.use({ baseURL, serviceWorkers: "block", reducedMotion: "reduce" });

const studentId = "learning-display-example-student";
const activityId = "example";
const activityPath = `/student/activities/${activityId}`;
const activityTitle = "显示适配验收课堂";
const phoneTitle = "建议使用电脑或平板学习";
const zoomTitle = "建议将浏览器缩放恢复到 100%";
const displayDismissalKey = "openpbl.learning-display.dismissed.v1";
const desktopUa = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/144.0.0.0 Safari/537.36";
const macUa = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/144.0.0.0 Safari/537.36";
const ipadUa = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15";

// These responses are the only permitted API reads. Every write, AI call,
// classroom session request and unexpected API is blocked before the network.
async function fixture(page: Page, type: "Classroom" | "Assignment" = "Classroom") {
  const errors: string[] = [], unexpected: string[] = [], writes: string[] = [], apiReads: string[] = [], sockets: string[] = [];
  const secret = readFileSync(process.env.OPENPBL_E2E_JWT_SECRET_FILE || "deploy/secrets/jwt_secret.txt", "utf8").trim();
  const token = await new SignJWT({ role: "student", sv: 1, userId: studentId, studentName: "显示验收学生" })
    .setProtectedHeader({ alg: "HS256" }).setSubject(studentId).setIssuer("openpbl").setAudience("openpbl-app")
    .setIssuedAt().setExpirationTime("1h").sign(new TextEncoder().encode(secret));
  await page.context().addCookies([{ name: "openpbl_student", value: token, url: baseURL }]);
  page.on("pageerror", error => errors.push(error.message));
  await page.context().routeWebSocket(/.*/, socket => { sockets.push(socket.url()); socket.close(); });
  await page.context().route("**/*", async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname, method = request.method();
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (url.origin !== new URL(baseURL).origin) { unexpected.push(request.url()); return route.abort(); }
    if (!["GET", "HEAD"].includes(method)) {
      writes.push(`${method} ${path}`);
      return json({ message: "Display verification cannot write learning records" }, 409);
    }
    if (!path.startsWith("/api/")) return route.continue();
    apiReads.push(path);
    if (path === "/api/auth/me" || path === "/api/platform/auth/student-profile") {
      return json({ user: { id: studentId, role: "student", displayName: "显示验收学生", username: studentId } });
    }
    if (path === `/api/platform/activities/${activityId}`) return json({
      viewer: { id: studentId, displayName: "显示验收学生" },
      activity: { id: activityId, type, title: activityTitle, description: "仅供本机显示策略验收。", isOpen: true,
        offering: { id: "display-example-offering", name: "合成教学班", status: "open" }, chapter: { title: "示例章节" },
        progress: { status: "not_started" }, config: {}, instance: null, instances: [] },
    });
    unexpected.push(`${method} ${path}`);
    return json({ message: "Unconfigured display fixture request" }, 404);
  });
  return { errors, unexpected, writes, apiReads, sockets };
}

async function setNavigatorPlatform(page: Page, platform: string, maxTouchPoints?: number) {
  await page.addInitScript(value => {
    Object.defineProperty(navigator, "platform", { configurable: true, get: () => value.platform });
    if (value.maxTouchPoints !== undefined) Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, get: () => value.maxTouchPoints });
  }, { platform, maxTouchPoints });
}

async function insideViewport(page: Page, locator: Locator) {
  await expect(locator).toBeVisible();
  await expect.poll(async () => {
    const box = await locator.boundingBox(), viewport = page.viewportSize();
    return Boolean(box && viewport && box.x >= -1 && box.y >= -1
      && box.x + box.width <= viewport.width + 1 && box.y + box.height <= viewport.height + 1);
  }).toBe(true);
}

async function closeReminder(page: Page, dialog: Locator) {
  const close = dialog.getByRole("button", { name: "关闭提醒，继续学习", exact: true });
  await insideViewport(page, close);
  const closeBounds = (await close.boundingBox())!, dialogBounds = (await dialog.boundingBox())!;
  expect(closeBounds.x).toBeGreaterThan(dialogBounds.x + dialogBounds.width / 2);
  expect(closeBounds.y).toBeLessThan(dialogBounds.y + 80);
  await close.click();
  await expect(dialog).toBeHidden();
}

async function remeasureDisplay(page: Page) {
  await page.evaluate(async () => {
    window.dispatchEvent(new Event("resize"));
    window.dispatchEvent(new Event("focus"));
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
}

async function dismissedKinds(page: Page) {
  return page.evaluate(key => sessionStorage.getItem(key), displayDismissalKey);
}

function assertNoBusinessWrites(state: Awaited<ReturnType<typeof fixture>>) {
  expect(state.writes).toEqual([]);
  expect(state.unexpected).toEqual([]);
  expect(state.sockets).toEqual([]);
  expect(state.errors).toEqual([]);
}

for (const device of [
  { name: "iPhone", userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1", viewport: { width: 390, height: 640 }, platform: "iPhone", deviceScaleFactor: 3 },
  { name: "Android phone", userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/144.0.0.0 Mobile Safari/537.36", viewport: { width: 412, height: 730 }, platform: "Linux armv8l", deviceScaleFactor: 2.625 },
]) {
  test.describe(device.name, () => {
    test.use({ userAgent: device.userAgent, viewport: device.viewport, deviceScaleFactor: device.deviceScaleFactor,
      hasTouch: true, isMobile: true, reducedMotion: "no-preference" });
    test("offers a dismissible animated reminder before loading the activity and remembers the choice in this tab", async ({ page }, info) => {
      const state = await fixture(page);
      await setNavigatorPlatform(page, device.platform);
      await page.goto(activityPath);
      const dialog = page.getByRole("dialog", { name: phoneTitle, exact: true });
      await insideViewport(page, dialog);
      await expect(dialog.getByRole("heading", { name: phoneTitle, exact: true })).toBeVisible();
      const blocked = page.locator('[inert][aria-hidden="true"]').first();
      await expect(blocked).toHaveCSS("filter", "blur(9px)");
      await expect(blocked).toHaveCSS("pointer-events", "none");
      await expect(page.locator("body")).toHaveCSS("overflow", "hidden");
      await expect(page.getByRole("heading", { name: activityTitle, exact: true })).toHaveCount(0);
      await expect(dialog.getByRole("link", { name: "返回我的课程", exact: true })).toHaveAttribute("href", "/student?all=1");
      await expect.poll(() => dialog.evaluate(node => node.getAnimations({ subtree: true }).length)).toBeGreaterThan(0);
      await page.screenshot({ path: info.outputPath("phone-device-reminder.png") });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect.poll(() => dialog.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0);
      expect(state.apiReads).toEqual([]);
      if (device.name === "iPhone") await closeReminder(page, dialog);
      else {
        await expect(dialog.getByRole("button", { name: "关闭提醒，继续学习", exact: true })).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
      }
      await expect(page.getByRole("heading", { name: activityTitle, exact: true })).toBeVisible();
      await expect.poll(() => dismissedKinds(page)).toContain("phone");
      await expect(page.locator("[inert]")).toHaveCount(0);
      await remeasureDisplay(page);
      await expect(dialog).toBeHidden();
      await expect(page.getByRole("heading", { name: activityTitle, exact: true })).toBeVisible();
      await page.reload();
      await expect(page.getByRole("heading", { name: activityTitle, exact: true })).toBeVisible();
      await expect(dialog).toBeHidden();
      await remeasureDisplay(page);
      await expect(dialog).toBeHidden();
      expect(state.apiReads).toContain(`/api/platform/activities/${activityId}`);
      assertNoBusinessWrites(state);
    });
  });
}

for (const device of [
  { name: "iPad landscape", userAgent: ipadUa, platform: "MacIntel", viewport: { width: 1024, height: 768 } },
  { name: "iPad portrait", userAgent: ipadUa, platform: "MacIntel", viewport: { width: 768, height: 1024 } },
  { name: "Android tablet", userAgent: "Mozilla/5.0 (Linux; Android 15; SM-X900) AppleWebKit/537.36 Chrome/144.0.0.0 Safari/537.36", platform: "Linux armv8l", viewport: { width: 1024, height: 768 } },
]) {
  test.describe(device.name, () => {
    test.use({ userAgent: device.userAgent, viewport: device.viewport, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
    test("keeps the real activity available", async ({ page }) => {
      const state = await fixture(page);
      await setNavigatorPlatform(page, device.platform, 5);
      await page.goto(activityPath);
      await expect(page.getByRole("heading", { name: activityTitle, exact: true })).toBeVisible();
      await expect(page.getByRole("heading", { name: "等待教师安排课堂", exact: true })).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(page.locator("[inert]")).toHaveCount(0);
      expect(state.apiReads).toContain(`/api/platform/activities/${activityId}`);
      assertNoBusinessWrites(state);
    });
  });
}

for (const display of [
  { name: "desktop at 100%", deviceScaleFactor: 1, viewport: { width: 1440, height: 900 } },
  { name: "desktop with OS scale 150%", deviceScaleFactor: 1.5, viewport: { width: 1440, height: 900 } },
  { name: "Retina desktop", deviceScaleFactor: 2, viewport: { width: 1440, height: 900 } },
  { name: "narrow desktop window", deviceScaleFactor: 1, viewport: { width: 390, height: 640 } },
]) {
  test.describe(display.name, () => {
    test.use({ userAgent: desktopUa, viewport: display.viewport, deviceScaleFactor: display.deviceScaleFactor, hasTouch: false, isMobile: false });
    test("allows learning without interpreting display density or window width as a phone/zoom", async ({ page }) => {
      const state = await fixture(page, "Assignment");
      await setNavigatorPlatform(page, "Win32");
      await page.goto(activityPath);
      await expect(page.getByRole("textbox", { name: "作业内容", exact: true })).toBeEditable();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      expect(await page.evaluate(() => devicePixelRatio)).toBe(display.deviceScaleFactor);
      assertNoBusinessWrites(state);
    });
  });
}

type Geometry = { innerWidth: number; innerHeight: number; outerWidth: number; outerHeight: number; visualViewportScale: number; devicePixelRatio: number };

// This does not change actual browser menu zoom. It supplies reversible input
// geometry to verify policy + blocking UI and mounted React state together.
// The separate CDP test below exercises a real visual-viewport pinch factor.
async function installGeometrySignals(page: Page, factor = 1.25) {
  const initial: Geometry = { innerWidth: Math.round(1440 / factor), innerHeight: Math.round(813 / factor),
    outerWidth: 1440, outerHeight: 900, visualViewportScale: 1, devicePixelRatio: factor };
  await page.addInitScript(snapshot => {
    const geometry = { ...snapshot };
    for (const key of ["innerWidth", "innerHeight", "outerWidth", "outerHeight", "devicePixelRatio"] as const) {
      Object.defineProperty(window, key, { configurable: true, get: () => geometry[key] });
    }
    if (window.visualViewport) Object.defineProperty(window.visualViewport, "scale", { configurable: true, get: () => geometry.visualViewportScale });
    Object.defineProperty(window, "__setLearningDisplayGeometry", { configurable: true, value: (changes: Partial<Geometry>) => {
      Object.assign(geometry, changes);
      window.dispatchEvent(new Event("resize"));
      window.visualViewport?.dispatchEvent(new Event("resize"));
    } });
  }, initial);
}

async function changeGeometrySignals(page: Page, factor: number) {
  await page.evaluate(changes => {
    (window as Window & { __setLearningDisplayGeometry: (next: Partial<Geometry>) => void }).__setLearningDisplayGeometry(changes);
  }, { innerWidth: Math.round(1440 / factor), innerHeight: Math.round(813 / factor), devicePixelRatio: factor });
}

for (const computer of [{ name: "Windows", userAgent: desktopUa, platform: "Win32", shortcut: "Ctrl" },
  { name: "Mac", userAgent: macUa, platform: "MacIntel", shortcut: "⌘ Command" }]) {
  test.describe(computer.name, () => {
    test.use({ userAgent: computer.userAgent, viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false });
    test("synthetic initial 125% signals block, automatically recover, and retain the same live input across later changes", async ({ page }, info) => {
      const state = await fixture(page, "Assignment");
      await setNavigatorPlatform(page, computer.platform);
      await installGeometrySignals(page);
      await page.goto(activityPath);
      const dialog = page.getByRole("dialog", { name: zoomTitle, exact: true });
      await insideViewport(page, dialog);
      await expect(dialog.locator("kbd").first()).toHaveText(computer.shortcut);
      await expect(dialog.locator("kbd").last()).toHaveText("0");
      await expect(dialog).toContainText("数字零");
      await expect(dialog).toContainText("触控板");
      expect(state.apiReads).toEqual([]);
      await dialog.getByRole("button", { name: "已调整，重新检测", exact: true }).click();
      await expect(dialog).toBeVisible();
      await page.screenshot({ path: info.outputPath("synthetic-125-percent-reminder.png") });

      await changeGeometrySignals(page, 1);
      await expect(dialog).toBeHidden();
      const input = page.getByRole("textbox", { name: "作业内容", exact: true });
      await input.fill("学生正在编辑的草稿，恢复显示后仍须保留。");
      const original = await input.elementHandle();
      const readsAfterEntry = state.apiReads.filter(path => path === `/api/platform/activities/${activityId}`).length;
      for (const factor of [1.25, 0.8]) {
        await changeGeometrySignals(page, factor);
        await expect(dialog).toBeVisible();
        expect(await original!.evaluate(node => (node as HTMLTextAreaElement).value)).toBe("学生正在编辑的草稿，恢复显示后仍须保留。");
        expect(await original!.evaluate(node => Boolean(node.closest("[inert]")))).toBe(true);
        await expect(page.locator('[inert][aria-hidden="true"]').first()).toHaveCSS("filter", "blur(9px)");
        await changeGeometrySignals(page, 1);
        await expect(dialog).toBeHidden();
        await expect(input).toHaveValue("学生正在编辑的草稿，恢复显示后仍须保留。");
        expect(await input.evaluate((node, previous) => node === previous, original)).toBe(true);
        await expect(input).toBeEditable();
      }
      expect(state.apiReads.filter(path => path === `/api/platform/activities/${activityId}`).length).toBe(readsAfterEntry);
      assertNoBusinessWrites(state);
    });

    test("dismissing a later synthetic zoom reminder preserves the same draft and prevents repeated interruption", async ({ page }) => {
      const state = await fixture(page, "Assignment");
      await setNavigatorPlatform(page, computer.platform);
      await installGeometrySignals(page, 1);
      await page.goto(activityPath);
      const input = page.getByRole("textbox", { name: "作业内容", exact: true });
      const draft = "误报时关闭提醒，继续保留正在编辑的草稿。";
      await input.fill(draft);
      const original = await input.elementHandle();
      const readsAfterEntry = state.apiReads.filter(path => path === `/api/platform/activities/${activityId}`).length;
      await changeGeometrySignals(page, 1.25);
      const dialog = page.getByRole("dialog", { name: zoomTitle, exact: true });
      await expect(dialog).toBeVisible();
      expect(await original!.evaluate(node => Boolean(node.closest("[inert]")))).toBe(true);
      await closeReminder(page, dialog);
      await expect.poll(() => dismissedKinds(page)).toContain("zoom");
      await expect(input).toHaveValue(draft);
      expect(await input.evaluate((node, previous) => node === previous, original)).toBe(true);
      for (const factor of [1.5, 0.8, 1.25]) {
        await changeGeometrySignals(page, factor);
        await remeasureDisplay(page);
        await expect(dialog).toBeHidden();
        await expect(input).toBeEditable();
        await expect(input).toHaveValue(draft);
        expect(await input.evaluate((node, previous) => node === previous, original)).toBe(true);
      }
      await input.fill(`${draft} 已继续修改。`);
      await expect(input).toHaveValue(`${draft} 已继续修改。`);
      expect(state.apiReads.filter(path => path === `/api/platform/activities/${activityId}`).length).toBe(readsAfterEntry);
      assertNoBusinessWrites(state);
    });
  });
}

test("Chromium visual-viewport pinch triggers and clears the guard without replacing a draft", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "The CDP pinch probe requires Chromium; menu zoom is covered by explicit signal fixtures.");
  const state = await fixture(page, "Assignment");
  await setNavigatorPlatform(page, "Win32");
  await page.goto(activityPath);
  const input = page.getByRole("textbox", { name: "作业内容", exact: true });
  await input.fill("真实 visualViewport pinch 测试草稿。");
  const original = await input.elementHandle();
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1.5 });
    await expect.poll(() => page.evaluate(() => window.visualViewport?.scale ?? 1)).toBeGreaterThan(1.4);
    await expect(page.getByRole("dialog", { name: zoomTitle, exact: true })).toBeVisible();
    expect(await original!.evaluate(node => Boolean(node.closest("[inert]")))).toBe(true);
    await session.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
    await expect(page.getByRole("dialog", { name: zoomTitle, exact: true })).toBeHidden();
    await expect(input).toHaveValue("真实 visualViewport pinch 测试草稿。");
    expect(await input.evaluate((node, previous) => node === previous, original)).toBe(true);
    assertNoBusinessWrites(state);
  } finally {
    await session.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
    await session.detach();
  }
});
