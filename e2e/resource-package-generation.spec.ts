import { workspaceReminderFixture } from "../scripts/lib/workspace-reminder-fixture.mjs";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { SignJWT } from "jose";
import { readFileSync } from "node:fs";
import JSZip from "jszip";
import { authCookieName, authTokenAudience, isSecureCookieDeployment } from "../src/lib/auth/deployment";
import { plainMarkdownSkillPackageFixture, skillPackageFixture } from "../src/lib/resource-package/__fixtures__/skill-package";
import { readMarkdown } from "../src/lib/resource-package/parser";
import { parseSkillResourcePackageDraft } from "../src/lib/resource-package/skill-parser";
import { DEFAULT_STAGES, type Course } from "../src/lib/session/types";
import { emptyResourcePackageDraft, type CourseResourcePackage, type ResourcePackageDraft, type ResourcePackageJobSnapshot } from "../src/lib/resource-package/types";

const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL || "http://localhost:3000";
test.use({ baseURL });
const courseId = "e2e-resource-package";
const uploadId = "ab010000-1111-4111-8111-111111111111";
const fixedTime = "2026-09-12T00:00:00.000Z";

function courseFixture(): Course {
  return {
    id: courseId, version: 1, name: "待确认的教学资源包课堂", subject: "人工智能", grade: "本科一年级", hours: 3,
    summary: "", drivingQuestion: "", status: "draft", stages: DEFAULT_STAGES.map((stage) => ({ ...stage })), currentStageIndex: 0,
    students: [], resources: [], groups: [], inviteCode: "E2EPKG", createdAt: fixedTime, updatedAt: fixedTime,
    content: { pblOutline: "", knowledgePoints: [], lessonOutline: [], teachingOutline: [], evaluationPlan: { dimensions: [], overallRubric: "" } },
  } as Course;
}

function packageFixture(): CourseResourcePackage {
  const draft = emptyResourcePackageDraft();
  return {
    schemaVersion: 2, id: "resource-package-1", revision: 1,
    source: { id: uploadId, fileName: "中小学人工智能教育的教学理论与方法-完整资源包.zip", url: `/api/uploads/${uploadId}` }, documents: {},
    draft: {
      ...draft, parsingVersion: 2, courseName: "中小学人工智能教育的教学理论与方法", subject: "人工智能教育", grade: "本科一年级", drivingQuestion: "",
      learningObjectives: ["比较不同学习理论及其教学适用条件", "以学习证据评价人工智能教学活动"],
      expectedOutcome: "一份面向中小学生的人工智能课程教案，以及说明设计依据的个人汇报。",
      lessonCount: 3, minutesPerLesson: 45, totalMinutes: 135,
      knowledgePoints: ["学习理论", "教学目标", "教学方法", "教学活动", "学习评价", "人工智能教学实践"].map((name) => ({ name, description: `${name}的核心概念、适用边界与教学案例`, subPoints: ["基本概念", "案例分析"] })),
      stages: draft.stages.map((stage, index) => ({ ...stage, durationMin: [15, 30, 60, 20, 10][index], requirements: "依据学习理论设计活动，以学生可观察的学习证据检验设计。", outputs: index === 2 ? "提交个人教案与设计依据" : "记录自己的学习证据", teacherActions: "提供必要的反馈", aiActions: "支持比较方案，核心判断由学生完成" })),
      evaluationCriteria: "目标与学习活动一致，教学理论运用正确，评价依据可核查。",
      reflectionQuestions: ["哪次修改让你的活动更适合学习者？", "你怎样验证 AI 伙伴建议的可靠性？"],
      finalDeliverables: [{ id: 'final', name: '个人终稿', format: 'document', requirements: '完整教案及10页PPT，标注图片来源', required: true }],
      reflectionQuestionSet: { id: 'questions', version: 1, questions: [{ id: 'reflection-1', prompt: '哪次修改让你的活动更适合学习者？', required: true }] },
      evaluationRubric: { id: 'rubric', version: 1, sourceWeights: { teacher: 60, ai: 40 }, dimensions: [{ id: 'theory', name: '理论适切性', description: '理论能够支持教学目标', weight: 30 }, { id: 'activity', name: '活动可行性', description: '活动具体可操作', weight: 40 }, { id: 'presentation', name: '呈现质量', description: '结构清楚、视觉规范', weight: 20 }, { id: 'collaboration', name: 'AI协作', description: '保留学生主体判断', weight: 10 }] },
    },
  };
}

