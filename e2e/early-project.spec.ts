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
test.use({ baseURL, serviceWorkers: "allow", reducedMotion: "reduce" });
test.setTimeout(90_000);
const at = "2026-11-09T01:00:00.000Z";
const lectureRouting = { stageKey: "ai-learning", audience: "student", generationPurpose: "knowledge-teaching" };
const slidePages = [
  { id: "lecture-variables", title: "控制观察条件" },
  { id: "lecture-evidence", title: "比较观察证据" },
];
const interactiveId = "lecture-exploration";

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
  const progress = course.aiLearningProgress![studentId];
  const savedQuiz = progress.knowledgeLectureAttempts![0];
  progress.completionModelVersion = 2;
  progress.totalScenes = 4;
  progress.currentSceneIndex = 3;
  progress.completedScenes = [...slidePages.map(slide => slide.id), interactiveId, "native-scene"];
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
    if (window !== window.top) return;
    localStorage.setItem("locale", "zh-CN");
    localStorage.setItem(`openpbl.learning-introduction.v1:${student}`, "seen");
  }, studentId);
  const errors: string[] = [], unexpected: string[] = [];
  const admissions: unknown[] = [];
  const settingWrites: boolean[] = [];
  const materialsRequests: string[] = [];
  const quizRequests: unknown[] = [];
  let failNextQuizSave = false;
  let pendingCompletion: Promise<void> | undefined;
  let sendCourseUpdate: ((message: unknown) => void) | undefined;
  page.on("pageerror", error => errors.push(error.message));
  await page.context().routeWebSocket(url => !url.pathname.startsWith("/_next/"), socket => {
    socket.onMessage(message => {
      if (JSON.parse(String(message)).type !== "subscribe") return;
      sendCourseUpdate = value => socket.send(JSON.stringify(value));
      socket.send(JSON.stringify({ type: "subscribed", courseId: course.id }));
    });
  });
  await page.context().route("**/*", async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    if (url.origin !== new URL(baseURL).origin) { unexpected.push(request.url()); return route.abort(); }
    if (path.startsWith("/_next/static/openpbl-runtime/monaco/")) {
      // Loopback Next's rewrite can strip Content-Encoding from this asset.
      // Use the published identity representation for the workspace fixtures.
      return route.fulfill({ response: await route.fetch({ headers: { ...request.headers(), "accept-encoding": "identity" } }) });
    }
    if (!path.startsWith("/api/")) return route.continue();
    const fromMaterials = request.headers()["referer"]?.endsWith("/materials");
    if (fromMaterials) materialsRequests.push(`${request.method()} ${path}`);
    // Immutable Monaco runtime assets are the only API path allowed through.
    if (path.startsWith("/api/openmaic/interactive-runtime/")) return route.continue();
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    const body = request.postData() ? request.postDataJSON() : {};
    if (path === "/api/auth/me" || path === "/api/platform/auth/student-profile") {
      return json({ user: { id: role === "student" ? studentId : "early-project-teacher", role, name: "提前实践验收", displayName: "提前实践验收" } });
    }
    if (path === "/api/openmaic/classroom-preparation" && request.method() === "GET") return json({ success: false }, 404);
    if (path === `/api/courses/${course.id}/state` && fromMaterials) {
      return json({ course: { ...course, platformContext: { offeringId: "materials-offering" } } });
    }
    if (path === "/api/platform/courses" && new URL(request.url()).searchParams.get("offeringId") === "materials-offering") {
      return json({ courses: [{ id: "materials-offering", name: course.name, chapters: [], status: "open",
        courseReferences: [{ id: "reference", kind: "file", title: "观察记录范例", url: "/api/uploads/reference", fileName: "观察记录范例.pdf" }],
      }] });
    }
    if (path === "/api/openmaic/classroom") {
      const slides = slidePages.map((slide, order) => ({
        ...slide, ...lectureRouting, stageId: course.aiLearningClassroomId, order, type: "slide", actions: [],
        content: { type: "slide", canvas: { id: `canvas-${slide.id}`, viewportSize: 1000, viewportRatio: 0.5625,
          theme: { backgroundColor: "#ffffff", fontName: "Noto Sans SC", fontColor: "#23354b", themeColors: [] },
          elements: [{ id: `text-${slide.id}`, type: "text", left: 50, top: 50, width: 900, height: 140, rotate: 0,
            content: `<p style="font-size:40px">${slide.title}</p>`, defaultFontName: "Noto Sans SC", defaultColor: "#23354b" }],
        } },
      }));
      return json({ success: true, classroom: {
        stage: { id: course.aiLearningClassroomId, name: course.name, createdAt: 1, updatedAt: 1 },
        scenes: [...slides, { id: interactiveId, ...lectureRouting, stageId: course.aiLearningClassroomId, order: 2, title: "观察条件互动", type: "interactive", actions: [],
          content: { type: "interactive", executionPolicy: "learner-paced-v1", activityLifecycle: "player-managed-v1",
            html: '<!doctype html><html><body><button type="button" data-activity-complete>完成观察并继续</button></body></html>' } },
          { id: "native-scene", ...lectureRouting, stageId: course.aiLearningClassroomId, outlineId: "native-quiz", lectureSectionId: "native-section",
            title: "科学观察检测", type: "quiz", order: 3, content: { type: "quiz", questions: [baseline.question] }, actions: [] }],
      } });
    }
    if (path === "/api/openmaic/progress") {
      if (request.method() === "GET") return json({ data: { progress: { [studentId]: progress } } });
      if ((body.completedScenes as string[]).includes(interactiveId)) await pendingCompletion;
      progress.completedScenes = [...new Set([...progress.completedScenes, ...body.completedScenes as string[]])];
      progress.currentSceneIndex = body.currentSceneIndex;
      course.version = (course.version ?? 0) + 1;
      return json({ success: true, data: { progress } });
    }
    if (path === "/api/knowledge-lecture" && body.action === "record-attempt") {
      quizRequests.push(body);
      if (failNextQuizSave) {
        failNextQuizSave = false;
        return json({ error: "COURSE_BUSY" }, 503);
      }
      progress.knowledgeLectureAttempts = [savedQuiz];
      course.version = (course.version ?? 0) + 1;
      return json({ attempt: savedQuiz });
    }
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
  function holdCompletionReceipt() {
    let release!: () => void;
    pendingCompletion = new Promise<void>(resolve => { release = resolve; });
    return release;
  }
  return {
    course, progress, admissions, settingWrites, errors, unexpected, materialsRequests, quizRequests, notify, project, holdCompletionReceipt,
    failQuizSaveOnce() { failNextQuizSave = true; },
  };
}

