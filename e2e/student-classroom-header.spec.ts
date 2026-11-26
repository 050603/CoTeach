import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { SignJWT } from "jose";
import { DEFAULT_STAGES, type Course } from "../src/lib/session/types";
import { normalizePblCourseConfig } from "../src/lib/pbl-course-config";
import { browserLearningEventReceipt, createBrowserActionReceipts } from "../scripts/lib/classroom-acceptance-action-receipts.mjs";
import { DEFAULT_PBL_RUBRIC } from "../src/lib/evaluation/pbl-contract";

const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL || "http://127.0.0.1:3000";
if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseURL).hostname)) {
  throw new Error("Student header fixtures require a local acceptance service");
}
test.use({ baseURL, serviceWorkers: "block", reducedMotion: "reduce" });

async function fixture(page: Page, mode: "classroom" | "document" | "python") {
  const courseId = "student-header-example", studentId = "student-header-example-student";
  await page.addInitScript(id => localStorage.setItem(`openpbl.learning-introduction.v1:${id}`, "seen"), studentId);
  const at = new Date().toISOString();
  const secret = readFileSync(process.env.OPENPBL_E2E_JWT_SECRET_FILE || "deploy/secrets/jwt_secret.txt", "utf8").trim();
  const token = await new SignJWT({ role: "student", sv: 1, userId: studentId, studentName: "界面验收学生" })
    .setProtectedHeader({ alg: "HS256" }).setSubject(studentId).setIssuer("openpbl").setAudience("openpbl-app")
    .setIssuedAt().setExpirationTime("1h").sign(new TextEncoder().encode(secret));
  await page.context().addCookies([{ name: "openpbl_student", value: token, url: baseURL }]);
  const course = {
    id: courseId, name: "课堂顶部布局验收（示例）", status: "teaching", version: 1, evaluationContractVersion: 2,
    platformContext: { offeringId: "student-header-offering", activityId: "student-header-activity", templateId: "example", templateVersionId: "example-v1" },
    subject: "科学", grade: "七年级", hours: 1, summary: "", drivingQuestion: "如何记录观察？",
    // Keep resources empty while the header follows the real classroom stage keys.
    stages: DEFAULT_STAGES.map(stage => ({ ...stage, ...(mode === "classroom" ? { view: "simple-resource" } : {}) })),
    currentStageIndex: mode === "classroom" ? 0 : 2,
    pblConfig: normalizePblCourseConfig({ makeArtifactMode: mode === "python" ? "python" : "document", documentPasteMonitoringEnabled: mode === "document" }),
    students: [{ id: studentId, name: "界面验收学生", joinedAt: at, stageProgress: {} }],
    groups: [], resources: [], submissions: [], activityLog: [], uiState: {},
    content: { pblOutline: "", knowledgePoints: [], lessonOutline: [], evaluationPlan: { dimensions: [], overallRubric: "" } },
    createdAt: at, updatedAt: at,
  } as Course;
  const receipts = createBrowserActionReceipts(courseId, at);
  const errors: string[] = [], unexpected: string[] = [], writes: string[] = [], actions: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.context().routeWebSocket(/.*/, socket => {
    if (new URL(socket.url()).pathname.startsWith("/_next/")) { socket.connectToServer(); return; }
    socket.onMessage(message => {
      if (JSON.parse(String(message)).type === "subscribe") socket.send(JSON.stringify({ type: "subscribed", courseId }));
    });
  });
  await page.context().route("**/*", async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname, method = request.method();
    const json = (body: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
    if (url.origin !== new URL(baseURL).origin) { unexpected.push(request.url()); return route.abort(); }
    if (!path.startsWith("/api/") && ["GET", "HEAD"].includes(method)) return route.continue();
    if (method !== "GET" && method !== "HEAD") writes.push(`${method} ${path}`);
    if (path === "/api/auth/me" || path === "/api/platform/auth/student-profile") return json({ user: { id: studentId, role: "student", name: "界面验收学生" } });
    if (path === "/api/platform/courses" && url.searchParams.get("offeringId") === course.platformContext!.offeringId) return json({
      viewer: { id: studentId, displayName: "界面验收学生" },
      courses: [{ id: course.platformContext!.offeringId, name: course.name, status: "open", teacher: { displayName: "示例教师" },
        chapters: [{ id: "chapter-1", title: "示例章节", isOpen: true, activities: [
          { id: course.platformContext!.activityId, type: "Classroom", title: "示例课堂", isOpen: true, progress: { status: "in_progress" } },
        ] }],
      }],
    });
    if (path === `/api/platform/activities/${course.platformContext!.activityId}`) return json({ activity: {
      id: course.platformContext!.activityId, type: "Classroom", title: "示例课堂", isOpen: true,
      offering: { id: course.platformContext!.offeringId, name: course.name, status: "open" },
      chapter: { title: "示例章节" }, progress: { status: "in_progress" },
      instance: { id: courseId, status: "teaching", canWrite: true }, instances: [],
    } });
    if (path === `/api/platform/classroom-instances/${courseId}/enter`) return json({
      participation: { id: "example-participation" },
      instance: { id: courseId, status: "teaching", templateVersion: { snapshot: { kind: "pbl-course" } } },
    });
    if (path === "/api/courses") return json({ courses: [course], user: { role: "student", name: "界面验收学生" }, studentId, studentName: "界面验收学生", joinedCourseId: courseId, hydrated: true });
    if (path === `/api/courses/${courseId}/state`) return json({ course, eventCursor: "0" });
    if (path === `/api/courses/${courseId}/events`) return json({ events: [], nextCursor: "0", hasMore: false, courseVersion: course.version });
    if (path === `/api/courses/${courseId}/presence`) return json({ members: [], degraded: false });
    if (path === `/api/courses/${courseId}/projection`) return json({ courseId, courseVersion: course.version, projectionVersion: 0, serverTime: at, resourceProjection: null, teacherResourceProjection: null });
    if (path === `/api/courses/${courseId}/actions`) {
      const body = request.postDataJSON();
      actions.push(body.action?.type);
      const previous = receipts.lookup(body);
      if (previous) return route.fulfill({ status: previous.status, contentType: "application/json", body: JSON.stringify(previous.body) });
      let submissionVersion: number | undefined;
      if (body.action?.type === "UPSERT_SUBMISSION") {
        const submission = body.action.payload.submission;
        submissionVersion = (course.submissions?.find(item => item.id === submission.id)?.version ?? 0) + 1;
        course.submissions = [...(course.submissions ?? []).filter(item => item.id !== submission.id), { ...submission, version: submissionVersion }];
      }
      course.version = (course.version ?? 0) + 1;
      return json(receipts.remember(body, { courseVersion: course.version, submissionVersion, updatedAt: at }));
    }
    if (path === `/api/courses/${courseId}/showcase/presentation`) return json({ courseId, role: "student", stageKey: "showcase", students: [], queue: [], presentations: [], ownArtifacts: [], activePresentation: null, projectionVersion: 0 });
    if (path === `/api/platform/classroom-instances/${courseId}/evaluation`) return json({
      contractVersion: 2, role: "student", instanceId: courseId, stage: "reflection", canWrite: false, canPublish: false, canConfigureRubric: false,
      config: { version: 0, rubric: DEFAULT_PBL_RUBRIC, peerMode: "off", reviewsPerStudent: 0, anonymous: true }, participants: [], assignments: [],
      completion: { total: 1, selfSubmitted: 0, peerAssigned: 0, peerSubmitted: 0, teacherSubmitted: 0, published: 0 },
    });
    if (path === "/api/learning-events" && method === "POST") {
      const receipt = browserLearningEventReceipt(request.postData(), Date.now());
      return route.fulfill({ status: receipt.status, contentType: "application/json", body: JSON.stringify(receipt.body) });
    }
    if (path === "/api/ai-collaboration/document" || path === "/api/ai-collaboration/code") return json({ conversationId: "example", messages: [], commentThreads: [], memories: [], starters: [], proactiveReviewEnabled: false });
    if (path === "/api/ai-collaboration/memory") return json({ memories: [] });
    if (path === "/api/ai-collaboration/events") return json({ events: [] });
    if (path === "/api/project-practice/content-monitor/events") return json({ events: [], pendingCount: 0 });
    if (["/api/openmaic/provider-config", "/api/openmaic/server-providers", "/api/server-providers"].includes(path)) return json({ success: true, providers: [], models: [] });
    unexpected.push(`${method} ${path}`);
    return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
  });
  return { course, errors, unexpected, writes, actions, path: mode === "classroom" ? `/student/classroom/${courseId}` : `/student/ai-collaboration/${courseId}` };
}