async function mockGeneration(page: Page, withConflicts = false, startAtEntry = false, initialPackage?: CourseResourcePackage) {
  const course = courseFixture();
  const unexpected: string[] = [];
  const pageErrors: string[] = [];
  const observedRequests: string[] = [];
  const writes: Array<{ path: string; body: unknown }> = [];
  let pack = initialPackage ?? packageFixture();
  if (withConflicts) pack = { ...pack, conflictVersion: 'issues-v1', conflicts: [{ id: 'real-groups', kind: 'organization', summary: '教案要求真人分组', reason: '本课堂采用个人与 AI 伙伴协作', suggestion: '全员提交个人作品，教师选择现场汇报学生', evidence: [{ documentRole: 'lessonPlan', locator: '第5段', quote: '建议每组约5人' }] }] };
  let packageJob: ResourcePackageJobSnapshot | null = null;
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") pageErrors.push(message.text()); });
  const secret = process.env.OPENPBL_E2E_JWT_SECRET_FILE
    ? readFileSync(process.env.OPENPBL_E2E_JWT_SECRET_FILE, "utf8").trim()
    : process.env.JWT_SECRET;
  if (secret && secret.length >= 32) {
    const token = await new SignJWT({ role: "teacher", sv: 1, username: "e2e-package", displayName: "资源包验收教师" })
      .setProtectedHeader({ alg: "HS256" }).setSubject("e2e-package-teacher").setIssuer("openpbl").setAudience(authTokenAudience()).setIssuedAt().setExpirationTime("1h").sign(new TextEncoder().encode(secret));
    await page.context().addCookies([{ name: authCookieName("teacher"), value: token, domain: new URL(baseURL).hostname, path: "/", secure: isSecureCookieDeployment(), httpOnly: true, sameSite: "Lax" }]);
  }
  await page.routeWebSocket((url) => !url.pathname.includes("_next"), (socket) => {
    socket.onMessage((message) => {
      try {
        const payload = JSON.parse(String(message)) as { type?: string; courseId?: string };
        if (payload.type === "subscribe") socket.send(JSON.stringify({ type: "subscribed", courseId: payload.courseId }));
      } catch { /* Ignore dev HMR sockets and keep all sockets isolated. */ }
    });
  });
  // Every application endpoint is intercepted: this suite cannot write to the database.
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    observedRequests.push(`${request.method()} ${path}`);
    const json = (value: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(value) });
    if (path === "/api/uploads") {
      expect(request.method()).toBe("POST");
      const multipart = request.postDataBuffer()?.toString("utf8") || "";
      expect(multipart).toContain('name="purpose"\r\n\r\ncourse-resource-package');
      expect(multipart).toContain('name="courseId"\r\n\r\ne2e-resource-package');
      writes.push({ path, body: { purpose: "course-resource-package" } });
      return json({ id: uploadId, fileName: pack.source.fileName });
    }
    const body = request.method() === "GET" ? {} : request.postDataJSON() ?? {};
    if (request.method() !== "GET") writes.push({ path, body });
    if (request.method() === "GET" && path === workspaceReminderFixture.path) return json(workspaceReminderFixture.empty);
    if (path === "/api/auth/me") return json({ user: { id: "e2e-package-teacher", role: "teacher", name: "资源包验收教师", displayName: "资源包验收教师" } });
    if (path === "/api/textbooks") return json({ textbooks: [] });
    if (path === "/api/textbooks/recommendations") return json({ items: [], related: false });
    if (path === "/api/courses") return json({ courses: [course], user: { role: "teacher", name: "资源包验收教师" }, hydrated: true, updatedAt: fixedTime });
    if (path === `/api/courses/${courseId}/state`) return json({ course, eventCursor: "0" });
    if (path === `/api/courses/${courseId}/events`) return json({ events: [], nextCursor: "0", hasMore: false, courseVersion: 1 });
    if (path === `/api/courses/${courseId}/presence`) return json({ members: [], degraded: false });
    if (path === `/api/courses/${courseId}/resource-package`) {
      if (request.method() === "POST") {
        expect(body).toEqual({ uploadId });
        packageJob = { id: "package-job-1", status: "running", progress: 35, message: "正在读取知识点与教案并转换启动课件" };
      } else if (request.method() === "PATCH") {
        expect(body.revision).toBe(pack.revision);
        if (body.action === 'adapt') {
          expect(body.conflictVersion).toBe(pack.conflictVersion);
          pack = { ...pack, draft: body.draft, adaptation: { schemaVersion: 1, conflictVersion: pack.conflictVersion!, sourceRevision: pack.revision, draftSignature: 'fixture-signature', authorizedBy: 'e2e-package-teacher', authorizedAt: fixedTime, changes: ['真人分组已适配为个人与 AI 伙伴协作'] } } as CourseResourcePackage;
          packageJob = { id: 'package-job-1', status: 'ready', progress: 100, message: '授课副本转换完成，请确认', package: pack };
          course.content.resourcePackage = pack;
          return json({ job: packageJob });
        }
        expect(body.action).toBe("confirm");
        pack = { ...pack, revision: pack.revision + 1, draft: body.draft as ResourcePackageDraft, confirmedAt: fixedTime };
        packageJob = { id: "package-job-1", status: "ready", progress: 100, message: "教学要求已确认", package: pack };
      } else if (packageJob?.status === "running") {
        packageJob = { id: "package-job-1", status: withConflicts && !pack.adaptation ? "blocked" : "ready", progress: 100, message: "已识别六类知识、135 分钟教案与项目启动 PPT", package: pack };
      }
      if (packageJob?.package) course.content.resourcePackage = packageJob.package;
      return json({ job: packageJob });
    }
    if (path === `/api/courses/${courseId}/collaborative-preparation`) return json({ session: null });
    if (path === `/api/courses/${courseId}/design-generation`) return json({ backgroundEnabled: true, job: null });
    unexpected.push(`${request.method()} ${path}`);
    return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "No fixture for this endpoint" }) });
  });
  if (!startAtEntry) await page.addInitScript((id) => {
    const seeded = `e2e:resource-package-mode-seeded:${id}`;
    if (sessionStorage.getItem(seeded)) return;
    localStorage.setItem(`openpbl:preparation-mode:v1:e2e-package-teacher:${encodeURIComponent(id)}`, 'resource-package');
    sessionStorage.setItem(seeded, 'true');
  }, courseId);
  await page.goto(`/teacher/prepare/${courseId}/verify`, { waitUntil: "domcontentloaded" });
  if (startAtEntry) {
    await expect(page.getByRole("textbox", { name: "课程想法", exact: true })).toBeEnabled();
    await expect(page.getByLabel("上传课堂资源包")).toHaveCount(0);
    return { writes, unexpected, pageErrors };
  }
  await expect(page.getByRole("button", { name: "返回协同备课", exact: true })).toBeEnabled();
  await expect(page.getByRole("heading", { name: "上传课程资源包" })).toBeVisible({ timeout: 30_000 }).catch(async (cause) => {
    throw new Error(`${String(cause)}\nBrowser errors: ${JSON.stringify(pageErrors)}\nAPI requests: ${JSON.stringify(observedRequests)}\nUnexpected API requests: ${JSON.stringify(unexpected)}\nPage: ${(await page.locator("body").innerText()).slice(0, 3000)}`);
  });
  return { writes, unexpected, pageErrors };
}

