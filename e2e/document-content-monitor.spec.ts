import { expect, test, type Locator, type Page } from "@playwright/test";
import { SignJWT } from "jose";
import { writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { browserLearningEventReceipt, createBrowserActionReceipts } from "../scripts/lib/classroom-acceptance-action-receipts.mjs";
import { DEFAULT_STAGES, type ClassroomSubmission, type Course } from "../src/lib/session/types";
import { DEFAULT_PBL_COURSE_CONFIG } from "../src/lib/pbl-course-config";
import { RESOURCE_PACKAGE_STAGE_KEYS } from "../src/lib/resource-package/types";
import { deriveProjectPracticeRows } from "../src/lib/classroom/project-practice-analytics";
import { projectPracticeSummaryRow } from "../src/lib/project-practice/practice-read-contract";
import { applyDocumentPasteUndo } from "../src/lib/browser/document-paste-undo";
import type { ContentMonitorCheckInput, ContentMonitorEvent, ContentMonitorEventAction, ContentMonitorReceipt, ContentMonitorWithdrawAction } from "../src/lib/project-practice/content-monitor-contract";

// Real browser/editor behavior with mocked APIs only. Unknown business requests
// fail closed; no fixture request reaches users, submissions, AI or the database.
const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL || "http://localhost:3000";
const mockSecret = process.env.OPENPBL_CONTENT_MONITOR_E2E_JWT_SECRET || "content-monitor-isolated-browser-mock-secret-only";
test.use({ baseURL, serviceWorkers: "block", reducedMotion: "reduce" });
test.beforeAll(() => {
  const url = new URL(baseURL);
  if (!process.env.OPENPBL_RESOURCE_E2E_BASE_URL || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.port === "3000") {
    throw new Error("Content monitor browser fixtures require an explicit local, non-production port and JWT_SECRET matching OPENPBL_CONTENT_MONITOR_E2E_JWT_SECRET (or its mock default).");
  }
});

const courseId = "e2e-document-content-monitor";
const studentId = "e2e-content-student";
const now = "2026-10-25T03:00:00.000Z";
const initialText = "我的观察记录：在相同时段比较教室照明。";
const requirement = "比较相同条件下的实际记录，解释节能方案的适用条件，并给出自己的论证。";
const coreText = Array.from({ length: 10 }, (_, index) => `第${index + 1}组比较结论：根据各区域的照明时长、在场人数与自然采光记录，应先调整无人区域的照明，再连续观察一周并检查舒适度变化，最后说明这项方案适用的条件。`).join("\n");
const excerpt = coreText.split("\n")[0];

function reminder(): ContentMonitorEvent {
  return { id: "content-reminder-1", studentId, studentName: "林同学", createdAt: now, pastedCharacters: coreText.length,
    excerpt, requirementQuote: requirement, reason: "这段内容直接给出了任务所要求的分析与结论，建议补充来源和自己的判断。",
    status: "pending", contentState: "unknown", history: [{ at: now, actor: "system", action: "created" }] };
}

async function fixture(page: Page, role: "student" | "teacher", enabled = true, initialHtml = `<p>${initialText}</p>`) {
  const name = role === "teacher" ? "来源提醒验收教师" : "林同学";
  const roles = role === "student" ? ["student", "teacher"] as const : ["teacher"] as const;
  for (const tokenRole of roles) {
    const teacherId = role === "student" ? "other-class-teacher" : "content-monitor-teacher";
    const token = await new SignJWT({ role: tokenRole, sv: 1, displayName: tokenRole === "student" ? name : "验收教师", username: "content-monitor-fixture",
      ...(tokenRole === "student" ? { userId: studentId, studentName: name } : {}) })
      .setProtectedHeader({ alg: "HS256" }).setSubject(tokenRole === "student" ? studentId : teacherId)
      .setIssuer("openpbl").setAudience("openpbl-app").setIssuedAt().setExpirationTime("1h")
      .sign(new TextEncoder().encode(mockSecret));
    await page.context().addCookies([{ name: `openpbl_${tokenRole}`, value: token, url: baseURL }]);
  }
  const stages = DEFAULT_STAGES.map(stage => ({ ...stage }));
  let course: Course = {
    id: courseId, version: 1, stageVersion: 1, name: "校园照明证据实践", subject: "科学", grade: "七年级", hours: 1,
    summary: "", drivingQuestion: "怎样依据观察记录改进校园照明？", status: "teaching", stages, currentStageIndex: 2,
    students: [{ id: studentId, name: "林同学", joinedAt: now, stageProgress: {} }], groups: [], resources: [], activityLog: [],
    pblConfig: { ...DEFAULT_PBL_COURSE_CONFIG, makeArtifactMode: "document", documentPasteMonitoringEnabled: enabled },
    submissions: [{ id: "document-draft", courseId, studentId, studentName: "林同学", stageKey: "make", type: "document", title: "校园照明观察", status: "draft",
      content: initialHtml, version: 1, createdAt: now, updatedAt: now }],
    content: { pblOutline: "", knowledgePoints: [], lessonOutline: [], evaluationPlan: { dimensions: [], overallRubric: "" },
      stagePlan: { schemaVersion: 2, source: "resource-package", totalMinutes: 45, lessonCount: 1, minutesPerLesson: 45,
        projectTask: requirement, stages: RESOURCE_PACKAGE_STAGE_KEYS.map((key, index) => ({ key, title: stages[index]!.label,
          durationMin: [5, 10, 25, 3, 2][index]!, requirements: key === "make" ? requirement : "",
          outputs: key === "make" ? "形成有证据的照明改进方案。" : "", teacherActions: key === "make" ? "结合学生说明核实来源。" : "",
          aiActions: key === "make" ? "辅助整理已有观察记录。" : "" })),
        evaluationCriteria: "论证合理，记录真实。", reflectionQuestions: [], aiUsagePolicy: "AI 可辅助整理，核心分析需自己完成。" } },
    uiState: { classroomTiming: { schemaVersion: 1, status: "paused", sessionStartedAt: now, pausedAt: now, activeStageKey: "make", updatedAt: now,
      stages: stages.map((stage, index) => ({ stageKey: stage.key, label: stage.label, basePlannedSec: 600, adjustmentSec: 0, elapsedSec: 0, status: index === 2 ? "active" : "completed" })) } },
    createdAt: now, updatedAt: now,
  };
  const events: ContentMonitorEvent[] = role === "teacher" ? [{ ...reminder(), studentSource: "own-draft", studentExplanation: "这是我离线分析后写的草稿。", acknowledgedAt: now }] : [];
  const checks: ContentMonitorCheckInput[] = [];
  const writes: (ContentMonitorEventAction | ContentMonitorWithdrawAction)[] = [];
  const saved: ClassroomSubmission[] = [];
  const finalized: Array<{ submissionId: string; expectedVersion: number; requestId: string }> = [];
  const errors: string[] = [];
  const unknownRequests: string[] = [];
  const receipts = new Map<string, ContentMonitorReceipt>();
  const actionReceipts = createBrowserActionReceipts(courseId, now);
  const copyEvent = () => events[0] ? structuredClone(events[0]) : undefined;
  const reminderCounts = () => ({
    pendingCount: events.filter(event => event.status === "pending").length,
    reviewedCount: events.filter(event => event.status === "reviewed").length,
    dismissedCount: events.filter(event => event.status === "dismissed").length,
  });
  page.on("pageerror", error => errors.push(error.message));
  await page.routeWebSocket(/.*/, socket => {
    if (new URL(socket.url()).pathname.startsWith("/_next/")) { socket.connectToServer(); return; }
    socket.onMessage(message => {
      const input = JSON.parse(String(message));
      if (input.type === "subscribe") socket.send(JSON.stringify({ type: "subscribed", courseId: input.courseId }));
    });
  });
  await page.route("**/api/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    // Shared event routes prefer the teacher cookie unless callers specify a role.
    // The student's coexisting teacher session belongs to a different classroom.
    if (path.startsWith("/api/project-practice/content-monitor/events") && (request.headers()["x-openpbl-role"] ?? "teacher") !== role) {
      return json({ message: "当前教师没有该课堂的访问权限。" }, 403);
    }
    if (path === "/api/auth/me") return json({ user: { id: role === "student" ? studentId : "content-monitor-teacher", role, name, displayName: name } });
    if (path === "/api/courses") return json({ courses: [course], user: { role, name }, studentId, studentName: "林同学", ...(role === "student" ? { joinedCourseId: courseId } : {}), hydrated: true, updatedAt: now });
    if (path === `/api/courses/${courseId}/state`) return json({ course, eventCursor: "0" });
    if (path === `/api/courses/${courseId}/events`) return json({ events: [], nextCursor: "0", hasMore: false, courseVersion: course.version });
    if (path === `/api/courses/${courseId}/presence`) return json({ members: [], degraded: false });
    if (path === `/api/courses/${courseId}/projection`) return json({ courseVersion: course.version, resourceProjection: null, teacherResourceProjection: null });
    if (path === `/api/courses/${courseId}/project-practice/summary`) {
      return json({ courseId, stageIndex: course.currentStageIndex, stageVersion: course.stageVersion, generatedAt: now,
        rows: deriveProjectPracticeRows(course).map(row => projectPracticeSummaryRow(row, reminderCounts())) });
    }
    if (path === `/api/courses/${courseId}/actions`) {
      const body = request.postDataJSON();
      const previous = actionReceipts.lookup(body);
      if (previous) return json(previous.body, previous.status);
      const action = body.action;
      const submitted = action?.payload?.submission as ClassroomSubmission | undefined;
      let submissionVersion: number | undefined;
      if (submitted) {
        const current = course.submissions?.find(item => item.id === submitted.id);
        if (action.payload.expectedSubmissionVersion !== (current?.version ?? 0)) return json({ code: "DRAFT_VERSION_CONFLICT", message: "草稿版本已变化。" }, 409);
        submissionVersion = (current?.version ?? 0) + 1;
        const value = { ...submitted, version: submissionVersion };
        saved.push(value);
        course.submissions = [...(course.submissions ?? []).filter(item => item.id !== submitted.id), value];
      }
      if (action?.type === "UPDATE_COURSE") course = { ...course, ...action.payload.patch };
      if (action?.type === "SET_UI_STATE") course.uiState = { ...course.uiState, ...action.payload.patch };
      course.version = (course.version ?? 0) + 1;
      return json(actionReceipts.remember(body, { ok: true, courseVersion: course.version, ...(submissionVersion ? { submissionVersion } : {}), updatedAt: now }));
    }
    if (path === "/api/project-practice/content-monitor/checks") {
      if (request.method() === "POST") {
        const input = request.postDataJSON() as ContentMonitorCheckInput;
        checks.push(input);
        if (!receipts.has(input.requestId)) {
          if (!events.length) events.push({ ...reminder(), requiresDecision: true, requestId: input.requestId, undo: input.undo });
          receipts.set(input.requestId, { requestId: input.requestId, status: "flagged" });
        }
        return json({ ...receipts.get(input.requestId), event: copyEvent() });
      }
      const requestId = url.searchParams.get("requestId") ?? "";
      const result = receipts.get(requestId);
      return result ? json({ ...result, event: copyEvent() }) : json({ message: "未找到检测请求" }, 404);
    }
    if (path === "/api/project-practice/content-monitor/events") {
      // The personal list omits rich-text inverses. Refresh recovery fetches
      // the student's individual receipt only when they choose withdrawal.
      const listed = events.map(event => {
        const summary = { ...event };
        delete summary.undo;
        return summary;
      });
      return json({ events: listed, privateEventsComplete: true, pendingCount: reminderCounts().pendingCount, studentCounts: [{ studentId, ...reminderCounts() }] });
    }
    if (path === "/api/project-practice/content-monitor/events/content-reminder-1" && request.method() === "PATCH") {
      const input = request.postDataJSON() as ContentMonitorEventAction | ContentMonitorWithdrawAction;
      writes.push(input);
      const event = events[0];
      if (!event) return json({ message: "未找到记录" }, 404);
      if (input.action === "withdraw") {
        const draft = course.submissions?.find(item => item.id === input.submissionId);
        const original = draft?.content;
        const hash = (text: string) => createHash("sha256").update(text).digest("hex");
        if (!draft || !original || draft.version !== input.version || hash(original) !== input.contentHash || !event.undo?.length) {
          return json({ message: "待撤销的文稿与保存稿不一致" }, 409);
        }
        const content = applyDocumentPasteUndo(original, event.undo);
        if (content === null) return json({ message: "粘贴位置已变化" }, 409);
        draft.content = content;
        draft.version = input.version + 1;
        events.splice(0, 1);
        return json({ withdrawn: true, eventId: event.id, submissionId: input.submissionId, version: draft.version, contentHash: hash(content) });
      }
      if (input.action === "acknowledge") event.acknowledgedAt = new Date().toISOString();
      if (input.action === "explain") {
        event.studentSource = input.source; event.studentExplanation = input.explanation;
        event.acknowledgedAt = new Date().toISOString();
        delete event.requiresDecision; delete event.undo;
      }
      if (input.action === "review") event.status = input.status;
      event.history.push({ at: new Date().toISOString(), actor: role, action: input.action, ...(input.action === "review" ? { note: input.note } : {}) });
      return json({ event });
    }
    if (path === "/api/openmaic/classroom-preparation") return json({ success: false }, 404);
    if (path === "/api/ai-collaboration/document") return json({ messages: [], commentThreads: [], starters: [], conversations: [], requests: [], proactiveReviewEnabled: false });
    if (path === "/api/ai-collaboration/memory") return json({ memories: [], continuation: null });
    if (path === "/api/project-practice/submissions/finalize" && request.method() === "POST") {
      const body = request.postDataJSON();
      const draft = course.submissions?.find(submission => submission.id === body.submissionId);
      if (body.courseId !== courseId || body.studentId !== studentId || body.stageKey !== "make"
        || !draft || draft.studentId !== studentId || draft.version !== body.expectedVersion
        || !body.requestId || body.requestId !== request.headers()["x-request-id"]) {
        return json({ message: "提交的草稿或版本不匹配。" }, 409);
      }
      finalized.push(body);
      return json({ sequence: 1, submittedAt: now, downloadUrl: "/api/fixture-final-document" });
    }
    if (path === "/api/learning-events" && request.method() === "POST") {
      const receipt = browserLearningEventReceipt(request.postData(), Date.now()); return json(receipt.body, receipt.status);
    }
    if (["/api/ai-collaboration/events", `/api/courses/${courseId}/learning-events`].includes(path)) return json({ success: true });
    if (["/api/openmaic/server-providers", "/api/openmaic/provider-config", "/api/server-providers"].includes(path)) return json({ providers: [], models: [], success: true });
    if (path === `/api/platform/classroom-instances/${courseId}/process-evaluation`) return json({ participants: [], reports: [], jobs: [] });
    unknownRequests.push(`${request.method()} ${path}`);
    return json({ message: `No isolated content-monitor fixture for ${path}` }, 404);
  });
  return { checks, writes, events, saved, finalized, errors, unknownRequests, currentCourse: () => course };
}

