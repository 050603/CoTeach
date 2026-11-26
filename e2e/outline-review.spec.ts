import { workspaceReminderFixture } from '../scripts/lib/workspace-reminder-fixture.mjs';
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { DEFAULT_STAGES } from '../src/lib/session/types';

test.use({ locale: 'zh-CN' });

const courseId = 'e2e-outline-review';
const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL || 'http://localhost:3000';
const date = '2026-11-06T00:00:00.000Z';
const sections = Array.from({ length: 12 }, (_, index) => ({ id: `section-${index + 1}`, title: `知识小节 ${index + 1}：观察、比较与证据分析` }));
const outlines = sections.flatMap((section, index) => ['slide', 'slide', 'quiz'].map((type, page) => ({
  id: `${section.id}-page-${page + 1}`, title: `${section.title} · ${page === 2 ? '节末检测' : `讲授 ${page + 1}`}`,
  type, description: '比较观察证据，说明结论成立的条件。', keyPoints: ['保留完整观察事实', '依据证据说明推理', '区分结论与适用边界'],
  order: index * 3 + page + 1, lectureSectionId: section.id, lectureSectionTitle: section.title,
  stageKey: 'ai-learning', stageLabel: '知识讲授', audience: 'student', targetDurationSec: 120,
  teachingBrief: { teachingPlan: { newContent: '原始讲授内容。'.repeat(50), reasoningSteps: ['比较条件并判断证据是否充分。'] }, examples: ['比较两组观察记录。'] },
})));
const blueprint = {
  budget: { totalDurationSec: 4320 },
  sections: [...sections.map((section) => ({ ...section, learningObjective: '能够依据观察证据解释结论。',
    teachingDurationSec: 240, learnerActivityDurationSec: 60, assessmentDurationSec: 60,
    units: [{ id: `${section.id}-unit`, title: `讲授单元：${section.title}`, explanation: '保留依据和边界。' }],
    pages: [{ id: `${section.id}-blueprint-page`, title: `蓝图页面：${section.title}`, type: 'slide', unitIds: [`${section.id}-unit`], keyPoints: ['依据证据形成结论。'] }],
  })), { id: 'blueprint-only', title: '待生成页面的小节', units: [], pages: [], teachingDurationSec: 60, learnerActivityDurationSec: 0, assessmentDurationSec: 0 }],
};

