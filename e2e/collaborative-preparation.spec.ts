import { workspaceReminderFixture } from '../scripts/lib/workspace-reminder-fixture.mjs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { authCookieName, authTokenAudience, isSecureCookieDeployment } from '../src/lib/auth/deployment';
import { DEFAULT_STAGES } from '../src/lib/session/types';
import type { PreparationMutationInput, PreparationQuestion, PreparationSessionSnapshot } from '../src/lib/collaborative-preparation/types';
import { preparationGenerationSettingsFixture, preparationPlanFixture, preparationScheduleFixture } from '../src/lib/collaborative-preparation/fixtures.test-support';

const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL || 'http://localhost:3000';
const courseId = 'e2e-collaborative-preparation';
const date = '2026-10-23T10:00:00.000Z';
const generationSettings = { ...preparationGenerationSettingsFixture, studentTimeReservePercent: null };

const latestPrompt = '这节课希望学生怎样比较不同条件下的蒸发现象？';
const nextPrompt = '你希望怎样检查学生是否真正理解了蒸发？';
const draft = '保留湿手帕的案例，让学生先预测，再记录实际观察。';
const longStageRequirement = '学生在个人文档中分别记录屏幕上呈现的通风、温度和表面积实验数据，明确保持不变的条件，并依据三组结果解释现象。'.repeat(8);
const finalLearningObjective = '将控制变量的方法迁移到晾晒衣物的新情境，比较证据的充分性并说明实验结论的适用条件。';

function discussionQuestion(id: string, prompt: string): PreparationQuestion {
  return { id, prompt, reason: '先明确学生的观察与解释任务，再确定教师怎样提供帮助。', options: [
    { id: 'compare', label: '并排对照实验结果', description: '学生在课件上比较只改变一个条件的实验记录，在个人文档中写下依据。' },
    { id: 'demo', label: '先预测再看演示', description: '学生独立预测，教师投屏展示不同条件下的实验过程，学生根据观察修正解释。' },
    { id: 'individual', label: '判断哪条证据支持结论', description: '学生从课件给出的记录中选择有效证据，与 AI 伙伴讨论是否排除了其他因素。' },
  ] };
}

function longDiscussion(): PreparationSessionSnapshot {
  const turns: PreparationSessionSnapshot['turns'] = [];
  for (let index = 0; index < 14; index += 1) {
    turns.push({ id: `history-user-${index}`, role: 'user', content: `第 ${index + 1} 轮教师要求：保留真实生活案例，给学生充分的观察和交流时间。`, createdAt: date });
    turns.push({ id: `history-ai-${index}`, role: 'assistant', content: '已经记录你的教学想法，我们再明确下一项教学安排。', createdAt: date,
      question: discussionQuestion(`history-${index}`, `第 ${index + 1} 轮具体问题：学生需要哪些观察支持？`) });
  }
  const question = discussionQuestion('latest', latestPrompt);
  turns.push({ id: 'latest-assistant', role: 'assistant', content: '已经保留前面的教学决定，请继续明确课堂上的观察活动。', createdAt: date, question });
  const plan = preparationPlanFixture();
  plan.learningObjectives.push(
    '分别描述通风、温度和表面积如何影响蒸发，并结合观察说明哪些条件需要保持不变。',
    '完整记录实验过程，区分直接观察到的现象与基于证据作出的解释。',
    finalLearningObjective,
  );
  plan.knowledgePoints = Array.from({ length: 6 }, (_, index) => ({
    id: `extended-knowledge-${index}`, name: `观察与解释任务 ${index + 1}`,
    depth: '比较不同实验条件下的实际证据，能说明结论的依据和边界。'.repeat(4),
    teachingApproach: '学生先独立预测，再根据课件呈现的对照实验记录，用实际证据检验不同解释。'.repeat(4),
  }));
  plan.stagePlan.stages = plan.stagePlan.stages.map((stage) => ({ ...stage, requirements: longStageRequirement }));
  return { id: 'preparation-1', revision: 15, status: 'discussing', turns, currentQuestion: question,
    plan, fieldOrigins: { grade: 'teacher-stated', teachingApproach: 'ai-proposed' }, readyToConfirm: false,
    missingFields: ['教学活动与检测方式'], suggestions: [], referenceIds: [], referenceMaterials: [], textbookSelections: [], confirmed: null, error: null };
}

