import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { SignJWT } from "jose";
import { PDFDocument, rgb } from "pdf-lib";
import { DEFAULT_STAGES, type Course } from "../src/lib/session/types";
import { preparationPlanFixture } from "../src/lib/collaborative-preparation/fixtures.test-support";
import { browserLearningEventReceipt, createBrowserActionReceipts } from "../scripts/lib/classroom-acceptance-action-receipts.mjs";

const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL || "http://127.0.0.1:3000";
if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseURL).hostname)) throw new Error("Launch reading fixtures require a local service");
test.use({ baseURL, serviceWorkers: "block", reducedMotion: "reduce" });
const fixtureAudits = new WeakMap<Page, object>();
test.afterEach(async ({ page }, info) => {
  const audit = fixtureAudits.get(page);
  if (audit) await info.attach("isolated-reading-audit", { body: JSON.stringify(audit, null, 2), contentType: "application/json" });
});

async function fixture(page: Page, displayMode: "slides" | "document" = "document") {
  const courseId = "launch-reading-example", studentId = "launch-reading-student", at = new Date().toISOString();
  const secret = readFileSync(process.env.OPENPBL_E2E_JWT_SECRET_FILE || "deploy/secrets/jwt_secret.txt", "utf8").trim();
  const token = await new SignJWT({ role: "student", sv: 1, userId: studentId, studentName: "资料阅读验收学生" })
    .setProtectedHeader({ alg: "HS256" }).setSubject(studentId).setIssuer("openpbl").setAudience("openpbl-app")
    .setIssuedAt().setExpirationTime("1h").sign(new TextEncoder().encode(secret));
  await page.context().addCookies([{ name: "openpbl_student", value: token, url: baseURL }]);
  const pdf = await PDFDocument.create();
  for (let index = 1; index <= 4; index++) {
    const sheet = pdf.addPage([960, 540]);
    sheet.drawText(`PROJECT READING / ${index}`, { x: 48, y: 450, size: 30 });
    sheet.drawRectangle({ x: 48, y: 60, width: 864, height: 340, borderWidth: 3, borderColor: rgb(0.1, 0.3, 0.5), color: rgb(0.95, 0.98, 1) });
    sheet.drawText("Observe, record and compare evidence.", { x: 80, y: 310, size: 26 });
  }
  const bytes = Buffer.from(await pdf.save()), plan = preparationPlanFixture();
  const course = {
    id: courseId, name: "第一阶段资料阅读验收（示例）", version: 1, status: "teaching", subject: "科学", grade: "七年级", hours: 1,
    summary: "", drivingQuestion: plan.stagePlan.drivingQuestion, learningObjectives: plan.learningObjectives,
    stages: DEFAULT_STAGES.map(stage => ({ ...stage })), currentStageIndex: 0,
    students: [{ id: studentId, name: "资料阅读验收学生", joinedAt: at, stageProgress: {} }], groups: [], submissions: [], activityLog: [], uiState: {},
    resources: ["项目说明与观察任务.pdf", "实验分工及记录表.pdf", "成果评价要求与学习检查说明.pdf"].map((title, index) => ({
      id: `resource-${index}`, title, type: "PDF", size: "1 MB", stageKey: "launch", displayMode, downloadedBy: [], url: `/api/uploads/launch-reading-example-${index}`,
    })),
    content: { pblOutline: "", knowledgePoints: [], lessonOutline: [], evaluationPlan: { dimensions: [], overallRubric: "" },
      stagePlan: { ...plan.stagePlan, stages: plan.stagePlan.stages.map(stage => ({ ...stage, teacherActions: "教师私有备课笔记" })) } },
    createdAt: at, updatedAt: at,
  } as Course;
  const audit = { errors: [] as string[], unexpected: [] as string[], actions: [] as string[], learning: [] as Array<{ events: Array<{ type: string }> }> };
  fixtureAudits.set(page, audit);
  const receipts = createBrowserActionReceipts(courseId, at);
  page.on("pageerror", error => audit.errors.push(error.message));
  await page.context().routeWebSocket(/.*/, socket => {
    if (new URL(socket.url()).pathname.startsWith("/_next/")) { socket.connectToServer(); return; }
    socket.onMessage(message => {
      if (JSON.parse(String(message)).type === "subscribe") socket.send(JSON.stringify({ type: "subscribed", courseId }));
    });
  });
  await page.context().route("**/api/**", async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path.startsWith("/api/uploads/launch-reading-example-")) return route.fulfill({ contentType: "application/pdf", body: bytes });
    if (path === "/api/auth/me") return json({ user: { id: studentId, role: "student", name: "资料阅读验收学生" } });
    if (path === "/api/courses") return json({ courses: [course], user: { role: "student", name: "资料阅读验收学生" }, studentId, studentName: "资料阅读验收学生", joinedCourseId: courseId, hydrated: true });
    if (path === `/api/courses/${courseId}/state`) return json({ course, eventCursor: "0" });
    if (path === `/api/courses/${courseId}/events`) return json({ events: [], nextCursor: "0", hasMore: false, courseVersion: course.version });
    if (path === `/api/courses/${courseId}/presence`) return json({ members: [], degraded: false });
    if (path === `/api/courses/${courseId}/projection`) return json({ courseId, courseVersion: course.version, projectionVersion: 0, serverTime: at, resourceProjection: null, teacherResourceProjection: null });
    if (path === `/api/courses/${courseId}/actions`) {
      const body = request.postDataJSON(), previous = receipts.lookup(body);
      audit.actions.push(body.action?.type);
      if (previous) return json(previous.body, previous.status);
      course.version = (course.version ?? 0) + 1;
      return json(receipts.remember(body, { courseVersion: course.version, updatedAt: at }));
    }
    if (path === "/api/learning-events") {
      audit.learning.push(request.postDataJSON());
      const receipt = browserLearningEventReceipt(request.postData(), Date.now());
      return json(receipt.body, receipt.status);
    }
    audit.unexpected.push(`${request.method()} ${path}`);
    return json({ message: "Unconfigured isolated fixture" }, 503);
  });
  return { courseId, audit };
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 480 }, { width: 390, height: 640 }]) {
  test(`slide reading shares fullscreen and page controls ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
    test.setTimeout(60_000);
    await page.setViewportSize(viewport);
    const { courseId, audit } = await fixture(page, "slides");
    await page.goto(`/student/classroom/${courseId}`);
    const pane = page.getByRole("region", { name: "资料阅读区", exact: true });
    await expect(pane.locator("canvas")).toBeVisible({ timeout: 20_000 });
    await page.getByRole("button", { name: "收起资料目录" }).click();
    const tools = pane.getByRole("toolbar", { name: "PDF 阅读工具" });
    await pane.locator('[tabindex="0"]').focus();
    const next = tools.getByRole("button", { name: "下一页", exact: true });
    for (const control of [next, tools.getByRole("combobox", { name: "显示比例" }), tools.getByRole("button", { name: "全屏阅读", exact: true })]) await hitTarget(control);
    await next.click();
    await expect(tools.getByRole("spinbutton", { name: "跳转页码" })).toHaveValue("2");
    await tools.getByRole("combobox", { name: "显示比例" }).selectOption("fit-page");
    await page.screenshot({ path: info.outputPath("slide-reading-tools.png") });
    await tools.getByRole("button", { name: "全屏阅读", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "全屏阅读", exact: true });
    await expect(dialog.getByRole("spinbutton", { name: "跳转页码" })).toHaveValue("2");
    await dialog.getByRole("button", { name: "退出全屏阅读" }).click();
    await pane.locator('[tabindex="0"]').focus();
    await expect(tools.getByRole("spinbutton", { name: "跳转页码" })).toHaveValue("2");
    expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(1);
    expect(audit.errors).toEqual([]);
    expect(audit.unexpected).toEqual([]);
  });
}

async function hitTarget(control: Locator) {
  await expect(control).toBeInViewport({ ratio: 1 });
  expect(await control.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  })).toBe(true);
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 480 }, { width: 390, height: 640 }]) {
  test(`launch prioritizes reading and preserves progress with optional directory ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport);
    const { courseId, audit } = await fixture(page);
    await page.goto(`/student/classroom/${courseId}`);
    const workspace = page.getByRole("region", { name: "学习资料", exact: true });
    const pane = workspace.getByRole("region", { name: "资料阅读区", exact: true });
    const directory = workspace.getByRole("complementary", { name: "学习资料目录" });
    await expect(workspace.getByRole("combobox", { name: "选择学习资料" })).toHaveCount(0);
    await expect(workspace.getByRole("group", { name: "切换资料" })).toHaveCount(0);
    await expect(pane.locator("canvas").first()).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => pane.locator("canvas").evaluateAll(canvases => canvases.length === 4 && canvases.every(element => {
      const canvas = element as HTMLCanvasElement;
      return canvas.getContext("2d")!.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data[3] > 0;
    }))).toBe(true);
    await expect(directory).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(1);
    await expect(page.getByText("当前学习任务", { exact: true })).toHaveCount(0);
    await expect(page.getByText(/先阅读项目说明和学习资料/)).toHaveCount(0);
    if (viewport.width >= 768) expect((await directory.boundingBox())!.x + (await directory.boundingBox())!.width).toBeLessThanOrEqual((await pane.boundingBox())!.x + 1);
    await page.screenshot({ path: info.outputPath("reading-default.png") });
    await workspace.getByRole("button", { name: "收起资料目录" }).click();
    await expect(directory).toBeHidden();
    const readingBounds = (await pane.boundingBox())!;
    expect(readingBounds.y).toBeLessThan(110);
    expect(readingBounds.width).toBeGreaterThan((await workspace.boundingBox())!.width * 0.95);
    const toggle = workspace.getByRole("button", { name: "展开资料目录" });
    const tools = pane.getByRole("toolbar", { name: "PDF 阅读工具" });
    await pane.getByRole("region", { name: "PDF 页面", exact: true }).focus();
    await expect(tools.getByRole("button", { name: "全屏阅读", exact: true })).toHaveCount(1);
    for (const control of [tools.getByRole("button", { name: "下一页", exact: true }), tools.getByRole("combobox", { name: "显示比例" })]) await hitTarget(control);
    for (const control of [toggle, workspace.getByRole("button", { name: "全屏阅读", exact: true })]) await hitTarget(control);
    await page.screenshot({ path: info.outputPath("reading-collapsed.png") });

    // A directory toggle must keep the same PDF canvas and reading position.
    const pages = pane.getByRole("region", { name: "PDF 页面", exact: true });
    const jump = pane.getByRole("spinbutton", { name: "跳转页码", exact: true });
    await pages.focus();
    await jump.fill("2");
    await expect(jump).toHaveValue("2");
    const ratio = () => pages.evaluate(node => node.scrollTop / Math.max(1, node.scrollHeight - node.clientHeight));
    await expect.poll(ratio).toBeCloseTo(1 / 3, 2);
    await pane.locator("canvas").first().evaluate(canvas => canvas.setAttribute("data-reading-instance", "original"));
    await toggle.click();
    await expect(directory).toBeVisible();
    await expect(pane.locator('canvas[data-reading-instance="original"]')).toHaveCount(1);
    await pages.focus();
    await expect(jump).toHaveValue("2");
    await expect.poll(ratio).toBeCloseTo(1 / 3, 2);
    await hitTarget(workspace.getByRole("button", { name: "收起资料目录" }));
    await page.screenshot({ path: info.outputPath("reading-directory.png") });
    await workspace.getByRole("button", { name: "收起资料目录" }).click();
    await expect(directory).toBeHidden();
    await pages.focus();
    await expect.poll(ratio).toBeCloseTo(1 / 3, 2);
    await expect(jump).toHaveValue("2");
    expect(await pages.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    // Re-enter the reader after idle controls hide, as a pointer user would.
    await expect(tools).toHaveAttribute("data-visible", "false");
    await pages.hover();
    await expect(tools).toHaveAttribute("data-visible", "true");
    await hitTarget(tools.getByRole("button", { name: "全屏阅读", exact: true }));
    await workspace.getByRole("button", { name: "全屏阅读", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "全屏阅读", exact: true });
    await expect(dialog.locator("canvas").first()).toBeVisible();
    await expect(dialog.getByRole("spinbutton", { name: "跳转页码", exact: true })).toHaveValue("2");
    await dialog.getByRole("button", { name: "退出全屏阅读" }).click();
    await expect(dialog).toBeHidden();
    await pages.focus();
    await expect(jump).toHaveValue("2");
    await workspace.getByRole("button", { name: "展开资料目录" }).click();
    for (const title of ["实验分工及记录表.pdf", "成果评价要求与学习检查说明.pdf", "项目说明与观察任务.pdf"]) {
      const resource = directory.getByRole("button", { name: new RegExp(title) });
      await resource.click();
      await expect(resource).toHaveAttribute("aria-pressed", "true");
      await expect(workspace.getByRole("heading", { name: title, exact: true })).toBeAttached();
    }

    const summary = workspace.locator("summary").filter({ hasText: "项目任务与学习目标" });
    await summary.click();
    await expect(workspace.getByText("设计并解释一项对照实验", { exact: true })).toBeVisible();
    await expect(page.getByText("教师私有备课笔记")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    expect(audit.errors).toEqual([]);
    expect(audit.unexpected).toEqual([]);
    expect(audit.actions).not.toContain("SET_UI_STATE");
    expect(audit.learning.flatMap(batch => batch.events).filter(event => event.type === "resource-complete")).toEqual([]);
  });
}