async function openStudentDocument(page: Page) {
  await page.goto(`/student/ai-collaboration/${courseId}`);
  await expect(page.getByRole("button", { name: "保存", exact: true })).toBeVisible({ timeout: 30_000 });
}

async function pasteIntoPlate(page: Page, text: string) {
  const editor = page.locator('[data-slate-editor="true"][contenteditable="true"]').first();
  await expect(editor).toBeVisible();
  await editor.locator('[data-slate-node="element"]').filter({ visible: true }).last().click();
  await page.keyboard.press("ControlOrMeta+End");
  await editor.evaluate((element, value) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", value);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, text);
  await expect(editor).toContainText(text.split("\n")[0]);
  return editor;
}

async function expectFits(page: Page, dialog?: Locator) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(2);
  if (dialog) {
    const bounds = await dialog.boundingBox();
    const viewport = page.viewportSize()!;
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(-1);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width + 1);
    expect(bounds!.y).toBeGreaterThanOrEqual(-1);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height + 1);
  }
}

test("mock student: native Plate paste persists, reminder accepts explanation and does not repeat", async ({ page }, info) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 820, height: 1180 });
  const data = await fixture(page, "student");
  await openStudentDocument(page);
  await expect(page.getByRole("button", { name: "AI 协作检查已开启，查看说明" })).toBeVisible();
  const editor = await pasteIntoPlate(page, coreText);
  const dialog = page.getByRole("dialog", { name: "核对粘贴来源", exact: true });
  await expect(dialog).toBeVisible();
  expect(data.checks).toHaveLength(1);
  expect(data.checks[0].fragments.map(fragment => fragment.text).join("\n")).toBe(coreText);
  expect(data.checks[0].documentText).toContain(excerpt);
  await dialog.getByRole("combobox", { name: "内容来源", exact: true }).selectOption("own-draft");
  await dialog.getByLabel("补充说明（可选）", { exact: true }).fill("这是我离线完成后复制的观察分析，已保留原始记录。");
  await expectFits(page, dialog);
  await page.screenshot({ path: info.outputPath("mock-student-source-reminder.png"), fullPage: true });
  await dialog.getByRole("button", { name: "保存说明并继续", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => data.writes.filter(write => write.action === "explain").length).toBe(1);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => data.saved.some(submission => submission.content?.includes(excerpt))).toBe(true);
  await expect(page.locator('[data-slot="save-status"]')).toContainText("已保存");
  await expect(editor).toContainText(initialText);

  // A repeated browser paste is still inserted by Plate, but creates no second check.
  await pasteIntoPlate(page, coreText);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => data.saved.at(-1)?.content?.split(excerpt).length).toBe(3);
  expect(data.checks).toHaveLength(1);
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(page.locator('[data-slate-editor="true"]').first()).toContainText(excerpt);
  await expect(dialog).toBeHidden();
  expect(data.events).toHaveLength(1);
  expect(data.events[0].studentSource).toBe("own-draft");
  expect(data.writes.filter(write => write.action === "acknowledge")).toHaveLength(0);
  await expectFits(page);
  expect(data.errors).toEqual([]);
  expect(data.unknownRequests).toEqual([]);
});