test("points to a skipped activity and unlocks early entry after its completion is saved", async ({ page }) => {
  const audit = await fixture(page);
  audit.progress.completedScenes = audit.progress.completedScenes.filter(id => id !== interactiveId);
  const release = audit.holdCompletionReceipt();
  try {
    await page.goto(`/student/classroom/${audit.course.id}`);
    await page.getByRole("button", { name: "下一页", exact: true }).click();
    const review = page.getByRole("region", { name: "学习回顾", exact: true });
    await expect(review.getByText("已完成 3 / 4 页", { exact: true })).toBeVisible();
    await expect(review.getByRole("button", { name: "提前开始项目" })).toBeDisabled();
    await review.getByRole("list", { name: "待完成页面" }).getByRole("button", { name: "第 3 页 观察条件互动" }).click();
    await expect(page.locator('[data-stage-host-mode="student"]')).toHaveAttribute("data-active-scene-id", interactiveId);
    await page.frameLocator('iframe[title="互动学习页面"]').getByRole("button", { name: "完成观察并继续" }).click();
    await expect(page.locator('[data-stage-host-mode="student"]')).toHaveAttribute("data-active-scene-id", "native-scene");
    await page.getByRole("button", { name: "下一页", exact: true }).click();
    await expect(review.getByText("已完成 4 / 4 页 · 1 页待同步", { exact: true })).toBeVisible();
    await expect(review.getByRole("button", { name: "提前开始项目" })).toBeDisabled();
  } finally {
    release();
  }
  const entry = page.getByRole("region", { name: "本课学习完成" }).getByRole("button", { name: "提前开始项目" });
  await expect(entry).toBeEnabled();
  expect(audit.progress.completedScenes).toContain(interactiveId);
  await entry.click();
  await expect(page).toHaveURL(new RegExp(`/student/ai-collaboration/${audit.course.id}$`));
  expect(audit.errors).toEqual([]);
  expect(audit.unexpected).toEqual([]);
});