async function assertHeader(page: Page, stageIndex: number) {
  const header = classroomHeader(page), progress = header.getByRole("progressbar", { name: "课堂学习进度" });
  const label = DEFAULT_STAGES[stageIndex]!.label;
  await expect(progress).toHaveAttribute("aria-valuenow", String(stageIndex + 1));
  await expect(progress).toHaveAttribute("aria-valuetext", `第 ${stageIndex + 1}/5 阶段：${label}`);
  await expect(progress).toHaveText(label);
  const currentLabel = progress.getByText(label, { exact: true }).filter({ visible: true });
  await expect(currentLabel).toBeVisible();
  expect(await currentLabel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  expect((await progress.boundingBox())!.width).toBeLessThanOrEqual(180);
  if (page.viewportSize()!.width >= 1024) {
    expect(await currentLabel.evaluate(node => parseFloat(getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(18);
  }
  const exit = header.getByRole("button", { name: "离开课堂", exact: true });
  await expect(exit).toBeInViewport({ ratio: 1 });
  await expect(header.getByRole("button").last()).toHaveAccessibleName("离开课堂");
  const geometry = await header.evaluate(node => {
    const progress = node.querySelector<HTMLElement>('[role="progressbar"]')!.getBoundingClientRect();
    const actions = [...node.querySelectorAll<HTMLButtonElement>("button")].filter(button => button.getBoundingClientRect().width > 0).map(button => button.getBoundingClientRect());
    const exit = actions.at(-1)!;
    return { height: node.getBoundingClientRect().height, rightInset: innerWidth - exit.right,
      minTarget: Math.min(exit.width, exit.height), overlap: actions.some(box => box.left < progress.right && box.right > progress.left),
      overflow: document.documentElement.scrollWidth > innerWidth };
  });
  expect(geometry.height).toBeLessThanOrEqual(70);
  expect(geometry.rightInset).toBeLessThanOrEqual(24);
  expect(geometry.minTarget).toBeGreaterThanOrEqual(44);
  expect(geometry.overlap).toBe(false);
  expect(geometry.overflow).toBe(false);
}

function classroomHeader(page: Page) {
  return page.locator("header").filter({ has: page.getByRole("progressbar", { name: "课堂学习进度" }) });
}

test("student classroom theme persists across stages and reloads", async ({ page }, info) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ colorScheme: "light" });
  const state = await fixture(page, "classroom");
  await page.goto(state.path);
  await classroomHeader(page).getByRole("button", { name: "切换到深色模式" }).click();
  for (const index of [0, 3, 4]) {
    state.course.currentStageIndex = index;
    state.course.version = (state.course.version ?? 0) + 1;
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-student-classroom-theme", "dark");
    await expect(classroomHeader(page).getByRole("button", { name: "切换到浅色模式" })).toHaveAttribute("aria-pressed", "true");
    await expect(classroomHeader(page)).toHaveCSS("color-scheme", "dark");
    for (const viewport of [{ width: 1366, height: 512 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await assertHeader(page, index);
      await page.screenshot({ path: info.outputPath(`dark-stage-${index}-${viewport.width}.png`) });
    }
  }
  await classroomHeader(page).getByRole("button", { name: "切换到浅色模式" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-student-classroom-theme", "light");
  expect(state.errors).toEqual([]);
  expect(state.unexpected).toEqual([]);
});

test("student launch, showcase and evaluation use the classroom width", async ({ page }, info) => {
  test.setTimeout(60_000);
  const state = await fixture(page, "classroom");
  for (const stageIndex of [0, 3, 4]) {
    state.course.currentStageIndex = stageIndex;
    state.course.version = (state.course.version ?? 0) + 1;
    await page.goto(state.path);
    await assertHeader(page, stageIndex);
    for (const viewport of [{ width: 1920, height: 1080 }, { width: 1366, height: 512 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      const bounds = await page.locator("main > div").first().evaluate(node => node.getBoundingClientRect().toJSON());
      expect(bounds.x).toBeLessThanOrEqual(8);
      expect(viewport.width - bounds.right).toBeLessThanOrEqual(8);
      await assertHeader(page, stageIndex);
      await page.screenshot({ path: info.outputPath(`stage-${stageIndex + 1}-${viewport.width}.png`) });
    }
  }
  expect(state.errors).toEqual([]);
  expect(state.unexpected).toEqual([]);
});

for (const mode of ["classroom", "document", "python"] as const) {
  test(`leaving ${mode} returns to its course directory and allows re-entry without login`, async ({ page }) => {
    test.setTimeout(60_000);
    const state = await fixture(page, mode);
    await page.goto(state.path);
    const studentCookie = (await page.context().cookies()).find(cookie => cookie.name === "openpbl_student")!.value;
    await classroomHeader(page).getByRole("button", { name: "离开课堂", exact: true }).click();
    await page.getByRole("button", { name: "确认离开", exact: true }).click();
    await expect(page).toHaveURL(`${baseURL}/student/courses/${state.course.platformContext!.offeringId}`);
    await expect(page.getByRole("heading", { level: 1, name: state.course.name })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: state.course.name })).toBeVisible();
    expect((await page.context().cookies()).find(cookie => cookie.name === "openpbl_student")?.value).toBe(studentCookie);
    await page.getByRole("link", { name: "继续学习", exact: true }).click();
    await page.getByRole("button", { name: "进入课堂", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/student/(?:classroom|ai-collaboration)/${state.course.id}(?:\\?|$)`));
    await expect(classroomHeader(page).getByRole("progressbar")).toBeVisible();
    expect(state.writes.some(path => path.includes("logout"))).toBe(false);
    expect(state.actions).not.toContain("LEAVE_CLASS");
    expect(state.errors).toEqual([]);
    expect(state.unexpected).toEqual([]);
  });

  test(`student progress and trailing exit stay usable in ${mode}`, async ({ page }, info) => {
    test.setTimeout(90_000);
    const state = await fixture(page, mode);
    await page.goto(state.path);
    for (const viewport of [{ width: 1920, height: 1080 }, { width: 1366, height: 512 }, { width: 1024, height: 576 }, { width: 390, height: 844 }, { width: 320, height: 740 }]) {
      await page.setViewportSize(viewport);
      await assertHeader(page, state.course.currentStageIndex);
      if (mode !== "classroom") await expect(classroomHeader(page).getByRole("timer")).toBeVisible();
      if (viewport.width === 1366 || viewport.width === 390) await page.screenshot({ path: info.outputPath(`${mode}-${viewport.width}.png`) });
      if (viewport.width === 1366) await classroomHeader(page).screenshot({ path: info.outputPath(`${mode}-header.png`) });
    }
    if (mode === "classroom") {
      for (const index of [1, 2, 3, 4, 1]) {
        state.course.currentStageIndex = index;
        state.course.version = (state.course.version ?? 0) + 1;
        await page.reload();
        // Practice opens its workspace; later stages return to the classroom.
        const route = index === 2 ? "ai-collaboration" : "classroom";
        await expect(page).toHaveURL(`${baseURL}/student/${route}/${state.course.id}`);
        await assertHeader(page, index);
      }
    }
    await classroomHeader(page).getByRole("button", { name: "离开课堂", exact: true }).click();
    await expect(page.getByRole("alertdialog", { name: "离开当前课堂？" })).toBeVisible();
    await page.getByRole("button", { name: "继续学习", exact: true }).click();
    await expect(page.getByRole("alertdialog")).toBeHidden();
    expect(state.writes.some(path => path.includes("logout") || path.startsWith("DELETE"))).toBe(false);
    expect(state.errors).toEqual([]);
    expect(state.unexpected).toEqual([]);
  });
}