for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 576 }, { width: 390, height: 844 }]) {
  test(`mock student: paste reminder shades the workspace header and editor toolbar at ${viewport.width}`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    const data = await fixture(page, "student");
    await openStudentDocument(page);
    await pasteIntoPlate(page, coreText);
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expectFits(page, dialog);
    const probes = await dialog.evaluate(element => {
      const topic = document.querySelector('[aria-label="查看完整选题方向与要求"]')!;
      const toolbar = document.querySelector('[data-document-workspace] [role="toolbar"]')!;
      const regions = [["topic", topic], ["toolbar", toolbar]] as const;
      const points = regions.map(([region, target]) => {
        const rect = target.getBoundingClientRect();
        return { region, x: Math.max(2, Math.round(rect.left + 4)), y: Math.round(rect.top + rect.height / 2) };
      });
      const samples = [...points, { region: "global header", x: 2, y: 2 },
        { region: "viewport bottom", x: innerWidth - 2, y: innerHeight - 2 }].map(({ region, x, y }) => {
        const hit = document.elementFromPoint(x, y);
        return { region, x, y, hitTag: hit?.tagName, hitsBackdrop: hit === element };
      });
      return { samples, modal: element.matches(":modal"), backdrop: getComputedStyle(element, "::backdrop").backgroundColor };
    });
    await page.screenshot({ path: info.outputPath("student-reminder.png") });
    const probeFile = info.outputPath("workspace-backdrop.json");
    await writeFile(probeFile, JSON.stringify(probes, null, 2));
    await info.attach("workspace-backdrop", { path: probeFile, contentType: "application/json" });
    expect(probes.modal).toBe(true);
    expect(probes.backdrop).not.toBe("rgba(0, 0, 0, 0)");
    for (const sample of probes.samples) {
      expect(sample.y, sample.region).toBeGreaterThan(0);
      expect(sample.y, sample.region).toBeLessThan(viewport.height);
      expect(sample.hitsBackdrop, sample.region).toBe(true);
    }
    await dialog.getByText("查看粘贴片段与任务要求", { exact: true }).click();
    await expect(dialog.getByText(requirement, { exact: true })).toBeVisible();
    await expect(dialog.getByText(excerpt, { exact: true })).toBeVisible();
    await expectFits(page, dialog);
    await page.keyboard.press("Escape");
    await page.mouse.click(2, 2);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "保存说明并继续" })).toBeDisabled();
    await dialog.getByRole("button", { name: "撤销本次粘贴", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('[data-slate-editor="true"]').first()).not.toContainText(excerpt);
    await page.reload();
    const editor = page.locator('[data-slate-editor="true"]').first();
    await expect(editor).toContainText(initialText);
    await expect(editor).not.toContainText(excerpt);
    await expect(dialog).toBeHidden();
    expect(data.writes.filter(write => write.action === "acknowledge")).toHaveLength(0);
    expect(data.unknownRequests).toEqual([]);
  });
}