for (const viewport of [{ width: 1280, height: 850 }, { width: 390, height: 844 }, { width: 844, height: 390 }]) {
  test(`long course plans stay compact and open read-only details at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const session = longDiscussion();
    session.missingFields = ['teachingApproach', 'teacherRequirements', 'stagePlan'];
    const result = await mockPreparation(page, { initialSession: session });
    await openDiscussion(page);
    await expect(page.getByText('学生一人一组，全程使用电脑，与 AI 伙伴协作并提交个人成果。')).toBeVisible();
    const answer = page.getByRole('textbox', { name: '备课想法' });
    const option = page.getByRole('radio', { name: /并排对照实验结果/ });
    await option.check();
    await answer.fill(draft);

    const summary = page.getByRole('complementary', { name: '课程方案摘要', exact: true });
    await summary.scrollIntoViewIfNeeded();
    await expect(summary).toContainText('水的蒸发');
    await expect(summary).toContainText('四年级');
    await expect(summary).toContainText('45');
    await expect(summary).not.toContainText(longStageRequirement);
    await expect(summary).not.toContainText(finalLearningObjective);
    await expect.poll(() => summary.evaluate((element) => element.getBoundingClientRect().height)).toBeLessThanOrEqual(560);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);

    const missingFields = summary.locator('details').filter({ has: page.locator('summary').filter({ hasText: '还需明确 3 项' }) });
    await expect(missingFields).toHaveJSProperty('open', false);
    await missingFields.locator('summary').click();
    await expect(missingFields).toHaveJSProperty('open', true);
    for (const field of ['教学方式', '教师特别要求', '教学阶段与时间安排']) await expect(missingFields).toContainText(field);
    await missingFields.locator('summary').click();

    const groups = ['课程概况', '目标与教学', '阶段与成果', '教师要求'];
    const dialog = page.getByRole('dialog', { name: '课程方案详情', exact: true });
    const group = (name: string) => dialog.locator('details').filter({ has: page.locator('summary').filter({ hasText: name }) });
    for (const selected of groups) {
      const trigger = summary.getByRole('button', { name: `查看${selected}`, exact: true });
      await expect.poll(() => trigger.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
      await trigger.click();
      await expect(dialog).toBeVisible();
      for (const name of groups) await expect(group(name)).toHaveJSProperty('open', name === selected);
      await expect.poll(() => dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      if (selected === '课程概况') await expect(group(selected)).toContainText('教师已明确');
      if (selected === '目标与教学') {
        await expect(group(selected)).toContainText(finalLearningObjective);
        await expect(group(selected)).toContainText('观察与解释任务 6');
        await expect(group(selected)).toContainText('AI 建议 · 待确认');
      }
      if (selected === '阶段与成果') {
        await expect(group(selected)).toContainText(longStageRequirement);
        await expect(group(selected)).toContainText('记录观察结果');
        await expect(group(selected)).toContainText('能识别自变量并保持其他条件一致');
        const body = dialog.getByLabel('课程方案详细内容', { exact: true });
        await body.evaluate((element) => { element.scrollTop = element.scrollHeight; });
        await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
        await expect(dialog.getByRole('button', { name: '返回备课', exact: true })).toBeInViewport({ ratio: 1 });
        await group('教师要求').locator('summary').click();
        await expect(group('教师要求')).toHaveJSProperty('open', true);
        await expect(group('阶段与成果')).toHaveJSProperty('open', false);
        await expect(group('教师要求')).toContainText('保留湿手帕案例');
      }
      const close = dialog.getByRole('button', { name: '返回备课', exact: true });
      await expect.poll(() => close.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
      if (selected === '教师要求') await close.click();
      else await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await expect(answer).toHaveValue(draft);
      await expect(option).toBeChecked();
    }
    expect(result.discussionRequests).toHaveLength(0);
    expect(result.generationRequests).toHaveLength(0);
    expect(result.errors).toEqual([]);
    expect(result.unexpected).toEqual([]);
  });

  test(`shows two chosen stages, lecture budgets and teaching priorities at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const plan = preparationScheduleFixture();
    const highlight = '常温蒸发：用观察证据解释液体表面发生的蒸发。';
    const difficulty = '影响蒸发快慢的因素：区分改变的条件与证据支持的原因。';
    plan.teachingHighlights = [highlight];
    plan.teachingDifficulties = [difficulty];
    const session: PreparationSessionSnapshot = { ...longDiscussion(), plan, currentQuestion: null,
      status: 'ready', fieldOrigins: { stagePlan: 'teacher-stated', teachingHighlights: 'teacher-stated', teachingDifficulties: 'teacher-stated' },
      missingFields: [], readyToConfirm: true };
    const expectPriorities = async (section: Locator) => {
      await expect(section.getByRole('heading', { name: '教学重点', exact: true })).toBeVisible();
      await expect(section.getByRole('heading', { name: '教学难点', exact: true })).toBeVisible();
      await expect(section.getByText(highlight, { exact: true })).toBeVisible();
      await expect(section.getByText(difficulty, { exact: true })).toBeVisible();
      await expect(section.getByText('教师已明确', { exact: true })).toHaveCount(2);
    };
    const result = await mockPreparation(page, { initialSession: session });
    await openDiscussion(page, false);
    const summary = page.getByRole('complementary', { name: '课程方案摘要', exact: true });
    await expect(summary).toContainText('2 个阶段', { timeout: 15_000 });
    await summary.getByRole('button', { name: '查看阶段与成果' }).click();
    const dialog = page.getByRole('dialog', { name: '课程方案详情', exact: true });
    await expect(dialog.getByRole('list', { name: '讲授分段' }).getByRole('listitem')).toHaveText([
      '常温蒸发 · 60 分钟', '影响蒸发快慢的因素 · 30 分钟',
    ]);
    const teachingGroup = dialog.locator('details').filter({ has: page.locator('summary').filter({ hasText: '目标与教学' }) });
    await teachingGroup.locator('summary').click();
    await expectPriorities(teachingGroup);
    await expect.poll(() => dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await dialog.getByRole('button', { name: '返回备课', exact: true }).click();
    await page.getByRole('button', { name: '方案与设置', exact: true }).click();
    const review = page.getByLabel('完整课程方案', { exact: true });
    const tabs = review.getByRole('tablist', { name: '教学阶段', exact: true });
    await expect(tabs.getByRole('tab')).toHaveCount(2);
    await tabs.getByRole('tab', { name: '知识讲授', exact: true }).click();
    const lecture = review.getByRole('tabpanel', { name: '知识讲授', exact: true });
    await expect(lecture).toContainText('90 分钟');
    await expect(lecture.getByRole('listitem')).toHaveText(['常温蒸发 · 60 分钟', '影响蒸发快慢的因素 · 30 分钟']);
    await expectPriorities(review.getByRole('region', { name: '知识范围与深度', exact: true }));
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    expect(result.discussionRequests).toHaveLength(0);
    expect(result.generationRequests).toHaveLength(0);
    expect(result.errors).toEqual([]);
    expect(result.unexpected).toEqual([]);
  });
}

