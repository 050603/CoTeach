import { expect, test, type Locator } from "@playwright/test";
import { SignJWT } from "jose";
import { readFileSync } from "node:fs";
import { authCookieName, authTokenAudience, isSecureCookieDeployment } from "../src/lib/auth/deployment";
import { workspaceReminderFixture } from "../scripts/lib/workspace-reminder-fixture.mjs";

test.use({ serviceWorkers: "block", viewport: { width: 1280, height: 960 } });

test("teacher can cancel a drag, move content into an empty chapter and move that whole chapter", async ({ page, baseURL }) => {
  if (!baseURL || !["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseURL).hostname)) {
    throw new Error("Directory fixtures require a local server");
  }
  const user = { role: "teacher", id: "directory-fixture-teacher", sv: 1, username: "directory-fixture", displayName: "目录验收教师" };
  const secret = process.env.OPENPBL_E2E_JWT_SECRET_FILE
    ? readFileSync(process.env.OPENPBL_E2E_JWT_SECRET_FILE, "utf8").trim()
    : process.env.JWT_SECRET || readFileSync("deploy/secrets/jwt_secret.txt", "utf8").trim();
  const token = await new SignJWT(user).setProtectedHeader({ alg: "HS256" }).setSubject(user.id)
    .setIssuer("openpbl").setAudience(authTokenAudience()).setExpirationTime("10m").sign(new TextEncoder().encode(secret));
  const secure = isSecureCookieDeployment();
  await page.context().addCookies([{ name: authCookieName("teacher"), value: token, secure, httpOnly: true,
    url: secure ? new URL(baseURL).origin.replace(/^http:/, "https:") : baseURL }]);

  const item = { id: "guide", title: "观察指南", type: "Resource", isOpen: true, version: 3 };
  const first = { id: "first", title: "校园调查", isOpen: true, version: 1, activities: [item] };
  const last = { id: "last", title: "分析证据", isOpen: false, version: 2, activities: [] as typeof item[] };
  const offering = { id: "directory-fixture", name: "社区行动", status: "open", chapters: [first, last] };
  const endpoint = "/api/platform/offerings/" + offering.id;
  const writes: unknown[] = [];
  await page.route("**/api/**", route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === "GET") {
      if (path === "/api/auth/me") return route.fulfill({ json: { user } });
      if (path === workspaceReminderFixture.path) return route.fulfill({ json: workspaceReminderFixture.empty });
      if (path === endpoint) return route.fulfill({ json: { offering } });
    }
    if (path === endpoint + "/chapters" && request.method() === "PATCH") {
      writes.push(request.postDataJSON());
      if (writes.length === 1) last.activities.push(...first.activities.splice(0));
      else offering.chapters.reverse();
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ status: 404, json: {} });
  });

  await page.goto("/teacher/classes/" + offering.id);
  await page.getByRole("list", { name: "课程章节" }).waitFor({ timeout: 15_000 });
  const gap = page.getByRole("button", { name: "在“分析证据”前添加章节" });
  await expect(gap).toHaveCSS("opacity", "0");
  await gap.hover();
  await expect(gap).toHaveCSS("opacity", "1");
  const content = page.getByRole("button", { name: "移动内容“观察指南”" });
  const chapter = page.getByRole("button", { name: "移动章节“分析证据”" });
  const firstChapter = page.getByRole("button", { name: "移动章节“校园调查”" });
  const title = page.getByText("观察指南", { exact: true });
  const initialBounds = await title.boundingBox();
  await expect(firstChapter).toHaveCSS("opacity", "0");
  await expect(content).toHaveCSS("opacity", "0");
  await page.getByText("校园调查", { exact: true }).hover();
  await expect(firstChapter).toHaveCSS("opacity", "1");
  await expect(content).toHaveCSS("opacity", "0");
  await title.hover();
  await expect(content).toHaveCSS("opacity", "1");
  await expect(firstChapter).toHaveCSS("opacity", "0");
  await expect(chapter).toHaveCSS("opacity", "0");
  expect(await title.boundingBox()).toEqual(initialBounds);
  await page.mouse.move(0, 0);
  await expect(content).toHaveCSS("opacity", "0");
  await gap.focus();
  await page.keyboard.press("Tab");
  await expect(chapter).toBeFocused();
  await expect(chapter).toHaveCSS("opacity", "1");

  async function drag(grip: Locator, destination: Locator) {
    await grip.hover();
    await page.mouse.down();
    const box = (await destination.boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + 20, { steps: 8 });
    await expect(page.locator("[data-moving]")).toHaveCount(1);
  }
  await drag(content, chapter);
  await expect(page.getByText(/目标章节已锁定，移入后学生不可见/)).toBeVisible();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(page.locator("[data-moving]")).toHaveCount(0);
  expect(writes).toEqual([]);

  await drag(content, chapter);
  await page.mouse.up();
  await expect(page.getByText("内容位置已保存")).toBeVisible();
  await expect(page.getByRole("list", { name: "分析证据学习内容" })).toContainText("观察指南");
  await drag(chapter, firstChapter);
  await page.mouse.up();
  await expect(page.getByText("章节顺序已保存")).toBeVisible();
  await expect(page.locator("[data-chapter]").first()).toContainText("观察指南");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(writes).toEqual([
    { kind: "activity", id: "guide", version: 3, fromChapterId: "first", toChapterId: "last", sourceBeforeId: null, beforeId: null },
    { kind: "chapter", id: "last", version: 2, beforeId: "first" },
  ]);
});
