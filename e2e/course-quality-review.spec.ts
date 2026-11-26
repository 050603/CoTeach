import { workspaceReminderFixture } from '../scripts/lib/workspace-reminder-fixture.mjs';
import { test, expect } from '@playwright/test';
import { SignJWT } from 'jose';
import { readFileSync } from 'node:fs';
import { createPblTemplateCourse } from '../src/lib/platform/pbl-template';
import { buildNewSystemTimingPlan } from '../src/lib/classroom/new-system-course';
import { emptyResourcePackageDraft } from '../src/lib/resource-package/types';

const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL || 'http://localhost:3000';
test.use({ baseURL });
for (const scenario of ['without auxiliary reports', 'after a manual page check', 'after explicit unknown-media retry', 'as a test lesson']) test(scenario === 'as a test lesson' ? 'teacher previews a test lesson' : `teacher publishes ${scenario}`, async ({ page }, info) => {
  const testLesson = scenario === 'as a test lesson';
  const manualCheck = scenario === 'after a manual page check';
  const unknownMedia = scenario === 'after explicit unknown-media retry';
  test.setTimeout(150_000);
  const courseId = 'e2e-quality-review', classroomId = 'e2e-quality-classroom', signature = 'a'.repeat(64);
  const course = createPblTemplateCourse(courseId, { name: '课程终审验收', subject: '教育学', grade: '本科一年级', hours: 1.5, drivingQuestion: '怎样用证据解释学习？' });
  course.content.qualityReviewRequired = true;
  course.content.resourcePackage = { schemaVersion: 2, id: 'e2e-resource-package', revision: 2,
    source: { id: 'package-upload', fileName: '课程资源包.zip', url: '/api/uploads/package-upload' }, documents: {}, draft: emptyResourcePackageDraft() };
  const generationInput = { sourceStatus: 'current', resourcePackageId: 'e2e-resource-package', resourcePackageRevision: 2,
    taskStatus: 'completed', teacherBrief: '请使用学校的真实案例。', referenceMaterials: [{ id: '123e4567-e89b-42d3-a456-426614174001', fileName: '学校案例.pdf', mimeType: 'application/pdf' }] };
  course.aiLearningClassroomId = classroomId;
  course.content.moduleTimingPlan = buildNewSystemTimingPlan(27);
  course.content.knowledgePoints = [{ id: 'knowledge', name: '学习证据', description: '依据可观察结果解释学习', level: 'core' }];
  course.content._openmaicSceneOutlines = [{ id: 'outline', title: '学习证据', type: 'slide', stageKey: 'ai-learning', audience: 'student', targetDurationSec: 1620, knowledgePointIds: ['knowledge'] }];
  const scene = { id: 'slide', outlineId: 'outline', type: 'slide', title: '学习证据', order: 0, actions: [], content: { type: 'slide', canvas: { id: 'canvas', viewportSize: 1000, viewportRatio: 0.5625, theme: { fontName: 'Noto Sans SC', fontColor: '#163B3C', themeColor: '#163B3C', backgroundColor: '#ffffff' }, background: { type: 'solid', color: '#ffffff' }, elements: [
    { id: 'title', type: 'text', left: 80, top: 40, width: 840, height: 55, rotate: 0, content: '<p style="font-size:32px">学习证据</p>', defaultFontName: 'Noto Sans SC', defaultColor: '#163B3C' },
    { id: 'body', type: 'text', left: 100, top: 150, width: 800, height: 350, rotate: 0, content: '<p style="font-size:28px">用学生实际表现支持你的教学判断。</p>', defaultFontName: 'Noto Sans SC', defaultColor: '#163B3C' },
  ] } } };
  const classroom = { id: classroomId, revision: 1, stage: { id: 'stage', name: '学习证据' }, scenes: [scene], createdAt: new Date().toISOString() };
  if (!manualCheck) {
    course.content._openmaicSceneOutlines.push({ ...course.content._openmaicSceneOutlines[0], id: 'outline-two', title: '证据与判断' });
    classroom.scenes.push({ ...scene, id: 'slide-two', outlineId: 'outline-two', title: '证据与判断', order: 1 });
  }
  if (testLesson) course.content.classroomGenerationRun = { scope: 'test-lesson', status: 'completed', generatedOutlineIds: ['outline', 'outline-two'], fullOutlineCount: 29,
    testLesson: { sectionId: 'lesson', sectionTitle: '决策类型', sceneOutlineIds: ['outline', 'outline-two'], durationSeconds: 120 } };
  const quality = null;
  let renderReview: unknown = null;
  let resourceRepairStarted = false, resourcePolls = 0, resourceRepairRequests = 0;
  const resourceIssue = unknownMedia
    ? { id: 'media:image:unknown', type: 'media', title: '课程图片', detail: '供应商是否已接受上次请求尚不明确；重新请求可能重复计费。', recoveryAction: 'retry-unknown-media' }
    : { id: 'missing-audio', type: 'tts', title: '讲稿语音', detail: '第 1 页语音尚未生成' };
  const writes: Array<Record<string, unknown>> = [], errors: string[] = [], unexpected: string[] = [], learningWrites: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const secret = process.env.OPENPBL_E2E_JWT_SECRET_FILE ? readFileSync(process.env.OPENPBL_E2E_JWT_SECRET_FILE, 'utf8').trim() : process.env.JWT_SECRET;
  if (secret) {
    const token = await new SignJWT({ role: 'teacher', sv: 1, username: 'e2e-quality', displayName: '终审验收' }).setProtectedHeader({ alg: 'HS256' }).setSubject('e2e-teacher').setIssuer('openpbl').setAudience('openpbl-app').setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
    await page.context().addCookies([{ name: 'openpbl_teacher', value: token, domain: new URL(baseURL).hostname, path: '/', httpOnly: true, sameSite: 'Lax' }]);
  }
  await page.routeWebSocket((url) => !url.pathname.includes('_next'), (socket) => socket.onMessage(() => undefined));
  await page.route('**/api/**', async (route) => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (request.method() !== 'GET' && /openmaic\/progress|learning-events/.test(path)) learningWrites.push(`${request.method()} ${path}`);
    const json = (value: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(value) });
    if (request.method() === 'GET' && path === workspaceReminderFixture.path) return json(workspaceReminderFixture.empty);
    if (path === '/api/auth/me') return json({ user: { id: 'e2e-teacher', role: 'teacher', name: '终审验收', displayName: '终审验收' } });
    if (path === '/api/server-providers') return json({ providers: {}, tts: {}, asr: {}, pdf: {}, image: {}, video: {}, webSearch: {} });
    if (path === '/api/courses') return json({ courses: [course], user: { role: 'teacher', name: '终审验收' }, hydrated: true, updatedAt: course.updatedAt });
    if (path.endsWith('/state')) return json({ course, eventCursor: '0' });
    if (path.endsWith('/events')) return json({ events: [], nextCursor: '0', hasMore: false, courseVersion: 1 });
    if (path.endsWith('/presence')) return json({ members: [], degraded: false });
    if (path.endsWith('/design-workspace')) return json({ publication: { latestVersion: 1, publishedVersion: null, draftVersion: 1 }, generationInput });
    if (path.endsWith('/generation')) return json({ backgroundEnabled: false, job: null });
    if (path.endsWith('/resource-repair')) {
      if (manualCheck) return json({ issues: [] });
      if (request.method() === 'POST') {
        if (unknownMedia) expect(request.postDataJSON()).toEqual({ retryUnknownMedia: true, requestId: expect.any(String) });
        else expect(request.postData()).toBeNull();
        resourceRepairRequests += 1;
        resourceRepairStarted = true;
        return json({ issues: [resourceIssue], repair: { status: 'running', completed: 0, total: 1 } });
      }
      if (!resourceRepairStarted) return json({ issues: [resourceIssue], repair: { status: 'failed', error: '上次资源补齐失败，请重试。' } });
      resourcePolls += 1;
      return resourcePolls < 2
        ? json({ issues: [resourceIssue], repair: { status: 'running', completed: 0, total: 1 } })
        : json({ issues: [], repair: { status: 'completed', completed: 1, total: 1 } });
    }
    if (path.endsWith('/quality-review')) {
      if (request.method() === 'POST') {
        const body = request.postDataJSON(); writes.push(body);
        if (body.action === 'render-start') {
          renderReview = { schemaVersion: 1, reviewPolicyVersion: 'render-visible-content-v2', runId: '123e4567-e89b-42d3-a456-426614174000', signature, classroomId, status: 'pending', pages: [], updatedAt: new Date().toISOString() };
          return json({ renderReview });
        }
        if (body.action === 'render-page') {
          renderReview = { ...(renderReview as object), status: 'completed', pages: [body.page], updatedAt: new Date().toISOString() };
        }
        return json({ ok: true });
      }
      return json({ required: true, signature, classroom, quality, renderReview, teacherReview: null, teacherReviewItems: [], teacherReviewSummary: null });
    }
    if (path.includes(classroomId) || path === '/api/openmaic/classroom') return json({ success: true, classroom });
    unexpected.push(`${request.method()} ${path}`);
    return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
  });
  await page.goto(`/teacher/prepare/${courseId}/preview`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('tab', { name: '课程总览' })).toHaveAttribute('aria-selected', 'true', { timeout: 60_000 });
  await expect(page.getByRole('button', { name: testLesson ? '继续生成完整课程' : '确认并发布', exact: true })).toHaveCSS('background-color', 'rgb(0, 61, 165)');
  if (testLesson) {
    const header = page.locator('header').filter({ has: page.getByRole('heading', { name: course.name }) });
    await expect(header.getByText('测试一节 · 不可发布')).toBeVisible();
    await expect(header.getByText('预览“决策类型” · 2 页 / 完整大纲 29 页')).toBeVisible();
    await expect(page.getByText(/待扩展为完整课程|当前预览/)).toHaveCount(0);
  }
  await expect(page.getByRole('tab', { name: '课程总览' })).toHaveCSS('color', 'rgb(0, 61, 165)');
  await expect(page.getByRole('tab')).toHaveCount(5);
  await expect(page.getByText(course.name, { exact: true })).toHaveCount(1);
  await expect(page.getByRole('complementary', { name: '课程发布状态' })).toHaveCount(0);
  for (const viewport of [{ width: 820, height: 1180 }, { width: 390, height: 844 }, { width: 1280, height: 540 }]) {
    await page.setViewportSize(viewport);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await expect(page.getByRole('heading', { name: '教学流程' })).toBeVisible();
    await expect(page.getByRole('complementary', { name: '课程发布状态' })).toHaveCount(0);
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  if (!manualCheck) {
    await page.getByRole('tab', { name: '检查与发布' }).click();
    const resourceStatus = page.getByRole('complementary', { name: '课程发布状态' });
    await expect(resourceStatus.getByText('课程资源需要处理')).toBeVisible();
    await expect(resourceStatus.getByText('补齐失败', { exact: true })).toBeVisible();
    await expect(resourceStatus.getByText('上次资源补齐失败，请重试。')).toBeVisible();
    if (unknownMedia) {
      for (const viewport of [{ width: 1920, height: 1080 }, { width: 1440, height: 900 }, { width: 1200, height: 800 }, { width: 390, height: 844 }, { width: 1280, height: 540 }]) {
        await page.setViewportSize(viewport);
        const retry = resourceStatus.getByRole('button', { name: '重新请求未知状态的媒体' });
        await retry.scrollIntoViewIfNeeded();
        await expect(retry).toBeVisible();
        await expect(resourceStatus.getByText(/重新请求可能重复计费，已完成的资源会保留/)).toBeVisible();
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
        await page.screenshot({ path: info.outputPath(`unknown-media-${viewport.width}x${viewport.height}.png`), fullPage: true });
      }
      await resourceStatus.getByRole('button', { name: '重新请求未知状态的媒体' }).click();
    } else await resourceStatus.getByRole('button', { name: '重试缺失资源' }).click();
    await expect.poll(() => resourceRepairRequests).toBe(1);
    await expect(resourceStatus.getByText('完整', { exact: true })).toBeVisible({ timeout: 15_000 });
  }
  for (const [tab, heading, view] of [['课程资料', '资源包与原始资料', 'materials'], ['课程设置', '基本信息与封面', 'settings']] as const) {
    await page.getByRole('tab', { name: tab }).click();
    await expect(page).toHaveURL(new RegExp(`view=${view}`));
    await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    if (view === 'materials') {
      await expect(page.getByRole('heading', { name: '最近生成任务的补充资料' })).toBeVisible();
      await expect(page.getByText('学校案例.pdf')).toBeVisible();
      await expect(page.getByText('请使用学校的真实案例。')).toBeVisible();
      await expect(page.getByRole('link', { name: '下载补充资料' })).toHaveAttribute('href', '/api/uploads/123e4567-e89b-42d3-a456-426614174001?download=1');
      await expect(page.getByRole('link', { name: '预览知识讲授' })).toHaveAttribute('href', new RegExp(`/${courseId}/preview\\?view=content&stage=ai-learning`));
    } else {
      await expect(page.getByRole('link', { name: '编辑基本信息与封面' })).toHaveAttribute('href', /section=materials.*returnTo=/);
      await expect(page.getByText('尚未设置课程封面')).toBeVisible();
    }
  }
  await page.getByRole('tab', { name: '教学内容' }).click();
  await page.getByRole('navigation', { name: '教学阶段' }).getByRole('button', { name: /知识讲授/ }).click();
  const lesson = page.getByRole('region', { name: '知识讲授课前预览' });
  await expect(lesson).toBeVisible();
  await expect(lesson.getByText('用学生实际表现支持你的教学判断。')).toBeVisible({ timeout: 60_000 });
  await expect(page).toHaveURL(/sceneId=outline/);
  await expect(lesson.getByRole('link', { name: '编辑当前页' })).toHaveAttribute('href', /sceneId=outline.*returnTo=/);
  await page.reload();
  await expect(lesson.getByText('用学生实际表现支持你的教学判断。')).toBeVisible({ timeout: 60_000 });
  await expect(page).toHaveURL(/stage=ai-learning/);
  for (const viewport of [{ width: 1920, height: 1080 }, { width: 1440, height: 900 }, { width: 1200, height: 800 }, { width: 390, height: 844 }, { width: 1280, height: 540 }]) {
    await page.setViewportSize(viewport);
    await expect(lesson.getByRole('complementary', { name: '小节与页面' })).toHaveCount(0);
    await lesson.getByRole('button', { name: '展开页面目录', exact: true }).click();
    const directory = lesson.locator('[data-course-directory]');
    await expect(directory).toHaveAttribute('aria-hidden', 'false');
    await expect.poll(async () => (await directory.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(170);
    await expect(directory.getByRole('button', { name: '第 1 页：学习证据', exact: true })).toBeVisible();
    if (viewport.width === 1920) await page.screenshot({ path: info.outputPath('course-page-directory.png'), fullPage: true, animations: 'disabled' });
    if (!manualCheck) {
      await directory.getByRole('button', { name: '第 2 页：证据与判断', exact: true }).click();
      await expect(page).toHaveURL(/sceneId=outline-two/);
      await expect(lesson.getByRole('link', { name: '编辑当前页' })).toHaveAttribute('href', /sceneId=outline-two.*returnTo=/);
      if (viewport.width < 1024) await lesson.getByRole('button', { name: '展开页面目录', exact: true }).click();
      await directory.getByRole('button', { name: '第 1 页：学习证据', exact: true }).click();
      await expect(page).toHaveURL(/sceneId=outline(?:&|$)/);
    }
    if (await directory.getAttribute('aria-hidden') === 'false') await directory.getByRole('button', { name: '收起页面目录', exact: true }).click();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    const workspace = page.locator('[data-course-detail-workspace]');
    await workspace.evaluate((element) => { element.scrollTop = 0; });
    const before = await lesson.locator('[data-course-preview-viewport]').boundingBox();
    expect(before).not.toBeNull();
    if (viewport.width >= 1024 && viewport.height >= 720) {
      const content = await workspace.boundingBox();
      expect(content!.x).toBeLessThan(260);
      expect(content!.x + content!.width).toBeGreaterThan(viewport.width - 40);
      expect(before!.y).toBeLessThan(250);
      expect(before!.height).toBeGreaterThan(viewport.height - 330);
      await expect(lesson.locator('[data-subtitle-controls]')).toBeVisible();
    }
    await workspace.evaluate((element) => { element.scrollTop = 100; });
    await expect.poll(() => workspace.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await expect.poll(async () => {
      const slot = await lesson.locator('[data-course-preview-slot]').boundingBox();
      const player = await lesson.locator('[data-course-preview-viewport]').boundingBox();
      return { height: Math.round(player!.height), offset: Math.round(player!.y - slot!.y) };
    }).toEqual({ height: Math.round(before!.height), offset: 0 });
    const tablist = page.getByRole('tablist', { name: '课程详情视图' });
    const overviewTab = page.getByRole('tab', { name: '课程总览' });
    const contentTab = page.getByRole('tab', { name: '教学内容' });
    await expect(tablist).toHaveAttribute('aria-orientation', viewport.width < 768 ? 'horizontal' : 'vertical');
    if (viewport.width >= 768) {
      const navigation = await tablist.boundingBox(), content = await workspace.boundingBox();
      expect(navigation!.x + navigation!.width).toBeLessThan(content!.x);
    }
    await overviewTab.click();
    await expect(page.getByRole('heading', { name: '这门课要做什么', exact: true })).toBeVisible();
    await expect.poll(() => workspace.evaluate((element) => element.scrollTop)).toBe(0);
    await contentTab.click();
    await expect(contentTab).toHaveAttribute('aria-selected', 'true');
    await expect(lesson.getByText('用学生实际表现支持你的教学判断。')).toBeVisible();
    await expect.poll(() => workspace.evaluate((element) => element.scrollTop)).toBe(0);
    if (viewport.width < 641) await expect.poll(() => lesson.getByText('用学生实际表现支持你的教学判断。').evaluate((element) =>
      element.closest('.pbl-classroom-light')!.getBoundingClientRect().height)).toBeGreaterThan(150);
    await page.screenshot({ path: info.outputPath(`course-preview-${viewport.width}x${viewport.height}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole('tab', { name: '课程总览' }).click();
  await expect(page.getByRole('tab', { name: '课程总览' })).toHaveAttribute('aria-selected', 'true');
  await expect(page).toHaveURL(/view=overview/);
  await page.goBack();
  await expect(page.getByRole('tab', { name: '教学内容' })).toHaveAttribute('aria-selected', 'true');
  await expect(page).toHaveURL(/sceneId=outline/);
  expect(learningWrites).toEqual([]);
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 540 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    const header = page.locator('main > header');
    const courseHeading = await header.boundingBox();
    const contentBounds = await page.locator('[data-course-detail-workspace]').boundingBox();
    for (const name of ['课程总览', '教学内容', '课程资料', '课程设置', '检查与发布']) {
      await page.getByRole('tab', { name, exact: true }).click();
      const panel = page.getByRole('tabpanel', { name, exact: true });
      await expect(panel).toBeVisible();
      const workspace = page.locator('[data-course-detail-workspace]');
      await expect.poll(() => workspace.evaluate((element) => element.scrollTop)).toBe(0);
      // Every view keeps the same course header, navigation and content frame.
      expect(await header.boundingBox()).toEqual(courseHeading);
      const bounds = await workspace.boundingBox();
      expect(bounds!.x).toBe(contentBounds!.x);
      expect(bounds!.width).toBe(contentBounds!.width);
      expect(viewport.height - bounds!.y - bounds!.height).toBeGreaterThanOrEqual(8);
      expect(viewport.height - bounds!.y - bounds!.height).toBeLessThanOrEqual(20);
      await expect(header.getByRole('button', { name: testLesson ? '继续生成完整课程' : '确认并发布', exact: true })).toBeVisible();
      await page.screenshot({ path: info.outputPath(`course-detail-${name}-${viewport.width}x${viewport.height}.png`), fullPage: true });
      if (name !== '教学内容') {
        const links = page.getByRole('navigation', { name: '当前页章节' }).getByRole('link');
        const last = links.last();
        const target = page.locator((await last.getAttribute('href'))!);
        await last.click();
        await expect(target).toBeFocused();
        if (['课程总览', '课程资料', '课程设置'].includes(name)) {
          const sections = panel.locator(':scope > div > section[id]');
          for (const section of await sections.all()) {
            await expect(section).toHaveCSS('border-radius', '0px');
            const box = await section.boundingBox();
            expect(box!.width).toBeGreaterThan(bounds!.width - 24);
          }
        }
      }
      await workspace.evaluate((element) => { element.scrollTop = element.scrollHeight; });
      await expect.poll(() => panel.evaluate((element) => {
        const workspace = element.closest('[data-course-detail-workspace]')!;
        return element.getBoundingClientRect().bottom <= workspace.getBoundingClientRect().bottom + 1;
      })).toBe(true);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight + 1)).toBe(true);
    }
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole('tab', { name: '检查与发布' }).click();
  const review = page.getByRole('tabpanel', { name: '检查与发布' });
  await expect(review).toBeVisible({ timeout: 60_000 });
  if (testLesson) {
    await expect(review.getByText('完成全课生成后再确认发布。')).toBeVisible();
    await expect(page.getByRole('button', { name: '继续生成完整课程' })).toBeEnabled();
    expect(learningWrites).toEqual([]);
    expect(errors).toEqual([]);
    expect(unexpected).toEqual([]);
    return;
  }
  const openReview = review.getByRole('button', { name: /查看并处理检查结果|打开检查与终审/ });
  await openReview.scrollIntoViewIfNeeded();
  await openReview.click();
  await expect(page.locator('#course-review')).toBeFocused();
  await expect(review.getByText('内容一致性')).toBeVisible();
  await expect(review.getByText('PPT 页面呈现')).toBeVisible();
  await expect(review.getByText('未检查')).toHaveCount(2);
  await expect(page.getByRole('button', { name: '确认并发布', exact: true })).toBeEnabled();
  expect(writes).toHaveLength(0);
  if (manualCheck) {
    await review.getByRole('button', { name: '检查页面', exact: true }).click();
    await expect(review.getByText('1 / 1 页完成')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => writes.filter((write) => write.action === 'render-page').length).toBe(1);
    const result = writes.find((write) => write.action === 'render-page') as { page: { issues: Array<{ id: string }> } };
    expect(result.page.issues.some((issue) => issue.id.includes('top-heavy'))).toBe(true);
    await page.reload();
    await expect(review.getByText('1 / 1 页完成')).toBeVisible({ timeout: 30_000 });
    expect(writes.filter((write) => write.action === 'render-page')).toHaveLength(1);
    await expect(page.getByRole('button', { name: '确认并发布', exact: true })).toBeEnabled();
  }
  await page.screenshot({ path: info.outputPath('teacher-quality-review.png'), fullPage: true });
  await page.getByRole('button', { name: '确认并发布', exact: true }).click();
  await expect.poll(() => writes.some((write) => write.action === 'confirm' && write.signature === signature && write.publish === true)).toBe(true);
  await expect(page.getByRole('button', { name: '安排到教学班' })).toBeVisible();
  expect(learningWrites).toEqual([]);
  expect(errors).toEqual([]);
  expect(unexpected).toEqual([]);
});