async function mockPreparation(page: Page, options: { initialSession?: PreparationSessionSnapshot; continueDiscussion?: boolean; processing?: boolean } = {}) {
  const secret = process.env.OPENPBL_E2E_JWT_SECRET_FILE ? readFileSync(process.env.OPENPBL_E2E_JWT_SECRET_FILE, 'utf8').trim() : process.env.JWT_SECRET;
  if (secret && secret.length >= 32) {
    const token = await new SignJWT({ role: 'teacher', sv: 1, username: 'e2e-preparation', displayName: '备课验收教师' }).setProtectedHeader({ alg: 'HS256' }).setSubject('e2e-teacher').setIssuer('openpbl').setAudience(authTokenAudience()).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
    await page.context().addCookies([{ name: authCookieName('teacher'), value: token, domain: new URL(baseURL).hostname, path: '/', secure: isSecureCookieDeployment(), httpOnly: true, sameSite: 'Lax' }]);
  }
  const course = { id: courseId, version: 1, name: '未命名课程', subject: '', grade: '', hours: 1, status: 'draft', summary: '', drivingQuestion: '', stages: DEFAULT_STAGES, currentStageIndex: 0, students: [], resources: [], groups: [], createdAt: date, updatedAt: date, content: { pblOutline: '', knowledgePoints: [], lessonOutline: [], evaluationPlan: { dimensions: [], overallRubric: '' } } };
  let session: PreparationSessionSnapshot | null = options.initialSession ?? null;
  let completedSession: PreparationSessionSnapshot | null = null;
  let job: Record<string, unknown> | null = null;
  let classroomJob: Record<string, unknown> | null = null;
  const generationRequests: Record<string, unknown>[] = [];
  const generationWrites: string[] = [];
  const discussionRequests: PreparationMutationInput[] = [];
  const errors: string[] = [];
  const unexpected: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.routeWebSocket((url) => !url.pathname.includes('_next'), (socket) => socket.onMessage(() => {}));
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (request.method() !== 'GET' && /\/(?:design-)?generation$/.test(pathname)) {
      generationWrites.push(`${request.method()} ${pathname}`);
    }
    const json = (value: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(value) });
    if (request.method() === 'GET' && pathname === workspaceReminderFixture.path) return json(workspaceReminderFixture.empty);
    if (pathname === '/api/auth/me') return json({ user: { id: 'e2e-teacher', role: 'teacher', name: '备课验收教师' } });
    if (pathname === '/api/courses') return json({ courses: [course], user: { role: 'teacher', name: '备课验收教师' }, hydrated: true, updatedAt: date });
    if (request.method() === 'GET' && pathname === '/api/platform/templates') return json({ templates: [{
      id: courseId, title: course.name, status: 'ACTIVE', versions: [], generationStatus: job?.status,
      createdAt: date, updatedAt: date, card: { pbl: true, stageCount: 2 },
    }] });
    if (pathname === `/api/courses/${courseId}/state`) return json({ course, eventCursor: '0' });
    if (pathname.endsWith('/events')) return json({ events: [], nextCursor: '0', hasMore: false, courseVersion: 1 });
    if (pathname.endsWith('/presence')) return json({ members: [], degraded: false });
    if (pathname === '/api/textbooks') return json({ textbooks: [] });
    if (pathname === '/api/textbooks/recommendations') return json({ items: [], related: false });
    if (pathname.endsWith('/resource-package')) return json({ job: null });
    if (pathname.endsWith('/design-workspace') || pathname.endsWith('/resource-repair')) return json({});
    if (pathname.endsWith('/generation')) return json({ backgroundEnabled: true, job: classroomJob });
    if (pathname.endsWith('/collaborative-preparation')) {
      if (request.method() === 'GET') return json({ session });
      const body = request.postDataJSON() as PreparationMutationInput;
      discussionRequests.push(body);
      expect(body.revision).toBe(session?.revision ?? 0);
      expect(body.requestId).toBeTruthy();
      if (body.action === 'confirm') {
        expect(session?.readyToConfirm).toBe(true);
        session = { ...session!, status: 'confirmed', revision: session!.revision + 1, confirmed: { sessionId: session!.id, revision: session!.revision + 1, confirmedAt: date, confirmedBy: 'e2e-teacher', plan: preparationPlanFixture(), generationSettings: session!.generationSettings, referenceIds: [], textbookSelections: [] } };
      } else if ((options.continueDiscussion || body.action === 'continue') && session) {
        const question = discussionQuestion(`next-${session.revision}`, nextPrompt);
        const answering: PreparationSessionSnapshot = { ...session, revision: session.revision + 1, status: 'processing', currentQuestion: null, readyToConfirm: false,
          turns: [...session.turns, { id: `new-user-${session.revision}`, role: 'user', content: body.message ?? '', createdAt: date }] };
        completedSession = { ...answering, revision: answering.revision + 1, status: 'discussing', currentQuestion: question,
          turns: [...answering.turns, { id: `new-assistant-${session.revision}`, role: 'assistant', content: '已保留你补充的案例，接下来讨论怎样检查学生理解。', createdAt: date, question }] };
        session = options.processing ? answering : completedSession;
      } else {
        const first = !session;
        session = { id: 'preparation-1', revision: (session?.revision ?? 0) + 1, status: first ? 'discussing' : 'ready',
          generationSettings: session?.generationSettings ?? body.generationSettings,
          turns: [...(session?.turns ?? []), { id: `user-${session?.revision ?? 0}`, role: 'user', content: body.message ?? '', createdAt: date }, { id: `assistant-${session?.revision ?? 0}`, role: 'assistant', content: first ? '我们先明确教学对象。' : '教学目标已明确，可以核对方案，也可以继续讨论。', createdAt: date }],
          currentQuestion: first ? { id: 'grade', prompt: '这节课面向什么年级？', options: [{ id: 'primary', label: '小学四年级', description: '用观察和对比理解蒸发现象。' }, { id: 'secondary', label: '初中七年级', description: '进一步讨论控制变量和概念边界。' }] } : null,
          plan: first ? { courseName: '水的蒸发' } : preparationPlanFixture(), fieldOrigins: { grade: 'teacher-stated', teachingApproach: 'ai-proposed' }, readyToConfirm: !first, missingFields: first ? ['学段或年级', '课程总分钟数'] : [], suggestions: [], referenceIds: [], referenceMaterials: [], textbookSelections: [], confirmed: null, error: null };
      }
      return json({ session });
    }
    if (pathname.endsWith('/design-generation')) {
      if (request.method() === 'POST') {
        generationRequests.push(request.postDataJSON());
        job = { id: 'design-1', status: 'queued', step: 'queued', stepIndex: 0, progress: 0, message: '开始生成已确认课程', reviewStatus: 'unavailable', trace: [], estimatedRemainingSeconds: 300, requestPreview: request.postDataJSON() };
      }
      return json({ backgroundEnabled: true, job });
    }
    unexpected.push(`${request.method()} ${pathname}`);
    return route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"Unexpected endpoint"}' });
  });
  return {
    generationRequests, generationWrites, discussionRequests, errors, unexpected,
    queueAt(position: number) {
      course.name = '水的蒸发';
      job = { id: 'design-1', status: 'queued', step: 'queued', stepIndex: 0, progress: 0, message: '等待生成',
        reviewStatus: 'unavailable', trace: [], queue: { reason: 'admission', position, ahead: position - 1, running: 4,
          submittedAt: date, updatedAt: '2026-10-23T10:00:43.000Z' } };
    },
    completeProcessing: () => { if (completedSession) session = completedSession; },
    showSavedStages: () => {
      job = { ...job, status: 'running', queue: null, step: 'lessonOutline', progress: 66, message: '正在编排完整教学大纲', trace: [{
        artifacts: [
          { id: 'course-positioning', kind: 'facts', accent: 'orange', eyebrow: '课前分析', title: '课程定位', summary: '对象、课时与情境已经明确。',
            items: [{ label: '课程主题', value: '水的蒸发' }, { label: '授课时间', value: '45 分钟' }, { label: '教学情境', value: '比较湿手帕在不同条件下的变化' }] },
          { id: 'knowledge-plan', kind: 'facts', accent: 'blue', eyebrow: '知识规划', title: '知识范围', summary: '先观察蒸发，再用证据解释影响因素。',
            items: [{ label: '核心概念', value: '蒸发与温度、通风、表面积的关系' }, { label: '方法', value: '用控制变量比较实验结果' }] },
        ],
      }] };
    },
    finishGeneration: () => {
      job = { ...job, status: 'completed', step: 'completed', progress: 100, message: '课程设计已保存' };
      classroomJob = { id: 'classroom-generation-1', status: 'completed', step: 'completed', progress: 100,
        message: '课程已生成', scenesGenerated: 5, totalScenes: 5, events: [], result: { id: 'saved-classroom', scenesCount: 5 } };
    },
  };
}

async function openDiscussion(page: Page, expectQuestion = true) {
  await page.goto(`/teacher/prepare/${courseId}/verify`, { waitUntil: expectQuestion ? 'load' : 'domcontentloaded' });
  if (!expectQuestion) return;
  await expect(page.getByRole('region', { name: '当前备课问题' }).getByRole('heading', { name: latestPrompt, exact: true })).toBeVisible();
  await page.locator('[data-preparation-conversation]').evaluate((element) => element.scrollIntoView({ block: 'start' }));
}

async function expectCompactPreparationHeader(page: Page) {
  await expect(page.getByText('未命名课程', { exact: true })).toHaveCount(0);
  const title = page.getByRole('heading', { level: 1 });
  const spacing = await title.evaluate((element) => {
    const header = element.closest('header')!.getBoundingClientRect();
    const navigation = document.querySelector('.pbl-platform-topbar')!.getBoundingClientRect();
    const conversation = document.querySelector('[data-preparation-conversation]')?.getBoundingClientRect();
    return { above: header.top - navigation.bottom, below: conversation?.width ? conversation.top - header.bottom : null };
  });
  expect(spacing.above).toBeGreaterThanOrEqual(0);
  expect(spacing.above).toBeLessThanOrEqual(32);
  if (spacing.below !== null) expect(spacing.below).toBeLessThanOrEqual(24);
}

