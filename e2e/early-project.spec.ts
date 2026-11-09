import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { SignJWT } from "jose";
import type { Course, TeacherResourceProjection } from "../src/lib/session/types";
import type { MakeArtifactMode } from "../src/lib/pbl-course-config";
import { nativeLearningFixture } from "./fixtures/native-learning";

const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL || "http://127.0.0.1:3000";
if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseURL).hostname)) {
  throw new Error("Early project browser fixtures require a local service");
}
test.use({ baseURL, serviceWorkers: "block", reducedMotion: "reduce" });
test.setTimeout(90_000);
const at = "2026-11-09T01:00:00.000Z";

/** All identities, classroom state, writes and websocket messages are synthetic. */
async function fixture(page: Page, mode: MakeArtifactMode = "document", alreadyEntered = false, role: "student" | "teacher" = "student") {
  const baseline = nativeLearningFixture();
  if (role === "teacher") baseline.setTeacherMode(); else baseline.setMode("quiz");
  baseline.recoverSave();
  const course = (baseline.response("/api/courses", "GET", {})!.body as { courses: Course[] }).courses[0];
  const studentId = course.students[0].id;
  course.name = "提前实践浏览器回归";
  course.pblConfig = { ...course.pblConfig!, makeArtifactMode: mode };
  course.earlyProjectAccess = { enabled: role === "student", windowId: "early-window-1" };
  course.aiLearningProgress![studentId].completionModelVersion = 2;
  course.submissions = [{ id: "early-project-draft", courseId: course.id, studentId, stageKey: "make",
    type: mode === "python" || mode === "c" ? "code" : mode === "other" ? "artifact-brief" : "document",
    title: "保留的观察记录", content: mode === "python" || mode === "c"
      ? JSON.stringify({ version: 1, language: mode, activeFileId: "main", files: [{ id: "main", path: mode === "c" ? "main.c" : "main.py", content: mode === "c" ? "int main(void) { return 0; }\n" : "print('观察记录')\n" }] })
      : "<p>提前实践草稿：保持观察时长一致。</p>",
    status: "draft", version: 1, createdAt: at, updatedAt: at }];
  if (alreadyEntered) course.students[0].earlyProjectEntry = { windowId: "early-window-1", classroomId: course.aiLearningClassroomId!, enteredAt: at };
  const secret = readFileSync(process.env.OPENPBL_E2E_JWT_SECRET_FILE || "deploy/secrets/jwt_secret.txt", "utf8").trim();
  const token = await new SignJWT({ role, sv: 1, displayName: "提前实践验收",
    ...(role === "student" ? { userId: studentId, studentName: "提前实践验收" } : { username: "early-project-teacher" }) })
    .setProtectedHeader({ alg: "HS256" }).setSubject(role === "student" ? studentId : "early-project-teacher").setIssuer("openpbl").setAudience("openpbl-app")
    .setIssuedAt().setExpirationTime("1h").sign(new TextEncoder().encode(secret));
  await page.context().addCookies([{ name: `openpbl_${role}`, value: token, url: baseURL }]);
  await page.addInitScript(student => {
    localStorage.setItem("locale", "zh-CN");
    localStorage.setItem(`openpbl.learning-introduction.v1:${student}`, "seen");
  }, studentId);
  const errors: string[] = [], unexpected: string[] = [];
  const admissions: unknown[] = [];
  const settingWrites: boolean[] = [];
  let sendCourseUpdate: ((message: unknown) => void) | undefined;
  page.on("pageerror", error => errors.push(error.message));
  await page.context().routeWebSocket(/.*/, socket => {
    socket.onMessage(message => {
      if (JSON.parse(String(message)).type !== "subscribe") return;
      sendCourseUpdate = value => socket.send(JSON.stringify(value));
      socket.send(JSON.stringify({ type: "subscribed", courseId: course.id }));
    });
  });
  await page.context().route("**/*", async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    if (url.origin !== new URL(baseURL).origin) { unexpected.push(request.url()); return route.abort(); }
    if (!path.startsWith("/api/")) return route.continue();
    // Immutable Monaco runtime assets are the only API path allowed through.
    if (path.startsWith("/api/openmaic/interactive-runtime/")) return route.continue();
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    const body = request.postData() ? request.postDataJSON() : {};
    if (path === "/api/auth/me") return json({ user: { id: role === "student" ? studentId : "early-project-teacher", role, name: "提前实践验收" } });
    if (path === `/api/courses/${course.id}/early-project-access`) {
      if (request.headers()["x-openpbl-role"] !== "teacher") return json({ message: "需要教师身份" }, 403);
      if (request.method() === "POST") {
        if (!body.enabled && course.earlyProjectAccess!.lockedAt) return json({ message: "已有学生提前进入" }, 409);
        settingWrites.push(body.enabled);
        course.earlyProjectAccess!.enabled = body.enabled;
        course.version = (course.version ?? 0) + 1;
        return json({ access: course.earlyProjectAccess });
      }
      const students = course.students.map(student => ({ id: student.id, name: student.name, eligible: student.id === studentId,
        entered: student.earlyProjectEntry?.windowId === course.earlyProjectAccess!.windowId,
        progress: student.id === studentId ? 100 : 40 }));
      return json({ access: course.earlyProjectAccess, eligibleCount: 1, enteredCount: students.filter(student => student.entered).length, students });
    }
    if (path === `/api/courses/${course.id}/early-project-access/enter`) {
      admissions.push(body);
      if (request.method() !== "POST" || request.headers()["x-openpbl-role"] !== "student"
        || body.windowId !== course.earlyProjectAccess!.windowId || course.currentStageIndex !== 1) {
        return json({ message: "提前进入窗口已变化" }, 409);
      }
      course.students[0].earlyProjectEntry = { windowId: body.windowId, classroomId: course.aiLearningClassroomId!, enteredAt: at };
      course.earlyProjectAccess!.lockedAt = at;
      course.version = (course.version ?? 0) + 1;
      return json({ access: course.earlyProjectAccess, entry: course.students[0].earlyProjectEntry });
    }
    if (path.endsWith("/projection")) return json({ courseId: course.id, courseVersion: course.version,
      projectionVersion: course.uiState?.projectionVersion ?? 0, resourceProjection: course.uiState?.resourceProjection ?? null,
      teacherResourceProjection: course.uiState?.teacherResourceProjection ?? null });
    if (path.endsWith("/lecture-chat")) return json({ thread: { id: "early-lecture-chat", messages: [] }, requests: [], writable: true });
    const result = baseline.response(path, request.method(), body);
    if (result) return json(result.body, result.status);
    unexpected.push(`${request.method()} ${path}`);
    return json({ message: "Missing early project fixture" }, 404);
  });
  async function notify() {
    course.version = (course.version ?? 0) + 1;
    await expect.poll(() => Boolean(sendCourseUpdate)).toBe(true);
    sendCourseUpdate!({ type: "course-event", courseId: course.id, event: { type: "course-updated",
      payload: { actionType: "ADVANCE_STAGE", courseVersion: course.version } } });
  }
  async function project(mode?: "forced" | "optional") {
    const projection: TeacherResourceProjection | null = mode ? {
      classroomId: course.aiLearningClassroomId!, sceneId: "native-scene", sceneType: "quiz", stageKey: "ai-learning",
      title: "观察方法讲解", startedAt: at, mode,
    } : null;
    course.uiState = { ...course.uiState, projectionVersion: (course.uiState?.projectionVersion ?? 0) + 1, teacherResourceProjection: projection };
    await notify();
  }
  return { course, admissions, settingWrites, errors, unexpected, notify, project };
}

