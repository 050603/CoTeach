import { workspaceReminderFixture } from '../scripts/lib/workspace-reminder-fixture.mjs';
import { expect, test } from '@playwright/test';
import { SignJWT } from 'jose';
import { readFileSync } from 'node:fs';
import { createPblTemplateCourse } from '../src/lib/platform/pbl-template';
import { emptyResourcePackageDraft, stagePlanFromResourcePackage } from '../src/lib/resource-package/types';
import { getStagesForCourseStagePlan } from '../src/lib/system-mode';
import type { Course } from '../src/lib/session/types';

const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL || 'http://localhost:3000';
test.use({ baseURL });

test('course stage switches and closed-stage materials survive refresh without generation', async ({ page }, info) => {
  test.setTimeout(90_000);
  const courseId = 'e2e-stage-settings';
  let course: Course = createPblTemplateCourse(courseId, { name: '阶段开关验收', hours: 2.25, grade: '本科一年级' });
  const draft = { ...emptyResourcePackageDraft(), stageMode: 'configurable' as const, totalMinutes: 135,
    courseName: course.name, grade: course.grade, learningObjectives: ['用证据解释结论'],
    knowledgePoints: [{ name: '学习证据', description: '使用可观察的表现解释学习', subPoints: [] }] };
  draft.stages = draft.stages.map((stage) => ({ ...stage, enabled: ['launch', 'ai-learning', 'make'].includes(stage.key), durationMin: stage.key === 'ai-learning' ? 60 : null }));
  course.content.stagePlan = stagePlanFromResourcePackage(draft);
  course.stages = getStagesForCourseStagePlan(course.content.stagePlan);
  course.status = 'preparing';
  course.version = 10;
  course.resources = [{ id: 'original-material', title: '原有实践说明.txt', type: 'TXT', size: '1 KB', stageKey: 'make', url: '/api/uploads/original-material', downloadedBy: [] }];
  const writes: Array<Record<string, unknown>> = [], errors: string[] = [], unexpected: string[] = [];
  const uploadId = '8a030000-1111-4111-8111-111111111111';
  let uploads = 0;
  page.on('pageerror', (error) => errors.push(error.message));
  const secret = process.env.OPENPBL_E2E_JWT_SECRET_FILE ? readFileSync(process.env.OPENPBL_E2E_JWT_SECRET_FILE, 'utf8').trim() : process.env.JWT_SECRET;
  if (secret) {
    const token = await new SignJWT({ role: 'teacher', sv: 1, username: 'e2e-stage-settings', displayName: '阶段验收' }).setProtectedHeader({ alg: 'HS256' }).setSubject('e2e-teacher').setIssuer('openpbl').setAudience('openpbl-app').setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
    await page.context().addCookies([{ name: 'openpbl_teacher', value: token, domain: new URL(baseURL).hostname, path: '/', httpOnly: true, sameSite: 'Lax' }]);
  }
  await page.routeWebSocket((url) => !url.pathname.includes('_next'), (socket) => socket.onMessage(() => undefined));
  await page.route('**/api/**', async (route) => {
    const request = route.request(), path = new URL(request.url()).pathname;
    const json = (value: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(value) });
    if (request.method() === 'GET' && path === workspaceReminderFixture.path) return json(workspaceReminderFixture.empty);
    if (path === '/api/auth/me') return json({ user: { id: 'e2e-teacher', role: 'teacher', name: '阶段验收', displayName: '阶段验收' } });
    if (path === '/api/server-providers') return json({ providers: {}, tts: {}, asr: {}, pdf: {}, image: {}, video: {}, webSearch: {} });
    if (path === '/api/courses') return json({ courses: [course], user: { role: 'teacher', name: '阶段验收' }, hydrated: true, updatedAt: course.updatedAt });
    if (path.endsWith('/state')) return json({ course, eventCursor: '0' });
    if (path.endsWith('/events')) return json({ events: [], nextCursor: '0', hasMore: false, courseVersion: course.version });
    if (path.endsWith('/presence')) return json({ members: [], degraded: false });
    if (path.endsWith('/design-workspace')) return json({ publication: { latestVersion: course.version, publishedVersion: null, draftVersion: course.version }, generationInput: null });
    if (path.endsWith('/generation') && request.method() === 'GET') return json({ backgroundEnabled: false, job: null });
    if (path.endsWith('/resource-repair')) return json({ issues: [] });
    if (path.endsWith('/quality-review')) return json({ required: false, classroom: null, quality: null });
    if (path === '/api/uploads' && request.method() === 'POST') {
      uploads += 1;
      return json({ id: uploadId, url: `/api/uploads/${uploadId}`, boundToCourse: false });
    }
    if (path.endsWith('/stage-settings') && request.method() === 'PATCH') {
      const body = request.postDataJSON();
      writes.push(body);
      expect(body.expectedVersion).toBe(course.version);
      if (body.action === 'attach-resource') {
        course.resources = [...(course.resources ?? []), { id: uploadId, title: '展示补充说明.txt', type: 'TXT', size: '1 KB', url: `/api/uploads/${uploadId}`, stageKey: body.stageKey, downloadedBy: [] }];
      } else {
        course.content.stagePlan!.stages = course.content.stagePlan!.stages.map((stage) => stage.key === body.stageKey ? { ...stage, enabled: body.enabled } : stage);
        course.stages = getStagesForCourseStagePlan(course.content.stagePlan);
      }
      course = { ...course, version: course.version! + 1, updatedAt: new Date().toISOString() };
      return json({ course });
    }
    unexpected.push(`${request.method()} ${path}`);
    return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
  });

  await page.goto(`/teacher/prepare/${courseId}/preview`, { waitUntil: 'domcontentloaded' });
  const lecture = page.getByRole('switch', { name: '知识讲授阶段' });
  const practice = page.getByRole('switch', { name: '项目实践阶段' });
  const showcase = page.getByRole('switch', { name: '成果展示阶段' });
  await expect(page.getByRole('switch')).toHaveCount(5);
  await expect(lecture).toBeChecked();
  await expect(lecture).toBeDisabled();
  await expect(practice).toBeChecked();
  await expect(showcase).not.toBeChecked();
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 720 }]) {
    await page.setViewportSize(viewport);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  }
  await practice.click();
  await expect(practice).not.toBeChecked();
  await expect(practice).toBeEnabled();
  await showcase.click();
  await expect(showcase).toBeChecked();
  await expect(showcase).toBeEnabled();
  await showcase.click();
  await expect(showcase).not.toBeChecked();
  await expect(showcase).toBeEnabled();
  await page.reload();
  await expect(practice).not.toBeChecked();
  await expect(showcase).not.toBeChecked();
  await page.getByRole('button', { name: /04.*成果展示/ }).click();
  await expect(page.getByText('本阶段已关闭，仍可查看和补充资料与活动。')).toBeVisible();
  await expect(page.getByRole('navigation', { name: '教学阶段' }).getByRole('button', { name: /成果展示/ })).toHaveCount(0);
  const picker = page.getByLabel('补充阶段资料', { exact: true });
  await expect(picker).toBeEnabled();
  await picker.setInputFiles({ name: '展示补充说明.txt', mimeType: 'text/plain', buffer: Buffer.from('请用实际作品说明你的结论。') });
  await expect(page.getByText('展示补充说明.txt', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText('展示补充说明.txt', { exact: true })).toBeVisible();
  await expect(page.getByText('本阶段已关闭，仍可查看和补充资料与活动。')).toBeVisible();
  await page.getByRole('tab', { name: '课程总览' }).click();
  await page.getByRole('button', { name: /03.*项目实践/ }).click();
  await expect(page.getByText('原有实践说明.txt', { exact: true })).toBeVisible();
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 720 }]) {
    await page.setViewportSize(viewport);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  }
  await page.screenshot({ path: info.outputPath('closed-stage-materials.png'), fullPage: true });
  expect(uploads).toBe(1);
  expect(writes).toHaveLength(4);
  expect(writes[3]).toMatchObject({ action: 'attach-resource', stageKey: 'showcase', uploadId });
  expect(course.content.stagePlan!.stages).toHaveLength(5);
  expect(errors).toEqual([]);
  expect(unexpected).toEqual([]);
});