async function expectCurrentWorkArea(page: Page, prompt: string) {
  await expect(page.getByRole('region', { name: '当前备课问题' }).getByRole('heading', { name: prompt, exact: true })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: '提交回答', exact: true })).toBeInViewport({ ratio: 1 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
}

async function expectHistoryAtLatest(list: Locator) {
  await expect.poll(() => list.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(3);
}

async function expectUnifiedNavigation(page: Page) {
  const navigation = page.getByRole('navigation', { name: '教师导航', exact: true });
  await expect(navigation).toBeVisible();
  for (const [name, href] of [['教学班', '/teacher/classes'], ['课程库', '/teacher/templates'], ['教材库', '/teacher/textbooks']]) {
    await expect(navigation.getByRole('link', { name, exact: true })).toHaveAttribute('href', href);
  }
  if ((page.viewportSize()?.width ?? 0) >= 1024) {
    const positions = await page.evaluate(() => {
      const context = document.querySelector('.pbl-platform-topbar-context')!.getBoundingClientRect();
      const nav = document.querySelector('nav[aria-label="教师导航"]')!.getBoundingClientRect();
      return { contextRight: context.right, navigationLeft: nav.left };
    });
    expect(positions.navigationLeft).toBeGreaterThanOrEqual(positions.contextRight);
  }
}

for (const viewport of [{ width: 1280, height: 850 }, { width: 390, height: 844 }, { width: 320, height: 568 }, { width: 1024, height: 576 }]) {
  test(`reference textbook scopes follow the chapter tree at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const result = await mockPreparation(page);
    const mainRevision = '7b6c70bc-05a3-4b29-8787-539b203964a1';
    const supplementalRevision = '383d02ec-d3b8-4f00-9732-db11a45b390c';
    const chapterId = 'c6238bf0-b43c-45de-8a30-5beb83a5da01';
    const topicId = 'c6238bf0-b43c-45de-8a30-5beb83a5da02';
    const sections = [
      { id: chapterId, title: '第一章 物态变化', level: 0, parentId: null },
      { id: topicId, title: '第一节 汽化', level: 1, parentId: chapterId },
      { id: 'c6238bf0-b43c-45de-8a30-5beb83a5da03', title: '蒸发实验', level: 2, parentId: topicId },
      { id: 'c6238bf0-b43c-45de-8a30-5beb83a5da04', title: '第二节 液化', level: 1, parentId: chapterId },
    ];
    const science = { id: 'science', title: '小学科学', author: '科学教研组', currentRevision: { id: mainRevision, version: 1, status: 'READY', format: 'PDF' } };
    const experiments = { id: 'experiments', title: '实验活动手册', currentRevision: { id: supplementalRevision, version: 1, status: 'READY' } };
    const recommendationQueries: string[] = [];
    await page.route('**/api/textbooks?status=USABLE&view=cards', (route) => route.fulfill({ json: { textbooks: [science, experiments] } }));
    await page.route('**/api/textbooks/recommendations', (route) => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { items: [{ book: experiments }, { book: science }], related: false } });
      recommendationQueries.push(route.request().postDataJSON().query);
      return route.fulfill({ json: { items: [{ book: science, section: { id: topicId, title: sections[1].title } }], related: true } });
    });
    await page.route('**/api/textbooks/science?view=sections&*', (route) => route.fulfill({ json: { sections } }));
    const previewRequests: { chapter: string | null; revision: string | null }[] = [];
    await page.route('**/api/textbooks/science?view=section-preview&*', (route) => {
      const query = new URL(route.request().url()).searchParams;
      const chapter = query.get('sectionId');
      previewRequests.push({ chapter, revision: query.get('revisionId') });
      return route.fulfill({ json: { excerpts: [{ id: `quote-${chapter}`, sectionId: chapter, sectionTitle: '原文章节',
        text: chapter === topicId ? '蒸发可以在任何温度下发生，且只在液体表面进行。' : '物质会随温度变化在不同状态之间转变。', truncated: false }] } });
    });

    await page.goto(`/teacher/prepare/${courseId}/verify`);
    const sourceTools = page.getByRole('group', { name: '备课资料' });
    const materials = sourceTools.getByRole('button', { name: '参考资料', exact: true });
    const textbook = sourceTools.getByRole('button', { name: '引用教材', exact: true });
    await expect(materials).toBeVisible();
    expect(await materials.getAttribute('class')).toBe(await textbook.getAttribute('class'));
    const materialBox = (await materials.boundingBox())!;
    const textbookBox = (await textbook.boundingBox())!;
    expect(materialBox.x).toBeLessThan(textbookBox.x);
    expect(materialBox.y).toBe(textbookBox.y);
    const recentBooks = page.getByRole('region', { name: '最近入库教材' });
    await expect(recentBooks.getByRole('button', { name: '实验活动手册 · 预览并引用' })).toBeVisible();
    expect((await recentBooks.boundingBox())!.y).toBeGreaterThanOrEqual(textbookBox.y + textbookBox.height);
    const idea = page.getByRole('textbox', { name: '课程想法', exact: true });
    await idea.fill('我想用湿手帕讲汽化和蒸发。');
    const recommendation = page.getByRole('region', { name: '相关教材' }).getByRole('button', { name: '小学科学 · 预览并引用' });
    await expect(recommendation).toContainText('第一节 汽化');
    expect(recommendationQueries.at(-1)).toBe('我想用湿手帕讲汽化和蒸发。');
    await recommendation.click();
    const picker = page.getByRole('dialog', { name: '引用教材', exact: true });
    const selector = picker.getByRole('region', { name: '教材引用范围' });
    const preview = selector.getByRole('region', { name: '章节预览' });
    const finish = picker.getByRole('button', { name: '完成', exact: true });
    await expect(preview).toContainText('蒸发可以在任何温度下发生，且只在液体表面进行。');
    expect(previewRequests.at(-1)).toEqual({ chapter: topicId, revision: mainRevision });
    await expect(selector.getByRole('checkbox', { name: sections[1].title })).not.toBeChecked();
    await preview.getByRole('button', { name: '引用此章节', exact: true }).click();
    await finish.click();
    await expect(recommendation).toBeFocused();
    await expect(recommendation).toContainText('已引用');
    await expect(idea).toHaveValue('我想用湿手帕讲汽化和蒸发。');
    expect(result.discussionRequests).toHaveLength(0);
    await sourceTools.getByRole('button', { name: /引用教材.*1 本/ }).click();
    await selector.getByRole('button', { name: '清空全部选择' }).click();
    const book = selector.getByRole('button', { name: /^小学科学/ });
    const quoteBook = selector.getByRole('button', { name: '整本引用《小学科学》' });
    const quoteSupplement = selector.getByRole('button', { name: '整本引用《实验活动手册》' });
    const chapter = selector.getByRole('checkbox', { name: sections[0].title });
    const topic = selector.getByRole('checkbox', { name: sections[1].title });
    const experiment = selector.getByRole('checkbox', { name: sections[2].title });
    const sibling = selector.getByRole('checkbox', { name: sections[3].title });
    const search = selector.getByRole('searchbox', { name: '搜索教材' });
    await search.fill('科学教研组');
    await expect(book).toBeVisible();
    await expect(quoteSupplement).toHaveCount(0);
    await search.clear();
    await quoteBook.click();
    await expect(quoteBook).toHaveText('已引用整本');
    await expect(chapter).toHaveCount(0);
    await book.click();
    for (const row of [chapter, topic, experiment, sibling]) await expect(row).toBeChecked();
    await expect(preview).toContainText('物质会随温度变化在不同状态之间转变。');
    await selector.getByRole('button', { name: sections[1].title, exact: true }).click();
    await expect(preview).toContainText('蒸发可以在任何温度下发生，且只在液体表面进行。');
    await expect(finish).toBeInViewport({ ratio: 1 });
    await expect(finish).toHaveCSS('background-color', 'rgb(0, 61, 165)');
    await expect(preview.getByRole('link', { name: '阅读原文' })).toHaveAttribute('href', `/teacher/textbooks/science?view=read&section=${topicId}`);
    expect(previewRequests.at(-1)).toEqual({ chapter: topicId, revision: mainRevision });
    expect(result.discussionRequests).toHaveLength(0);
    await experiment.click();
    await expect(chapter).toHaveJSProperty('indeterminate', true);
    await expect(topic).not.toBeChecked();
    await expect(sibling).toBeChecked();
    await chapter.click();
    for (const row of [chapter, topic, experiment, sibling]) await expect(row).toBeChecked();
    const back = selector.getByRole('button', { name: '教材库', exact: true });
    await back.click();
    await quoteSupplement.click();
    await book.click();
    await selector.getByRole('button', { name: '清空《小学科学》的选择' }).click();
    await back.click();
    await expect(selector.getByRole('radio', { name: '设为主参考：实验活动手册' })).toBeChecked();
    await selector.getByRole('button', { name: '清空全部选择' }).click();
    await expect(selector.getByRole('radio')).toHaveCount(0);
    await book.click();
    for (const row of [chapter, topic, experiment, sibling]) await expect(row).not.toBeChecked();

    await chapter.click();
    await topic.click();
    await expect(chapter).toHaveJSProperty('indeterminate', true);
    await expect(experiment).not.toBeChecked();
    await expect(sibling).toBeChecked();
    await back.click();
    await quoteSupplement.click();
    await expect.poll(() => selector.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await finish.click();
    await expect(picker).toHaveCount(0);
    await expect(page.getByRole('button', { name: '引用教材 · 已选 2 本', exact: true })).toBeFocused();

    await page.getByRole('textbox', { name: '课程想法', exact: true }).fill('我想上一节关于蒸发的课程。');
    await page.getByRole('button', { name: '开始协同备课' }).click();
    await expect.poll(() => result.discussionRequests[0]?.textbookSelections).toEqual([
      { revisionId: mainRevision, primary: true, sectionIds: [sections[3].id] },
      { revisionId: supplementalRevision, primary: false, sectionIds: [] },
    ]);
    expect(result.discussionRequests[0]?.generationSettings).toMatchObject({ generationMode: 'standard', studentTimeReservePercent: null,
      options: { enableImageGeneration: false, enableTTS: false, enableInteractiveWhiteboard: false, enableVideoGeneration: false } });
    expect(result.errors).toEqual([]);
    expect(result.unexpected).toEqual([]);
  });
}

for (const viewport of [{ width: 1280, height: 850 }, { width: 768, height: 1024 }, { width: 390, height: 844 }, { width: 320, height: 568 }, { width: 844, height: 390 }, { width: 1024, height: 576 }]) {
  test(`the centered preparation composer keeps settings optional before discussion at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const result = await mockPreparation(page);
    await page.goto(`/teacher/prepare/${courseId}/verify`);
    const heading = page.getByRole('heading', { level: 1, name: 'AI 协同备课', exact: true });
    const more = page.getByRole('button', { name: '更多备课操作', exact: true });
    const setup = page.getByRole('region', { name: '协同备课输入', exact: true });
    const configure = setup.getByRole('button', { name: /^更多生成设置/ });
    const settings = page.getByRole('dialog', { name: '生成设置', exact: true });
    const switches = setup.getByRole('group', { name: '生成选项' });
    const idea = setup.getByRole('textbox', { name: '课程想法', exact: true });
    const start = setup.getByRole('button', { name: '开始协同备课', exact: true });
    await expect(heading).toBeVisible();
    await expect(idea).toBeInViewport({ ratio: 1 });
    const textbookEntry = setup.getByRole('button', { name: '引用教材', exact: true });
    if (viewport.height >= 568 && viewport.width <= 390) {
      await expect(start).toBeInViewport({ ratio: 1 });
      await expect(textbookEntry).toBeInViewport({ ratio: 1 });
    }
    await expect(settings).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: '导入交接包' })).toHaveCount(0);
    await expect(page.getByLabel('上传课堂资源包')).toHaveCount(0);
    await expectUnifiedNavigation(page);
    await expectCompactPreparationHeader(page);
    const ideaPosition = (await idea.boundingBox())!;
    const contentWidth = await page.evaluate(() => document.documentElement.clientWidth);
    expect(Math.abs(ideaPosition.x + ideaPosition.width / 2 - contentWidth / 2)).toBeLessThanOrEqual(2);
    expect((await switches.boundingBox())!.y).toBeGreaterThanOrEqual(ideaPosition.y + ideaPosition.height);
    for (const label of ['图片', '语音', '白板', '视频', '深度交互']) {
      await expect(switches.getByRole('button', { name: label, exact: true })).toHaveAttribute('aria-pressed', 'false');
    }
    expect((await textbookEntry.boundingBox())!.y)
      .toBeGreaterThanOrEqual((await start.boundingBox())!.y + (await start.boundingBox())!.height);

    await expect(start).toBeDisabled();
    await idea.fill('   ');
    await expect(start).toBeDisabled();
    const firstIdea = '我想上一节关于蒸发的课程。';
    await idea.fill(firstIdea);
    await switches.getByRole('button', { name: '图片', exact: true }).press('Space');
    await switches.getByRole('button', { name: '白板', exact: true }).click();
    const deepInteraction = switches.getByRole('button', { name: '深度交互', exact: true });
    await deepInteraction.click();
    await expect(deepInteraction).toHaveAttribute('aria-pressed', 'true');
    const video = switches.getByRole('button', { name: '视频', exact: true });
    await video.click();
    await expect(page.getByText('该功能暂未开放', { exact: true })).toBeVisible();
    await expect(video).toHaveAttribute('aria-pressed', 'false');
    const ideaDocumentTop = () => idea.evaluate((element) => element.getBoundingClientRect().top + window.scrollY);
    const topBeforeSettings = await ideaDocumentTop();
    await configure.click();
    await expect(settings).toBeInViewport({ ratio: 1 });
    await expect(configure).toHaveAttribute('aria-expanded', 'true');
    expect(Math.abs(await ideaDocumentTop() - topBeforeSettings)).toBeLessThanOrEqual(1);
    expect((await settings.boundingBox())!.width).toBeLessThanOrEqual(Math.min(400, viewport.width - 24));
    await expect(page.getByRole('region', { name: '当前备课问题', exact: true })).toHaveCount(0);
    const scope = settings.getByRole('combobox', { name: '生成范围', exact: true });
    const assessment = settings.getByRole('combobox', { name: '课堂检测', exact: true });
    await expect(scope).toHaveText('完整课程');
    await expect(assessment).toHaveText('普通检测');
    await scope.press('ArrowDown');
    const scopeMenu = page.getByRole('listbox', { name: '生成范围', exact: true });
    await expect(scopeMenu).toBeInViewport({ ratio: 1 });
    const testLesson = scopeMenu.getByRole('option', { name: '测试首小节', exact: true });
    await expect(testLesson).toContainText('先生成首小节，可继续补齐全课');
    await page.keyboard.press('ArrowDown');
    await expect(testLesson).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(scope).toHaveText('测试首小节');
    await expect(scope).toBeFocused();
    await assessment.click();
    const assessmentMenu = page.getByRole('listbox', { name: '课堂检测', exact: true });
    await expect(assessmentMenu).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');
    await expect(assessmentMenu).toHaveCount(0);
    await expect(assessment).toBeFocused();
    await assessment.click();
    await assessmentMenu.getByRole('option', { name: '综合简答', exact: true }).click();
    await expect(assessment).toHaveText('综合简答');
    await expect(settings.getByRole('combobox', { name: '学生机动时间' })).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    expect(result.discussionRequests).toHaveLength(0);
    await page.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await expect(configure).toBeFocused();
    await expect(idea).toHaveValue(firstIdea);
    await expect(start).toBeEnabled();
    await expect.poll(() => start.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
    await start.click();
    await expect(page.getByText('这节课面向什么年级？', { exact: true })).toBeVisible();
    expect(result.discussionRequests).toEqual([expect.objectContaining({ revision: 0, message: firstIdea, generationSettings })]);
    await expect(page.getByLabel('备课想法')).toHaveValue('');
    const followup = '45分钟，希望保留湿手帕的案例。';
    await page.getByLabel('备课想法').fill(followup);
    await more.click();
    await page.getByRole('menuitem', { name: '导入交接包', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: '准备课程资料', exact: true })).toBeVisible();
    await expect(page.getByLabel('上传课堂资源包')).toBeEnabled();
    await page.getByRole('button', { name: '返回协同备课', exact: true }).click();
    await expect(page.getByLabel('备课想法')).toHaveValue(followup);
    await page.reload();
    await expect(heading).toBeVisible();
    await expect(page.getByLabel('备课想法')).toHaveValue(followup);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await expectCompactPreparationHeader(page);
    await expect(page.getByText('这节课面向什么年级？', { exact: true })).toBeVisible();
    expect(result.discussionRequests).toHaveLength(1);
    expect(result.generationRequests).toHaveLength(0);
    await page.evaluate((id) => localStorage.removeItem(`openpbl:generation-settings:v1:e2e-teacher:${id}:collaborative-preparation`), courseId);
    await page.reload();
    await expect(page.getByText('这节课面向什么年级？', { exact: true })).toBeVisible();
    await page.getByRole('radio', { name: /小学四年级/ }).check();
    await page.getByLabel('备课想法').fill(followup);
    await page.getByRole('button', { name: '提交回答' }).click();
    const actionBar = page.getByRole('region', { name: '课程生成操作' });
    await expect(actionBar.getByRole('timer')).toBeInViewport();
    await actionBar.getByRole('button', { name: '方案与设置' }).click();
    await expect(actionBar.getByRole('timer')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '确认课程方案' })).toBeVisible();
    const review = page.getByLabel('完整课程方案', { exact: true });
    await expect(review).toContainText('45 分钟');
    await expect(review.getByRole('region', { name: '成果与评价', exact: true })).toContainText('实验记录');
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    const stages = review.getByRole('tablist', { name: '教学阶段', exact: true });
    await expect(stages.getByRole('tab')).toHaveCount(5);
    for (const name of ['知识讲授', '项目实践', '成果展示', '反思评价', '项目启动']) {
      const tab = stages.getByRole('tab', { name, exact: true });
      await expect.poll(() => tab.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      const panel = review.getByRole('tabpanel', { name, exact: true });
      await expect(panel).toContainText('引导学生明确变量');
      await expect(panel).toContainText('帮助记录证据');
      await expect(review.getByRole('tabpanel')).toHaveCount(1);
    }
    await stages.getByRole('tab', { name: '项目启动', exact: true }).press('End');
    await expect(stages.getByRole('tab', { name: '反思评价', exact: true })).toBeFocused();
    await expect(review.getByRole('tabpanel', { name: '反思评价', exact: true })).toBeVisible();
    const savedSettings = page.getByRole('region', { name: '已确认的生成设置', exact: true });
    await expect(savedSettings).toContainText('测试首小节 · 综合简答 · 深度交互');
    await expect(savedSettings).toContainText('生成图片、互动白板');
    await expect(page.getByRole('combobox', { name: '生成范围', exact: true })).toHaveCount(0);
    await expectUnifiedNavigation(page);
    expect(result.generationRequests).toHaveLength(0);
    const geometry = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, content: document.documentElement.scrollWidth }));
    expect(geometry.content).toBeLessThanOrEqual(geometry.viewport + 1);
    await page.getByRole('button', { name: '确认方案并开始生成' }).click();
    await expect.poll(() => result.generationRequests.length).toBe(1);
    const { studentTimeReservePercent, ...savedOptions } = generationSettings;
    expect(studentTimeReservePercent).toBeNull();
    expect(result.generationRequests[0]).toMatchObject({ preparationSessionId: 'preparation-1', preparationRevision: 3, ...savedOptions });
    expect(result.generationRequests[0]).not.toHaveProperty('studentTimeReservePercent');
    expect(result.generationRequests[0]).not.toHaveProperty('resourcePackageId');
    expect(result.errors).toEqual([]);
    expect(result.unexpected).toEqual([]);
  });
}

