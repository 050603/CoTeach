import { workspaceReminderFixture } from '../scripts/lib/workspace-reminder-fixture.mjs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { SignJWT } from 'jose';

const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL || 'http://127.0.0.1:3000';
const courseId = 'matching-layout-course';
const classroomId = 'matching-layout-classroom';
const sceneId = 'matching-layout-quiz';
const questionId = 'matching-layout-question';
const now = '2026-11-09T00:00:00.000Z';
const pairs = Array.from({ length: 6 }, (_, index) => ({
  leftId: `L${index + 1}`,
  left: `情境 ${index + 1}：学生在不同地点记录鸟类数量，需要说明观察日期、观察范围和持续时间，再判断两份记录是否能够直接比较。请根据该情境的条件选择完整的处理方法，并保留所有必要的事实依据。`,
  rightId: `R${index + 1}`,
  right: `方法 ${index + 1}：先核对原始记录中的观察日期、地点范围和持续时间，将条件不一致的记录分别标注；统一比较口径后再计算数量差异，并在结论中说明证据适用的范围以及尚不能确定的问题。`,
}));

test.use({ baseURL, serviceWorkers: 'block', reducedMotion: 'reduce', locale: 'zh-CN' });

/** Real teacher preview and quiz renderer; every business API stays in this fixture. */
async function mountMatchingPreview(page: Page) {
  const errors: string[] = [], unexpected: string[] = [], learningWrites: string[] = [];
  const scenes = [{
    id: sceneId, outlineId: sceneId, stageId: classroomId, type: 'quiz', title: '观察条件匹配', order: 0,
    audience: 'student', stageKey: 'ai-learning', generationPurpose: 'knowledge-teaching',
    knowledgePointIds: ['observation'], actions: [],
    content: { type: 'quiz', questions: [{
      id: questionId, type: 'matching', format: 'matching', question: '为每种观察情境选择对应的完整处理方法。',
      points: 6, matchingPairs: pairs, answer: pairs.map(pair => `${pair.leftId}:${pair.rightId}`),
      analysis: '先核对观察条件，再使用一致的比较口径，并说明结论的证据边界。', knowledgePointIds: ['observation'],
    }] },
  }];
  const classroom = { stage: { id: classroomId, name: '长文本匹配题', createdAt: 1, updatedAt: 1, whiteboard: [] }, scenes };
  const course = {
    id: courseId, version: 1, teacherId: 'matching-layout-teacher', name: '长文本匹配题', status: 'preparing',
    subject: '科学', grade: '初中', hours: 1, summary: '', drivingQuestion: '怎样比较观察记录？',
    createdAt: now, updatedAt: now, currentStageIndex: 0, aiLearningClassroomId: classroomId,
    stages: [{ key: 'ai-learning', label: '知识讲授', view: 'ai-learning' }], students: [], resources: [], groups: [],
    content: { knowledgePoints: [{ id: 'observation', name: '观察条件' }], pblOutline: '', lessonOutline: [],
      evaluationPlan: { dimensions: [], overallRubric: '' }, _openmaicClassroomId: classroomId,
      _openmaicSceneOutlines: scenes.map(scene => ({ id: scene.id, title: scene.title, type: scene.type, order: scene.order,
        stageKey: 'ai-learning', audience: 'student', keyPoints: [], description: scene.title })) },
  };
  const secret = (await readFile(process.env.OPENPBL_E2E_JWT_SECRET_FILE || 'deploy/secrets/jwt_secret.txt', 'utf8')).trim();
  const token = await new SignJWT({ role: 'teacher', sv: 1, username: 'matching-layout-teacher', displayName: '匹配题预览教师' })
    .setProtectedHeader({ alg: 'HS256' }).setSubject('matching-layout-teacher').setIssuer('openpbl').setAudience('openpbl-app')
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
  await page.context().addCookies([{ name: 'openpbl_teacher', value: token, url: baseURL }]);
  await page.addInitScript(({ sceneId, questionId }) => {
    localStorage.setItem(`quizAnswers:${sceneId}`, JSON.stringify({ [questionId]: ['student-original'] }));
  }, { sceneId, questionId });
  await page.routeWebSocket(url => !url.pathname.startsWith('/_next/'), socket => socket.close());
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (/learning-events|openmaic\/progress/.test(path)) {
      if (request.method() !== 'GET') learningWrites.push(`${request.method()} ${path}`);
      return json({});
    }
    if (request.method() !== 'GET') {
      unexpected.push(`${request.method()} ${path}`);
      return route.fulfill({ status: 405, contentType: 'application/json', body: '{}' });
    }
    if (request.method() === 'GET' && path === workspaceReminderFixture.path) return json(workspaceReminderFixture.empty);
    if (path === '/api/auth/me') return json({ user: { id: 'matching-layout-teacher', role: 'teacher', displayName: '匹配题预览教师' } });
    if (path === '/api/courses') return json({ courses: [course], hydrated: true, user: { role: 'teacher', name: '匹配题预览教师' } });
    if (path.endsWith('/state')) return json({ course, eventCursor: '0' });
    if (path.endsWith('/events')) return json({ events: [], nextCursor: '0', hasMore: false, courseVersion: 1 });
    if (path.endsWith('/presence')) return json({ members: [] });
    if (path.endsWith('/resource-repair')) return json({ issues: [] });
    if (path.endsWith('/resource-package') || path.endsWith('/generation')) return json({ backgroundEnabled: true, job: null });
    if (path.endsWith('/design-workspace')) return json({ publication: { latestVersion: 1, draftVersion: 1, publishedVersion: null } });
    if (path.endsWith('/quality-review')) return json({ required: false, classroom });
    if (path === '/api/openmaic/classroom') return json({ success: true, classroom });
    if (path.endsWith('/lecture-chat')) return json({ thread: { id: 'matching-thread', page: { classroomId, sceneId },
      pageTitle: '观察条件匹配', messages: [] }, requests: [], writable: true, pageFingerprint: 'matching-v1' });
    if (path === '/api/knowledge-lecture/settings') return json({ settings: { ttsProviderId: 'browser' } });
    if (/provider|server-providers/.test(path)) return json({ providers: {}, tts: {}, asr: {}, pdf: {}, image: {}, video: {}, webSearch: {} });
    unexpected.push(`${request.method()} ${path}`);
    return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
  });
  await page.goto(`/teacher/prepare/${courseId}/preview?view=content&stage=ai-learning&sceneId=${sceneId}`);
  const host = page.locator('[data-stage-host-mode="teacher-preview"]');
  await expect(host).toBeVisible();
  await page.getByRole('button', { name: '全屏预览', exact: true }).click();
  const start = host.getByRole('button', { name: /开始测验|开始答题/ });
  await expect(start).toBeVisible();
  await start.click();
  await expect(host.getByRole('button', { name: `匹配到 ${pairs[0]!.left}`, exact: true })).toBeVisible();
  return { host, errors, unexpected, learningWrites };
}