async function openOutlineReview(page: Page, readOnly = false, firstSection = false, shortLecture = false) {
  const secretFile = process.env.OPENPBL_E2E_JWT_SECRET_FILE;
  const secret = secretFile ? readFileSync(secretFile, 'utf8').trim() : process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new Error('Outline browser checks require OPENPBL_E2E_JWT_SECRET_FILE or JWT_SECRET.');
  const token = await new SignJWT({ role: 'teacher', sv: 1, username: 'e2e-outline', displayName: '大纲验收教师' })
    .setProtectedHeader({ alg: 'HS256' }).setSubject('e2e-outline-teacher').setIssuer('openpbl').setAudience('openpbl-app').setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
  await page.context().addCookies([{ name: 'openpbl_teacher', value: token, domain: new URL(baseURL).hostname, path: '/', httpOnly: true, sameSite: 'Lax' }]);
  const preview = shortLecture ? [
    ...outlines.slice(0, 9).filter(item => item.type !== 'quiz'),
    { ...outlines[8], id: 'ai-learning-final-check', lectureSectionId: 'ai-learning-final-check',
      lectureSectionTitle: '知识讲授综合检测', title: '知识讲授综合检测' },
  ].map((item, order) => ({ ...item, order, assessmentPlacement: 'lecture-end' })) : outlines;
  const errors: string[] = [];
  const unexpected: string[] = [];
  const writes: Record<string, unknown>[] = [];
  const course = { id: courseId, version: 1, name: '长大纲浏览验收', subject: '科学', grade: '四年级', hours: 2, status: 'draft', summary: '', drivingQuestion: '', stages: DEFAULT_STAGES, currentStageIndex: 0, students: [], resources: [], groups: [], createdAt: date, updatedAt: date,
    content: { pblOutline: '', knowledgePoints: [], lessonOutline: [], evaluationPlan: { dimensions: [], overallRubric: '' } } };
  const job = { id: 'outline-job', status: readOnly ? 'running' : 'paused', step: 'outlineReview', stepIndex: 3, progress: 60, message: '大纲等待确认', reviewStatus: readOnly ? 'unavailable' : 'paused', reviewKind: 'outline', estimatedRemainingSeconds: 120,
    requestPreview: { teacherBrief: '按知识小节检查观察与推理过程。', generationScope: 'test-lesson',
      ...(firstSection ? { testLessonPlanning: 'first-section-v1' } : {}) },
    trace: [{ step: 'lessonOutline', status: 'completed', message: '页面大纲已保存', artifacts: [{ id: 'new-system-pages', kind: 'pages', title: '课程大纲已准备', eyebrow: '页面大纲', summary: '12 个小节，36 个页面。', accent: 'blue', items: [] }] }] };
  page.on('pageerror', (error) => errors.push(error.message));
  await page.routeWebSocket((url) => !url.pathname.includes('_next'), (socket) => socket.onMessage(() => {}));
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const json = (value: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(value) });
    if (request.method() === 'GET' && path === workspaceReminderFixture.path) return json(workspaceReminderFixture.empty);
    if (path === '/api/auth/me') return json({ user: { id: 'e2e-outline-teacher', role: 'teacher', name: '大纲验收教师' } });
    if (path === '/api/courses') return json({ courses: [course], user: { role: 'teacher', name: '大纲验收教师' }, hydrated: true, updatedAt: date });
    if (path.endsWith('/state')) return json({ course, eventCursor: '0' });
    if (path.endsWith('/events')) return json({ events: [], nextCursor: '0', hasMore: false, courseVersion: 1 });
    if (path.endsWith('/presence')) return json({ members: [], degraded: false });
    if (path === '/api/textbooks') return json({ textbooks: [] });
    if (path.endsWith('/resource-package') || path.endsWith('/generation')) return json({ backgroundEnabled: true, job: null });
    if (path.endsWith('/collaborative-preparation')) return json({ session: null });
    if (path.endsWith('/design-generation')) {
      if (request.method() !== 'GET') {
        writes.push(request.postDataJSON());
        // Keep the review open so the test can verify the exact submitted full course.
        return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ detail: '验收用保存失败，请重试' }) });
      }
      return json({ backgroundEnabled: true, job, outlinePreview: firstSection ? outlines.slice(0, 3) : preview,
        blueprintPreview: firstSection ? { ...blueprint, sections: blueprint.sections.slice(0, 1) } : shortLecture
          ? { ...blueprint, lectureEndAssessmentSectionId: sections[2].id, sections: blueprint.sections.slice(0, 3) } : blueprint });
    }
    unexpected.push(`${request.method()} ${path}`);
    return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
  });
  await page.goto(`/teacher/prepare/${courseId}/verify`);
  await page.getByRole('button', { name: readOnly ? '查看大纲与蓝图' : '选择测试小节', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: firstSection ? '查看首小节大纲与教学蓝图' : readOnly ? '查看课程大纲与教学蓝图' : '审阅课程页面大纲' });
  await expect(dialog).toBeVisible();
  return { dialog, writes, errors, unexpected };
}