test('the preparation composer adapts to live changes in width and height', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const result = await mockPreparation(page);
  await page.goto(`/teacher/prepare/${courseId}/verify`);
  const idea = page.getByRole('textbox', { name: '课程想法', exact: true });
  const start = page.getByRole('button', { name: '开始协同备课', exact: true });
  const configure = page.getByRole('button', { name: /^更多生成设置/ });
  const settings = page.getByRole('dialog', { name: '生成设置', exact: true });
  await idea.fill(draft);
  const wide = (await idea.boundingBox())!;
  const wideButton = (await start.boundingBox())!;
  await page.setViewportSize({ width: 1920, height: 576 });
  await expect.poll(async () => (await idea.boundingBox())!.height).toBeLessThan(wide.height);
  await expect.poll(async () => (await idea.boundingBox())!.width).toBeCloseTo(wide.width, 0);

  await page.setViewportSize({ width: 320, height: 568 });
  await expect.poll(async () => (await idea.boundingBox())!.width).toBeLessThan(wide.width / 2);
  await expect.poll(async () => (await start.boundingBox())!.height).toBeLessThan(wideButton.height);
  await expect.poll(async () => (await start.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expect(start).toBeInViewport({ ratio: 1 });
  await configure.click();
  await expect(settings).toBeInViewport({ ratio: 1 });
  const references = page.getByRole('button', { name: '参考资料', exact: true });
  await references.click();
  await expect(settings).toHaveCount(0);
  await expect(references).toHaveAttribute('aria-expanded', 'true');
  await expect(idea).toHaveValue(draft);
  expect(result.discussionRequests).toHaveLength(0);
  expect(result.errors).toEqual([]);
  expect(result.unexpected).toEqual([]);
});

test('continuing discussion cancels the pending generation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.install();
  const result = await mockPreparation(page, { initialSession: longDiscussion() });
  await openDiscussion(page);
  await page.getByLabel('备课想法').fill(draft);
  await page.getByRole('button', { name: '提交回答' }).click();
  const actionBar = page.getByRole('region', { name: '课程生成操作' });
  await expect(actionBar.getByRole('timer')).toBeInViewport();
  await expect(actionBar.getByRole('button', { name: '继续讨论' })).toBeInViewport();
  await expect(actionBar.getByRole('button', { name: '开始生成' })).toBeInViewport();
  await actionBar.getByRole('button', { name: '继续讨论' }).click();
  await expect(page.getByRole('heading', { name: nextPrompt })).toBeVisible();
  await page.clock.runFor(16_000);
  expect(result.discussionRequests).toHaveLength(2);
  expect(result.discussionRequests[1].action).toBe('continue');
  expect(result.generationRequests).toHaveLength(0);
  expect(result.errors).toEqual([]);
  expect(result.unexpected).toEqual([]);
});