async function choose(page: Page, host: Locator, left: string, right: string) {
  await host.getByRole('button', { name: `匹配到 ${left}`, exact: true }).click();
  const picker = page.getByRole('dialog', { name: '选择匹配项', exact: true });
  await expect(picker).toBeVisible();
  await picker.getByRole('button', { name: `选择匹配项 ${right}`, exact: true }).click();
  await expect(picker).toBeHidden();
  await expect(host.getByRole('button', { name: `移除与 ${left} 的匹配`, exact: true })).toBeVisible();
}

/** Find the actual scrolling ancestor without coupling the regression to CSS module names. */
async function scrollContainer(locator: Locator) {
  return locator.evaluateHandle(node => {
    for (let current = node.parentElement; current; current = current.parentElement) {
      if (/auto|scroll/.test(getComputedStyle(current).overflowY) && current.scrollHeight > current.clientHeight) return current;
    }
    throw new Error('Expected an independent scroll container for long matching content');
  });
}

for (const viewport of [{ width: 1280, height: 800 }, { width: 1280, height: 480 }, { width: 390, height: 640 }]) {
  test(`long matching cards remain reachable and editable at ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
    test.setTimeout(90_000);
    page.setDefaultTimeout(15_000);
    await page.setViewportSize(viewport);
    const fixture = await mountMatchingPreview(page), { host } = fixture;
    const first = pairs[0]!, second = pairs[1]!, last = pairs.at(-1)!;
    const firstTarget = host.getByRole('button', { name: `匹配到 ${first.left}`, exact: true });
    const lastTarget = host.getByRole('button', { name: `匹配到 ${last.left}`, exact: true });
    const firstRow = host.getByRole('group', { name: '配对题目 1', exact: true });
    const pool = host.getByLabel('待选匹配项', { exact: true });

    if (viewport.width >= 1000) {
      await expect(pool).toBeVisible();
      const option = pool.getByRole('button', { name: `选择匹配项 ${second.right}`, exact: true });
      const targetBounds = (await firstRow.boundingBox())!, poolBounds = (await pool.boundingBox())!;
      expect(Math.min(targetBounds.x + targetBounds.width, poolBounds.x + poolBounds.width)
        - Math.max(targetBounds.x, poolBounds.x)).toBeLessThanOrEqual(1);
      const textBounds = (await firstRow.getByText(first.left, { exact: true }).boundingBox())!;
      expect(textBounds.width).toBeGreaterThan(targetBounds.width * 0.75);

      const targetScroller = await scrollContainer(firstTarget), optionScroller = await scrollContainer(option);
      expect(await targetScroller.evaluate((node, other) => node === other, optionScroller)).toBe(false);
      const poolScrollBefore = await optionScroller.evaluate(node => node.scrollTop);
      await lastTarget.scrollIntoViewIfNeeded();
      await expect(lastTarget).toBeInViewport();
      expect(await targetScroller.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
      expect(await optionScroller.evaluate(node => node.scrollTop)).toBe(poolScrollBefore);
      await expect(pool).toBeInViewport();

      await firstTarget.scrollIntoViewIfNeeded();
      await option.scrollIntoViewIfNeeded();
      await option.dragTo(firstTarget);
      const remove = host.getByRole('button', { name: `移除与 ${first.left} 的匹配`, exact: true });
      await expect(remove).toBeVisible();
      await expect(firstTarget).toContainText(second.right);
      await remove.click();
      await expect(remove).toHaveCount(0);
      await expect(pool.getByRole('button', { name: `选择匹配项 ${second.right}`, exact: true })).toBeVisible();
    } else {
      await expect(pool).toBeHidden();
      const bounds = (await firstRow.boundingBox())!;
      const textBounds = (await firstRow.getByText(first.left, { exact: true }).boundingBox())!;
      expect(textBounds.width).toBeGreaterThan(bounds.width * 0.7);
    }

    await page.screenshot({ path: info.outputPath('matching-workspace.png') });
    await lastTarget.click();
    const picker = page.getByRole('dialog', { name: '选择匹配项', exact: true });
    await expect(picker).toBeVisible();
    const pickerBounds = (await picker.boundingBox())!;
    expect(pickerBounds.x).toBeGreaterThanOrEqual(0);
    expect(pickerBounds.y).toBeGreaterThanOrEqual(0);
    expect(pickerBounds.y + pickerBounds.height).toBeLessThanOrEqual(viewport.height);
    expect(await picker.getByRole('button', { name: /^选择匹配项 / }).evaluateAll(buttons => buttons.every(button => {
      const bounds = button.getBoundingClientRect();
      const text = button.firstElementChild!.getBoundingClientRect();
      return text.top >= bounds.top && text.bottom <= bounds.bottom;
    }))).toBe(true);
    await page.screenshot({ path: info.outputPath('matching-picker.png') });
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
    await expect(lastTarget).toBeFocused();

    // The picker works across scroll boundaries, including the last question on a short screen.
    await choose(page, host, last.left, first.right);
    await expect(lastTarget).toContainText(first.right);
    // Reuse an assigned card: its former target becomes empty rather than duplicating the answer.
    await choose(page, host, first.left, first.right);
    await expect(firstTarget).toContainText(first.right);
    await expect(host.getByRole('button', { name: `移除与 ${last.left} 的匹配`, exact: true })).toHaveCount(0);
    await choose(page, host, first.left, second.right);
    await expect(firstTarget).toContainText(second.right);
    await expect(firstTarget).not.toContainText(first.right);
    await host.getByRole('button', { name: `移除与 ${first.left} 的匹配`, exact: true }).click();

    for (const pair of pairs) await choose(page, host, pair.left, pair.right);
    await page.screenshot({ path: info.outputPath('matching-complete.png') });
    await host.getByRole('button', { name: /提交/ }).click();
    await expect(host.getByRole('group', { name: `配对结果 ${first.left}`, exact: true })).toContainText('匹配正确');
    await expect(host.getByRole('group', { name: `配对结果 ${last.left}`, exact: true })).toContainText('匹配正确');
    await expect(host.getByRole('button', { name: /^移除与/ })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(await page.evaluate(sceneId => JSON.parse(localStorage.getItem(`quizAnswers:${sceneId}`)!), sceneId))
      .toEqual({ [questionId]: ['student-original'] });
    expect(fixture.errors).toEqual([]);
    expect(fixture.unexpected).toEqual([]);
    expect(fixture.learningWrites).toEqual([]);
  });
}