test("mock student: disabled monitoring leaves mobile paste and saving available without checks", async ({ page }, info) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const data = await fixture(page, "student", false);
  await openStudentDocument(page);
  await pasteIntoPlate(page, coreText);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => data.saved.some(submission => submission.content?.includes(excerpt))).toBe(true);
  await expect(page.locator('[data-slot="save-status"]')).toContainText("已保存");
  await expect(page.getByRole("dialog", { name: "核对粘贴来源" })).toHaveCount(0);
  await expect(page.getByText(/教师已开启外部内容使用提醒/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "AI 协作检查已开启，查看说明" })).toHaveCount(0);
  expect(data.checks).toHaveLength(0);
  expect(data.events).toHaveLength(0);
  await expectFits(page);
  await page.screenshot({ path: info.outputPath("mock-student-monitor-off.png"), fullPage: true });
  expect(data.errors).toEqual([]);
  expect(data.unknownRequests).toEqual([]);
});

test("mock student: undo restores a formatted selection replaced by a multi-paragraph paste", async ({ page }) => {
  const data = await fixture(page, "student", true, `<p><strong>${initialText}</strong></p>`);
  await openStudentDocument(page);
  const editor = page.locator('[data-slate-editor="true"]').first();
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseURL });
  await page.bringToFront();
  await page.evaluate(async text => {
    const html = text.split("\n").map(line => `<p><em>${line}</em></p>`).join("");
    await navigator.clipboard.write([new ClipboardItem({
      "text/plain": new Blob([text], { type: "text/plain" }),
      "text/html": new Blob([html], { type: "text/html" }),
    })]);
  }, coreText);
  await editor.getByText(initialText).click();
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.press("Shift+End");
  expect(await page.evaluate(() => getSelection()?.toString())).toBe(initialText);
  await page.keyboard.press("ControlOrMeta+v");
  await expect(editor).toContainText(excerpt);
  const dialog = page.getByRole("dialog", { name: "核对粘贴来源" });
  await expect(dialog).toBeVisible();
  await expect(editor).not.toContainText(initialText);
  expect(data.checks[0].undo?.length).toBe(1);
  await dialog.getByRole("button", { name: "撤销本次粘贴" }).click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(editor).toHaveText(initialText);
  await expect(editor.locator("strong, b")).toContainText(initialText);
  expect(data.unknownRequests).toEqual([]);
});

