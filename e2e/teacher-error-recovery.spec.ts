import { workspaceReminderFixture } from "../scripts/lib/workspace-reminder-fixture.mjs";
import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { SignJWT } from "jose";
import { DEFAULT_STAGES, type Course } from "../src/lib/session/types";

const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL || "http://127.0.0.1:3000";
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(baseURL).hostname)) {
  throw new Error("Teacher recovery fixtures require a local acceptance service.");
}
test.use({ baseURL, serviceWorkers: "block" });
const courseId = "teacher-recovery-fixture";
const at = "2026-10-13T00:00:00.000Z";

async function installClassroom(page: Page) {
  const secret = readFileSync(process.env.OPENPBL_E2E_JWT_SECRET_FILE || "deploy/secrets/jwt_secret.txt", "utf8").trim();
  const token = await new SignJWT({ role: "teacher", sv: 1, username: "recovery-fixture", displayName: "课堂恢复验收" })
    .setProtectedHeader({ alg: "HS256" }).setSubject("recovery-teacher").setIssuer("openpbl").setAudience("openpbl-app")
    .setIssuedAt().setExpirationTime("1h").sign(new TextEncoder().encode(secret));
  await page.context().addCookies([{ name: "openpbl_teacher", value: token, url: baseURL }]);
  const course: Course = {
    id: courseId, version: 1, name: "教师课堂失败恢复", subject: "科学", grade: "六年级", hours: 1,
    summary: "", drivingQuestion: "怎样使用证据？", status: "teaching", currentStageIndex: 1,
    stages: DEFAULT_STAGES.map((stage) => ({ ...stage })), students: [], groups: [], resources: [],
    content: { pblOutline: "", knowledgePoints: [{ id: "point-1", name: "证据", description: "依据事实讨论" }], lessonOutline: [], evaluationPlan: { dimensions: [], overallRubric: "" } },
    uiState: { classroomTiming: {
      schemaVersion: 1, status: "paused", sessionStartedAt: at, pausedAt: at, activeStageKey: "ai-learning", updatedAt: at,
      stages: DEFAULT_STAGES.map((stage, index) => ({ stageKey: stage.key, label: stage.label, basePlannedSec: 600, adjustmentSec: 0, elapsedSec: 0, status: index === 1 ? "active" : "pending" })),
    } }, createdAt: at, updatedAt: at,
  };
  const fault = { finish: false };
  const errors: string[] = [], unexpected: string[] = [], finishRequests: string[] = [], discussionRequests: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.includes("/public-discussion")) discussionRequests.push(request.url());
  });
  await page.routeWebSocket(url => !url.pathname.startsWith("/_next/"), socket => socket.close());
  await page.route("**/*", async (route) => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    if (url.origin !== new URL(baseURL).origin) {
      unexpected.push(`External ${request.url()}`);
      return route.abort("blockedbyclient");
    }
    if (!path.startsWith("/api/")) {
      if (["GET", "HEAD"].includes(request.method())) return route.continue();
      unexpected.push(`${request.method()} ${path}`);
      return json({ message: "Fixture blocks non-API writes" }, 405);
    }
    // Every API request is resolved here, including all writes and unknown URLs.
    if (path === `/api/courses/${courseId}/actions` && request.method() === "POST") {
      const body = request.postDataJSON();
      if (body.action.type !== "END_TEACHING") {
        unexpected.push(`Action ${body.action.type}`);
        return json({ message: "Unknown fixture action" }, 400);
      }
      finishRequests.push(body.requestId);
      if (fault.finish) return json({ message: "模拟课堂保存失败，请重试" }, 503);
      course.status = "finished";
      course.version = (course.version ?? 0) + 1;
      return json({ ok: true, requestId: body.requestId, courseVersion: course.version, updatedAt: at });
    }
    if (!["GET", "HEAD"].includes(request.method())) {
      unexpected.push(`${request.method()} ${path}`);
      return json({ message: "Fixture blocks unexpected mutation" }, 405);
    }
    if (request.method() === "GET" && path === workspaceReminderFixture.path) return json(workspaceReminderFixture.empty);
    if (path === "/api/auth/me") return json({ user: { id: "recovery-teacher", name: "课堂恢复验收", displayName: "课堂恢复验收", role: "teacher" } });
    if (path === "/api/courses") return json({ courses: [course], user: { role: "teacher", name: "课堂恢复验收" }, hydrated: true, updatedAt: at });
    if (path === `/api/courses/${courseId}/state`) return json({ course, eventCursor: "0" });
    if (path === `/api/courses/${courseId}/events`) return json({ events: [], nextCursor: "0", hasMore: false, courseVersion: course.version });
    if (path === `/api/courses/${courseId}/presence`) return json({ members: [], degraded: false });
    if (path === `/api/courses/${courseId}/projection`) return json({ courseVersion: course.version, resourceProjection: null, teacherResourceProjection: null });
    if (path === `/api/platform/classroom-instances/${courseId}/participants`) return json({ instance: { id: courseId, title: course.name, offeringId: "fixture-offering", status: "finished", snapshot: null }, participants: [] });
    if (path === `/api/platform/classroom-instances/${courseId}/experiment/results`) return json({ message: "No experiment in fixture" }, 404);
    unexpected.push(`${request.method()} ${path}`);
    return json({ message: "Unknown fixture endpoint" }, 404);
  });
  return { fault, errors, unexpected, finishRequests, discussionRequests, course };
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`creating a class opens its chapter editor despite an active filter at ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    const fixture = await installClassroom(page);
    const offering = { id: "class-create-fixture", name: "证据研习教学班", status: "DRAFT", chapters: [] };
    const submitted: unknown[] = [];
    await page.route("**/api/platform/offerings?*", route => route.fulfill({ json: { offerings: [] } }));
    await page.route("**/api/platform/offerings", route => {
      if (route.request().method() !== "POST") return route.fallback();
      submitted.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: { offering } });
    });
    await page.route(`**/api/platform/offerings/${offering.id}`, route => route.fulfill({ json: { offering } }));
    await page.goto("/teacher/classes", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("button", { name: "教师账号：课堂恢复验收" })).toBeVisible({ timeout: 30_000 });
    await page.getByRole("textbox", { name: "搜索教学班" }).fill("已筛选的其他班级");
    await page.getByRole("button", { name: "新建教学班" }).click();
    const dialog = page.getByRole("dialog", { name: "新建教学班" });
    await dialog.getByRole("textbox", { name: /课程名称/ }).fill(offering.name);
    await dialog.getByRole("button", { name: "创建并继续" }).click();
    await expect(page).toHaveURL(new RegExp(`/teacher/classes/${offering.id}$`), { timeout: 25_000 });
    await expect(page.getByRole("heading", { name: offering.name })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: "添加章节" }).first()).toBeVisible();
    expect(submitted).toEqual([{ name: offering.name, term: "" }]);
    await page.screenshot({ path: info.outputPath("new-class-detail.png") });
    expect(fixture.errors).toEqual([]);
    expect(fixture.unexpected).toEqual([]);
  });

  test(`course version history retries failed reads without starting a restore at ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    const fixture = await installClassroom(page);
    const versions = [2, 1].map(version => ({
      version, status: "PUBLISHED", createdAt: at, name: `证据研习 v${version}`, subject: "科学", grade: "六年级",
      pageCount: 1, resourceCount: 0, stageMinutes: 45, measuredSpeechSeconds: null, restorable: true,
    }));
    const failInitialRead = viewport.width === 390;
    let failingVersion: number | null = failInitialRead ? 2 : 1;
    const reads: number[] = [];
    await page.route(`**/api/courses/${courseId}/versions*`, route => {
      if (route.request().method() !== "GET") return route.fallback();
      const version = Number(new URL(route.request().url()).searchParams.get("version") ?? 2);
      reads.push(version);
      if (version === failingVersion) return route.fulfill({ status: 503, json: { error: "版本记录读取中断" } });
      return route.fulfill({ json: {
        courseVersion: 2, latestVersion: 2, versions,
        selected: { ...versions.find(item => item.version === version), summary: "", drivingQuestion: "",
          learningObjectives: [], classroomId: null, stagePlan: [], pages: [], resources: [], timingAudit: null, classroomAvailable: true },
      } });
    });
    await page.goto(`/teacher/prepare/${courseId}/versions`, { waitUntil: "domcontentloaded" });
    const alert = page.getByRole("alert").filter({ hasText: "版本记录读取中断" });
    if (failInitialRead) {
      await expect(alert).toBeVisible({ timeout: 30_000 });
      await page.screenshot({ path: info.outputPath("version-history-read-error.png") });
      failingVersion = 1;
      const retry = alert.getByRole("button", { name: "重新加载" });
      await expect(retry).toBeVisible();
      await retry.click();
    }
    await expect(page.getByRole("heading", { level: 2, name: "证据研习 v2", exact: true })).toBeVisible({ timeout: 30_000 });
    const historical = page.getByRole("button", { name: /^v1.*已发布/ });
    await historical.click();
    await expect(alert).toBeVisible();
    await page.screenshot({ path: info.outputPath("historical-version-read-error.png") });
    failingVersion = null;
    await historical.click();
    await expect(page.getByRole("heading", { level: 2, name: "证据研习 v1", exact: true })).toBeVisible();
    await expect(alert).toHaveCount(0);
    await expect(page.getByRole("button", { name: "恢复为新草稿" })).toBeVisible();
    expect(reads.filter(version => version === 1)).toEqual([1, 1]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2);
    await page.screenshot({ path: info.outputPath("version-history-recovered.png") });
    expect(fixture.errors).toEqual([]);
    expect(fixture.unexpected).toEqual([]);
  });
}

