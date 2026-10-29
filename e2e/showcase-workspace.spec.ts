import { expect, test } from "@playwright/test";
import { captureDesktopScreenshot, desktopAcceptanceProfiles, visibleLayoutClipping, withDesktopProfile } from "./fixtures/desktop-coverage";
import { SignJWT } from "jose";
import { PDFDocument } from "pdf-lib";
import { readFileSync } from "node:fs";
import { DEFAULT_STAGES, type Course } from "../src/lib/session/types";

test.use({ serviceWorkers: "block" });
const courseId = "e2e-showcase-layout";
const studentId = "e2e-showcase-student";
const fixedTime = "2026-09-25T00:00:00.000Z";

for (const profile of desktopAcceptanceProfiles([{ width: 1024, height: 576 }, { width: 1366, height: 768 }, { width: 1920, height: 1080 }, { width: 768, height: 576 }, { width: 390, height: 844 }])) {
  const { viewport } = profile;
  test(`student material workspace fits ${viewport.width}x${viewport.height} ${profile.name}`, async ({ browser }, testInfo) => {
    test.setTimeout(60_000);
    const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL || "http://localhost:3000";
    await withDesktopProfile(profile, browser, testInfo, async ({ page }) => {
    const secret = process.env.OPENPBL_E2E_JWT_SECRET_FILE
      ? readFileSync(process.env.OPENPBL_E2E_JWT_SECRET_FILE, "utf8").trim()
      : process.env.JWT_SECRET;
    if (secret && secret.length >= 32) {
      const token = await new SignJWT({ role: "student", sv: 1, userId: studentId, studentName: "测试学生" })
        .setProtectedHeader({ alg: "HS256" }).setSubject(studentId).setIssuer("openpbl")
        .setAudience("openpbl-app").setIssuedAt().setExpirationTime("1h")
        .sign(new TextEncoder().encode(secret));
      await page.context().addCookies([{ name: "openpbl_student", value: token, domain: new URL(baseURL).hostname, path: "/", httpOnly: true, sameSite: "Lax" }]);
    }

    const course: Course = {
      id: courseId, version: 1, name: "校园节能项目", subject: "科学", grade: "七年级", hours: 1,
      summary: "", drivingQuestion: "如何节约校园能源？", status: "teaching",
      stages: DEFAULT_STAGES.map((stage) => ({ ...stage })), currentStageIndex: 3,
      students: [{ id: studentId, name: "测试学生", joinedAt: fixedTime, stageProgress: {} }],
      resources: [], groups: [],
      content: { pblOutline: "", knowledgePoints: [], lessonOutline: [], evaluationPlan: { dimensions: [], overallRubric: "" } },
      createdAt: fixedTime, updatedAt: fixedTime,
    } as Course;
    const pdf = await PDFDocument.create();
    for (let index = 0; index < 2; index++) {
      const portrait = index === 1;
      const sheet = pdf.addPage(portrait ? [595, 842] : [960, 540]);
      sheet.drawText(`SHOWCASE PAGE ${index + 1}`, { x: 64, y: portrait ? 750 : 440, size: 30 });
      sheet.drawRectangle({ x: 64, y: portrait ? 625 : 315, width: portrait ? 465 : 820, height: 100, borderWidth: 1 });
      sheet.drawLine({ start: { x: 64, y: portrait ? 675 : 365 }, end: { x: portrait ? 529 : 884, y: portrait ? 675 : 365 } });
    }
    const pdfBytes = Buffer.from(await pdf.save());
    const pdfArtifact = { kind: "pdf", versionId: "showcase-pdf", title: "校园能源观察成果与改进建议演示稿.pdf", sequence: 1, submittedAt: fixedTime, displayModes: ["continuous", "slides"], mimeType: "application/pdf" };
    const documentArtifact = { kind: "document", versionId: "showcase-document", title: "校园节能成果报告.docx", sequence: 2, submittedAt: fixedTime, displayModes: ["continuous"], mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
    const otherArtifact = { kind: "file", versionId: "showcase-code", title: "数据分析代码.zip", sequence: 3, submittedAt: fixedTime, displayModes: ["continuous"], downloadUrl: "/api/showcase-code", mimeType: "application/zip" };
    const artifacts = [pdfArtifact, documentArtifact, otherArtifact];
    const queueItem = { studentId, studentName: "测试学生", groupId: "group-1", position: 1, status: "called", artifacts, primaryArtifactTitle: pdfArtifact.title };
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.routeWebSocket(/.*/, (socket) => {
      if (new URL(socket.url()).pathname.startsWith("/_next/")) { socket.connectToServer(); return; }
      socket.onMessage((message) => {
        const payload = JSON.parse(String(message)) as { type?: string; courseId?: string };
        if (payload.type === "subscribe") socket.send(JSON.stringify({ type: "subscribed", courseId: payload.courseId }));
      });
    });
    await page.route("**/api/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      const json = (value: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(value) });
      if (path === `/api/courses/${courseId}/showcase/artifacts/showcase-pdf`) return route.fulfill({ status: 200, contentType: "application/pdf", body: pdfBytes });
      if (path === `/api/courses/${courseId}/showcase/artifacts/showcase-document`) return json({ html: `<h1>项目成果页眉</h1><p>校园用能记录</p><table><tbody><tr><th>区域</th><th>节能量</th></tr><tr><td>教室</td><td>20%</td></tr></tbody></table>${Array.from({ length: 24 }, (_, index) => `<h2>第 ${index + 1} 次观察</h2><p>记录教室照明、设备运行时间与校园用能变化，根据真实观察提出改进建议，并说明方案的适用条件。</p>`).join("")}<p>文档末尾：节能方案与实施建议</p>` });
      if (path === "/api/auth/me") return json({ user: { id: studentId, role: "student", name: "测试学生", displayName: "测试学生" } });
      if (path === "/api/courses") return json({ courses: [course], user: { role: "student", name: "测试学生" }, studentId, studentName: "测试学生", joinedCourseId: courseId, hydrated: true, updatedAt: fixedTime });
      if (path === `/api/courses/${courseId}/state`) return json({ course, eventCursor: "0" });
      if (path === `/api/courses/${courseId}/events`) return json({ events: [], nextCursor: "0", hasMore: false, courseVersion: 1 });
      if (path === `/api/courses/${courseId}/projection`) return json({ courseVersion: 1, resourceProjection: null, teacherResourceProjection: null });
      if (path === `/api/courses/${courseId}/presence`) return json({ members: [] });
      if (path === `/api/courses/${courseId}/showcase/presentation`) return json({ courseId, stageKey: "showcase", students: [{ studentId, name: "测试学生", groupId: "group-1", isAssigned: true, artifacts }], ownArtifacts: artifacts, activePresentation: null, presentations: [], queue: [queueItem], minutesPerStudent: 5, currentQueueItem: queueItem, nextQueueItem: null });
      return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ message: "No fixture" }) });
    });
    await page.goto(`${baseURL}/student/classroom/${courseId}`);
    await expect(page.getByRole("heading", { name: "成果汇报", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "选择主汇报资料" })).toBeVisible();
    await page.getByRole("button", { name: "逐页演示" }).click();
    const preview = page.getByTestId("large-artifact-preview");
    const canvas = page.locator('canvas[aria-label="PDF 第 1 页"]');
    await expect(canvas).toBeVisible();
    await preview.scrollIntoViewIfNeeded();
    await canvas.scrollIntoViewIfNeeded();
    await expect.poll(() => visibleLayoutClipping(canvas)).toBeLessThanOrEqual(1);
    const pdfShot = testInfo.outputPath(`student-showcase-pdf-${viewport.width}x${viewport.height}.png`);
    await captureDesktopScreenshot(page, pdfShot, true);
    await testInfo.attach("student-showcase-pdf", { path: pdfShot, contentType: "image/png" });
    const sidebar = page.getByRole("complementary", { name: "汇报操作" });
    const sidebarBox = await sidebar.boundingBox();
    expect(sidebarBox).not.toBeNull();
    const help = sidebar.getByRole("button", { name: "查看汇报帮助" });
    await expect(help).toHaveText("");
    const helpBox = (await help.boundingBox())!;
    const titleBox = (await sidebar.getByRole("heading", { name: "成果汇报", exact: true }).boundingBox())!;
    expect(Math.abs(helpBox.y + helpBox.height / 2 - titleBox.y - titleBox.height / 2)).toBeLessThanOrEqual(1);
    expect(sidebarBox!.x + sidebarBox!.width - helpBox.x - helpBox.width).toBeLessThanOrEqual(20);
    const uploadBox = (await sidebar.locator("label").filter({ has: page.locator('input[type="file"]') }).boundingBox())!;
    const queueButton = sidebar.getByRole("button", { name: "汇报顺序 · 1 人" });
    const queueButtonBox = (await queueButton.boundingBox())!;
    expect(Math.abs(uploadBox.y - queueButtonBox.y)).toBeLessThanOrEqual(1);
    const contentWidth = await sidebar.evaluate((element) => element.parentElement!.clientWidth);
    const geometry = await preview.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, height: rect.height, viewportWidth: window.innerWidth, viewportHeight: window.innerHeight, scrollWidth: document.documentElement.scrollWidth };
    });
    expect(geometry.left).toBeGreaterThanOrEqual(0);
    expect(geometry.right).toBeLessThanOrEqual(geometry.viewportWidth + 1);
    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.viewportWidth + 1);
    if (contentWidth > 767) {
      expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(1);
      expect(sidebarBox!.x + sidebarBox!.width).toBeLessThan(geometry.left);
      expect(Math.abs(sidebarBox!.y - geometry.top)).toBeLessThanOrEqual(1);
      if (geometry.viewportHeight >= 500) {
        expect(geometry.height).toBeGreaterThanOrEqual((geometry.viewportHeight - geometry.top) * .9);
        expect(geometry.bottom).toBeLessThanOrEqual(geometry.viewportHeight);
      }
    } else {
      expect(sidebarBox!.y + sidebarBox!.height).toBeLessThan(geometry.top);
    }
    const next = page.getByRole("button", { name: "下一页" });
    await next.scrollIntoViewIfNeeded();
    await expect.poll(() => visibleLayoutClipping(next)).toBeLessThanOrEqual(1);
    await next.click();
    await expect(page.getByText("2 / 2", { exact: true })).toBeVisible();
    const secondCanvas = page.locator('canvas[aria-label="PDF 第 2 页"]');
    await expect(secondCanvas).toBeVisible();
    await secondCanvas.scrollIntoViewIfNeeded();
    await expect.poll(() => visibleLayoutClipping(secondCanvas)).toBeLessThanOrEqual(1);
    await page.getByRole("button", { name: "选择主汇报资料" }).click();
    await page.getByRole("option", { name: /校园节能成果报告/ }).click();
    const documentPreview = page.locator('[aria-label="最终文档预览"]');
    await expect(documentPreview.getByText("项目成果页眉")).toBeVisible();
    const readingArea = await documentPreview.evaluate(element => {
      const paper = element.firstElementChild as HTMLElement;
      const css = getComputedStyle(paper);
      return { width: paper.clientWidth, available: element.clientWidth,
        contentWidth: paper.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight) };
    });
    expect(readingArea.width).toBeGreaterThanOrEqual(Math.min(1120, readingArea.available - 24) - 1);
    expect(readingArea.contentWidth).toBeGreaterThanOrEqual(readingArea.width - 41);
    await expect(documentPreview.getByRole("table")).toBeVisible();
    await documentPreview.scrollIntoViewIfNeeded();
    const documentBox = await preview.boundingBox();
    const pageScroll = await page.evaluate(() => window.scrollY);
    await documentPreview.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await expect(documentPreview.getByText("文档末尾：节能方案与实施建议")).toBeInViewport({ ratio: 1 });
    expect(await preview.boundingBox()).toEqual(documentBox);
    expect(await page.evaluate(() => window.scrollY)).toBe(pageScroll);
    const documentShot = testInfo.outputPath(`student-showcase-document-${viewport.width}x${viewport.height}.png`);
    await captureDesktopScreenshot(page, documentShot, true);
    await testInfo.attach("student-showcase-document", { path: documentShot, contentType: "image/png" });
    await page.getByRole("button", { name: "选择主汇报资料" }).click();
    await page.getByRole("searchbox", { name: "搜索材料" }).fill("代码");
    await page.getByRole("option", { name: /数据分析代码/ }).click();
    await expect(preview).toContainText("此格式供教师下载查看");
    await page.getByRole("button", { name: "选择主汇报资料" }).click();
    await page.getByRole("option", { name: /校园能源观察成果/ }).click();
    await page.getByRole("button", { name: "逐页演示" }).click();
    await expect(page.getByText("2 / 2", { exact: true })).toBeVisible();
    const status = page.getByRole("region", { name: "当前汇报状态" });
    await expect(status).toContainText("轮到你汇报，请到讲台准备");
    await expect(status).toContainText("当前：测试学生");
    await status.scrollIntoViewIfNeeded();
    await expect(status).toBeInViewport({ ratio: 1 });
    await help.click();
    await expect(page.getByRole("dialog", { name: "汇报材料帮助" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(help).toBeFocused();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(queueButton).toHaveAttribute("aria-expanded", "false");
    const previewBeforeQueue = await preview.boundingBox();
    await queueButton.click();
    const queue = sidebar.getByRole("region", { name: "汇报顺序" });
    await expect(queue.getByText("测试学生 · 我")).toBeVisible();
    await expect(queueButton).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    if (contentWidth > 767) expect(await preview.boundingBox()).toEqual(previewBeforeQueue);
    await queue.scrollIntoViewIfNeeded();
    const queueShot = testInfo.outputPath(`student-showcase-queue-${viewport.width}x${viewport.height}.png`);
    await captureDesktopScreenshot(page, queueShot, true);
    await testInfo.attach("student-showcase-queue", { path: queueShot, contentType: "image/png" });
    await queueButton.click();
    await expect(queue).toBeHidden();
    await expect(queueButton).toBeFocused();
    const shot = testInfo.outputPath(`student-showcase-${viewport.width}x${viewport.height}.png`);
    await captureDesktopScreenshot(page, shot, true);
    await testInfo.attach("student-showcase", { path: shot, contentType: "image/png" });
    expect(errors).toEqual([]);
    }, baseURL);
  });
}