test("mock student: a first paste into an empty draft can be withdrawn after refresh", async ({ page }) => {
  const data = await fixture(page, "student", true, "<p></p>");
  await openStudentDocument(page);
  const editor = await pasteIntoPlate(page, coreText);
  const dialog = page.getByRole("dialog", { name: "核对粘贴来源" });
  await expect(dialog).toBeVisible();
  expect(data.checks[0].undo?.length).toBe(1);
  await page.reload();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "撤销本次粘贴" }).click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(editor).toBeVisible();
  await expect(editor).not.toContainText(excerpt);
  expect(data.events).toHaveLength(0);
  expect(data.unknownRequests).toEqual([]);
});

for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 576 }, { width: 390, height: 844 }, { width: 320, height: 568 }]) {
  test(`mock student: monitor explanation wraps cleanly and matches on hover and click at ${viewport.width}`, async ({ page }, info) => {
    test.setTimeout(60_000);
    await page.setViewportSize(viewport);
    const data = await fixture(page, "student");
    await openStudentDocument(page);
    const status = page.getByRole("button", { name: "AI 协作检查已开启，查看说明", exact: true });
    await expect(status).toBeVisible();

    const checkPanel = async (panel: Locator) => {
      await expect(panel).toBeVisible();
      await expect(panel.getByText("检查范围", { exact: true })).toBeVisible();
      await expect(panel.getByText("不自动扣分", { exact: true })).toBeVisible();
      await expect(panel.getByText("不影响编辑和提交", { exact: true })).toBeVisible();
      const conclusion = panel.getByText("不代表内容由 AI 生成。", { exact: true });
      await expect(conclusion).toBeVisible();
      expect(await conclusion.evaluate(element => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return range.getClientRects().length;
      })).toBe(1);
      await expectFits(page, panel);
      return panel.evaluate(element => {
        const style = getComputedStyle(element);
        return { width: element.getBoundingClientRect().width, radius: style.borderRadius, border: style.border, shadow: style.boxShadow, text: element.textContent };
      });
    };

    let hoverAppearance: Awaited<ReturnType<typeof checkPanel>> | undefined;
    if (viewport.width > 600) {
      await status.hover();
      const tooltip = page.getByRole("tooltip");
      hoverAppearance = await checkPanel(tooltip);
      await page.screenshot({ path: info.outputPath("monitor-hover.png"), fullPage: true });
    }
    await status.click();
    const explanation = page.getByRole("dialog", { name: "AI 协作检查说明", exact: true });
    const clickAppearance = await checkPanel(explanation);
    if (hoverAppearance) expect(clickAppearance).toEqual(hoverAppearance);
    await expect(page.getByRole("tooltip")).toBeHidden();
    await page.screenshot({ path: info.outputPath("monitor-click.png"), fullPage: true });
    await explanation.screenshot({ path: info.outputPath("monitor-card.png") });
    await page.keyboard.press("Escape");
    await expect(explanation).toBeHidden();
    await expect(page.getByRole("tooltip")).toBeHidden();
    await expect(status).toBeFocused();
    expect(data.checks).toHaveLength(0);
    expect(data.errors).toEqual([]);
    expect(data.unknownRequests).toEqual([]);
  });
}

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test(`mock student: compact header explanation and submission of the saved document at ${viewport.width}`, async ({ page }, info) => {
    test.setTimeout(60_000);
    await page.setViewportSize(viewport);
    const data = await fixture(page, "student");
    await openStudentDocument(page);
    const status = page.getByRole("button", { name: "AI 协作检查已开启，查看说明", exact: true });
    await expect(status).toBeVisible();
    expect((await status.boundingBox())!.y).toBeLessThan(64);
    await expect(page.locator('[data-document-workspace]').getByText(/教师已开启外部内容使用提醒/)).toHaveCount(0);
    if (viewport.width > 600) {
      await status.hover();
      await expect(page.getByRole("tooltip")).toContainText("提醒需人工核实");
    }
    await status.click();
    const explanation = page.getByRole("dialog", { name: "AI 协作检查说明", exact: true });
    await expect(explanation).toContainText("不自动扣分");
    await expectFits(page, explanation);
    await page.screenshot({ path: info.outputPath("compact-monitor-explanation.png"), fullPage: true });
    await page.keyboard.press("Escape");
    await expect(explanation).toBeHidden();
    await expect(page.getByRole("tooltip")).toBeHidden();

    await page.getByRole("button", { name: "提交作品", exact: true }).click();
    await expect.poll(() => data.finalized.length).toBe(1);
    expect(data.finalized[0]).toMatchObject({ submissionId: "document-draft", expectedVersion: 1 });
    await expect(page.getByRole("link", { name: "下载第 1 版 Word", exact: true })).toBeVisible();
    expect(data.checks).toHaveLength(0);
    expect(data.errors).toEqual([]);
    expect(data.unknownRequests).toEqual([]);
  });
}