test('the generation queue shows live rank, respects reduced motion and releases the canvas when admitted', async ({ page }) => {
  const result = await mockPreparation(page);
  result.queueAt(3);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(`/teacher/prepare/${courseId}/verify`);
  const queue = page.getByRole('region', { name: '课程排队' });
  await expect(queue.getByText('排队等候')).toHaveAttribute('aria-current', 'step');
  await expect(queue.getByRole('heading')).toHaveText('当前排第 3 位');
  await expect(queue.getByRole('timer')).toHaveText(/4[34] 秒/);
  const motions = () => queue.evaluate(node => node.getAnimations({ subtree: true })
    .filter(animation => animation.playState === 'running' && animation.effect?.getTiming().iterations === Infinity).length);
  await expect.poll(motions).toBeGreaterThan(3);
  for (const [width, height] of [[1440, 900], [1024, 560], [1180, 820], [768, 1024], [844, 390], [390, 844], [320, 568]]) {
    await page.setViewportSize({ width, height });
    await expect(queue.getByRole('heading')).toBeInViewport();
    await expect(queue.getByText(/离开后保留排位/)).toBeInViewport();
    await expect(page.getByRole('button', { name: '返回课程库' })).toBeInViewport();
    await expect(page.getByRole('button', { name: '中断生成' })).toBeInViewport();
    await expect(page.getByRole('progressbar', { name: '课程生成总进度' })).toHaveCount(0);
    expect(await queue.evaluate(node => Math.max(node.scrollWidth - node.clientWidth,
      node.getBoundingClientRect().bottom - innerHeight))).toBeLessThanOrEqual(1);
  }
  await page.context().setOffline(true);
  await expect(queue.getByRole('heading')).toHaveText('上次同步时，当前排第 3 位');
  await expect.poll(motions).toBe(0);
  result.queueAt(2);
  await page.context().setOffline(false);
  await expect(queue.getByRole('heading')).toHaveText('当前排第 2 位');
  await expect.poll(motions).toBeGreaterThan(3);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(motions).toBe(0);
  result.queueAt(1);
  await expect(queue.getByRole('heading')).toHaveText('当前排第 1 位');
  result.showSavedStages();
  await expect(page.getByRole('navigation', { name: '生成记录' })).toBeVisible();
  await expect(queue).toHaveCount(0);
  expect(result.generationRequests).toHaveLength(0);
  expect(result.generationWrites).toEqual([]);
  expect(result.errors).toEqual([]);
  expect(result.unexpected).toEqual([]);
});