test("identifies an unsaved quiz and retries the student's original answers", async ({ page }) => {
  const audit = await fixture(page);
  audit.progress.knowledgeLectureAttempts = [];
  audit.failQuizSaveOnce();
  await page.goto(`/student/classroom/${audit.course.id}`);
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  const review = page.getByRole("region", { name: "学习回顾", exact: true });
  const quizPage = review.getByRole("list", { name: "待完成页面" }).getByRole("button", { name: /第 4 页.*小测待保存/ });
  await expect(quizPage).toBeVisible();
  await expect(review.getByRole("button", { name: "提前开始项目" })).toBeDisabled();
  await page.evaluate(() => {
    localStorage.setItem("quizAnswers:native-scene", JSON.stringify({ "native-question": "B" }));
    localStorage.setItem("quizResults:native-scene", JSON.stringify([{ questionId: "native-question", correct: false, status: "incorrect", earned: 0, points: 1 }]));
  });
  await quizPage.click();
  await expect.poll(() => audit.quizRequests.length).toBe(2);
  expect(audit.quizRequests[0]).toMatchObject({ saveOnly: true, answers: { "native-question": "B" } });
  expect(audit.quizRequests[1]).toEqual(audit.quizRequests[0]);
  await page.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(page.getByRole("region", { name: "本课学习完成" }).getByRole("button", { name: "提前开始项目" })).toBeEnabled();
  expect(audit.errors).toEqual([]);
  expect(audit.unexpected).toEqual([]);
});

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
  const materialsLink = page.getByRole("link", { name: "学习资料", exact: true });
  await expect(materialsLink).toBeVisible();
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
  const [materials] = await Promise.all([page.waitForEvent("popup"), materialsLink.click()]);
  await expect(materials.getByRole("heading", { name: "知识讲授课件" })).toBeVisible();
  await expect(materials.getByRole("region", { name: "课件画布" })).toContainText(slidePages[0].title);
  await expect(materials.getByRole("link", { name: "课程参考资料" })).toHaveAttribute("href", "/student/courses/materials-offering?tab=resources");
  await expect(materials.getByRole("combobox", { name: "课件目录" }).locator("option")).toHaveCount(2);
  await expect(materials.locator("audio, iframe, [data-stage-host-mode]")).toHaveCount(0);
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 510 }, { width: 390, height: 844 }]) {
    await materials.setViewportSize(viewport);
    await materials.getByRole("button", { name: "下一页" }).click();
    await expect(materials.getByRole("region", { name: "课件画布" })).toContainText(slidePages[1].title);
    await expect(materials.getByRole("button", { name: "下一页" })).toBeDisabled();
    expect(await materials.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await materials.getByRole("combobox", { name: "课件目录" }).selectOption("0");
  }
  expect(new Set(audit.materialsRequests)).toEqual(new Set([
    `GET /api/courses/${audit.course.id}/state`,
    "GET /api/openmaic/classroom",
  ]));
  await materials.getByRole("link", { name: "课程参考资料" }).click();
  await expect(materials.getByRole("link", { name: /观察记录范例/ })).toHaveAttribute("target", "_blank");
  await materials.close();
  await page.bringToFront();
  await expect(editor).toHaveAttribute("data-preserved-editor", "early-project");
  await expect(editor).toContainText("保留学生输入");
  await editor.evaluate(element => { element.setAttribute("data-preserved-editor", "formal-transition"); });
  audit.course.currentStageIndex = 2;
  await audit.notify();
  await expect(materialsLink).toBeVisible();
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
    await expect(page.getByRole("link", { name: "学习资料", exact: true })).toBeVisible();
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
    await expect(page.getByRole("link", { name: "学习资料", exact: true })).toBeVisible();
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
