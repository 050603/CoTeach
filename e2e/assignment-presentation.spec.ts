import { expect, test, type BrowserContext } from "@playwright/test";
import { SignJWT } from "jose";
import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import type { AssignmentAttempt, AssignmentBoard, AssignmentEdit, AssignmentFileInfo } from "../src/lib/assignments/contract";
import { authCookieName, authTokenAudience, isSecureCookieDeployment } from "../src/lib/auth/deployment";

test.use({ serviceWorkers: "block", viewport: { width: 1366, height: 768 } });

async function assignmentFixture(context: BrowserContext, baseURL: string | undefined, view: "student" | "board" | "present", edits?: AssignmentEdit[]) {
  if (!baseURL || !["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseURL).hostname)) {
    throw new Error("Assignment presentation fixtures require a local acceptance server.");
  }
  const secret = process.env.OPENPBL_E2E_JWT_SECRET_FILE
    ? readFileSync(process.env.OPENPBL_E2E_JWT_SECRET_FILE, "utf8").trim()
    : process.env.JWT_SECRET || readFileSync("deploy/secrets/jwt_secret.txt", "utf8").trim();
  const role = view === "student" ? "student" : "teacher";
  const sub = "assignment-fixture-" + role;
  const user = { role, sub, id: sub, sv: 1, username: "assignment-fixture", displayName: role === "student" ? "陈同学" : "讲评教师",
    ...(role === "student" ? { userId: sub, studentName: "陈同学" } : {}) };
  const token = await new SignJWT(user)
    .setProtectedHeader({ alg: "HS256" }).setSubject(sub)
    .setIssuer("openpbl").setAudience(authTokenAudience()).setIssuedAt().setExpirationTime("15m")
    .sign(new TextEncoder().encode(secret));
  await context.addCookies([{ name: authCookieName(role), value: token, domain: new URL(baseURL).hostname,
    path: "/", secure: isSecureCookieDeployment(), httpOnly: true, sameSite: "Lax" }]);

  const pdf = await PDFDocument.create();
  for (const label of ["Observation", "Evidence", "Conclusion"]) pdf.addPage([720, 405]).drawText(label, { x: 45, y: 235 });
  const bytes = Buffer.from(await pdf.save());
  const slides = await PDFDocument.create();
  for (const label of ["Observation", "Evidence", "Conclusion"]) {
    const png = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720">
      <rect width="1280" height="720" fill="#003366"/>
      <text x="80" y="320" font-size="64" fill="white">${label}</text></svg>`)).png().toBuffer();
    slides.addPage([720, 405]).drawImage(await slides.embedPng(png), { x: 0, y: 0, width: 720, height: 405 });
  }
  const deck = Buffer.from(await slides.save());
  const files: AssignmentFileInfo[] = ["演示.pptx", "说明.docx"].map((name, i) => ({
    id: "file-" + i, name, mimeType: "application/octet-stream", size: bytes.length, status: "ready",
  }));
  const board: AssignmentBoard = {
    activity: {
      id: "presentation-fixture", title: "学生作品讲评", description: "", offeringId: "fixture", offeringName: "课堂",
      chapterId: "chapter", chapterTitle: "观察", isOpen: true, opensAt: null, locked: true, readOnly: false,
      version: 1, files: [], config: { schemaVersion: 2, dueAt: null, materials: [], maxScore: 100,
        fields: [{ id: "work", type: "file", label: "演示材料", required: false, extensions: ["pptx", "docx"], maxFiles: 2, maxMiB: 50 },
          { id: "text", type: "long", label: "观察", required: false }] },
    },
    students: ["陈同学", "李同学"].map((name, i) => ({
      name, username: "", enrollmentId: "student-" + i, dueAt: null, extended: false,
      attempts: [{ id: "attempt-" + i, submittedAt: "2026-12-15T01:00:00Z", sequence: 1, grade: null,
        answers: (i ? { text: "第二份观察记录" } : { work: files.map(file => file.id) }) as AssignmentAttempt["answers"], files: i ? [] : files }],
    })),
  };
  if (view === "board") {
    for (let i = 2; i < 32; i++) {
      board.students.push({ ...board.students[0], name: "同学" + i, enrollmentId: "student-" + i, attempts: [] });
    }
  }
  if (view === "student") {
    board.activity.description = "请选择一条校园路线，描述沿途的通行障碍，标注具体位置并提出改进建议。".repeat(5);
    board.activity.config.fields = [{ id: "work", type: "file", label: "调研报告", required: true, extensions: ["pptx", "pdf"], maxFiles: 1, maxMiB: 50 }];
  }
  const unexpected: string[] = [];
  await context.route("**/api/**", route => {
    const request = route.request();
    const url = new URL(request.url());
    if (view === "board" && edits && request.method() === "PATCH" && url.pathname === "/api/platform/activities/presentation-fixture/manage") {
      const edit = request.postDataJSON() as AssignmentEdit;
      edits.push(edit);
      board.activity.config = edit.config;
      return route.fulfill({ json: { activity: board.activity } });
    }
    if (request.method() === "GET") {
      if (view !== "present" && ["/api/auth/me", "/api/platform/auth/student-profile"].includes(url.pathname)) return route.fulfill({ json: { user } });
      if (view === "board" && url.pathname === "/api/platform/workspace/reminders") {
        return route.fulfill({ json: { teacherApplicationCount: 0, passwordResets: [] } });
      }
      if (view === "student" && url.pathname === "/api/platform/activities/presentation-fixture") {
        const activity = board.activity;
        const status = { submittedAt: null, dueAt: null, canSubmit: true, extended: false, expired: false, hasDraft: false, published: false };
        return route.fulfill({ json: { activity: { ...activity, type: "Assignment", progress: { status: "not_started" },
          offering: { id: activity.offeringId, name: activity.offeringName, status: "open" },
          chapter: { id: activity.chapterId, title: activity.chapterTitle },
          assignment: { activity, status, attempts: [], draft: null } } } });
      }
      if (view !== "student" && url.pathname === "/api/platform/activities/presentation-fixture/assignment"
          && url.searchParams.get("present") === (view === "present" ? "1" : null)) {
        return route.fulfill({ json: board });
      }
      if (files.some(file => url.pathname === "/api/platform/assignment-files/" + file.id)
          && url.searchParams.get("role") === "teacher" && !url.searchParams.has("download")) {
        return route.fulfill({ contentType: "application/pdf", body: url.pathname.endsWith("/file-0") ? deck : bytes });
      }
    }
    unexpected.push(request.method() + " " + url.pathname);
    return route.fulfill({ status: 404 });
  });
  return unexpected;
}

test("手机上长作业要求可以展开，上传和提交入口在首屏", async ({ page, context, baseURL }) => {
  const unexpected = await assignmentFixture(context, baseURL, "student");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/student/activities/presentation-fixture");
  await expect(page.getByRole("heading", { name: "学生作品讲评" })).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole("button", { name: "选择文件" })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "提交作业" })).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: "查看作业要求" }).click();
  await expect(page.getByRole("heading", { name: "作业要求" })).toBeVisible();
  await page.getByRole("button", { name: "收起作业要求" }).click();
  await expect(page.getByRole("heading", { name: "作业要求" })).toBeHidden();
  expect(unexpected).toEqual([]);
});

for (const [width, height] of [[1366, 768], [768, 1024], [390, 844]]) {
  test(`已有提交后可预览和修改全班文件的导出命名（${width}×${height}）`, async ({ page, context, baseURL }) => {
    const edits: AssignmentEdit[] = [];
    const unexpected = await assignmentFixture(context, baseURL, "board", edits);
    await page.setViewportSize({ width, height });
    await page.goto("/teacher/assignments/presentation-fixture/edit");
    const template = page.getByRole("textbox", { name: "导出文件名" });
    await expect(template).toHaveValue("{学号}_{姓名}_{作业名称}");
    await expect(page.getByText(/20260001_张同学_学生作品讲评\.pptx/)).toBeVisible();
    await expect(page.getByLabel("作业满分")).toBeDisabled();
    await template.fill("{姓名}-{学号}");
    await expect(page.getByText(/张同学-20260001\.pptx/)).toBeVisible();
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(await overflow()).toBeLessThanOrEqual(1);
    await page.getByRole("button", { name: "保存设置" }).click();
    const download = page.getByRole("link", { name: "导出全班文件" });
    await expect(download).toBeVisible();
    await expect(download).toHaveAttribute("href", "/api/platform/activities/presentation-fixture/assignment/export");
    expect(await overflow()).toBeLessThanOrEqual(1);
    expect(edits).toMatchObject([{ version: 1, config: { exportNameTemplate: "{姓名}-{学号}" } }]);
    await page.getByRole("link", { name: "编辑作业" }).click();
    await expect(template).toHaveValue("{姓名}-{学号}");
    expect(unexpected).toEqual([]);
  });
}

test("平板看板的长名单不会把作品推到首屏下方", async ({ page, context, baseURL }) => {
  const unexpected = await assignmentFixture(context, baseURL, "board");
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.goto("/teacher/assignments/presentation-fixture");
  await expect(page.getByLabel("PDF 第 1 页")).toBeInViewport({ ratio: 0.9 });
  await page.getByRole("button", { name: /未交/ }).first().click();
  await expect(page.getByText("同学2", { exact: true })).toBeVisible();
  expect(unexpected).toEqual([]);
});

test("课堂讲评全屏换人后恢复 PPT 页码，切换 Word 时保持站内阅读", async ({ page, context, baseURL }) => {
  const unexpected = await assignmentFixture(context, baseURL, "present");
  const path = "/teacher/assignments/presentation-fixture/present";
  await page.goto(path);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await expect(button("下一页")).toBeEnabled();
  const white = "rgb(255, 255, 255)";
  for (const surface of ["main", "main header", "main aside", "[data-pdf-surface]", "[data-viewer-tools]"]) {
    await expect(page.locator(surface)).toHaveCSS("background-color", white);
  }
  await expect.poll(() => page.getByLabel("PDF 第 1 页").evaluate(el => {
    const canvas = el as HTMLCanvasElement;
    return [canvas.width, canvas.height, ...canvas.getContext("2d")!.getImageData(30, 30, 1, 1).data];
  })).toEqual([2560, 1440, 0, 51, 102, 255]);
  await button("全屏展示").click();
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
  await expect(page.locator("[data-pdf-surface]")).toHaveCSS("background-color", white);
  await page.keyboard.press("PageDown");
  await expect(page.getByLabel("PDF 第 2 页")).toBeVisible();
  await expect(button("左侧上一页")).toBeInViewport({ ratio: 1 });
  await expect(button("右侧下一页")).toBeInViewport({ ratio: 1 });
  await button("右侧下一页").click();
  await expect(page.getByLabel("PDF 第 3 页")).toBeVisible();
  await expect(button("右侧下一页")).toBeDisabled();
  await button("左侧上一页").click();
  await expect(page.getByLabel("PDF 第 2 页")).toBeVisible();
  await button("学生列表").click();
  await page.getByLabel("讲评顺序").selectOption({ label: "学号降序" });
  await button("关闭学生列表").click();
  await expect(page.getByLabel("跳转页码")).toHaveValue("2");
  await button("上一位").click();
  await expect(page.getByText("第二份观察记录")).toBeVisible();
  await button("下一位").click();
  await expect(page.getByLabel("跳转页码")).toHaveValue("2");
  await expect(page.getByLabel("PDF 第 2 页")).toBeVisible();
  await page.getByLabel("切换材料").selectOption("file-1");
  await expect(button("右侧下一页")).toHaveCount(0);
  await expect(button("逐页放映")).toBeVisible();
  await expect(page.locator("[data-pdf-surface]")).toHaveCSS("background-color", white);
  await expect(page.getByLabel("PDF 第 1 页")).toBeVisible();
  await page.mouse.move(650, 350);
  await page.mouse.wheel(0, 500);
  await expect.poll(() => page.locator("main *").evaluateAll(nodes => nodes.some(node => node.scrollTop > 30))).toBe(true);
  await expect(page.locator("main")).not.toContainText(/批阅|学号(?!升序|降序)|成绩|评语|未提交/);
  expect(await page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
  await page.mouse.move(130, 20);
  await button("退出全屏").click();
  await expect(button("全屏展示")).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(path);
  expect(context.pages()).toHaveLength(1);
  expect(unexpected).toEqual([]);
});

for (const [width, height] of [[768, 1024], [390, 844]]) {
  test(`课堂讲评在浅色画布内完整放映并可切换学生（${width}×${height}）`, async ({ page, context, baseURL }) => {
    const unexpected = await assignmentFixture(context, baseURL, "present");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width, height });
    await page.goto("/teacher/assignments/presentation-fixture/present");
    const canvas = page.getByLabel("PDF 第 1 页");
    await expect(canvas).toBeInViewport({ ratio: 1 });
    await expect(canvas).toHaveCSS("object-fit", "contain");
    await expect(page.getByLabel("左侧上一页")).toBeDisabled();
    await page.getByLabel("右侧下一页").click();
    await expect(page.getByLabel("PDF 第 2 页")).toBeInViewport({ ratio: 1 });
    await page.getByLabel("左侧上一页").click();
    await expect(page.locator("[data-pdf-surface]")).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await page.getByRole("button", { name: "学生列表" }).click();
    await expect(page.getByLabel("讲评顺序")).toBeInViewport({ ratio: 1 });
    await page.getByRole("button", { name: "李同学" }).click();
    await expect(page.getByText("第二份观察记录")).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(unexpected).toEqual([]);
  });
}