for (const viewport of [{ width: 1024, height: 576 }, { width: 1366, height: 768 }]) {
  test(`knowledge teaching tools omit retired public discussion and keep classroom views usable ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    const fixture = await installClassroom(page);
    await page.goto(`/teacher/teach/${courseId}/classroom`);
    await page.getByRole("button", { name: "全屏授课", exact: true }).filter({ visible: true }).click();
    const footer = page.locator('footer[aria-label="课堂操作栏"]');
    await expect(footer).toBeVisible();
    await expect(footer.getByRole("button", { name: /公开讨论/ })).toHaveCount(0);
    await page.getByRole("button", { name: "工具", exact: true }).click();
    const tools = page.getByRole("dialog", { name: "课堂工具", exact: true });
    await expect(tools.getByRole("button", { name: /公开讨论/ })).toHaveCount(0);
    await expect(tools.getByRole("button", { name: "教学建议", exact: true })).toBeVisible();
    await expect(page.locator('[aria-label="AI 公开讨论工作台"]')).toHaveCount(0);
    await page.keyboard.press("Escape");
    for (const name of ["授课展示", "课堂讲解", "班级学情"]) {
      await footer.getByRole("button", { name, exact: true }).click();
      await expect(footer.getByRole("button", { name, exact: true })).toHaveAttribute("aria-pressed", "true");
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2);
    await info.attach("knowledge-teaching-without-public-discussion", { body: await page.screenshot(), contentType: "image/png" });
    expect(fixture.discussionRequests).toEqual([]);
    expect(fixture.errors).toEqual([]);
    expect(fixture.unexpected).toEqual([]);
  });

  test(`finish failures are visible in the confirmation and retry the same request ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    const fixture = await installClassroom(page);
    fixture.fault.finish = true;
    await page.goto(`/teacher/teach/${courseId}/classroom`);
    await expect(page.locator('footer[aria-label="课堂操作栏"]').getByRole("button", { name: "结束课堂", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "工具", exact: true }).click();
    await page.getByRole("dialog", { name: "课堂工具", exact: true }).getByRole("button", { name: "结束课堂", exact: true }).click();
    const dialog = page.getByRole("alertdialog");
    await dialog.getByRole("button", { name: "结束课堂", exact: true }).click();
    const alert = dialog.getByRole("alert");
    await expect(alert.getByText("结束课堂未保存，请重试", { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(alert.getByText("模拟课堂保存失败，请重试", { exact: true })).toBeVisible();
    await expect(alert).toContainText("保存成功后才会结束");
    await expect(dialog.getByRole("button", { name: "结束课堂", exact: true })).toBeInViewport({ ratio: 1 });
    await expect(page).toHaveURL(new RegExp(`/teacher/teach/${courseId}/classroom$`));
    expect(fixture.course.status).toBe("teaching");
    await info.attach("finish-save-error", { body: await page.screenshot(), contentType: "image/png" });
    fixture.fault.finish = false;
    await dialog.getByRole("button", { name: "结束课堂", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/teacher/classrooms/${courseId}$`));
    expect(fixture.course.status).toBe("finished");
    expect(fixture.discussionRequests).toEqual([]);
    expect(fixture.finishRequests.length).toBeGreaterThanOrEqual(2);
    expect(new Set(fixture.finishRequests).size).toBe(1);
    expect(fixture.errors).toEqual([]);
    expect(fixture.unexpected).toEqual([]);
  });
}