test('leaving a queued course for the library and reopening only reads its current position', async ({ page }) => {
  const result = await mockPreparation(page);
  result.queueAt(3);
  await page.goto(`/teacher/prepare/${courseId}/verify`);
  await expect(page.getByRole('heading', { name: '当前排第 3 位' })).toBeVisible();
  await page.getByRole('button', { name: '返回课程库' }).click();
  await expect(page).toHaveURL(/\/teacher\/templates$/);
  result.queueAt(2);
  await page.getByRole('link', { name: '查看生成进度' }).click();
  await expect(page.getByRole('heading', { name: '当前排第 2 位' })).toBeVisible();
  result.queueAt(1);
  await page.reload();
  await expect(page.getByRole('heading', { name: '当前排第 1 位' })).toBeVisible();
  result.showSavedStages();
  await expect(page.getByRole('navigation', { name: '生成记录' })).toBeVisible();
  expect(result.generationWrites).toEqual([]);
  expect(result.errors).toEqual([]);
  expect(result.unexpected).toEqual([]);
});

test('automatically starts, browses saved cards, and opens the finished course overview', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.clock.install();
  const result = await mockPreparation(page, { initialSession: longDiscussion() });
  await openDiscussion(page);
  await page.getByLabel('备课想法').fill(draft);
  await page.getByRole('button', { name: '提交回答' }).click();
  await expect(page.getByRole('timer')).toContainText('秒后自动开始生成');
  expect(result.generationRequests).toHaveLength(0);
  await page.clock.runFor(16_000);
  await expect(page.getByRole('heading', { name: '等待生成课程' })).toBeVisible();
  expect(result.discussionRequests.at(-1)).toMatchObject({ action: 'confirm', revision: 16 });
  expect(result.generationRequests).toHaveLength(1);
  expect(result.generationRequests[0]).toMatchObject({ preparationSessionId: 'preparation-1', preparationRevision: 17 });

  result.showSavedStages();
  await page.clock.runFor(2_100);
  await expect(page.getByTestId('quick-generation-command-bar').getByRole('progressbar', { name: '课程生成总进度' })).toBeVisible();
  const card = page.getByTestId('quick-generation-main-card-stage');
  await expect(card.getByRole('heading', { name: '正在编排页面大纲' })).toBeVisible();
  await card.evaluate(element => {
    element.addEventListener('animationstart', event => {
      if (event.target instanceof HTMLElement && event.target.dataset.direction) {
        element.setAttribute('data-observed-turn', event.target.dataset.direction);
      }
    });
  });
  const previous = card.getByRole('button', { name: '查看上一张：知识范围' });
  await previous.click();
  await expect(card.getByRole('heading', { name: '知识范围' })).toBeVisible();
  await expect(card).toHaveAttribute('data-observed-turn', 'previous');
  const sideCards = card.locator('[data-side][data-accent]');
  await expect(sideCards).toHaveCount(2);
  await expect.poll(() => sideCards.evaluateAll(elements => elements.map(element =>
    element.getAnimations().some(animation => animation.playState === 'running' && animation.effect?.getTiming().iterations === Infinity),
  ))).toEqual([true, true]);
  await page.clock.runFor(2_400);
  await expect(card.getByRole('heading', { name: '知识范围' })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await card.evaluate((target) => {
    const start = new Touch({ identifier: 1, target, clientX: 280, clientY: 420 });
    const end = new Touch({ identifier: 1, target, clientX: 100, clientY: 418 });
    target.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [start] }));
    target.dispatchEvent(new TouchEvent('touchend', { bubbles: true, changedTouches: [end] }));
  });
  await expect(card.getByRole('heading', { name: '正在编排页面大纲' })).toBeVisible();
  await expect(card).toHaveAttribute('data-observed-turn', 'next');
  await expect(card.getByRole('button', { name: '查看上一张：知识范围' })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.clock.runFor(400);

  result.finishGeneration();
  await page.clock.runFor(4_200);
  await expect(page).toHaveURL(`/teacher/prepare/${courseId}/preview?view=overview&classroomId=saved-classroom`, { timeout: 15_000 });
  await expect(page.getByRole('heading', { name: '课程总览', exact: true })).toBeVisible();
  expect(result.generationRequests).toHaveLength(1);
  expect(result.errors).toEqual([]);
  expect(result.unexpected).toEqual([]);
});

