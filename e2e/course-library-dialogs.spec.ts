import { workspaceReminderFixture } from "../scripts/lib/workspace-reminder-fixture.mjs";
import { expect, test } from "@playwright/test";
import { SignJWT } from "jose";
import { readFileSync } from "node:fs";

const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL || "http://localhost:3000";
const title = "归档课程弹窗验收";
const templateId = "e2e-library-dialog";
// Chromium can round a fully visible intersection down at fractional device pixel ratios.
const fullIntersectionRatio = 0.999999;

// Intercept every API request so confirmation clicks cannot change real courses.
for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1280, height: 480 },
  { width: 1024, height: 576 },
  { width: 390, height: 640 },
  { width: 320, height: 740 },
]) {
  for (const action of ["archive", "delete"] as const) {
    test(`${action} menu and confirmation stay clickable at ${viewport.width}x${viewport.height}`, async ({ page, context }, info) => {
      await page.setViewportSize(viewport);
      const secret = process.env.OPENPBL_E2E_JWT_SECRET_FILE
        ? readFileSync(process.env.OPENPBL_E2E_JWT_SECRET_FILE, "utf8").trim()
        : process.env.JWT_SECRET || readFileSync("deploy/secrets/jwt_secret.txt", "utf8").trim();
      const identity = { role: viewport.width === 1024 ? "admin" : "teacher", sv: 1, username: "library-dialog", displayName: "弹窗验收教师" };
      const token = await new SignJWT(identity).setProtectedHeader({ alg: "HS256" })
        .setSubject("library-dialog-teacher").setIssuer("openpbl").setAudience("openpbl-app")
        .setIssuedAt().setExpirationTime("1h").sign(new TextEncoder().encode(secret));
      await context.addCookies([{ name: "openpbl_teacher", value: token, url: baseURL }]);
      const mutations: string[] = [];
      const unexpected: string[] = [];
      const errors: string[] = [];
      let removed = false;
      page.on("pageerror", (error) => errors.push(error.message));
      await context.route("**/api/**", async (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
        if (request.method() === "GET" && path === workspaceReminderFixture.path) return json(workspaceReminderFixture.empty);
        if (request.method() === "GET" && path === "/api/auth/me") return json({ user: { ...identity, id: "library-dialog-teacher" } });
        if (request.method() === "GET" && path === "/api/platform/templates") return json({ templates: [...(removed ? [] : [{
          id: templateId, title, description: "仅用于浏览器交互验收", status: action === "delete" ? "ARCHIVED" : "ACTIVE",
          createdAt: "2026-10-29T01:00:00.000Z", versions: [],
        }]), ...Array.from({ length: 5 }, (_, index) => ({
          id: `${templateId}-${index}`, title: `相邻课程 ${index + 1}`, status: action === "delete" ? "ARCHIVED" : "ACTIVE", versions: [],
        }))] });
        const mutationPath = `/api/platform/templates/${templateId}${action === "archive" ? "/versions" : ""}`;
        if (request.method() === "DELETE" && path === mutationPath) {
          mutations.push(path);
          removed = true;
          return json({ ok: true });
        }
        unexpected.push(`${request.method()} ${path}`);
        return json({}, 404);
      });
      await page.goto(`${baseURL}/teacher/templates`);
      if (viewport.width === 1440 && action === "archive") {
        await expect(page.getByRole("heading", { name: title })).toBeVisible({ timeout: 20_000 });
        await expect.poll(() => page.evaluate(() => performance.getEntriesByName("coteach.page-visible")
          .some(entry => {
            const sample = (entry as PerformanceMeasure).detail;
            return sample.page === "teacher.templates" && sample.outcome === "content" && sample.source === "api"
              && sample.requestStartMs >= 0 && sample.visibleMs >= sample.requestStartMs;
          }))).toBe(true);
      }
      const filters = viewport.width < 1024
        ? page.getByRole("combobox", { name: "筛选课程状态" })
        : page.getByRole("group", { name: "课程状态" });
      await expect(filters).toBeVisible();
      const search = page.getByRole("textbox", { name: "搜索课程" });
      // The list can hydrate between two Playwright layout reads. Compare both
      // controls in a single browser frame after the toolbar font is available.
      await page.evaluate(async () => { await document.fonts.ready; });
      const alignment = await search.evaluate((input, filter) => {
        if (!filter) throw new Error("Course filters are missing");
        const searchBox = input.getBoundingClientRect(), filterBox = filter.getBoundingClientRect();
        return { centerDelta: Math.abs(searchBox.y + searchBox.height / 2 - filterBox.y - filterBox.height / 2),
          gap: filterBox.left - searchBox.right };
      }, await filters.elementHandle());
      expect(alignment.centerDelta).toBeLessThanOrEqual(1);
      expect(alignment.gap).toBeGreaterThan(0);
      await search.fill(title);
      if (action === "delete") {
        if (viewport.width < 1024) await filters.selectOption("archived");
        else await filters.getByRole("button", { name: "已归档", exact: true }).click();
      }
      await expect(page.getByRole("article")).toHaveCount(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (viewport.width === 1024) await expect(page.getByRole("navigation", { name: "课程范围" }).getByRole("link", { name: "管理课程" })).toBeVisible();
      if (action === "archive") await page.screenshot({ path: info.outputPath("course-library-toolbar.png"), animations: "disabled" });
      const openConfirmation = async () => {
        await page.getByRole("button", { name: new RegExp(`更多操作 ${title}`) }).click();
        const menu = page.getByRole("menu");
        await expect(menu).toBeInViewport({ ratio: fullIntersectionRatio });
        const menuAction = menu.getByRole("menuitem", { name: new RegExp(`${action === "delete" ? "删除" : "归档"} ${title}`) });
        await expect(menuAction).toBeInViewport({ ratio: fullIntersectionRatio });
        await expect.poll(() => menuAction.evaluate((element) => {
          const bounds = element.getBoundingClientRect();
          return element.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
        })).toBe(true);
        await menuAction.click();
        await expect(menu).toBeHidden();
      };
      await openConfirmation();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toBeVisible();
      await expect.poll(async () => dialog.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        return bounds.top >= 0 && bounds.bottom <= window.innerHeight
          && bounds.left >= 0 && bounds.right <= window.innerWidth
          && Math.abs((bounds.top + bounds.bottom) / 2 - window.innerHeight / 2) < 2;
      })).toBe(true);
      const confirm = dialog.getByRole("button", { name: action === "delete" ? "确认删除" : "确认归档" });
      await expect(confirm).toBeInViewport();
      await expect.poll(async () => confirm.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
      })).toBe(true);
      expect(mutations).toEqual([]);
      await dialog.getByRole("button", { name: "取消", exact: true }).click();
      await expect(dialog).toBeHidden();
      expect(mutations).toEqual([]);
      await openConfirmation();
      await confirm.click();
      await expect(dialog).toBeHidden();
      expect(mutations).toHaveLength(1);
      expect(unexpected).toEqual([]);
      expect(errors).toEqual([]);
    });
  }
}