for (const viewport of [{ width: 1280, height: 850 }, { width: 1024, height: 576 }, { width: 844, height: 390 }, { width: 390, height: 844 }]) {
  if (viewport.width === 1280 || viewport.width === 390) test(`short lecture sections can be selected without an intermediate quiz at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const { dialog, writes, errors, unexpected } = await openOutlineReview(page, false, false, true);
    if (viewport.width < 768) await dialog.getByRole('button', { name: /小节目录/ }).click();
    await dialog.getByRole('radio', { name: sections[1].title, exact: true }).check();
    await expect(dialog.getByRole('article')).toHaveCount(2);
    await dialog.getByRole('button', { name: '生成所选小节', exact: true }).click();
    await expect(dialog.getByRole('alert')).toHaveText('暂时无法保存大纲并继续生成。请联系管理员协助排查。');
    expect(writes[0]).toMatchObject({ testSectionId: sections[1].id });
    expect((writes[0].sceneOutlines as typeof outlines).map(item => item.type)).toEqual([...Array(6).fill('slide'), 'quiz']);
    expect(errors).toEqual([]);
    expect(unexpected).toEqual([]);
  });

  if (viewport.width === 1280) test(`first-section trial opens its outline without pausing at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const { dialog, writes, errors, unexpected } = await openOutlineReview(page, true, true);
    await expect(dialog.getByRole('article')).toHaveCount(3);
    await expect(dialog.getByRole('radio')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: '生成所选小节', exact: true })).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
    expect(unexpected).toEqual([]);
  });

  test(`long outlines keep test selection and actions accessible at ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    const { dialog, writes, errors, unexpected } = await openOutlineReview(page);
    const content = dialog.getByTestId('outline-review-scroll-area');
    const generate = dialog.getByRole('button', { name: '生成所选小节', exact: true });
    await expect(content.getByRole('article')).toHaveCount(3);
    await expect(generate).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath('outline-review.png'), animations: 'disabled' });
    if (viewport.width < 768) await dialog.getByRole('button', { name: /小节目录/ }).click();
    const search = dialog.getByRole('searchbox', { name: '搜索小节或页面' });
    await search.fill('知识小节 12');
    await dialog.getByRole('radio', { name: sections[11].title, exact: true }).check();
    await expect(dialog.getByText(`已选：${sections[11].title} · 3 页 · 约 6 分钟`, { exact: true })).toBeVisible();
    await expect(content.getByRole('article')).toHaveCount(3);
    const title = content.getByRole('article').first().locator('textarea').first();
    await title.fill('保留教师修改的第十二小节');
    if (viewport.width < 768) await dialog.getByRole('button', { name: /小节目录/ }).click();
    await search.fill('知识小节 1：');
    await dialog.getByRole('button', { name: `查看${sections[0].title}`, exact: true }).click();
    await expect(dialog.getByText(`已选：${sections[11].title} · 3 页 · 约 6 分钟`, { exact: true })).toBeVisible();
    await content.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await expect(content.getByRole('article').last().getByRole('button', { name: '3 道题', exact: true })).toBeInViewport({ ratio: 1 });
    await expect(generate).toBeInViewport({ ratio: 1 });
    await expect.poll(() => dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await generate.click();
    await expect(dialog.getByRole('alert')).toHaveText('暂时无法保存大纲并继续生成。请联系管理员协助排查。');
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ action: 'resume', reviewKind: 'outline', testSectionId: 'section-12' });
    const submitted = writes[0].sceneOutlines as typeof outlines;
    expect(submitted).toHaveLength(36);
    expect(submitted[0].title).toBe(outlines[0].title);
    expect(submitted[33].title).toBe('保留教师修改的第十二小节');
    expect(errors).toEqual([]);
    expect(unexpected).toEqual([]);
  });
}

test('saved outline browsing and blueprint use the same section directory', async ({ page }) => {
  const { dialog, writes, errors, unexpected } = await openOutlineReview(page, true);
  await expect(dialog.getByRole('radio')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '生成所选小节', exact: true })).toHaveCount(0);
  await dialog.getByRole('button', { name: `查看${sections[11].title}`, exact: true }).click();
  await expect(dialog.getByRole('article')).toHaveCount(3);
  await dialog.getByRole('button', { name: '教学蓝图', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: `12. ${sections[11].title}`, exact: true })).toBeVisible();
  await expect(dialog.getByText(`讲授单元：${sections[0].title}`, { exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
  expect(unexpected).toEqual([]);
});

test('a missing title in another section can be located and corrected', async ({ page }) => {
  const { dialog, writes, errors, unexpected } = await openOutlineReview(page);
  await dialog.getByRole('button', { name: `查看${sections[11].title}`, exact: true }).click();
  const invalidTitle = dialog.locator('#outline-scene-section-12-page-3 textarea').first();
  await invalidTitle.fill('');
  await dialog.getByRole('button', { name: `查看${sections[0].title}`, exact: true }).click();
  const locate = dialog.getByRole('button', { name: '1 个页面缺少标题，点击定位', exact: true });
  await locate.click();
  await expect(invalidTitle).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole('button', { name: '生成所选小节', exact: true })).toBeDisabled();
  await invalidTitle.fill('已修正的节末检测标题');
  await expect(locate).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
  expect(unexpected).toEqual([]);
});

test('unsubmitted key point text survives browsing another section', async ({ page }) => {
  const { dialog, writes, errors, unexpected } = await openOutlineReview(page);
  const draft = () => dialog.getByRole('article').first().locator('input[type="text"]');
  await draft().fill('切换后仍保留的要点草稿');
  await dialog.getByRole('button', { name: `查看${sections[11].title}`, exact: true }).click();
  await expect(dialog.locator('#outline-scene-section-1-page-1')).toHaveCount(0);
  await dialog.getByRole('button', { name: '查看待生成页面的小节', exact: true }).click();
  await expect(dialog.getByText(/当前小节的页面大纲尚未生成/)).toBeVisible();
  await dialog.getByRole('button', { name: `查看${sections[0].title}`, exact: true }).click();
  await expect(draft()).toHaveValue('切换后仍保留的要点草稿');
  await draft().press('Enter');
  await expect(draft()).toHaveValue('');
  await expect(dialog.getByRole('article').first().getByText('切换后仍保留的要点草稿', { exact: true })).toBeVisible();
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
  expect(unexpected).toEqual([]);
});

test('quiz settings remain clickable above the outline window', async ({ page }) => {
  const { dialog, writes, errors, unexpected } = await openOutlineReview(page);
  const quiz = dialog.locator('#outline-scene-section-1-page-3');
  await quiz.getByRole('button', { name: '3 道题', exact: true }).click();
  const settings = page.getByRole('dialog').filter({ has: page.getByText('测验设置', { exact: true }) });
  await settings.getByRole('button', { name: 'Increase', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await expect(quiz.getByRole('button', { name: '4 道题', exact: true })).toBeVisible();
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
  expect(unexpected).toEqual([]);
});