test('an existing server discussion restores an unsent idea without adding another turn', async ({ page }) => {
  const result = await mockPreparation(page, { initialSession: longDiscussion() });
  await page.addInitScript(({ id, message }) => {
    sessionStorage.setItem(`openpbl:preparation-message:v1:e2e-teacher:${id}`, message);
  }, { id: courseId, message: draft });
  await page.goto(`/teacher/prepare/${courseId}/verify`);
  await expect(page.getByRole('region', { name: '当前备课问题' })).toContainText(latestPrompt);
  await expect(page.getByRole('textbox', { name: '备课想法', exact: true })).toHaveValue(draft);
  expect(result.discussionRequests).toHaveLength(0);
  expect(result.generationRequests).toHaveLength(0);
  expect(result.errors).toEqual([]);
  expect(result.unexpected).toEqual([]);
});

for (const viewport of [{ width: 1280, height: 850 }, { width: 1024, height: 576 }, { width: 390, height: 844 }, { width: 844, height: 390 }, { width: 768, height: 1024 }]) {
  test(`long preparation history keeps the current question and answer accessible at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const result = await mockPreparation(page, { initialSession: longDiscussion(), continueDiscussion: true });
    await openDiscussion(page);
    await expectCurrentWorkArea(page, latestPrompt);
    await expect(page.getByRole('list', { name: '备课讨论记录' })).toHaveCount(0);
    await page.getByRole('textbox', { name: '备课想法' }).fill(draft);
    await page.reload();
    await expect(page.getByRole('textbox', { name: '备课想法' })).toHaveValue(draft);
    await expectCurrentWorkArea(page, latestPrompt);
    expect(result.discussionRequests).toHaveLength(0);

    // Reading the end of a long question must not carry that scroll into the next one.
    await page.locator('[data-preparation-current-scroll]').evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await page.getByRole('button', { name: '提交回答', exact: true }).click();
    await expectCurrentWorkArea(page, nextPrompt);
    await expect(page.getByRole('textbox', { name: '备课想法' })).toHaveValue('');
    await expect.poll(() => page.locator('[data-preparation-current-scroll]').evaluate((element) => element.scrollTop)).toBeLessThan(2);
    expect(result.discussionRequests).toHaveLength(1);
    expect(result.discussionRequests[0].message).toBe(draft);
    expect(result.generationRequests).toHaveLength(0);

    await page.getByRole('button', { name: /沟通记录/ }).click();
    const history = page.getByRole('dialog', { name: '沟通记录', exact: true });
    const list = history.getByRole('list', { name: '备课讨论记录' });
    await expectHistoryAtLatest(list);
    await expect(list.getByText(nextPrompt, { exact: true })).toBeInViewport();
    await expect(list.getByText(draft, { exact: true })).toBeVisible();
    await expect(history.getByRole('button', { name: '返回当前问题' })).toBeInViewport({ ratio: 1 });
    await history.getByRole('button', { name: '返回当前问题' }).click();
    await expect(history).toHaveCount(0);
    await expectCurrentWorkArea(page, nextPrompt);
    expect(result.errors).toEqual([]);
    expect(result.unexpected).toEqual([]);
  });
}

test('preparation keyboard shortcuts preserve multiline and composing input', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  const result = await mockPreparation(page, { initialSession: longDiscussion(), continueDiscussion: true });
  await openDiscussion(page);
  const answer = page.getByRole('textbox', { name: '备课想法' });
  await answer.fill(draft);
  await answer.press('End');
  await answer.press('Enter');
  await answer.pressSequentially('学生需要解释观察的依据。');
  await expect(answer).toHaveValue(`${draft}\n学生需要解释观察的依据。`);
  for (const composing of [{ isComposing: true }, { keyCode: 229 }]) {
    await answer.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true, ...composing });
  }
  expect(result.discussionRequests).toHaveLength(0);
  await answer.press('Control+Enter');
  await expect.poll(() => result.discussionRequests.length).toBe(1);
  await expectCurrentWorkArea(page, nextPrompt);
  expect(result.discussionRequests[0].message).toBe(`${draft}\n学生需要解释观察的依据。`);
  await answer.fill('最后让每位学生用一句话说明证据。');
  await answer.press('Meta+Enter');
  await expect.poll(() => result.discussionRequests.length).toBe(2);
  await expect(answer).toHaveValue('');
  expect(result.discussionRequests[1].message).toBe('最后让每位学生用一句话说明证据。');
  expect(result.generationRequests).toHaveLength(0);
  expect(result.errors).toEqual([]);
  expect(result.unexpected).toEqual([]);
});

test('history shows actual questions and preserves an older reading position during a reply', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 576 });
  const result = await mockPreparation(page, { initialSession: longDiscussion(), continueDiscussion: true, processing: true });
  await openDiscussion(page);
  await page.getByRole('textbox', { name: '备课想法' }).fill(draft);
  await page.getByRole('button', { name: '提交回答', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '备课想法' })).toBeDisabled();
  await page.getByRole('button', { name: /沟通记录/ }).click();
  const history = page.getByRole('dialog', { name: '沟通记录', exact: true });
  const list = history.getByRole('list', { name: '备课讨论记录' });
  await expectHistoryAtLatest(list);
  await expect(list.getByText(draft, { exact: true })).toBeInViewport();
  await list.evaluate((element) => { element.scrollTop = 0; element.dispatchEvent(new Event('scroll')); });
  await expect(list.getByText('第 1 轮具体问题：学生需要哪些观察支持？', { exact: true })).toBeInViewport();
  await expect(list.getByText('AI 备课伙伴', { exact: true }).first()).toBeVisible();
  await expect(history.getByRole('button', { name: '回到最新记录' })).toBeVisible();
  result.completeProcessing();
  await expect(list.getByText(nextPrompt, { exact: true })).toBeAttached();
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeLessThan(2);
  await expect(list.getByText('第 1 轮具体问题：学生需要哪些观察支持？', { exact: true })).toBeInViewport();
  await history.getByRole('button', { name: '回到最新记录' }).click();
  await expectHistoryAtLatest(list);
  await expect(list.getByText(nextPrompt, { exact: true })).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(history).toHaveCount(0);
  await expect(page.getByRole('button', { name: /沟通记录/ })).toBeFocused();
  await expectCurrentWorkArea(page, nextPrompt);
  expect(result.discussionRequests).toHaveLength(1);
  expect(result.generationRequests).toHaveLength(0);
  expect(result.errors).toEqual([]);
  expect(result.unexpected).toEqual([]);
});