for (const viewport of [{ width: 820, height: 1180 }, { width: 390, height: 844 }]) {
  test(`mock teacher: review, historical records after disabling, private projection ${viewport.width}`, async ({ page }, info) => {
    test.setTimeout(60_000);
    await page.setViewportSize(viewport);
    const data = await fixture(page, "teacher");
    await page.goto(`/teacher/teach/${courseId}/classroom`);
    await expect(page.getByRole("button", { name: /外部内容提醒/ })).toHaveCount(0);
    const footer = page.locator('footer[aria-label="课堂操作栏"]');
    await footer.getByRole("button", { name: "班级学情", exact: true }).click();
    await page.getByRole("tab", { name: "AI 协作", exact: true }).click();
    const student = page.getByRole("list", { name: "学生协作列表" }).locator(`[data-student-id="${studentId}"]`);
    await student.getByRole("button", { name: "外部待核实 1", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "林同学 · AI 协作", exact: true });
    await expect(dialog.getByText("这是我离线分析后写的草稿。", { exact: false })).toBeVisible();
    await dialog.getByText("查看核实片段与提醒依据", { exact: true }).click();
    await expect(dialog.getByText(excerpt, { exact: true })).toBeVisible();
    await expect(dialog.getByText(/尚未核对保存稿/)).toBeVisible();
    await dialog.getByLabel("核实备注（可选）", { exact: true }).fill("已查看学生原始草稿和记录，排除此条提醒。");
    await expectFits(page, dialog);
    await page.screenshot({ path: info.outputPath("mock-teacher-source-evidence.png"), fullPage: true });
    await dialog.getByRole("button", { name: "排除这条提醒", exact: true }).click();
    await expect(dialog.getByText("当前筛选下暂无提醒记录。", { exact: true })).toBeVisible();
    await dialog.getByRole("combobox", { name: "核实状态", exact: true }).selectOption("all");
    await expect(dialog.getByRole("heading", { name: "林同学 · 已排除", exact: true })).toBeVisible();
    await dialog.getByRole("switch", { name: "本场课堂开启外部核心内容使用提醒", exact: true }).uncheck();
    await expect(dialog.getByText("本场课堂设置已保存。", { exact: true })).toBeVisible();
    expect(data.currentCourse().pblConfig?.documentPasteMonitoringEnabled).toBe(false);
    await dialog.getByRole("button", { name: "刷新记录", exact: true }).click();
    await expect(dialog.getByRole("heading", { name: "林同学 · 已排除", exact: true })).toBeVisible();
    await expect(dialog.getByText("已查看学生原始草稿和记录，排除此条提醒。", { exact: false })).toBeVisible();
    expect(data.writes.filter(write => write.action === "review")).toHaveLength(1);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await footer.getByRole("button", { name: "授课展示", exact: true }).click();
    await expect(page.getByRole("button", { name: /外部内容提醒/ })).toHaveCount(0);
    await expect(page.getByText(excerpt, { exact: true })).toHaveCount(0);
    await expect(page.getByText(/这是我离线分析后写的草稿/)).toHaveCount(0);
    await expectFits(page);
    await page.screenshot({ path: info.outputPath("mock-teacher-private-projection.png"), fullPage: true });
    expect(data.errors).toEqual([]);
    expect(data.unknownRequests).toEqual([]);
  });
}