async function assertNoHorizontalOverflow(page: Page) {
  const size = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, content: document.documentElement.scrollWidth }));
  expect(size.content).toBeLessThanOrEqual(size.viewport + 1);
}

for (const viewport of [{ width: 1366, height: 768 }, { width: 1024, height: 576 }, { width: 390, height: 844 }]) {
  test(`saved generation workspace design interruption ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const fixture = await mockGeneration(page);
    let queue = false;
    const mutations: string[] = [];
    await page.route(`**/api/courses/${courseId}/design-generation`, route => {
      if (route.request().method() !== 'GET') mutations.push(route.request().method());
      return route.fulfill({ json: { backgroundEnabled: true, job: {
        id: 'saved-design', version: 3, status: 'failed', step: 'knowledgePoints', progress: 35,
        message: 'PRIVATE_ERROR', error: 'PRIVATE_ERROR', trace: [], requestPreview: { teacherBrief: '用两个样本比较分类方法' },
        recovery: queue ? { available: true, action: 'recover', notice: 'queue' }
          : { available: true, action: 'recover', reason: 'PRIVATE_ERROR', strategy: 'targeted-repair' },
      } } });
    });
    await page.reload();
    const toolbar = page.getByTestId('quick-generation-command-bar');
    await expect(toolbar.getByRole('heading', { name: '课程生成未完成' })).toBeVisible();
    await expect(toolbar.getByRole('alert')).toHaveText('课程生成异常中断，已保存当前进度，请联系管理员处理。');
    await expect(page.getByText('用两个样本比较分类方法', { exact: true })).toBeVisible();
    await expect(page.getByText(/PRIVATE_ERROR|等待重试|恢复生成|继续生成|检查 AI 服务配置/)).toHaveCount(0);
    await expect(toolbar.getByRole('button', { name: '返回备课' })).toBeInViewport();
    await assertNoHorizontalOverflow(page);
    queue = true;
    await page.reload();
    await expect(toolbar.getByRole('button', { name: '继续生成' })).toBeInViewport();
    await expect(toolbar.getByRole('alert')).toContainText('排队超时');
    await assertNoHorizontalOverflow(page);
    expect(mutations).toEqual([]);
    expect(fixture.writes).toEqual([]);
    expect(fixture.unexpected).toEqual([]);
    expect(fixture.pageErrors).toEqual([]);
  });

  for (const disconnected of [false, true]) {
    test(`saved generation workspace ${disconnected ? 'connection recovery' : 'failed task'} ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const fixture = await mockGeneration(page);
      let reads = 0;
      let unavailable = disconnected;
      const mutations: string[] = [];
      await page.route(`**/api/courses/${courseId}/design-generation`, async route => {
        if (route.request().method() !== 'GET') {
          mutations.push(route.request().method());
          return route.fulfill({ status: 405, json: { error: 'No generation write is authorized by this fixture' } });
        }
        return route.fulfill({ json: { backgroundEnabled: true, job: {
          id: 'saved-design', status: 'completed', step: 'lessonOutline', progress: 100,
          message: '课程设计已保存', reviewStatus: 'approved',
          trace: [{ step: 'lessonOutline', status: 'completed', message: '课程定位已保存', artifacts: [
            { id: 'saved-facts', kind: 'facts', eyebrow: '课程定位', title: '已确认教学要求',
              summary: '保留已确认的目标与课时', accent: 'blue', items: [
                { label: '教学目标', value: '根据证据比较教学方法' },
                ...Array.from({ length: 18 }, (_, index) => ({ label: `教学要求 ${index + 1}`, value: `保留第 ${index + 1} 项已确认的教学要求与证据。` })),
              ] },
          ] }],
        } } });
      });
      await page.route(`**/api/courses/${courseId}/generation`, async route => {
        if (route.request().method() !== 'GET') {
          mutations.push(route.request().method());
          return route.fulfill({ status: 405, json: { error: 'No generation write is authorized by this fixture' } });
        }
        reads++;
        if (unavailable && reads > 1) return route.fulfill({ status: 503, json: { error: '进度读取暂时不可用' } });
        return route.fulfill({ json: { backgroundEnabled: true, job: {
          id: 'saved-pages', status: disconnected ? 'running' : 'failed', step: 'generating_scenes',
          progress: 75, scenesGenerated: 3, totalScenes: 4, activePages: [], events: [],
          message: '已保存 3 页，正在处理剩余页面', error: disconnected ? null : '剩余页面需要恢复',
          estimatedRemainingSeconds: 60, requestPreview: { sceneOutlines: [] },
          recovery: { available: true, action: 'recover', reason: '保留已完成页面，从失败位置继续' },
          preview: { classroomId: 'saved-preview', scenesCount: 3 },
        } } });
      });
      await page.route('**/api/openmaic/classroom**', async route => {
        expect(route.request().method()).toBe('GET');
        return route.fulfill({ json: { success: true, classroom: {
          stage: { id: 'saved-preview', name: '已保存课件', createdAt: 1, updatedAt: 1 },
          scenes: [1, 2, 3].map(index => ({ id: `saved-page-${index}`, outlineId: `saved-outline-${index}`,
            stageId: 'saved-preview', type: 'slide', title: `已保存第 ${index} 页`, order: index - 1,
            audience: 'student', stageKey: 'ai-learning', actions: [],
            content: { type: 'slide', canvas: { id: `canvas-${index}`, viewportSize: 1000, viewportRatio: 0.5625,
              theme: { backgroundColor: '#ffffff', fontName: 'Noto Sans SC', fontColor: '#29394f', themeColors: ['#003da5'] },
              background: { type: 'solid', color: '#ffffff' },
              elements: [{ id: `text-${index}`, type: 'text', left: 48, top: 80, width: 880, height: 240, rotate: 0,
                content: `<p style="font-size:32px">已保存内容 ${index}：比较方案前先核对证据。</p>`,
                defaultFontName: 'Noto Sans SC', defaultColor: '#29394f' }] } },
          })),
        } } });
      });
      await page.route('**/api/knowledge-lecture/settings', route => route.fulfill({ json: { settings: { ttsProviderId: 'browser' } } }));
      await page.route(/\/api\/[^?]*providers/, route => route.fulfill({ json: { providers: {}, tts: {}, asr: {}, pdf: {}, image: {}, video: {}, webSearch: {} } }));
      await page.route(`**/api/courses/${courseId}/lecture-chat**`, route => {
        expect(route.request().method()).toBe('GET');
        const query = new URL(route.request().url()).searchParams;
        expect(query.get('teacherPreview')).toBe('true');
        return route.fulfill({ json: { thread: { id: 'saved-preview-chat',
          page: { classroomId: 'saved-preview', sceneId: query.get('sceneId') },
          pageTitle: '已保存课件', messages: [] }, requests: [], writable: true } });
      });
      await page.reload();
      const preview = page.getByRole('button', { name: '预览已生成 3 页', exact: true });
      await expect(preview).toBeEnabled();
      await preview.scrollIntoViewIfNeeded();
      await expect(preview).toBeInViewport();
      if (disconnected) {
        const syncNotice = page.getByRole('status').filter({ hasText: '暂时无法同步生成进度' });
        await expect(syncNotice).toBeVisible({ timeout: 15_000 });
        await expect(page.getByRole('button', { name: /恢复生成|继续生成/ })).toHaveCount(0);
        unavailable = false;
        await syncNotice.getByRole('button', { name: '重新同步', exact: true }).click();
        await expect(syncNotice).toHaveCount(0);
      } else {
        await expect(page.getByRole('heading', { name: '课程生成未完成', exact: true })).toBeVisible();
        await expect(page.getByRole('alert').filter({ hasText: '课程生成异常中断，已保存当前进度，请联系管理员处理。' })).toBeInViewport();
        await expect(page.getByRole('button', { name: /恢复生成|继续生成|重试/ })).toHaveCount(0);
        await expect(page.getByText('剩余页面需要恢复', { exact: true })).toHaveCount(0);
      }
      const navigation = page.getByRole('navigation', { name: '生成记录', exact: true });
      await navigation.getByRole('button', { name: /已确认教学要求/ }).click();
      await expect(page.getByRole('heading', { name: '已确认教学要求', exact: true })).toBeVisible();
      const content = page.getByTestId('quick-generation-card-content');
      await expect(content).toHaveCSS('overflow-y', 'visible');
      await content.getByText('保留第 18 项已确认的教学要求与证据。', { exact: true }).scrollIntoViewIfNeeded();
      await expect(content.getByText('保留第 18 项已确认的教学要求与证据。', { exact: true })).toBeInViewport();
      await expect(preview).toBeEnabled();
      await preview.click();
      const player = page.locator('[data-stage-host-mode="teacher-preview"]');
      await expect(player).toBeVisible();
      await expect(player.getByText('已保存内容 1：比较方案前先核对证据。', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: '返回生成进度', exact: true }).click();
      await expect(player).toHaveCount(0);
      await assertNoHorizontalOverflow(page);
      const canvas = page.getByTestId('quick-generation-command-bar').locator('..').locator('..');
      expect(await canvas.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      await page.screenshot({ path: info.outputPath('saved-generation-workspace.png'), animations: 'disabled' });
      expect(mutations).toEqual([]);
      expect(fixture.writes).toEqual([]);
      expect(fixture.unexpected).toEqual([]);
      expect(fixture.pageErrors.filter(message => !disconnected || !message.includes('503 (Service Unavailable)'))).toEqual([]);
    });
  }
}