test("enters from the completion report, preserves the document through projections and formal timing, and requires a new entry after rollback", async ({ page }, info) => {
  const audit = await fixture(page);
  await page.goto(`/student/classroom/${audit.course.id}`);
  try {
    await expect(page.locator('[data-stage-host-mode="student"]')).toBeVisible({ timeout: 15_000 });
  } catch (error) {
    await info.attach("knowledge-player-bootstrap", { body: JSON.stringify({ errors: audit.errors, unexpected: audit.unexpected, url: page.url() }), contentType: "application/json" });
    throw error;
  }
  await expect(page.getByRole("button", { name: "提前开始项目", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  const report = page.getByRole("region", { name: "本课学习完成" });
  await expect(report).toBeVisible();
  const entry = report.getByRole("button", { name: "提前开始项目", exact: true });
  await expect(entry).toBeEnabled();
  const recap = report.getByRole("group", { name: "小测回顾" });
  expect((await entry.boundingBox())!.y).toBeGreaterThan((await recap.boundingBox())!.y);
  await entry.click();
  await expect(page).toHaveURL(new RegExp(`/student/ai-collaboration/${audit.course.id}$`));
  expect(audit.admissions).toEqual([{ windowId: "early-window-1" }]);
  expect(audit.course.currentStageIndex).toBe(1);
  const editor = page.locator('[data-slate-editor="true"]').first();
  await expect(editor).toContainText("提前实践草稿");
  await expect(page.getByRole("button", { name: "返回知识讲授", exact: true })).toBeVisible();
  await expect(page.getByRole("timer")).toHaveCount(0);
  await editor.evaluate(element => { element.setAttribute("data-preserved-editor", "early-project"); });
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText("继续记录，保留学生输入。");
  await expect(editor).toContainText("保留学生输入");
  await audit.project("forced");
  await expect(page.getByRole("dialog", { name: "教师投屏：观察方法讲解", exact: true })).toBeVisible();
  await expect(editor).toHaveAttribute("data-preserved-editor", "early-project");
  await expect(page.locator("[inert]").filter({ has: editor })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "收起投屏", exact: true })).toHaveCount(0);
  await audit.project();
  await expect(page.getByRole("dialog", { name: "教师投屏：观察方法讲解", exact: true })).toHaveCount(0);
  await expect(editor).toContainText("保留学生输入");
  await audit.project("optional");
  await expect(page.getByRole("button", { name: "查看投屏", exact: true })).toBeVisible();
  await expect(page.getByRole("dialog", { name: "教师投屏：观察方法讲解", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "查看投屏", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "教师投屏：观察方法讲解", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "收起投屏", exact: true }).click();
  await expect(editor).toHaveAttribute("data-preserved-editor", "early-project");
  await audit.project();
  // A voluntary return to lecture reuses the same personal permission.
  await page.getByRole("button", { name: "返回知识讲授", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/student/classroom/${audit.course.id}#knowledge-review$`));
  await expect(page.locator('[data-stage-host-mode="student"]')).toBeVisible();
  await page.goto(`/student/ai-collaboration/${audit.course.id}`);
  await expect(editor).toContainText("保留学生输入");
  await editor.evaluate(element => { element.setAttribute("data-preserved-editor", "formal-transition"); });
  audit.course.currentStageIndex = 2;
  await audit.notify();
  await expect(page.getByRole("button", { name: "返回知识讲授", exact: true })).toHaveCount(0);
  await expect(page.getByRole("timer")).toBeVisible();
  await expect(editor).toHaveAttribute("data-preserved-editor", "formal-transition");
  await expect(editor).toContainText("保留学生输入");
  audit.course.currentStageIndex = 1;
  audit.course.earlyProjectAccess!.windowId = "early-window-2";
  await audit.notify();
  await expect(page).toHaveURL(new RegExp(`/student/classroom/${audit.course.id}$`));
  await expect(page.locator('[data-stage-host-mode="student"]')).toBeVisible();
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await report.getByRole("button", { name: "提前开始项目", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/student/ai-collaboration/${audit.course.id}$`));
  expect(audit.admissions).toEqual([{ windowId: "early-window-1" }, { windowId: "early-window-2" }]);
  await expect(editor).toContainText("保留学生输入");
  await page.screenshot({ path: info.outputPath("early-project-document.png") });
  expect(audit.errors).toEqual([]);
  expect(audit.unexpected).toEqual([]);
});

for (const mode of ["python", "c", "other"] as const) {
  test(`restores ${mode} practice with teacher projection and the same workspace when formal practice starts`, async ({ page }) => {
    const audit = await fixture(page, mode, true);
    await page.goto(`/student/ai-collaboration/${audit.course.id}`);
    const editor = mode === "other" ? page.locator('[data-slate-editor="true"]').first()
      : page.getByRole("textbox", { name: "编辑器内容", exact: true });
    await expect(editor).toBeVisible({ timeout: 25_000 });
    await expect(page.getByRole("button", { name: "返回知识讲授", exact: true })).toBeVisible();
    await expect(page.getByRole("timer")).toHaveCount(0);
    await editor.evaluate(element => { element.setAttribute("data-preserved-editor", "early-project"); });
    await audit.project("forced");
    await expect(page.getByRole("dialog", { name: "教师投屏：观察方法讲解", exact: true })).toBeVisible();
    // Inert workspaces intentionally leave the accessibility tree while the
    // forced projection is open. The marked DOM node must remain mounted.
    const retainedEditor = page.locator('[data-preserved-editor="early-project"]');
    await expect(retainedEditor).toHaveCount(1);
    await expect(page.locator("[inert]").filter({ has: retainedEditor })).toHaveCount(1);
    await audit.project();
    await expect(page.getByRole("dialog", { name: "教师投屏：观察方法讲解", exact: true })).toHaveCount(0);
    audit.course.currentStageIndex = 2;
    await audit.notify();
    await expect(page.getByRole("button", { name: "返回知识讲授", exact: true })).toHaveCount(0);
    await expect(page.getByRole("timer")).toBeVisible();
    await expect(editor).toHaveAttribute("data-preserved-editor", "early-project");
    expect(audit.admissions).toEqual([]);
    expect(audit.errors).toEqual([]);
    expect(audit.unexpected).toEqual([]);
  });
}

for (const fullscreen of [false, true]) {
  test(`teacher manages early practice from one compact bottom-bar entry in ${fullscreen ? "fullscreen" : "ordinary"} mode`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const audit = await fixture(page, "document", false, "teacher");
    await page.goto(`/teacher/teach/${audit.course.id}/classroom`);
    await expect(page.getByRole("button", { name: "全屏授课", exact: true }).filter({ visible: true })).toBeVisible();
    if (fullscreen) {
      await page.getByRole("button", { name: "全屏授课", exact: true }).filter({ visible: true }).click();
      await expect(page.getByRole("button", { name: "退出全屏", exact: true })).toBeVisible();
    }
    const footer = page.locator('footer[aria-label="课堂操作栏"]');
    const control = footer.getByRole("button", { name: /^提前项目/ });
    await expect(control).toHaveCount(1);
    await expect(control).toContainText("未开启 · 0 人");
    const bounds = await control.boundingBox();
    expect(bounds!.y).toBeGreaterThan(650);
    expect(bounds!.width).toBeLessThan(400);
    await control.click();
    const dialog = page.getByRole("dialog", { name: "提前项目", exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("暂无学生提前进入", { exact: true })).toBeVisible();
    await expect(dialog.getByText("已完成学习 1 人", { exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "开启", exact: true }).click();
    const disable = dialog.getByRole("button", { name: "关闭", exact: true }).filter({ hasNot: page.locator("svg") });
    await expect(disable).toBeEnabled();
    expect(audit.settingWrites).toEqual([true]);
    audit.course.students[0].earlyProjectEntry = { windowId: "early-window-1", classroomId: audit.course.aiLearningClassroomId!, enteredAt: at };
    audit.course.earlyProjectAccess!.lockedAt = at;
    await audit.notify();
    await expect(dialog.getByRole("list", { name: "提前进入学生", exact: true })).toContainText(audit.course.students[0].name);
    await expect(dialog.getByText("已进入 1 人", { exact: false })).toBeVisible();
    await expect(disable).toBeDisabled();
    await expect(dialog.getByText("已有学生提前进入，本场课堂保持开启。", { exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath(`teacher-early-project-${fullscreen ? "fullscreen" : "ordinary"}.png`) });
    await dialog.getByRole("button", { name: "关闭对话框", exact: true }).click();
    await expect(control).toContainText("已开启 · 1 人");
    expect(audit.settingWrites).toEqual([true]);
    expect(audit.errors).toEqual([]);
    expect(audit.unexpected).toEqual([]);
  });
}