for (const viewport of [
  { width: 2560, height: 1440 },
  { width: 1920, height: 1080 },
  { width: 1366, height: 768 },
  { width: 1024, height: 576 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
]) {
  test(`generation keeps each stage on one card at ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const fixture = await mockGeneration(page);
    const title = '比较两种方案并说明适用条件';
    const outlines = Array.from({ length: 16 }, (_, index) => ({
      id: `scene-${index + 1}`,
      type: index < 11 ? 'slide' : index < 15 ? 'interactive' : 'quiz',
      title: index < 15 ? `第 ${index + 1} 页：依据案例识别条件与证据` : title,
      estimatedDuration: 60,
    } as const));
    const startedAt = new Date(Date.now() - 65_000).toISOString();
    await page.route(`**/api/courses/${courseId}/design-generation`, async route => {
      expect(route.request().method()).toBe('GET');
      return route.fulfill({ json: { backgroundEnabled: true, job: {
        id: 'layout-design', status: 'completed', step: 'lessonOutline', startedAt, progress: 100, reviewStatus: 'approved',
        trace: [{ artifacts: [
          { id: 'layout-outline', kind: 'pages', accent: 'green', eyebrow: '课程大纲', title: '已规划 16 个页面',
            summary: '讲解、互动练习与检测按知识小节组织。',
            items: outlines.map(scene => ({ label: { slide: '知识讲解', interactive: '互动练习', quiz: '学习检测' }[scene.type],
              value: scene.title, meta: '1 分钟' })) },
        ] }],
      } } });
    });
    await page.route(`**/api/courses/${courseId}/generation`, async route => {
      expect(route.request().method()).toBe('GET');
      return route.fulfill({ json: { backgroundEnabled: true, job: {
        id: 'layout-content', status: 'running', step: 'generating_scenes', progress: 40,
        startedAt: new Date(Date.parse(startedAt) + 64_000).toISOString(),
        message: '正在制作课堂页面', scenesGenerated: 3, totalScenes: 16, events: [],
        requestPreview: { sceneOutlines: outlines },
        stageProgress: ['content', 'narration', 'actions', 'assembling'].map(stage => ({
          stage, total: stage === 'narration' ? 15 : 16, completedPages: [1, 2, 3],
          activePages: stage === 'content' ? [{ index: 4, title: outlines[3].title, retryCount: 1 }] : [],
          failedPages: stage === 'actions' ? [{ index: 5, title: outlines[4].title }] : [],
        })),
      } } });
    });
    await page.reload();
    const toolbar = page.getByTestId('quick-generation-command-bar');
    const status = toolbar.getByRole('region', { name: '课程生成状态' });
    const card = page.getByTestId('quick-generation-main-card-stage');
    const front = card.getByRole('article').locator('..');
    const content = card.getByTestId('quick-generation-card-content');
    const records = page.getByRole('navigation', { name: '生成记录', exact: true });
    const currentRecord = records.getByRole('button', { name: '正在制作课堂页面', exact: true });
    const workspace = toolbar.locator('..').locator('..');
    await expect(status.getByRole('progressbar', { name: '课程生成总进度' })).toHaveAttribute('aria-valuenow', '77');
    await expect(status.getByText('77%', { exact: true })).toBeVisible();
    await expect(status.getByText(/^已用时 1 分/)).toBeVisible();
    expect(await status.evaluate(element => element.getBoundingClientRect().height)).toBeLessThanOrEqual(30);
    await expect(toolbar.getByText('正在生成课程', { exact: true })).toHaveCount(0);
    await expect(card.getByText(/^\d+ \/ \d+$/)).toHaveCount(0);
    await expect(card.getByRole('heading', { name: '正在制作课堂页面' })).toBeVisible();
    await expect(records.getByRole('button').first()).toHaveAccessibleName('已规划 16 个页面');
    await expect(currentRecord).toHaveAttribute('aria-current', 'step');
    await expect(currentRecord).toHaveAttribute('data-latest', 'true');
    await expect(currentRecord.getByText('最新进展')).toBeVisible();
    await expect(content).toHaveCSS('overflow-y', 'visible');
    await expect(content.getByText('第 5 页', { exact: true })).toBeVisible();
    await expect(content.getByText('制作总览', { exact: true })).toBeVisible();
    await expect(content.getByText(/正文与视觉排布在同一阶段完成|按知识小节统一组织讲授|绑定讲稿、媒体与教学工具|校验页面并写入课堂/)).toHaveCount(0);
    if (viewport.width >= 1024) {
      const { x, y, width, height } = (await card.getByRole('article').boundingBox())!;
      const directory = (await records.boundingBox())!;
      const toolbarBounds = (await toolbar.boundingBox())!;
      const spaceAbove = y - toolbarBounds.y - toolbarBounds.height;
      const spaceBelow = viewport.height - y - height;
      expect(width).toBeGreaterThanOrEqual(viewport.width >= 1366 ? 940 : 640);
      expect(width).toBeLessThanOrEqual(1000);
      expect(width / height).toBeGreaterThanOrEqual(1.4);
      expect(width / height).toBeLessThanOrEqual(1.65);
      expect(spaceBelow).toBeGreaterThanOrEqual(16);
      expect(Math.abs(spaceBelow - spaceAbove)).toBeLessThanOrEqual(36);
      expect(x - directory.x - directory.width).toBeGreaterThanOrEqual(74);
    }
    await page.screenshot({ path: info.outputPath('generation-stage-card.png'), animations: 'disabled' });
    const lastPhase = content.getByRole('progressbar', { name: '组装保存进度' });
    const fitsViewport = viewport.width >= 1024 || viewport.height >= 1000;
    if (fitsViewport) {
      await expect(lastPhase).toBeInViewport({ ratio: 1 });
      expect(await workspace.evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
    } else {
      await lastPhase.scrollIntoViewIfNeeded();
      await expect(lastPhase).toBeInViewport({ ratio: 1 });
      expect(await workspace.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    }
    await card.getByRole('button', { name: '查看上一张：已规划 16 个页面' }).click();
    await expect(card.getByRole('heading', { name: '已规划 16 个页面' })).toBeInViewport();
    await expect(records.getByRole('button', { name: '已规划 16 个页面', exact: true })).toHaveAttribute('aria-current', 'step');
    await expect(currentRecord).not.toHaveAttribute('aria-current', 'step');
    await expect(currentRecord).toHaveAttribute('data-latest', 'true');
    await expect(front).toHaveCSS('animation-name', 'none');
    const lastPage = content.getByText(title, { exact: true });
    if (fitsViewport) await expect(lastPage).toBeInViewport({ ratio: 1 });
    else await lastPage.scrollIntoViewIfNeeded();
    await expect(lastPage).toBeVisible();
    await assertNoHorizontalOverflow(page);
    expect(await workspace.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    expect(fixture.writes).toEqual([]);
    expect(fixture.unexpected).toEqual([]);
    expect(fixture.pageErrors).toEqual([]);
  });
}

async function expectTeacherActionColors(control: Locator, hovered: boolean) {
  await expect.poll(async () => control.evaluate((element, hover) => {
    const probe = document.createElement('span');
    probe.hidden = true;
    probe.style.backgroundColor = `var(--pbl-teacher${hover ? '-hover' : ''})`;
    element.append(probe);
    const expected = getComputedStyle(probe).backgroundColor;
    const actual = getComputedStyle(element);
    const luminance = (color: string) => {
      const channels = color.match(/[\d.]+/g)!.slice(0, 3).map((value) => {
        const channel = Number(value) / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
    };
    const background = luminance(actual.backgroundColor);
    const foreground = luminance(actual.color);
    const contrast = (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05);
    const result = {
      backgroundMatchesTheme: actual.backgroundColor === expected,
      color: actual.color,
      readable: contrast >= 4.5,
    };
    probe.remove();
    return result;
  }, hovered)).toEqual({ backgroundMatchesTheme: true, color: 'rgb(255, 255, 255)', readable: true });
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 600 }, { width: 1920, height: 1080 }]) {
  test(`teacher actions retain readable colors on hover ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport);
    const fixture = await mockGeneration(page);
    const upload = page.getByLabel('上传课堂资源包').locator('..');
    await expectTeacherActionColors(upload, false);
    await upload.hover();
    await expectTeacherActionColors(upload, true);
    const zip = new JSZip(); zip.file('课堂资料.txt', 'API parsing fixture');
    await page.getByLabel('上传课堂资源包').setInputFiles({ name: '教学资源包.zip', mimeType: 'application/zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }) });
    const confirm = page.getByRole('button', { name: '确认并保存教学要求', exact: true });
    await expect(confirm).toBeDisabled();
    await page.getByLabel('项目学习驱动问题（必填）').fill('如何为真实学习者设计一节有证据支持的人工智能课程？');
    await expect(confirm).toBeEnabled();
    await confirm.scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    await confirm.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(confirm).toBeFocused();
    await expectTeacherActionColors(confirm, false);
    await confirm.hover();
    await expectTeacherActionColors(confirm, true);
    await page.screenshot({ path: info.outputPath('confirm-hover.png') });
    await assertNoHorizontalOverflow(page);
    await confirm.click();
    await expect(page.getByRole('region', { name: '已采用的课程资料' })).toBeVisible();
    expect(fixture.writes.filter((write) => write.path.endsWith('/resource-package') && (write.body as { action?: string }).action === 'confirm')).toHaveLength(1);
    expect(fixture.unexpected).toEqual([]);
    expect(fixture.pageErrors).toEqual([]);
  });
}

async function screenshot(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(`${name}.png`);
  await page.evaluate(() => window.scrollTo({ left: 0, top: 0, behavior: "instant" }));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await page.screenshot({ path, animations: "disabled" });
  await info.attach(name, { path, contentType: "image/png" });
}

for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
  test(`the corner menu opens a separate ZIP upload view and keeps the idea draft at ${viewport.width}px`, async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize(viewport);
    const fixture = await mockGeneration(page, false, true);
    const more = page.getByRole('button', { name: '更多备课操作', exact: true });
    const importPackage = page.getByRole('menuitem', { name: '导入交接包', exact: true });
    const idea = page.getByRole('textbox', { name: '课程想法', exact: true });
    const choose = page.getByText('上传资源包（必填）', { exact: true });
    await idea.fill('让学生比较两份不同的观察记录。');
    await expect(importPackage).toHaveCount(0);
    await more.click();
    await importPackage.click();
    await expect(page.getByRole('heading', { name: '准备课程资料', exact: true })).toBeFocused();
    await expect(page.getByLabel('上传课堂资源包')).toBeEnabled();
    await expect(idea).toHaveCount(0);
    expect(fixture.writes).toHaveLength(0);
    await expect.poll(() => choose.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
    const emptyChooser = page.waitForEvent('filechooser');
    await choose.click();
    await (await emptyChooser).setFiles([]);
    await expect(page.getByRole('heading', { name: '上传课程资源包', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '返回协同备课', exact: true }).click();
    await expect(idea).toHaveValue('让学生比较两份不同的观察记录。');
    expect(fixture.writes).toHaveLength(0);
    await assertNoHorizontalOverflow(page);

    await more.click();
    await importPackage.click();
    await expect(page.getByLabel('上传课堂资源包')).toBeEnabled();
    const zip = new JSZip();
    zip.file('lesson-plan-skill/references/知识点.md', 'browser entry fixture; parsing is mocked');
    zip.file('lesson-plan-skill/SKILL.md', 'browser entry fixture; parsing is mocked');
    zip.file('lesson-plan-skill/assets/教师PPT.pdf', 'browser entry fixture; PDF parsing is mocked');
    const selection = page.waitForEvent('filechooser');
    await choose.click();
    await (await selection).setFiles({ name: packageFixture().source.fileName, mimeType: 'application/zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }) });
    await expect(page.getByLabel('授课对象（专业、年级或学段，必填）')).toHaveValue('本科一年级');
    expect(fixture.writes.filter((write) => write.path === '/api/uploads')).toHaveLength(1);
    expect(fixture.writes.filter((write) => write.path.endsWith('/resource-package'))).toHaveLength(1);
    await assertNoHorizontalOverflow(page);
    expect(fixture.unexpected).toEqual([]);
    expect(fixture.pageErrors).toEqual([]);
  });
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 720 }, { width: 1920, height: 1080 }]) {
  test(`resource package confirmation and generation ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
    test.setTimeout(120_000);
    await page.setViewportSize(viewport);
    const fixture = await mockGeneration(page);
    const generate = page.getByRole("button", { name: "开始生成课程", exact: true });
    await expect(page.getByRole("button", { name: /补充要求与生成/ })).toBeDisabled();
    await expect(page.getByLabel("上传课堂资源包")).toBeEnabled();
    await assertNoHorizontalOverflow(page);
    await screenshot(page, info, "package-required");

    const zip = new JSZip();
    zip.file("lesson-plan-skill/references/知识点.md", "browser upload fixture; parsing is mocked");
    zip.file("lesson-plan-skill/SKILL.md", "browser upload fixture; parsing is mocked");
    zip.file("lesson-plan-skill/assets/教师PPT.pdf", "browser upload fixture; conversion is mocked");
    await page.getByLabel("上传课堂资源包").setInputFiles({ name: packageFixture().source.fileName, mimeType: "application/zip", buffer: await zip.generateAsync({ type: "nodebuffer" }) });
    await expect(page.getByRole("progressbar", { name: "资源包解析进度" })).toBeVisible();
    await expect(page.getByLabel("上传课堂资源包")).toBeDisabled();
    await expect(page.getByLabel("授课对象（专业、年级或学段，必填）")).toHaveValue("本科一年级");
    await expect(page.getByLabel("课程总分钟数（必填）")).toHaveValue("135");
    await expect(page.getByText(/6 个主题 · 12 个条目/)).toBeVisible();
    const confirm = page.getByRole("button", { name: "确认并保存教学要求", exact: true });
    await expect(confirm).toBeDisabled();
    await page.getByLabel("项目学习驱动问题（必填）").fill("如何为真实学习者设计一节有证据支持的人工智能课程？");
    await page.locator("#resource-package-stages > summary").click();
    await page.locator("#resource-package-stages details > summary").filter({ hasText: "知识讲授" }).click();
    await page.getByLabel("知识讲授分钟数", { exact: true }).fill("40");
    await expect(page.getByText("五阶段时长之和必须等于课程总分钟数，请修正教案时间。", { exact: true })).toBeVisible();
    await expect(confirm).toBeDisabled();
    await page.getByLabel("知识讲授分钟数", { exact: true }).fill("30");
    await page.locator("#resource-package-overview").evaluate((element: HTMLDetailsElement) => { element.open = true; });
    await page.getByLabel("学科 / 课程领域").fill("人工智能教育与教学设计");
    // The parsed package in the course snapshot restores the view on another browser.
    await page.evaluate((id) => {
      const key = `openpbl:preparation-mode:v1:e2e-package-teacher:${encodeURIComponent(id)}`;
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
    }, courseId);
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "准备课程资料", exact: true })).toBeVisible();
    await expect(page.getByLabel("学科 / 课程领域")).toHaveValue("人工智能教育与教学设计");
    await expect(page.getByRole("button", { name: /补充要求与生成/ })).toBeDisabled();
    await confirm.click();
    await expect(page.getByRole("region", { name: "已采用的课程资料" })).toBeVisible();
    await expect(generate).toBeEnabled();
    await expect(generate).toHaveCSS('background-color', 'rgb(0, 61, 165)');
    await assertNoHorizontalOverflow(page);
    await screenshot(page, info, "package-confirmed");
    await page.getByLabel("补充课程生成要求（可选）").fill("多用真实教学案例，配图突出核心概念之间的关系。");
    await page.locator("summary").filter({ hasText: "生成设置" }).click();
    await expect(page.getByRole("button", { name: /互动白板：/ })).toHaveAttribute("aria-pressed", "false");
    await page.getByRole("button", { name: "开启深度交互模式", exact: true }).click();
    await generate.click();
    await expect.poll(() => fixture.writes.filter((entry) => entry.path.endsWith("/design-generation")).length).toBe(1);
    expect(fixture.writes.find((entry) => entry.path.endsWith("/design-generation"))?.body).toMatchObject({
      resourcePackageId: "resource-package-1", resourcePackageRevision: 2,
      supplementalAnswers: { brief: "多用真实教学案例，配图突出核心概念之间的关系。" }, generationMode: "deep-interaction",
      options: { enableImageGeneration: true, enableTTS: true, enableVideoGeneration: false, enableInteractiveWhiteboard: false },
    });
    expect(fixture.unexpected).toEqual([]);
    expect(fixture.pageErrors).toEqual([]);
  });
}

test('core conflict pauses confirmation and requires an explicit version-bound adaptation', async ({ page }) => {
  test.setTimeout(90_000);
  const fixture = await mockGeneration(page, true);
  const zip = new JSZip(); zip.file('课堂资料.txt', 'API parsing fixture');
  await page.getByLabel('上传课堂资源包').setInputFiles({ name: '教学资源包.zip', mimeType: 'application/zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }) });
  await expect(page.getByRole('region', { name: '资源包兼容性冲突' })).toBeVisible();
  await page.locator('summary').filter({ hasText: '教案要求真人分组' }).click();
  await expect(page.getByText('建议每组约5人', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: /补充要求与生成/ })).toBeDisabled();
  const adapt = page.getByRole('button', { name: '按系统流程适配后继续', exact: true });
  await expect(adapt).toBeDisabled();
  await page.getByLabel('项目学习驱动问题（必填）').fill('如何用证据设计适合学习者的人工智能课程？');
  await expect(adapt).toBeEnabled();
  await adapt.click();
  await expect(page.getByText('已按教师授权统一适配 · 查看变更')).toBeVisible();
  await expect(page.getByRole('button', { name: /补充要求与生成/ })).toBeDisabled();
  await page.getByRole('button', { name: '确认并保存教学要求', exact: true }).click();
  await expect(page.getByRole('button', { name: '开始生成课程', exact: true })).toBeEnabled();
  expect(fixture.writes.filter((entry) => (entry.body as { action?: string })?.action === 'adapt')).toHaveLength(1);
  expect(fixture.pageErrors).toEqual([]);
  expect(fixture.unexpected).toEqual([]);
});


for (const unsupported of [false, true]) {
  test(`new handoff parsing only: ${unsupported ? 'extra source period stays nonblocking' : 'five stage defaults can be confirmed'}`, async ({ page }) => {
    test.setTimeout(60_000);
    const source = skillPackageFixture(unsupported);
    const extracted = parseSkillResourcePackageDraft(readMarkdown(Buffer.from(source.knowledge), 'lesson-plan-skill/references/知识点.md'), readMarkdown(Buffer.from(source.lesson), 'lesson-plan-skill/SKILL.md'));
    const pkg: CourseResourcePackage = { ...packageFixture(), draft: extracted.draft, handoff: extracted.handoff, planningIssues: extracted.planningIssues };
    const browser = await mockGeneration(page, false, false, pkg);
    const zip = await new JSZip().file('lesson-plan-skill/SKILL.md', source.lesson).file('lesson-plan-skill/references/知识点.md', source.knowledge)
      .file('lesson-plan-skill/assets/教师PPT.pdf', 'browser entry only; the worker tests read a real PDF').generateAsync({ type: 'nodebuffer' });
    await page.getByLabel('上传课堂资源包').setInputFiles({ name: '新交接包.zip', mimeType: 'application/zip', buffer: zip });
    await expect(page.getByLabel('授课对象（专业、年级或学段，必填）')).toHaveValue('本科一年级');
    const confirm = page.getByRole('button', { name: '确认并保存教学要求', exact: true });
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(page.getByRole('region', { name: '已采用的课程资料' })).toBeVisible();
    const body = browser.writes.find((write) => write.path.endsWith('/resource-package') && (write.body as { action?: string }).action === 'confirm')?.body as { draft: ResourcePackageDraft };
    expect(body.draft.stageMode).toBe('configurable');
    expect(body.draft.stages.map((stage) => stage.key)).toEqual(['launch', 'ai-learning', 'make', 'showcase', 'reflection']);
    expect(body.draft.stages.filter((stage) => stage.enabled).map((stage) => stage.key)).toEqual(['launch', 'ai-learning', 'make']);
    expect(body.draft.stages.find((stage) => stage.key === 'ai-learning')?.durationMin).toBe(60);
    expect(body.draft.teachingSchedule).toHaveLength(unsupported ? 4 : 3);
    expect(browser.writes.filter((write) => write.path.endsWith('/design-generation'))).toHaveLength(0);
    expect(browser.unexpected).toEqual([]);
    expect(browser.pageErrors).toEqual([]);
  });
}

for (const viewport of [{ width: 1440, height: 1000 }, { width: 1280, height: 720 }, { width: 390, height: 844 }]) {
  test(`plain Markdown handoff confirms tabular emphasis at ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
    test.setTimeout(60_000);
    await page.setViewportSize(viewport);
    const source = plainMarkdownSkillPackageFixture();
    const extracted = parseSkillResourcePackageDraft(readMarkdown(Buffer.from(source.knowledge), 'references/知识点.md'), readMarkdown(Buffer.from(source.lesson), 'SKILL.md'));
    const browser = await mockGeneration(page, false, false, { ...packageFixture(), ...extracted });
    const zip = await new JSZip().file('SKILL.md', source.lesson).file('references/知识点.md', source.knowledge)
      .file('assets/教师PPT.pdf', 'browser entry only; the worker tests read a real PDF').generateAsync({ type: 'nodebuffer' });
    await page.getByLabel('上传课堂资源包').setInputFiles({ name: '普通Markdown交接包.zip', mimeType: 'application/zip', buffer: zip });
    await page.locator('#resource-package-overview > summary').click();
    await expect(page.getByLabel('AI知识教学重点（每行一项）')).toHaveValue('两种表示的区别；三元组的完整结构。');
    await expect(page.getByLabel('AI知识理解难点（每行一项）')).toHaveValue('知识推理的条件；区分表示与推理。');
    await page.locator('#resource-package-schedule > summary').click();
    const schedule = page.getByRole('region', { name: '教案原文时间表' });
    await expect(schedule.locator(':scope > details')).toHaveCount(5);
    await expect(schedule).toContainText('第80—90分钟：教师归纳');
    await expect(schedule).toContainText('第120—135分钟：成果展示与评价');
    await assertNoHorizontalOverflow(page);
    await screenshot(page, info, 'plain-markdown-review');
    await page.getByRole('button', { name: '确认并保存教学要求', exact: true }).click();
    await expect(page.getByRole('region', { name: '已采用的课程资料' })).toBeVisible();
    const body = browser.writes.find((write) => write.path.endsWith('/resource-package') && (write.body as { action?: string }).action === 'confirm')?.body as { draft: ResourcePackageDraft };
    expect(body.draft).toEqual(extracted.draft);
    await page.reload();
    await expect(page.getByRole('region', { name: '已采用的课程资料' })).toBeVisible();
    await assertNoHorizontalOverflow(page);
    expect(browser.writes.filter((write) => write.path.endsWith('/design-generation'))).toHaveLength(0);
    expect(browser.unexpected).toEqual([]);
    expect(browser.pageErrors).toEqual([]);
  });
}
