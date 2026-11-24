import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { authCookieName, authTokenAudience, isSecureCookieDeployment } from '../src/lib/auth/deployment';
import type { Course } from '../src/lib/session/types';
import type { DocumentChangeRecord } from '../src/lib/ai-collaboration/document-change-history';
import type { ProjectSupportDetails } from '../src/lib/ai-collaboration/project-support-types';
import { nativeLearningFixture } from './fixtures/native-learning';

const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL || 'http://127.0.0.1:3000';
if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseURL).hostname)) {
  throw new Error('Document workspace fixtures require a local service');
}
test.use({ baseURL, serviceWorkers: 'block', reducedMotion: 'reduce' });
test.setTimeout(60_000);

async function expectStationaryFocus(control: Locator) {
  await expect(control).toHaveCSS('box-shadow', 'none');
  await expect(control).toHaveCSS('translate', 'none');
}

/** Exercise shipped UI while keeping every business request in this fixture. */
async function fixture(page: Page, { startInClassroom = false, slideLesson = false, structuredMindMap = false, recoverClassroomRead = false, codeMode = false, documentHtml = '<p>我的观察记录：保持相同观察时长并核验原始计数。</p>'.repeat(55), finalizationFailures = 0 } = {}) {
  const baseline = nativeLearningFixture();
  baseline.setMode(startInClassroom ? 'quiz' : codeMode ? 'python' : 'document');
  baseline.recoverSave();
  const course = (baseline.response('/api/courses', 'GET', {})!.body as { courses: Course[] }).courses[0]!;
  const studentId = course.students[0]!.id;
  if (startInClassroom) {
    await page.addInitScript(id => localStorage.setItem(`openpbl.learning-introduction.v1:${id}`, 'seen'), studentId);
  }
  if (structuredMindMap) course.content.courseMindMap = {
    schemaVersion: 1, sourceFingerprint: 'theme-example', bindingFingerprint: 'theme-example', rootId: 'observation',
    nodes: [
      { id: 'observation', label: '科学观察', knowledgePointIds: [] },
      { id: 'conditions', label: '观察条件', parentId: 'observation', knowledgePointIds: ['native-point'] },
      { id: 'duration', label: '观察时长', description: '比较数量时，保持相同观察时长。', parentId: 'conditions', knowledgePointIds: ['native-point'] },
    ], relations: [], bindings: [], diagnostics: [],
  };
  course.submissions = [{ id: 'layout-draft', courseId: course.id, studentId, stageKey: 'make', type: 'document',
    title: '观察记录', content: documentHtml,
    status: 'draft', version: 1, createdAt: course.createdAt, updatedAt: course.updatedAt }];
  const secret = readFileSync(process.env.OPENPBL_E2E_JWT_SECRET_FILE || 'deploy/secrets/jwt_secret.txt', 'utf8').trim();
  const token = await new SignJWT({ role: 'student', sv: 1, userId: studentId, studentName: '组员工作台验收' })
    .setProtectedHeader({ alg: 'HS256' }).setSubject(studentId).setIssuer('openpbl').setAudience(authTokenAudience())
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
  await page.context().addCookies([{ name: authCookieName('student'), value: token, domain: new URL(baseURL).hostname,
    path: '/', secure: isSecureCookieDeployment(), httpOnly: true, sameSite: 'Lax' }]);
  const errors: string[] = [], unexpected: string[] = [], requests: string[] = [];
  const finalizations: Array<{ requestId: string; expectedVersion: number; content: string }> = [];
  const submissionWrites: Array<{ expectedVersion: number; content: string }> = [];
  const finalizationReceipts = new Map<string, { sequence: number; submissionVersion: number; submittedAt: string; downloadUrl: string }>();
  let classroomReads = 0;
  let sendCourseUpdate: ((payload: unknown) => void) | undefined;
  page.on('pageerror', error => errors.push(error.message));
  await page.context().routeWebSocket(url => !url.pathname.startsWith('/_next/'), socket => {
    socket.onMessage(message => {
      if (JSON.parse(String(message)).type === 'subscribe') {
        sendCourseUpdate = payload => socket.send(JSON.stringify(payload));
        socket.send(JSON.stringify({ type: 'subscribed', courseId: course.id }));
      }
    });
  });
  await page.context().route('**/*', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    if (url.origin !== new URL(baseURL).origin) { unexpected.push(request.url()); return route.abort(); }
    if (!path.startsWith('/api/')) return route.continue();
    if (path.startsWith('/api/openmaic/interactive-runtime/') && request.method() === 'GET') return route.continue();
    requests.push(`${request.method()} ${path}`);
    if (path === '/api/auth/me') return route.fulfill({ json: { user: { id: studentId, role: 'student', name: '组员工作台验收' } } });
    if (path === '/api/openmaic/classroom-preparation' && request.method() === 'GET') {
      return route.fulfill({ status: 404, json: { success: false } });
    }
    const body = request.postData() ? request.postDataJSON() : {};
    if (path === '/api/project-practice/submissions/finalize' && request.method() === 'POST') {
      const draft = course.submissions?.find(item => item.id === body.submissionId);
      finalizations.push({ requestId: body.requestId, expectedVersion: body.expectedVersion, content: draft?.content ?? '' });
      if (finalizations.length <= finalizationFailures) return route.fulfill({ status: 503, json: { message: '作品提交暂时不可用，请重试。' } });
      const receipt = finalizationReceipts.get(body.requestId);
      if (receipt) return route.fulfill({ json: receipt });
      if (!draft || body.courseId !== course.id || body.studentId !== studentId || draft.version !== body.expectedVersion) {
        return route.fulfill({ status: 409, json: { message: '文档版本已变化，请保存后重试。' } });
      }
      const sequence = finalizationReceipts.size + 1;
      const submittedAt = new Date().toISOString();
      const confirmed = { sequence, submissionVersion: body.expectedVersion + 1, submittedAt, downloadUrl: `/api/uploads/layout-archive-${sequence}?download=1` };
      finalizationReceipts.set(body.requestId, confirmed);
      course.submissions = course.submissions!.map(item => item.id === draft.id ? { ...item, status: 'submitted', version: confirmed.submissionVersion, submittedAt } : item);
      course.projectDocumentVersions = [...(course.projectDocumentVersions ?? []), { id: `layout-version-${sequence}`, courseId: course.id,
        submissionId: draft.id, studentId, stageKey: 'make', sequence, sourceVersion: body.expectedVersion, title: draft.title,
        sourceHtml: draft.content, docxUploadId: `layout-archive-${sequence}`, status: 'submitted', submittedAt, createdAt: submittedAt }];
      course.version = (course.version ?? 0) + 1;
      return route.fulfill({ json: confirmed });
    }
    if (path === `/api/courses/${course.id}/lecture-chat` && request.method() === 'GET') {
      return route.fulfill({ json: { thread: { id: 'theme-lecture-chat', page: { classroomId: course.aiLearningClassroomId, sceneId: 'native-scene' },
        pageTitle: '科学观察要点', messages: [] }, requests: [], writable: true } });
    }
    if (path === `/api/courses/${course.id}/actions` && body.action?.type === 'UPSERT_SUBMISSION') {
      submissionWrites.push({ expectedVersion: body.action.payload.expectedSubmissionVersion, content: body.action.payload.submission.content });
    }
    const result = baseline.response(path, request.method(), body);
    if (path === '/api/openmaic/classroom' && request.method() === 'GET') {
      classroomReads += 1;
      if (recoverClassroomRead && classroomReads === 1) {
        return route.fulfill({ status: 502, json: { error: 'Transient fixture gateway error' } });
      }
      if (recoverClassroomRead && result) {
        const payload = result.body as { classroom: { scenes: Array<{ id: string }> } };
        return route.fulfill({ json: { ...payload, classroom: { ...payload.classroom,
          generationPreview: { active: false, contentVersion: 'published-fixture', jobStatus: 'completed',
            scenes: Object.fromEntries(payload.classroom.scenes.map(scene => [scene.id, { status: 'ready' }])) },
        } } });
      }
    }
    if (slideLesson && result && path === '/api/openmaic/classroom') {
      const payload = result.body as { classroom: { stage: unknown } };
      return route.fulfill({ json: { ...payload, classroom: { ...payload.classroom, scenes: [{
        id: 'native-scene', stageId: course.aiLearningClassroomId, outlineId: 'native-slide', title: '科学观察要点', type: 'slide', order: 0,
        content: { type: 'slide', canvas: { id: 'native-slide', viewportSize: 1000, viewportRatio: 0.5625,
          theme: { themeColors: ['#166534'], fontColor: '#1c1917', fontName: 'Arial', backgroundColor: '#ffffff' },
          background: { type: 'solid', color: '#ffffff' },
          elements: [{ id: 'observation-title', type: 'text', left: 80, top: 80, width: 800, height: 120, rotate: 0,
            content: '<p>科学观察：保持相同观察时长</p>', defaultFontName: 'Arial', defaultColor: '#1c1917' }],
        } }, actions: [],
      }] } } });
    }
    if (result) return route.fulfill({ status: result.status, json: result.body });
    unexpected.push(`${request.method()} ${path}`);
    return route.fulfill({ status: 404, json: { error: 'Unexpected layout fixture request' } });
  });
  await page.goto(startInClassroom ? `/student/classroom/${course.id}` : `/student/ai-collaboration/${course.id}`);
  const workspace = page.locator('[data-document-workspace]');
  try {
    if (startInClassroom) await expect(page.locator('[data-stage-host-mode="student"]')).toBeVisible({ timeout: 15_000 });
    else if (codeMode) await expect(page.getByRole('button', { name: 'AI 组员', exact: true })).toBeVisible({ timeout: 15_000 });
    else await expect(workspace).toHaveAttribute('data-member-state', 'closed', { timeout: 15_000 });
  }
  catch (error) {
    await test.info().attach('workspace-bootstrap', { body: JSON.stringify({ errors, unexpected, requests }), contentType: 'application/json' });
    throw new Error(`Workspace bootstrap failed: ${JSON.stringify({ errors, unexpected, requests })}`, { cause: error });
  }
  if (!startInClassroom && !codeMode) await expect(page.getByRole('button', { name: '唤醒 AI 组员', exact: true })).toBeVisible();
  return { workspace, course, studentId, errors, unexpected, finalizations, submissionWrites, get classroomReads() { return classroomReads; }, async advanceToProject() {
    await expect.poll(() => Boolean(sendCourseUpdate)).toBe(true);
    baseline.setMode('document');
    baseline.recoverSave();
    course.version = (course.version ?? 0) + 1;
    sendCourseUpdate!({ type: 'course-event', courseId: course.id, event: {
      type: 'course-updated', payload: { actionType: 'ADVANCE_STAGE', courseVersion: course.version },
    } });
  } };
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 720 }]) {
  test(`document submission shows empty-work errors with the AI member closed at ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    const audit = await fixture(page, { documentHtml: '<p></p>' });
    await page.getByRole('button', { name: '提交作品', exact: true }).click();
    const error = page.getByRole('alert').filter({ hasText: '文档还没有可提交的内容' });
    await expect(error).toBeVisible();
    await expect(error).toBeInViewport({ ratio: 1 });
    await expect(error.getByRole('button', { name: '重试提交' })).toBeInViewport({ ratio: 1 });
    await expect(audit.workspace).toHaveAttribute('data-member-state', 'closed');
    await expect(page.locator('[data-ai-member-pane]')).toBeHidden();
    await expect(page.getByRole('status', { name: '作品提交状态' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '提交作品', exact: true })).toBeVisible();
    expect(audit.finalizations).toEqual([]);
    expect(audit.errors).toEqual([]);
    expect(audit.unexpected).toEqual([]);
    await page.screenshot({ path: info.outputPath(`empty-document-submission-${viewport.width}.png`) });
  });

  test(`document submission retries visible failures and distinguishes autosaved changes at ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    const audit = await fixture(page, { documentHtml: '<p>第一版观察记录：使用相同观察时长。</p>', finalizationFailures: 1 });
    const details = page.getByRole('button', { name: '查看完整选题方向与要求' });
    const alignment = await details.evaluate(element => {
      const title = element.children[1]!.getBoundingClientRect();
      const requirements = element.children[2]!.getBoundingClientRect();
      return Math.abs((title.top + title.bottom) / 2 - (requirements.top + requirements.bottom) / 2);
    });
    expect(alignment).toBeLessThanOrEqual(1);
    await expect(details.locator('.lucide-chevron-down')).toBeVisible();
    await expect(page.getByRole('button', { name: '修改说明' })).toHaveCount(0);
    await expect(page.getByLabel('提交修改说明', { exact: true })).toHaveCount(0);
    if (viewport.width >= 1280) {
      const height = await details.evaluate(element => element.closest('header')!.getBoundingClientRect().height);
      expect(height).toBeLessThanOrEqual(66);
    }
    await page.getByRole('button', { name: '提交作品', exact: true }).click();
    const error = page.getByRole('alert').filter({ hasText: '作品提交暂时不可用' });
    await expect(error).toBeVisible();
    await expect(error).toBeInViewport({ ratio: 1 });
    await expect(audit.workspace).toHaveAttribute('data-member-state', 'closed');
    await expect(page.locator('[data-ai-member-pane]')).toBeHidden();
    const saveStatus = page.locator('[data-slot="save-status"]');
    await expect(page.getByRole('status', { name: '作品提交状态' })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(`failed-document-submission-${viewport.width}.png`) });

    await error.getByRole('button', { name: '重试提交' }).click();
    await expect(error).toHaveCount(0);
    await expect(page.getByRole('link', { name: /已提交第.*下载/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '已提交第 1 版 提交更新', exact: true })).toBeVisible();
    expect(audit.finalizations).toHaveLength(2);
    expect(audit.finalizations[1]).toEqual(audit.finalizations[0]);
    const submittedDraftVersion = audit.finalizations[1].expectedVersion + 1;
    const editor = page.locator('[data-slate-editor="true"]').first();
    await editor.fill('第二版观察记录：补充日期、地点与原始计数。');
    await expect(saveStatus).toContainText('有未提交修改');
    await expect.poll(() => audit.submissionWrites.some(write => write.content.includes('第二版观察记录'))).toBe(true);
    await expect(saveStatus).toHaveAttribute('data-state', 'saved');
    await expect(saveStatus).toContainText('有未提交修改');
    await expect(saveStatus.getByText('有未提交修改')).toBeInViewport({ ratio: 1 });
    expect(await saveStatus.evaluate(element => element.closest('header')!.classList.contains('fixed'))).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(page.getByRole('button', { name: '已提交第 1 版 提交更新', exact: true })).toBeVisible();
    expect(audit.submissionWrites.find(write => write.content.includes('第二版观察记录'))?.expectedVersion).toBe(submittedDraftVersion);
    await expect(audit.workspace).toHaveAttribute('data-member-state', 'closed');
    await page.screenshot({ path: info.outputPath(`autosaved-unsubmitted-document-${viewport.width}.png`) });

    await page.getByRole('button', { name: /提交更新/ }).click();
    await expect(page.getByRole('button', { name: '已提交第 2 版 提交更新', exact: true })).toBeVisible();
    await expect(saveStatus).not.toContainText('有未提交修改');
    expect(audit.finalizations).toHaveLength(3);
    expect(audit.finalizations[2].content).toContain('第二版观察记录');
    expect(audit.errors).toEqual([]);
    expect(audit.unexpected).toEqual([]);
  });
}

test('project document and message inputs keep their own focus surfaces', async ({ page }) => {
  const audit = await fixture(page, { documentHtml: '<p>我的观察记录。</p>' });
  const editor = page.locator('[data-slate-editor="true"]').first();
  await editor.click();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveCSS('outline-style', 'none');

  const panel = await openMember(page);
  const input = panel.getByRole('textbox', { name: '发给 AI 组员的消息' });
  const expand = panel.getByRole('button', { name: '全屏输入' });
  const radius = await expand.evaluate(element => getComputedStyle(element).borderRadius);
  await input.click();
  await expect(input).toBeFocused();
  await expect(input).toHaveCSS('outline-style', 'none');
  await expect(input).toHaveCSS('box-shadow', 'none');
  await expectStationaryFocus(input.locator('..'));
  await page.screenshot({ path: test.info().outputPath('document-input-focus.png') });

  await input.press('Tab');
  await expect(expand).toBeFocused();
  await expect(expand).toHaveCSS('border-radius', radius);
  await expectStationaryFocus(expand);
  await expect(expand).toHaveCSS('outline-style', 'solid');
  await expand.press('Enter');
  const dialogInput = page.getByRole('dialog', { name: '给 AI 组员发消息' }).getByRole('textbox');
  await expect(dialogInput).toBeFocused();
  await expect(dialogInput).toHaveCSS('outline-style', 'none');
  await expect(dialogInput).toHaveCSS('box-shadow', 'none');
  await expectStationaryFocus(dialogInput.locator('..'));
  expect(audit.errors).toEqual([]);
  expect(audit.unexpected).toEqual([]);
});

for (const codeMode of [false, true]) {
  for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
    test(`AI member input and actions share one border: ${codeMode ? 'code' : 'document'} ${viewport.width}px`, async ({ page }, info) => {
      await page.setViewportSize(viewport);
      const audit = await fixture(page, { codeMode });
      let panel: Locator;
      if (codeMode) {
        await page.getByRole('button', { name: 'AI 组员', exact: true }).click();
        panel = page.getByRole('region', { name: 'AI 代码组员工作区' });
      } else {
        panel = await openMember(page);
      }
      const input = panel.getByRole('textbox', { name: '发给 AI 组员的消息' });
      await input.fill('同一个输入框中的草稿');

      async function expectSingleFrame(field: Locator) {
        const frame = field.locator('..');
        await expect(field).toBeFocused();
        await expect(field).toHaveCSS('border-width', '0px');
        await expect(field).toHaveCSS('border-radius', '0px');
        await expect(field).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
        await expect(field).toHaveCSS('box-shadow', 'none');
        await expect(frame).toHaveCSS('border-width', '1px');
        await expectStationaryFocus(frame);
        const frameBox = await frame.boundingBox();
        const fieldBox = await field.boundingBox();
        const sendBox = await frame.getByRole('button', { name: '发送给 AI 组员' }).boundingBox();
        expect(fieldBox!.y).toBeGreaterThan(frameBox!.y);
        expect(sendBox!.y).toBeGreaterThanOrEqual(fieldBox!.y + fieldBox!.height);
        expect(sendBox!.y + sendBox!.height).toBeLessThan(frameBox!.y + frameBox!.height);
        expect(Math.abs(fieldBox!.width - (frameBox!.width - 2))).toBeLessThan(1);
        return frame;
      }

      const frame = await expectSingleFrame(input);
      await frame.locator('..').screenshot({ path: info.outputPath('unified-composer.png') });
      await panel.getByRole('button', { name: '全屏输入' }).click();
      const dialog = page.getByRole('dialog', { name: '给 AI 组员发消息' });
      const expandedInput = dialog.getByRole('textbox');
      await expect(expandedInput).toHaveValue('同一个输入框中的草稿');
      const expandedFrame = await expectSingleFrame(expandedInput);
      await expandedFrame.locator('..').screenshot({ path: info.outputPath('unified-composer-fullscreen.png') });
      await dialog.getByRole('button', { name: '收起' }).click();
      await expect(input).toHaveValue('同一个输入框中的草稿');
      expect(audit.errors).toEqual([]);
      expect(audit.unexpected).toEqual([]);
    });
  }
}

test('document typing follows the native pointer caret and keyboard selection after editor upgrades', async ({ page }) => {
  const audit = await fixture(page, { documentHtml: '<p>ABCDE FGHIJ</p>' });
  const editor = page.locator('[data-slate-editor="true"]').first();
  const text = editor.locator('[data-slate-string="true"]').first();
  await expect(text).toHaveText('ABCDE FGHIJ');
  const point = await text.evaluate(element => {
    const node = element.firstChild!;
    const range = document.createRange();
    range.setStart(node, 3);
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    return { x: rect.x, y: rect.y + rect.height / 2 };
  });
  await page.mouse.click(point.x, point.y);
  await expect.poll(() => page.evaluate(() => window.getSelection()?.anchorOffset)).toBe(3);
  await page.keyboard.type('x');
  await expect(text).toHaveText('ABCxDE FGHIJ');

  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe('BC');
  await page.keyboard.type('Y');
  await expect(text).toHaveText('AYxDE FGHIJ');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(text).toHaveText('ABCxDE FGHIJ');
  expect(audit.errors).toEqual([]);
  expect(audit.unexpected).toEqual([]);
});

test('project code input avoids a frame around the internal typing target', async ({ page }) => {
  const audit = await fixture(page, { codeMode: true });
  const lines = page.locator('.monaco-editor .view-lines').first();
  await expect(lines).toBeVisible({ timeout: 20_000 });
  await lines.click({ position: { x: 30, y: 10 } });
  const typingTarget = page.locator('.monaco-editor :focus');
  await expect(typingTarget).toHaveCount(1);
  await expect(typingTarget).toHaveCSS('outline-style', 'none');
  await page.screenshot({ path: test.info().outputPath('code-editor-focus.png') });
  await page.getByRole('button', { name: '标准输入', exact: true }).click();
  const stdin = page.getByPlaceholder('需要 input() 或 scanf() 时，在这里预先输入；每行会按顺序提供给程序。');
  const radius = await stdin.evaluate(element => getComputedStyle(element).borderRadius);
  await stdin.click();
  await expect(stdin).toBeFocused();
  await expect(stdin).toHaveCSS('border-radius', radius);
  await expectStationaryFocus(stdin);
  expect(audit.errors).toEqual([]);
  expect(audit.unexpected).toEqual([]);
});

test('preserves the dark classroom and a unified light document workspace when advancing to practice', async ({ page }, info) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.addInitScript(() => localStorage.setItem('theme', 'system'));
  const audit = await fixture(page, { startInClassroom: true, slideLesson: true });
  await expect(page.locator('html')).toHaveClass(/\bdark\b/);
  const toggle = page.getByRole('button', { name: '切换到浅色模式' });
  await expect(toggle).toBeVisible();
  const notification = page.getByRole('button', { name: '通知中心' });
  expect((await toggle.boundingBox())!.x).toBeLessThan((await notification.boundingBox())!.x);
  await expect(page.locator('html')).toHaveAttribute('data-student-classroom-theme', 'dark');
  const slide = page.locator('[data-stage-host-mode="student"] .pbl-classroom-light').first();
  await expect(slide).toBeVisible();
  const slideColors = await slide.evaluate(element => ({ color: getComputedStyle(element).color, background: getComputedStyle(element).backgroundColor }));
  const classroomReads = audit.classroomReads;
  await toggle.click();
  await expect(page.locator('html')).toHaveAttribute('data-student-classroom-theme', 'light');
  expect(await slide.evaluate(element => ({ color: getComputedStyle(element).color, background: getComputedStyle(element).backgroundColor }))).toEqual(slideColors);
  await page.getByRole('button', { name: '切换到深色模式' }).click();
  expect(audit.classroomReads).toBe(classroomReads);
  const graphNode = page.getByLabel('科学观察，基础', { exact: true }).first();
  await expect(graphNode).toHaveCSS('color', 'rgb(226, 232, 240)');
  await page.getByRole('button', { name: '完整浏览课程思维导图' }).click();
  const graphDialog = page.getByRole('dialog', { name: '课程思维导图', exact: true });
  await expect(graphDialog.getByRole('heading', { name: '课程思维导图', exact: true }).locator('..')).toHaveCSS('background-color', 'rgb(24, 34, 53)');
  await expect(graphDialog.getByLabel('科学观察，基础', { exact: true })).toHaveCSS('color', 'rgb(226, 232, 240)');
  await page.keyboard.press('Escape');
  await expect(graphDialog).toBeHidden();
  await page.screenshot({ path: info.outputPath('dark-knowledge-lecture.png') });
  await audit.advanceToProject();
  await expect(audit.workspace).toHaveAttribute('data-member-state', 'closed', { timeout: 15_000 });
  await expect(page.locator('html')).toHaveClass(/\bdark\b/);
  const workspaceHeader = page.locator('header.pbl-classroom-light');
  await expect(workspaceHeader).toHaveCSS('color-scheme', 'light only');
  await expect(workspaceHeader).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(workspaceHeader).toHaveCSS('border-bottom-color', 'rgb(255, 255, 255)');
  await expect(audit.workspace.locator('..')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(audit.workspace).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  for (const side of ['top', 'right', 'bottom', 'left']) {
    await expect(audit.workspace).toHaveCSS(`border-${side}-color`, 'rgb(255, 255, 255)');
  }
  await expect(page.locator('header.fixed')).toHaveCSS('color-scheme', 'dark');
  await expect(page.getByRole('button', { name: '保存', exact: true })).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await page.getByRole('button', { name: '查看完整选题方向与要求' }).click();
  const requirements = page.getByRole('dialog', { name: '选题方向与要求' });
  await expect(requirements).toHaveCSS('color-scheme', 'light only');
  await expect(requirements).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await requirements.getByRole('button', { name: '关闭对话框' }).click();
  const editor = page.locator('[data-slate-editor="true"]').first();
  await expect(editor).toBeVisible();
  const style = await editor.evaluate(element => {
    const css = getComputedStyle(element);
    return { caret: css.caretColor, color: css.color, background: css.backgroundColor,
      scheme: css.colorScheme, cursor: css.cursor };
  });
  expect(style.scheme).toBe('light only');
  expect(style.cursor).toBe('text');
  expect(style.background).toBe('rgb(255, 255, 255)');
  expect(style.caret).toBe('oklch(0.145 0 0)');
  expect(style.color).toBe(style.caret);
  await page.screenshot({ path: info.outputPath('dark-practice-white-document-frame.png') });
  await page.getByRole('button', { name: '唤醒 AI 组员', exact: true }).click();
  await expect(page.locator('[data-ai-member-pane]')).toBeVisible();
  await expect(audit.workspace).toHaveAttribute('data-member-state', 'open');
  const member = page.getByRole('region', { name: 'AI 组员工作区', exact: true });
  for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await expect(member).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(member).toHaveCSS('color-scheme', 'light only');
    await expect(member.getByRole('heading', { name: 'AI 组员', exact: true })).toHaveCSS('color', 'rgb(28, 25, 23)');
    await expect(member.locator('form')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(page.locator('header.fixed')).toHaveCSS('color-scheme', 'dark');
    await page.screenshot({ path: info.outputPath(`dark-practice-light-workspace-${viewport.width}.png`) });
    await member.getByRole('button', { name: '全屏输入' }).click();
    const message = page.getByRole('dialog', { name: '给 AI 组员发消息', exact: true });
    await expect(message).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(message).toHaveCSS('color-scheme', 'light only');
    await expect(message.getByRole('textbox')).toHaveCSS('color', 'rgb(28, 25, 23)');
    await message.getByRole('textbox').fill('请帮我核对观察依据。');
    await page.screenshot({ path: info.outputPath(`dark-practice-light-ai-input-${viewport.width}.png`) });
    await message.getByRole('button', { name: '收起', exact: true }).click();
    await expect(member.getByRole('textbox')).toHaveValue('请帮我核对观察依据。');
  }
  await page.getByRole('button', { name: '切换到浅色模式' }).click();
  await expect(member).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(audit.workspace.locator('..')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  expect(audit.errors).toEqual([]);
  expect(audit.unexpected).toEqual([]);
});

for (const structuredMindMap of [false, true]) {
  test(`lecture graph menus follow light and dark themes (${structuredMindMap ? 'concept map' : 'knowledge graph'})`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    const audit = await fixture(page, { startInClassroom: true, slideLesson: true, structuredMindMap });
    for (const viewport of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      for (const dark of [true, false]) {
        const root = page.locator('html');
        const theme = dark ? 'dark' : 'light';
        if (await root.getAttribute('data-student-classroom-theme') !== theme) {
          await page.getByRole('button', { name: dark ? '切换到深色模式' : '切换到浅色模式' }).click();
        }
        await expect(root).toHaveAttribute('data-student-classroom-theme', theme);
        if (dark) await expect(page.getByText('思维导图', { exact: true })).toHaveCSS('color', 'rgb(168, 207, 192)');
        await page.getByRole('button', { name: '完整浏览课程思维导图' }).click();
        const dialog = page.getByRole('dialog', { name: '课程思维导图', exact: true });
        const surface = dark ? 'rgb(24, 34, 53)' : 'rgb(255, 255, 255)';
        await expect(dialog.getByRole('heading', { name: '课程思维导图', exact: true }).locator('..')).toHaveCSS('background-color', surface);
        await expect(dialog.getByRole('heading', { name: '课程思维导图', exact: true })).toHaveCSS('color', dark ? 'rgb(241, 245, 249)' : 'rgb(28, 25, 23)');
        if (structuredMindMap) {
          const search = dialog.getByRole('textbox', { name: '搜索课程概念' });
          await expect(search.locator('../..')).toHaveCSS('background-color', surface);
          await search.fill('观察时长');
          const results = dialog.getByLabel('概念搜索结果', { exact: true });
          await expect(results).toHaveCSS('background-color', surface);
          await results.getByRole('button').first().click();
          await expect(dialog.getByLabel('概念详情', { exact: true })).toHaveCSS('background-color', surface);
          await expect(dialog.getByLabel('导图视图控制', { exact: true })).toHaveCSS('background-color', surface);
        }
        await page.screenshot({ path: info.outputPath(`${theme}-graph-menu-${viewport.width}.png`) });
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
      }
    }
    expect(audit.errors).toEqual([]);
    expect(audit.unexpected).toEqual([]);
  });
}

test('lecture tutor controls retain readable dark hover and error states', async ({ page }, info) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  const audit = await fixture(page, { startInClassroom: true });
  await page.getByRole('button', { name: '助教讲解', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '助教题目讲解', exact: true });
  const retry = dialog.getByRole('button', { name: '重试讲解', exact: true });
  await expect(retry).toBeVisible();
  await expect(retry).toHaveCSS('background-color', 'rgb(62, 50, 28)');
  await expect(retry).toHaveCSS('color', 'rgb(252, 211, 77)');
  const prompt = dialog.getByRole('button', { name: '我错在哪一步？', exact: true });
  await prompt.hover();
  await expect(prompt).toHaveCSS('background-color', 'rgb(35, 50, 73)');
  await expect(prompt).toHaveCSS('color', 'rgb(181, 194, 212)');
  await prompt.click();
  await expect(dialog.getByPlaceholder('把不明白的地方告诉助教…')).toHaveValue('我错在哪一步？');
  await page.screenshot({ path: info.outputPath('dark-tutor-controls.png') });
  await dialog.getByRole('button', { name: '关闭讲解', exact: true }).click();
  expect(audit.errors).toEqual([]);
  expect(audit.unexpected).toEqual([]);
});

test('selection AI progress stays at the viewport bottom while a long document scrolls and resizes', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const audit = await fixture(page);
  let releaseResponse!: () => void;
  const pendingResponse = new Promise<void>(resolve => { releaseResponse = resolve; });
  const requests: unknown[] = [];
  await page.route('**/api/ai/command', async route => {
    requests.push(route.request().postDataJSON());
    // Keep the real editor's request pending without invoking a model.
    await pendingResponse;
    await route.fulfill({ contentType: 'text/event-stream', body: 'data: [DONE]\n\n' }).catch(() => {});
  });
  try {
    const editor = page.locator('[data-slate-editor="true"][contenteditable="true"]').first();
    const paragraph = editor.locator('[data-slate-node="element"]').first();
    await paragraph.click();
    await paragraph.evaluate(element => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });
    await page.getByRole('button', { name: '润色选区', exact: true }).click();
    await page.getByRole('option', { name: '改善表达', exact: true }).click();
    await expect.poll(() => requests.length).toBe(1);
    const bar = page.locator('[data-slot="ai-loading-bar"]');
    await expect(bar.getByRole('status').locator('[data-ai-thinking-text]')).toHaveText('AI 组员正在思考');
    await expect(page.locator('[data-ai-thinking-status]')).toHaveCount(1);
    await expect(bar.locator('[data-ai-thinking-dots]')).toHaveCount(1);
    const pane = page.locator('[data-document-pane]');
    for (const viewport of [
      { width: 1440, height: 900 }, { width: 1024, height: 768 },
      { width: 768, height: 1024 }, { width: 390, height: 844 },
      { width: 844, height: 390 }, { width: 1000, height: 500 },
    ]) {
      await page.setViewportSize(viewport);
      for (const fraction of [0, 0.5, 1]) {
        await pane.evaluate((element, part) => { element.scrollTop = (element.scrollHeight - element.clientHeight) * part; }, fraction);
        await expect.poll(async () => {
          const bounds = await bar.boundingBox();
          return bounds ? Math.abs(viewport.height - bounds.y - bounds.height - 16) : Infinity;
        }).toBeLessThanOrEqual(1);
        const bounds = (await bar.boundingBox())!;
        expect(bounds.x).toBeGreaterThanOrEqual(15);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width - 15);
        expect(bounds.y).toBeGreaterThanOrEqual(0);
        const stop = bar.getByRole('button', { name: /停止/ });
        expect((await stop.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        expect(await stop.evaluate(element => {
          const box = element.getBoundingClientRect();
          return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        })).toBe(true);
      }
      await page.screenshot({ path: info.outputPath(`selection-ai-${viewport.width}x${viewport.height}.png`) });
    }
    await bar.getByRole('button', { name: /停止/ }).click();
    await expect(bar).toHaveCount(0);
    await expect(editor).toContainText('我的观察记录：保持相同观察时长并核验原始计数。');
    expect(audit.errors).toEqual([]);
    expect(audit.unexpected).toEqual([]);
  } finally {
    releaseResponse();
  }
});

test('recovers a transient classroom read and reuses completed content on playback and focus', async ({ page }) => {
  const audit = await fixture(page, { startInClassroom: true, recoverClassroomRead: true });
  await expect(page.getByText('比较鸟类数量时，为什么要保持观察时长一致？', { exact: true }).first()).toBeVisible();
  expect(audit.classroomReads).toBe(2);
  // Observe the real browser request path across both triggers. All business
  // traffic remains intercepted; the completed lesson should need no refresh.
  const redundantRead = page.waitForRequest(request => new URL(request.url()).pathname === '/api/openmaic/classroom',
    { timeout: 1_500 }).then(() => true, () => false);
  await page.getByRole('button', { name: '继续讲解', exact: true }).click();
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(await redundantRead).toBe(false);
  expect(audit.classroomReads).toBe(2);
  expect(audit.errors).toEqual([]);
  expect(audit.unexpected).toEqual([]);
});

async function openMember(page: Page) {
  await page.getByRole('button', { name: '唤醒 AI 组员', exact: true }).click();
  await expect(page.locator('[data-document-workspace]')).toHaveAttribute('data-member-state', 'open');
  return page.getByRole('region', { name: 'AI 组员工作区', exact: true });
}

async function closeMember(page: Page) {
  await page.getByRole('button', { name: '收起 AI 组员', exact: true }).click();
  await expect(page.locator('[data-document-workspace]')).toHaveAttribute('data-member-state', 'closed');
  await expect(page.getByRole('button', { name: '唤醒 AI 组员', exact: true })).toBeFocused();
}

test('a student can ask the original sidebar question again after an empty model receipt', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const audit = await fixture(page);
  const member = await openMember(page);
  const requests: Array<{ message: string; requestId: string }> = [];
  const failure = { status: 'failed', error: 'AI_RESPONSE_EMPTY', retryable: false };
  await page.route('**/api/ai-collaboration/document?**', route => {
    const requestId = new URL(route.request().url()).searchParams.get('requestId');
    return requestId ? route.fulfill({ json: { ...failure, requestId } }) : route.fallback();
  });
  await page.route('**/api/ai-collaboration/document', route => {
    const body = route.request().postDataJSON();
    requests.push(body);
    return requests.length === 1 ? route.fulfill({ status: 503, json: failure })
      : route.fulfill({ json: { requestId: body.requestId, status: 'completed',
        result: { kind: 'discussion', message: '可以同时保留人工计时。' } } });
  });
  const question = '改用文字记录以后，还能保留计时吗？';
  await member.getByRole('textbox', { name: '发给 AI 组员的消息' }).fill(question);
  await member.getByRole('button', { name: '发送给 AI 组员' }).click();
  const askAgain = member.getByRole('button', { name: '用原问题再问一次' });
  await expect(askAgain).toBeVisible();
  expect(requests).toHaveLength(1);
  await askAgain.click();
  await expect(member.getByText('可以同时保留人工计时。', { exact: true })).toBeVisible();
  expect(requests.map(request => request.message)).toEqual([question, question]);
  expect(requests[1].requestId).not.toBe(requests[0].requestId);
  expect(audit.submissionWrites).toEqual([]);
});

test('long teammate messages can resize and use full-screen editing without losing the draft', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const audit = await fixture(page);
  const panel = await openMember(page);
  const compact = panel.getByRole('textbox', { name: '发给 AI 组员的消息' });
  const draft = '我的方案需要先比较条件，再核对每一步的依据。\n'.repeat(35);
  await compact.fill(draft);
  const before = (await compact.boundingBox())!;
  await page.mouse.move(before.x + before.width - 4, before.y + before.height - 4);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width - 4, before.y + before.height + 85, { steps: 10 });
  await page.mouse.up();
  expect((await compact.boundingBox())!.height).toBeGreaterThan(before.height + 40);

  for (const viewport of [
    { width: 1440, height: 900 }, { width: 1024, height: 768 }, { width: 768, height: 1024 },
    { width: 390, height: 844 }, { width: 320, height: 568 }, { width: 844, height: 390 }, { width: 1000, height: 500 },
  ]) {
    await page.setViewportSize(viewport);
    await panel.getByRole('button', { name: '全屏输入' }).click();
    const dialog = page.getByRole('dialog', { name: '给 AI 组员发消息' });
    const input = dialog.getByRole('textbox');
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(draft);
    const box = (await dialog.boundingBox())!;
    expect(box.x).toBe(0);
    expect(box.y).toBe(0);
    expect(box.width).toBe(viewport.width);
    expect(box.height).toBe(viewport.height);
    expect((await input.boundingBox())!.height).toBeGreaterThan(viewport.height / 2);
    const send = dialog.getByRole('button', { name: '发送给 AI 组员' });
    await send.click({ trial: true });
    expect((await send.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await input.press('Control+End');
    await input.press('Enter');
    await expect(input).toHaveValue(draft + '\n');
    await input.fill(draft);
    await page.screenshot({ path: info.outputPath(`composer-${viewport.width}x${viewport.height}.png`) });
    await input.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(panel.getByRole('button', { name: '全屏输入' })).toBeFocused();
    await expect(compact).toHaveValue(draft);
    await panel.getByRole('button', { name: '发送给 AI 组员' }).click({ trial: true });
  }
  expect(audit.errors).toEqual([]);
  expect(audit.unexpected).toEqual([]);
});

test('code teammate full-screen input preserves the draft and sends once', async ({ page }) => {
  const audit = await fixture(page, { codeMode: true });
  const sent: string[] = [];
  await page.route('**/api/ai-collaboration/code*', async route => {
    const requestId = new URL(route.request().url()).searchParams.get('requestId');
    if (route.request().method() === 'GET' && requestId) {
      return route.fulfill({ status: 503, json: { status: 'failed', retryable: true, requestId } });
    }
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON();
    // Background review and starter requests share the chat endpoint.
    if (body.intent === 'proactive-review' || body.action === 'code-task-starters') {
      return route.fulfill({ json: { status: 'completed', requestId: body.requestId, commentThreads: [], starters: [] } });
    }
    sent.push(body.message);
    return route.fulfill({ status: 503, json: { message: '测试中的失败提示' } });
  });
  await page.getByRole('button', { name: 'AI 组员', exact: true }).click();
  const panel = page.getByRole('region', { name: 'AI 代码组员工作区' });
  await panel.getByRole('textbox').fill('请帮我核对这段代码的边界条件。');
  await panel.getByRole('button', { name: '全屏输入' }).click();
  const dialog = page.getByRole('dialog');
  const draft = '我的代码思路如下：\n先检查输入，再分析边界条件。';
  await dialog.getByRole('textbox').fill(draft);
  await expect(dialog.getByRole('textbox')).toHaveAttribute('maxlength', '1600');
  await dialog.getByRole('button', { name: '收起', exact: true }).click();
  await expect(panel.getByRole('textbox')).toHaveValue(draft);
  await panel.getByRole('button', { name: '全屏输入' }).click();
  await dialog.getByRole('button', { name: '发送给 AI 组员' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(panel.getByRole('alert')).toHaveText(/测试中的失败提示/);
  expect(sent).toEqual([draft]);
  expect(audit.errors).toEqual([]);
  expect(audit.unexpected).toEqual([]);
});

for (const viewport of [
  { width: 1920, height: 1080 }, { width: 1440, height: 900 }, { width: 1280, height: 720 }, { width: 1024, height: 768 },
  { width: 768, height: 1024 }, { width: 754, height: 720 }, { width: 752, height: 720 },
  { width: 390, height: 844 }, { width: 844, height: 390 },
]) {
  test(`document and teammate share available space at ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    const audit = await fixture(page);
    const writingArea = await audit.workspace.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      const editor = element.querySelector<HTMLElement>('[data-slate-editor="true"]')!;
      const css = getComputedStyle(editor);
      return { left: bounds.left, right: bounds.right, width: bounds.width,
        writingWidth: editor.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight) };
    });
    expect(writingArea.left).toBeLessThanOrEqual(9);
    expect(viewport.width - writingArea.right).toBeLessThanOrEqual(9);
    if (viewport.width >= 1280) {
      expect(writingArea.writingWidth).toBeGreaterThanOrEqual(1000);
      expect(writingArea.writingWidth).toBeLessThanOrEqual(1121);
      await page.screenshot({ path: info.outputPath('wide-document.png') });
    }
    const entry = page.getByRole('button', { name: '唤醒 AI 组员', exact: true });
    await expect(entry).toHaveText('点击唤醒组员');
    expect((await entry.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const panel = await openMember(page);
    await expect(entry).toHaveCount(0);
    await expect(panel.getByRole('heading', { name: 'AI 组员', exact: true })).toBeFocused();
    const layout = await audit.workspace.evaluate(element => {
      const columns = element.firstElementChild!, left = element.querySelector<HTMLElement>('[data-document-pane]')!;
      const right = element.querySelector<HTMLElement>('[data-ai-member-pane]')!, box = right.getBoundingClientRect(), doc = left.getBoundingClientRect();
      return { width: columns.getBoundingClientRect().width, mode: element.getAttribute('data-layout'), hidden: left.hidden,
        leftWidth: doc.width, leftRight: doc.right, rightX: box.x, rightWidth: box.width, rightY: box.y,
        rightBottom: box.bottom, top: doc.top, overflow: document.documentElement.scrollWidth - innerWidth };
    });
    expect(layout.overflow).toBeLessThanOrEqual(1);
    expect(layout.rightBottom).toBeLessThanOrEqual(viewport.height);
    if (layout.width >= 728) {
      expect(layout.mode).toBe('split');
      expect(layout.hidden).toBe(false);
      expect(layout.leftWidth).toBeGreaterThanOrEqual(400 - 0.1);
      expect(layout.rightWidth).toBeGreaterThanOrEqual(320 - 0.1);
      expect(Math.abs(layout.rightX - layout.leftRight - 8)).toBeLessThan(0.1);
      expect(Math.abs(layout.rightY - layout.top)).toBeLessThan(0.1);
      await expect(page.getByRole('separator', { name: '调整文档与 AI 组员的宽度' })).toBeVisible();
    } else {
      expect(layout.mode).toBe('single');
      expect(layout.hidden).toBe(true);
      await expect(page.getByRole('separator')).toHaveCount(0);
    }
    await panel.getByRole('textbox').fill('保留这条尚未发送的协作草稿。');
    const send = panel.getByRole('button', { name: '发送给 AI 组员' });
    await send.scrollIntoViewIfNeeded();
    await send.click({ trial: true });
    await page.screenshot({ path: info.outputPath('workspace-open.png'), animations: 'disabled' });
    await closeMember(page);
    await expect(entry).toBeFocused();
    await expect(page.locator('[data-document-pane]')).toBeVisible();
    await openMember(page);
    await expect(panel.getByRole('textbox')).toHaveValue('保留这条尚未发送的协作草稿。');
    expect(audit.errors).toEqual([]);
    expect(audit.unexpected).toEqual([]);
  });
}

test('resizes both panes, persists the preference and restores it after a narrow window', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const audit = await fixture(page);
  await openMember(page);
  const divider = page.getByRole('separator', { name: '调整文档与 AI 组员的宽度' });
  const initial = Number(await divider.getAttribute('aria-valuenow'));
  expect(initial).toBe(67);
  await divider.press('ArrowLeft');
  await expect(divider).toHaveAttribute('aria-valuenow', String(initial - 2));
  await divider.press('Home');
  expect(await page.locator('[data-document-pane]').evaluate(element => element.getBoundingClientRect().width)).toBeCloseTo(400, 0);
  await divider.press('End');
  expect(await page.locator('[data-ai-member-pane]').evaluate(element => element.getBoundingClientRect().width)).toBeCloseTo(320, 0);
  await divider.dblclick();
  await expect(divider).toHaveAttribute('aria-valuenow', '67');
  const bounds = (await divider.boundingBox())!, workspaceBounds = (await audit.workspace.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 100);
  await page.mouse.down();
  await page.mouse.move(workspaceBounds.x + workspaceBounds.width * 0.55, bounds.y + 100, { steps: 8 });
  await page.mouse.up();
  const chosen = Number(await divider.getAttribute('aria-valuenow'));
  expect(chosen).toBeGreaterThanOrEqual(54);
  expect(chosen).toBeLessThanOrEqual(56);
  const key = `openpbl:document-workspace:split:v1:${encodeURIComponent(audit.studentId)}`;
  const saved = await page.evaluate(key => localStorage.getItem(key), key);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(audit.workspace).toHaveAttribute('data-layout', 'single');
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(saved);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(divider).toHaveAttribute('aria-valuenow', String(chosen));
  await closeMember(page);
  await openMember(page);
  await expect(divider).toHaveAttribute('aria-valuenow', String(chosen));
  await page.reload();
  await openMember(page);
  await expect(divider).toHaveAttribute('aria-valuenow', String(chosen));
  expect(audit.errors).toEqual([]);
  expect(audit.unexpected).toEqual([]);
});

test('single-area switching retains editor identity, selection, scroll and both drafts', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const audit = await fixture(page);
  const pane = page.locator('[data-document-pane]'), editor = page.locator('[data-slate-editor="true"]').first();
  await editor.evaluate(element => {
    (window as unknown as { retainedEditor: Element }).retainedEditor = element;
    const text = element.querySelector('[data-slate-string]')?.firstChild;
    if (!text) throw new Error('The document must contain a rendered Slate text node');
    const range = document.createRange(); range.selectNodeContents(text);
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
  });
  const selected = await page.evaluate(() => window.getSelection()!.toString());
  expect(selected).toContain('我的观察记录');
  await pane.evaluate(element => { element.scrollTop = 250; });
  const scrollTop = await pane.evaluate(element => element.scrollTop);
  expect(scrollTop).toBeGreaterThan(0);
  const panel = await openMember(page);
  await panel.getByRole('textbox').fill('关闭后继续讨论的草稿');
  await closeMember(page);
  expect(await editor.evaluate(element => element === (window as unknown as { retainedEditor: Element }).retainedEditor)).toBe(true);
  expect(await pane.evaluate(element => element.scrollTop)).toBeCloseTo(scrollTop, 0);
  expect(await page.evaluate(() => window.getSelection()!.toString())).toBe(selected);
  await editor.fill('这份文档包含尚未提交的独立观察证据。');
  await openMember(page);
  await expect(panel.getByRole('textbox')).toHaveValue('关闭后继续讨论的草稿');
  await closeMember(page);
  await expect(editor).toContainText('这份文档包含尚未提交的独立观察证据。');
  expect(audit.errors).toEqual([]);
  expect(audit.unexpected).toEqual([]);
});

test('avatar flies between its real anchors and a resize completes an interrupted flight', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 1440, height: 900 });
  const audit = await fixture(page);
  const entry = page.getByRole('button', { name: '唤醒 AI 组员', exact: true });
  await expect.poll(() => entry.locator('img').evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
  const origin = (await entry.locator('img').boundingBox())!;
  type Sample = { phase: string; staticAvatars: number; left: number; top: number };
  await page.evaluate(() => {
    const samples: Sample[] = [];
    (window as unknown as { avatarFlightSamples: Sample[] }).avatarFlightSamples = samples;
    new MutationObserver(() => {
      const layer = document.querySelector<HTMLElement>('[data-ai-member-flight]');
      if (!layer) return;
      const avatars = document.querySelectorAll<HTMLImageElement>('[aria-label="唤醒 AI 组员"] img, img[alt="AI 组员头像"]');
      const box = layer.getBoundingClientRect();
      samples.push({ phase: layer.dataset.aiMemberFlight!, left: box.left, top: box.top,
        staticAvatars: [...avatars].filter(avatar => getComputedStyle(avatar).visibility !== 'hidden' && avatar.getClientRects().length > 0).length });
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'data-ai-member-flight'] });
  });
  await entry.click();
  const flight = page.locator('[data-ai-member-flight]');
  await expect(audit.workspace).toHaveAttribute('data-member-state', 'open');
  await expect(flight).toHaveCount(0);
  await expect(entry).toHaveCount(0);
  await expect(page.getByRole('img', { name: 'AI 组员头像' })).toBeVisible();
  const opening = await page.evaluate(() => (window as unknown as { avatarFlightSamples: Sample[] }).avatarFlightSamples.filter(sample => sample.phase === 'opening'));
  expect(opening.length).toBeGreaterThan(0);
  expect(opening.every(sample => sample.staticAvatars === 0)).toBe(true);
  expect(opening[0]!.left).toBeCloseTo(origin.x, 0);
  expect(opening[0]!.top).toBeCloseTo(origin.y, 0);
  // Resolve inside the browser when the return layer mounts, so a busy test
  // runner cannot miss a 320 ms transition before sending the resize.
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => { observer.disconnect(); reject(new Error('Return flight did not mount')); }, 5000);
    const observer = new MutationObserver(() => {
      if (!document.querySelector('[data-ai-member-flight="closing"]')) return;
      clearTimeout(timeout); observer.disconnect(); resolve();
    });
    observer.observe(document.body, { subtree: true, childList: true });
    document.querySelector<HTMLButtonElement>('[aria-label="收起 AI 组员"]')!.click();
  }));
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(audit.workspace).toHaveAttribute('data-member-state', 'closed');
  await expect(flight).toHaveCount(0);
  await expect(entry).toBeVisible();
  await expect(entry).toBeFocused();
  const closing = await page.evaluate(() => (window as unknown as { avatarFlightSamples: Sample[] }).avatarFlightSamples.filter(sample => sample.phase === 'closing'));
  expect(closing.length).toBeGreaterThan(0);
  expect(closing.every(sample => sample.staticAvatars === 0)).toBe(true);
  expect(audit.errors).toEqual([]);
  expect(audit.unexpected).toEqual([]);
});

test.describe('touch divider', () => {
  test.use({ hasTouch: true });
  test('resizes from the extended touch target without covering either pane', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Continuous touch input uses Chromium CDP');
    await page.setViewportSize({ width: 1024, height: 768 });
    const audit = await fixture(page);
    await openMember(page);
    const divider = page.getByRole('separator', { name: '调整文档与 AI 组员的宽度' });
    const bounds = (await divider.boundingBox())!;
    const before = Number(await divider.getAttribute('aria-valuenow'));
    const cdp = await page.context().newCDPSession(page);
    const y = bounds.y + bounds.height / 2;
    // Start outside the visual 8px handle, inside its 44px touch target.
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: bounds.x + 16, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: bounds.x - 90, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(async () => Number(await divider.getAttribute('aria-valuenow'))).toBeLessThan(before - 5);
    expect(await page.locator('[data-document-pane]').evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThanOrEqual(400);
    expect(await page.locator('[data-ai-member-pane]').evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThanOrEqual(320);
    await closeMember(page);
    expect(audit.errors).toEqual([]);
    expect(audit.unexpected).toEqual([]);
    await cdp.detach();
  });
});

async function selectFirstParagraph(editor: Locator) {
  const first = editor.locator('[data-slate-node="element"]').first();
  await first.click();
  await first.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  });
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 600 }, { width: 390, height: 844 }]) {
  test(`quoted document discussion keeps its passage until a student reviews the draft at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const passage = '周一记录三次，周二记录六次。';
    const revised = '周一记录三次，周二记录六次。两天的观察时长还需核对。';
    const original = `<p>${passage}</p><p>这部分保持原样。</p>`;
    const audit = await fixture(page, { documentHtml: original });
    const requests: Array<{ selectedText: string; message: string }> = [];
    await page.route('**/api/ai-collaboration/document', async route => {
      const body = route.request().postDataJSON();
      requests.push(body);
      const result = requests.length === 1
        ? { kind: 'boundary', message: '两天的记录次数不同。你想先核对哪项观察条件？' }
        : { kind: 'edit-suggestion', message: '我把你确定的核对条件写进了这段草稿。', suggestion: {
          operation: 'replace', targetText: passage, replacement: revised, title: '补充待核对的观察条件', reason: '保留两天的原始计数。',
        } };
      return route.fulfill({ json: { requestId: body.requestId, status: 'completed', result, conversationId: 'legacy', messages: [] } });
    });
    const editor = page.locator('[data-slate-editor="true"][contenteditable="true"]').first();
    await selectFirstParagraph(editor);
    await page.getByRole('button', { name: '询问 AI 组员', exact: true }).click();
    const panel = page.getByRole('region', { name: 'AI 组员工作区', exact: true });
    const input = panel.getByRole('textbox', { name: '发给 AI 组员的消息' });
    await expect(panel.getByText(passage, { exact: true })).toBeVisible();
    const starter = panel.getByRole('button', { name: '看看这段有没有把猜测写成事实' });
    await starter.click();
    await expect(input).toHaveValue('看看这段有没有把猜测写成事实。');
    expect(requests).toHaveLength(0);
    await input.fill('帮我决定这两天的数据意味着什么。');
    await panel.getByRole('button', { name: '发送给 AI 组员' }).click();
    await expect(panel.getByText('两天的记录次数不同。你想先核对哪项观察条件？')).toBeVisible();
    await expect(panel.getByRole('button', { name: '接受并写入' })).toHaveCount(0);
    await input.fill('我想先核对观察时长，因为两天记录的时长还不确定。请把这个判断写进这段。');
    await panel.getByRole('button', { name: '发送给 AI 组员' }).click();
    const pending = panel.getByRole('region', { name: '待确认的 AI 修改' });
    await expect(pending.getByRole('button', { name: '接受并写入' })).toBeEnabled();
    expect(requests.map(item => item.selectedText)).toEqual([passage, passage]);
    expect(audit.submissionWrites).toEqual([]);
    await pending.getByRole('button', { name: '接受并写入' }).click();
    await expect(editor).toContainText(revised);
    await expect(editor).toContainText('这部分保持原样。');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    expect(audit.errors).toEqual([]);
    expect(audit.unexpected).toEqual([]);
  });
}

test('local editor guidance remains read-only and can carry the passage into discussion', async ({ page }) => {
  const passage = '已有三条现场记录。';
  const hint = '哪一条现场记录可以支持你的判断？';
  const audit = await fixture(page, { documentHtml: `<p>${passage}</p>` });
  await page.route('**/api/ai/command', route => route.fulfill({
    headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' },
    body: [JSON.stringify({ type: 'data-selectionGuidance', data: hint }), '[DONE]'].map(event => `data: ${event}\n\n`).join(''),
  }));
  const editor = page.locator('[data-slate-editor="true"][contenteditable="true"]').first();
  await selectFirstParagraph(editor);
  await page.getByRole('button', { name: '润色选区' }).click();
  await page.getByRole('option', { name: '改善表达' }).click();
  await expect(page.getByText(hint, { exact: true })).toBeVisible();
  await expect(page.getByRole('option', { name: '接受建议' })).toHaveCount(0);
  await expect(editor).toHaveText(passage);
  await page.getByRole('button', { name: '带着这段原文继续讨论' }).click();
  const member = page.getByRole('region', { name: 'AI 组员工作区' });
  await expect(member.getByText(passage, { exact: true })).toBeVisible();
  expect(audit.submissionWrites).toEqual([]);
});

test('students can reopen a saved document comment and ask about its original passage', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const passage = '原始记录是四只，汇总表写了四十只。';
  const doc = `<p data-openpbl-block-id="old-observation">${passage}</p>`;
  const createdAt = new Date().toISOString();
  const thread = { id: 'saved-observation', blockId: 'old-observation', anchorVersion: 1, blockIndex: 0,
    targetText: passage, blockText: passage, createdAt, comments: [{
      id: 'original-hint', role: 'assistant', content: '两处计数不同，你想从哪里核实？', createdAt,
    }] };
  const replies = [
    { question: '我先去核对现场记录，应该看哪一条？', answer: '先核对原始记录中四只的日期和位置，再和汇总表的同一行比一比。' },
    { question: '两份记录可以怎样对照？', answer: '按日期对齐后，再核对记录地点和数量。' },
  ];
  const requests: string[] = [];
  const firstReply = Promise.withResolvers<void>();
  await page.route(/\/api\/ai-collaboration\/document(?:\?.*)?$/, async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { messages: [], requests: [], commentThreads: [thread] } });
    const body = route.request().postDataJSON();
    const index = requests.length;
    const { question, answer } = replies[index];
    expect(body).toMatchObject({ action: 'reply-document-comment', commentThreadId: thread.id, message: question });
    requests.push(body.requestId);
    const comments = [...thread.comments,
      { id: `student-reply-${index}`, role: 'student', content: question, createdAt: new Date(Date.now()).toISOString() },
      { id: `agent-reply-${index}`, role: 'assistant', content: answer, createdAt: new Date(Date.now() + 1).toISOString() },
    ];
    if (index === 0) await firstReply.promise;
    return route.fulfill({ json: { status: 'completed', requestId: body.requestId, commentThread: { ...thread, comments },
      result: { kind: 'discussion', message: answer } } });
  });
  const audit = await fixture(page, { documentHtml: doc });
  const comment = page.getByRole('button', { name: /查看未读批注/ });
  const history = page.getByText('已有批注（1）');
  const reply = page.locator('[data-slate-editor="true"][contenteditable="true"]').last();
  const send = page.getByRole('button', { name: '发送批注回复' });
  const pendingIds = () => page.evaluate(threadId => {
    const key = Object.keys(sessionStorage).find(key => key.startsWith('openpbl:document-collaboration:requests:') && key.endsWith(`:comment:${threadId}`));
    return JSON.parse(key ? sessionStorage.getItem(key) ?? '[]' : '[]').map((item: { requestId: string }) => item.requestId);
  }, thread.id);
  await expect(comment).toHaveCount(0);
  try {
    for (const { question } of replies) {
      await history.click();
      await comment.click();
      await reply.fill(question);
      await send.click();
      if (question === replies[0].question) {
        await expect.poll(() => requests.length).toBe(1);
        await history.click();
        await expect(comment).toHaveCount(0);
      }
    }
    await expect(page.getByText(replies[1].answer, { exact: true }).last()).toBeVisible();
    expect(await pendingIds()).toEqual([requests[0]]);
  } finally {
    firstReply.resolve();
  }
  for (const { answer } of replies) {
    await expect(page.getByText(answer, { exact: true }).last()).toBeVisible();
  }
  expect(await pendingIds()).toEqual([]);
  expect(requests).toHaveLength(2);
  expect(audit.submissionWrites).toEqual([]);
  expect(audit.errors).toEqual([]);
  expect(audit.unexpected).toEqual([]);
});

for (const width of [1440, 390]) {
  test(`unlocatable document draft stays readable in chat and history (${width}px)`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    const original = '<p>观察时段为午休。</p>';
    const audit = await fixture(page, { documentHtml: original });
    const body = '第一项：核对午休的观察时长。\n\n第二项：对照原始计数。';
    const message = '我把需要逐句核对的地方整理好了。';
    const edit = { operation: 'replace' as const, targetText: '这里不存在。', content: body, description: '补充审阅清单' };
    const messages: { id: string; role: string; content: string; createdAt: string; change?: DocumentChangeRecord }[] = [];
    await page.route(/\/api\/ai-collaboration\/document(?:\?.*)?$/, async route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { conversationId: 'legacy', messages, requests: [] } });
      if (route.request().method() !== 'POST') return route.fallback();
      const request = route.request().postDataJSON();
      const deliverable = { title: '逐句审阅清单', summary: '核对观察记录', content: '这份清单有两项。', documentActions: [edit], sources: [], researchMode: 'model' };
      const createdAt = new Date().toISOString();
      messages.push({ id: 'missing-location-student', role: 'student', content: request.message, createdAt },
        { id: 'missing-location-agent', role: 'agent', content: message, createdAt, change: {
          title: deliverable.title, content: deliverable.content, actions: [edit], status: 'pending', contributionId: request.contributionId,
        } });
      return route.fulfill({ json: { requestId: request.requestId, status: 'completed', conversationId: 'legacy',
        result: { kind: 'work-delivery', message, deliverable }, messages } });
    });
    const member = await openMember(page);
    await member.getByRole('textbox').fill('请把逐句审阅清单补充进文稿。');
    await member.getByRole('button', { name: '发送给 AI 组员', exact: true }).click();
    const verify = async () => {
      await expect(member.getByText('第一项：核对午休的观察时长。', { exact: true })).toBeVisible();
      const lastItem = member.getByText('第二项：对照原始计数。', { exact: true });
      await expect(lastItem).toBeVisible();
      await lastItem.click();
      await expect.poll(() => lastItem.evaluate(element => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        const text = selection.toString();
        selection.removeAllRanges();
        return text;
      })).toBe('第二项：对照原始计数。');
      await expect(page.getByRole('region', { name: '待审阅的 AI 组员交付物' })).toHaveCount(0);
      expect(audit.submissionWrites).toEqual([]);
      expect(audit.course.submissions![0].content).toBe(original);
    };
    await verify();
    await page.screenshot({ path: info.outputPath(`chat-draft-${width}.png`), animations: 'disabled' });
    await page.reload();
    await openMember(page);
    await verify();
    expect(audit.errors).toEqual([]);
    expect(audit.unexpected).toEqual([]);
  });
}

test('a live sidebar draft follows the edited paragraph and asks again if its reviewed text changes', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const target = '观察时间为午休。';
  const first = '本组观察时间为午休。';
  const second = '说明：本组观察时间为午休。';
  const proposal = '本次记录仅覆盖午休时段。';
  const audit = await fixture(page, { documentHtml: `<p>${target}</p><p>旁注。</p>` });
  const release = Promise.withResolvers<void>();
  const requested = Promise.withResolvers<void>();
  await page.route(/\/api\/ai-collaboration\/document(?:\?.*)?$/, async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { conversationId: 'legacy', messages: [], requests: [] } });
    if (route.request().method() !== 'POST') return route.fallback();
    const request = route.request().postDataJSON();
    requested.resolve();
    await release.promise;
    return route.fulfill({ json: { requestId: request.requestId, status: 'completed', conversationId: 'legacy', messages: [],
      result: { kind: 'work-delivery', message: '按午休这个范围拟好了一段。', deliverable: {
        title: '说明观察范围', summary: '只讨论已观察的时段', content: proposal,
        documentActions: [{ operation: 'replace', targetText: target, content: proposal, description: '明确观察的时段' }], sources: [], researchMode: 'model',
      } } } });
  });
  const member = await openMember(page);
  await member.getByRole('textbox').fill('请把讨论好的观察范围写进文稿。');
  await member.getByRole('button', { name: '发送给 AI 组员', exact: true }).click();
  const editor = page.locator('[data-slate-editor="true"][contenteditable="true"]').first();
  const prepend = async (paragraph: string, addition: string) => {
    await editor.getByText(paragraph, { exact: true }).first().click();
    await page.keyboard.press('Home');
    await page.keyboard.insertText(addition);
  };
  try {
    await requested.promise;
    await prepend(target, '本组');
    await prepend('旁注。', '这是学生的');
    await expect(editor).toContainText('这是学生的旁注。');
  } finally {
    release.resolve();
  }
  const pending = member.getByRole('region', { name: '待审阅的 AI 组员交付物' });
  await expect(pending).toContainText(`当前原文：${first}`);
  await expect(pending).toContainText(`拟写入：${proposal}`);
  await prepend(first, '说明：');
  await pending.getByRole('button', { name: '确认并应用到文档' }).click();
  await expect(pending).toContainText(`当前原文：${second}`);
  await expect(pending).toContainText('再确认一次');
  expect(audit.submissionWrites.every(write => !write.content.includes(proposal))).toBe(true);
  await page.screenshot({ path: info.outputPath('review-updated-paragraph.png'), animations: 'disabled' });
  await pending.getByRole('button', { name: '确认并应用到文档' }).click();
  await expect(pending).toHaveCount(0);
  await expect.poll(() => audit.course.submissions![0].content).toContain(proposal);
  const saved = audit.course.submissions![0].content;
  expect(saved).toContain('这是学生的旁注。');
  expect(saved).not.toContain('suggestionTransient');
  expect(saved).not.toContain(second);
  expect(audit.errors).toEqual([]);
  expect(audit.unexpected).toEqual([]);
});

test('sidebar document delegation ignores an active selection and applies only the located teacher paragraph', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const paragraphs = [
    '课堂导入：先回顾上节课的观察记录。',
    '教师话术：现在开始讨论，请说说自己的想法。',
    '学生答案：我认为需要先检查观察条件是否相同。',
    '课堂总结：由学生结合原始记录说明判断依据。',
  ];
  const teacherRevision = '教师话术：请先联系刚才的观察记录，再说明你想讨论的问题。';
  const original = paragraphs.map(text => `<p>${text}</p>`).join('');
  const audit = await fixture(page, { documentHtml: original });
  const submitted: Array<{ intent: string; selectedText?: string; documentHtml: string; message: string }> = [];
  await page.route(/\/api\/ai-collaboration\/document(?:\?.*)?$/, async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { conversationId: 'legacy', messages: [], requests: [] } });
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON();
    submitted.push(body);
    const result = {
      kind: 'work-delivery', message: '教师话术的修改已准备好，请审阅。',
      deliverable: {
        title: '优化教师话术', summary: '衔接已有观察与课堂讨论', content: teacherRevision,
        documentActions: [{ operation: 'replace', targetText: paragraphs[1], content: teacherRevision, description: '仅优化教师话术的衔接' }],
        sources: [], researchMode: 'model',
      },
    };
    return route.fulfill({ json: { requestId: body.requestId, status: 'completed', conversationId: 'legacy', result, messages: [] } });
  });
  await page.route('**/api/ai-collaboration/events', route => {
    const event = route.request().postDataJSON();
    return route.fulfill({ json: { ok: true, event: { ...event, id: `event-${event.requestId}` } } });
  });
  const member = await openMember(page);
  await member.getByRole('textbox', { name: '发给 AI 组员的消息' }).fill('只改教师话术，保留学生答案');
  const editor = page.locator('[data-slate-editor="true"][contenteditable="true"]').first();
  const studentAnswer = editor.locator('[data-slate-node="element"]').filter({ hasText: paragraphs[2] });
  await studentAnswer.click();
  await studentAnswer.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  });
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(paragraphs[2]);
  await expect(page.getByRole('button', { name: '询问 AI 组员', exact: true })).toBeVisible();
  await member.getByRole('button', { name: '发送给 AI 组员', exact: true }).click();
  await expect.poll(() => submitted.length).toBe(1);
  expect(submitted[0]).toMatchObject({ intent: 'delegate', documentHtml: original, message: '只改教师话术，保留学生答案' });
  expect(submitted[0]).not.toHaveProperty('selectedText');
  const pending = page.getByRole('region', { name: '待审阅的 AI 组员交付物', exact: true });
  await expect(pending.getByRole('button', { name: '确认并应用到文档', exact: true })).toBeVisible();
  expect(audit.course.submissions![0].content).toBe(original);
  expect(audit.submissionWrites).toEqual([]);
  await pending.getByRole('button', { name: '确认并应用到文档', exact: true }).click();
  await expect(pending).toHaveCount(0);
  const expected = paragraphs.map((text, index) => index === 1 ? teacherRevision : text);
  await expect(editor.locator('[data-slate-node="element"]')).toHaveText(expected);
  await expect.poll(() => audit.submissionWrites.length).toBeGreaterThan(0);
  const savedParagraphs = await page.evaluate(html => {
    const document = new DOMParser().parseFromString(html, 'text/html');
    return Array.from(document.body.children, element => element.textContent);
  }, audit.course.submissions![0].content);
  expect(savedParagraphs).toEqual(expected);
  expect(audit.errors).toEqual([]);
  expect(audit.unexpected).toEqual([]);
});

test('sidebar document delegation edits one table row while preserving other rows and student answers', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const rows = [
    ['时间', '环节', '教师活动', '学生活动', '设计意图'],
    ['2—5分钟', '揭示三步', '先看信息，再想规则，最后做动作。', '跟读并做手势', '建立简单模型'],
    ['5—8分钟', '学生讨论', '请说明自己的依据。', '学生答案：我认为要比较相同条件。', '保留学生判断'],
  ];
  const replacement = [rows[1][0], rows[1][1], '先看信息，再选哪个动作，最后做动作。', '在判断处停下并说出选择', '区分感知、判断和行动'];
  const speech = '“规则改变，决策可能改变。”';
  const added = '“先看是感知，中间选择是判断，做出来是行动。”';
  const original = `<p>学生原有结论：尚需验证。</p><table><tbody>${rows.map(row => `<tr>${row.map(cell => `<td><p>${cell}</p></td>`).join('')}</tr>`).join('')}</tbody></table><p>${speech}</p><p>课后任务：保留原文。</p>`;
  const audit = await fixture(page, { documentHtml: original });
  await page.route(/\/api\/ai-collaboration\/document(?:\?.*)?$/, async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { conversationId: 'legacy', messages: [], requests: [] } });
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON();
    return route.fulfill({ json: { requestId: body.requestId, status: 'completed', conversationId: 'legacy', messages: [], result: {
      kind: 'work-delivery', message: '表格行和对应话术的修改已准备好。', deliverable: {
        title: '优化揭示三步', summary: '明确判断环节', content: replacement.join('\n') + '\n' + added,
        documentActions: [
          { operation: 'replace', targetText: rows[1].join('\n'), content: replacement.join('\n'), description: '仅修改揭示三步这一行' },
          { operation: 'insert-after', targetText: speech, content: added, description: '补充对应教师话术' },
        ], sources: [], researchMode: 'model',
      },
    } } });
  });
  await page.route('**/api/ai-collaboration/events', route => {
    const event = route.request().postDataJSON();
    return route.fulfill({ json: { ok: true, event: { ...event, id: `event-${event.requestId}` } } });
  });
  const member = await openMember(page);
  await member.getByRole('textbox', { name: '发给 AI 组员的消息' }).fill('请按刚才讨论修改揭示三步这一行，并补充对应教师话术。');
  await member.getByRole('button', { name: '发送给 AI 组员', exact: true }).click();
  const editor = page.locator('[data-slate-editor="true"][contenteditable="true"]').first();
  const pending = page.getByRole('region', { name: '待审阅的 AI 组员交付物', exact: true });
  await expect(pending.getByRole('button', { name: '确认并应用到文档', exact: true })).toBeVisible();
  await expect(editor.locator('table')).toHaveCount(1);
  await expect(editor.locator('tr')).toHaveCount(3);
  expect(audit.submissionWrites).toEqual([]);
  await pending.getByRole('button', { name: '确认并应用到文档', exact: true }).click();
  await expect(pending).toHaveCount(0);
  for (const [index, row] of [rows[0], replacement, rows[2]].entries()) {
    await expect(editor.locator('tr').nth(index).locator('td[data-slate-node="element"], th[data-slate-node="element"]')).toHaveText(row);
  }
  await expect(editor).toContainText('学生原有结论：尚需验证。');
  await expect(editor).toContainText('课后任务：保留原文。');
  await expect.poll(() => audit.submissionWrites.length).toBeGreaterThan(0);
  const saved = audit.course.submissions![0].content;
  expect(saved).toContain(added);
  expect(saved).not.toContain('suggestionTransient');
  await page.reload();
  await expect(editor.locator('tr')).toHaveCount(3);
  await expect(editor.locator('tr').nth(1).locator('td[data-slate-node="element"], th[data-slate-node="element"]')).toHaveText(replacement);
  expect(audit.course.submissions![0].content).toBe(saved);
  expect(audit.errors).toEqual([]);
  expect(audit.unexpected).toEqual([]);
});

for (const width of [1440, 390]) {
  test(`AI document edits remain colored previews until the student decides in chat (${width}px)`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    const original = '<h2>观察记录</h2><p>周一记录 3.5 升。</p><p>保留学生原有结论。</p>';
    const audit = await fixture(page, { documentHtml: original });
    const saves: string[] = [];
    const messages: Array<{ id: string; role: string; content: string; createdAt: string; change?: DocumentChangeRecord }> = [];
    let turn = 0;
    page.on('request', request => {
      if (!request.url().includes('/actions') || request.method() !== 'POST') return;
      const action = request.postDataJSON()?.action;
      if (action?.type === 'UPSERT_SUBMISSION') saves.push(action.payload.submission.content);
    });
    await page.route(/\/api\/ai-collaboration\/document(?:\?.*)?$/, async route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { conversationId: 'legacy', messages, requests: [] } });
      if (route.request().method() !== 'POST') return route.fallback();
      const body = route.request().postDataJSON();
      const result = {
        kind: 'work-delivery', message: '已准备好修改，请审阅。', deliverable: {
          title: '整理观察记录', summary: '保留原始数据', content: '周一：3.5 升。补充记录日期。',
          documentActions: [
            { operation: 'replace', targetText: '周一记录 3.5 升。', content: '| 日期 | 记录 |\n| --- | --- |\n| 周一 | 3.5 升 |', description: '将已有记录整理为表格' },
            { operation: 'append', targetText: '', content: '补充记录日期。', description: '新增记录提醒' },
          ], sources: [], researchMode: 'model',
        },
      };
      turn += 1;
      const studentMessage = { id: `change-student-${turn}`, role: 'student', content: body.message, createdAt: new Date().toISOString() };
      const agentMessage = { id: `change-agent-${turn}`, role: 'agent', content: result.message, createdAt: new Date().toISOString(),
        change: { contributionId: body.contributionId, title: result.deliverable.title, status: 'pending' as const,
          actions: result.deliverable.documentActions as DocumentChangeRecord['actions'] } };
      messages.push(studentMessage, agentMessage);
      return route.fulfill({ json: { requestId: body.requestId, status: 'completed', conversationId: 'legacy', result, messages: [studentMessage, agentMessage] } });
    });
    await page.route('**/api/ai-collaboration/events', async route => {
      const body = route.request().postDataJSON();
      const change = messages.find(message => message.change?.contributionId === body.payload?.contributionId)?.change;
      if (change && body.eventType === 'decision') change.status = body.payload.reason === 'revision' ? 'revision' : body.payload.decision;
      if (change && body.eventType === 'undo') change.status = 'undone';
      return route.fulfill({ json: { ok: true, event: { ...body, id: `event-${body.requestId}` } } });
    });
    const editor = page.locator('[data-slate-editor="true"]').first();
    const member = page.getByRole('region', { name: 'AI 组员工作区', exact: true });
    const pending = page.getByRole('region', { name: '待审阅的 AI 组员交付物', exact: true });
    const send = async () => {
      if (await page.getByRole('button', { name: '唤醒 AI 组员', exact: true }).isVisible()) {
        await page.getByRole('button', { name: '唤醒 AI 组员', exact: true }).click();
      }
      await member.getByRole('textbox').fill('请把文档中的记录整理成表格，并补充记录提醒。');
      await member.getByRole('button', { name: '发送给 AI 组员', exact: true }).click();
      await expect(pending.getByRole('button', { name: '确认并应用到文档', exact: true })).toBeVisible();
      await expect(pending.getByText('修改尚未应用，请查看正文标记后决定。')).toBeVisible();
      expect(audit.course.submissions![0].content).toBe(original);
      expect(saves).toEqual([]);
    };
    await send();
    if (width < 600) await pending.getByRole('button', { name: '查看正文中的修改' }).click();
    await expect(editor.locator('.bg-red-100').first()).toBeVisible();
    await expect(editor.locator('.bg-emerald-100').first()).toBeVisible();
    await expect(editor).toContainText('周一记录 3.5 升。');
    await expect(editor).toContainText('补充记录日期。');
    await page.screenshot({ path: info.outputPath(`ai-preview-${width}.png`), fullPage: true });
    if (width < 600) await page.getByRole('button', { name: '唤醒 AI 组员', exact: true }).click();
    await pending.getByRole('button', { name: '暂不采用', exact: true }).click();
    await expect(pending).toHaveCount(0);
    const changes = member.getByRole('region', { name: 'AI 修改记录', exact: true });
    await expect(changes).toHaveCount(1);
    await expect(changes.first()).toHaveAttribute('data-change-status', 'rejected');
    await expect(changes.first()).toContainText('已拒绝');
    await expect(changes.first()).toContainText('周一记录 3.5 升。');
    await expect(changes.first()).toContainText('补充记录日期。');
    await expect(editor.locator('[data-block-suggestion="true"]')).toHaveCount(0);
    expect(audit.course.submissions![0].content).toBe(original);
    expect(saves).toEqual([]);
    await send();
    await pending.getByRole('button', { name: '确认并应用到文档', exact: true }).click();
    await expect(pending).toHaveCount(0);
    await expect(changes).toHaveCount(2);
    await expect(changes.nth(1)).toHaveAttribute('data-change-status', 'adopted');
    await expect(changes.nth(1)).toContainText('已应用');
    await expect(changes.nth(1)).toContainText('在文档末尾追加');
    await expect(changes.first()).toHaveAttribute('data-change-status', 'rejected');
    await expect.poll(() => audit.course.submissions![0].content).toMatch(/<table(?:\s|>)/);
    expect(saves.length).toBeGreaterThan(0);
    expect(saves.every(html => !html.includes('suggestionTransient') && !html.includes('周一记录 3.5 升。'))).toBe(true);
    await expect(editor).toContainText('保留学生原有结论。');
    await expect(editor.locator('[data-block-suggestion="true"]')).toHaveCount(0);
    const savedHtml = audit.course.submissions![0].content;
    await expect.poll(() => messages.filter(message => message.change?.status === 'adopted').length).toBe(1);
    await page.reload();
    await expect(editor).toContainText('补充记录日期。');
    expect(audit.course.submissions![0].content).toBe(savedHtml);
    await expect(editor.locator('table')).toHaveCount(1);
    await page.getByRole('button', { name: '唤醒 AI 组员', exact: true }).click();
    await expect(changes).toHaveCount(2);
    await expect(changes.first()).toHaveAttribute('data-change-status', 'rejected');
    await expect(changes.nth(1)).toHaveAttribute('data-change-status', 'adopted');
    await expect(changes.nth(1)).toContainText('补充记录日期。');
    await expect(audit.workspace).toHaveAttribute('data-member-state', 'open');
    await expect.poll(() => page.locator('[data-ai-member-pane]').evaluate(element => {
      const clip = getComputedStyle(element).clipPath;
      return clip === 'none' || [...clip.matchAll(/-?\d*\.?\d+/g)].every(value => Number(value[0]) === 0);
    })).toBe(true);
    await page.screenshot({ path: info.outputPath(`ai-change-history-${width}.png`), fullPage: true });
    expect(audit.errors).toEqual([]);
    expect(audit.unexpected).toEqual([]);
  });
}

/** Isolated network chunks exercise the shipped reader and markdown renderer. */
async function installInkAnswerStream(page: Page, codeMode: boolean, { recoverReceipt = false } = {}) {
  await page.addInitScript(({ codeMode, recoverReceipt }) => {
    const original = window.fetch.bind(window);
    const path = `/api/ai-collaboration/${codeMode ? 'code' : 'document'}`;
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    let input: { requestId: string; message: string } | undefined;
    let content = '';
    let completed: Record<string, unknown> | undefined;
    let polls = 0;
    const posts: string[] = [];
    const emit = (event: unknown) => controller!.enqueue(new TextEncoder().encode(`${JSON.stringify(event)}\n`));
    (window as typeof window & { __aiInk: { ready(): boolean; push(text: string): void; finish(support?: ProjectSupportDetails): void; disconnect(): void; stats(): { posts: string[]; polls: number } } }).__aiInk = {
      ready: () => Boolean(controller),
      push(text) { content = text; emit({ type: 'text', text }); },
      finish(support) {
        if (!input) throw new Error('No student request to complete');
        completed = { status: 'completed', requestId: input.requestId, conversationId: 'legacy',
          result: { kind: 'discussion', message: content, findings: [], ...(support ? { support } : {}) },
          messages: [
            { id: `ink-student-${input.requestId}`, role: 'student', content: input.message, createdAt: new Date().toISOString() },
            { id: `ink-agent-${input.requestId}`, role: 'agent', content, createdAt: new Date().toISOString(), ...(support ? { projectSupport: support } : {}) },
          ],
        };
        if (controller) {
          emit({ type: 'done', status: 200, body: completed });
          controller.close();
        }
        controller = undefined;
      },
      disconnect() { controller!.close(); controller = undefined; },
      stats: () => ({ posts: [...posts], polls }),
    };
    window.fetch = async (resource, init) => {
      const url = new URL(typeof resource === 'string' ? resource : resource instanceof URL ? resource.href : resource.url, location.href);
      if (url.pathname !== path) return original(resource, init);
      const requestId = url.searchParams.get('requestId');
      if (recoverReceipt && requestId && init?.method !== 'POST' && input?.requestId === requestId) {
        polls += 1;
        return completed ? Response.json(completed)
          : Response.json({ requestId, status: 'processing', retryAfterMs: 750 }, { status: 202 });
      }
      if (codeMode && requestId && init?.method !== 'POST') {
        return Response.json({ requestId, status: 'failed', retryable: true }, { status: 503 });
      }
      if (init?.method !== 'POST') return original(resource, init);
      input = JSON.parse(String(init.body));
      if (!input) throw new Error('Missing isolated request');
      completed = undefined;
      posts.push(input.requestId);
      return new Response(new ReadableStream<Uint8Array>({ start(value) { controller = value; } }),
        { headers: { 'Content-Type': 'application/x-ndjson' } });
    };
  }, { codeMode, recoverReceipt });
}

for (const codeMode of [false, true]) {
  for (const reduced of [false, true]) {
    test(`AI ink stream ${codeMode ? 'code' : 'document'} with ${reduced ? 'reduced' : 'normal'} motion`, async ({ page }, info) => {
      await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
      await installInkAnswerStream(page, codeMode);
      const audit = await fixture(page, { codeMode, documentHtml: '<p>已有学生记录，未经确认保持原样。</p>' });
      if (codeMode) await page.getByRole('button', { name: 'AI 组员', exact: true }).click();
      else await openMember(page);
      const panel = page.getByRole('region', { name: codeMode ? 'AI 代码组员工作区' : 'AI 组员工作区', exact: true });
      await panel.getByRole('textbox').fill('请帮我检查记录需要注意哪些条件。');
      await panel.getByRole('button', { name: '发送给 AI 组员', exact: true }).click();
      await expect.poll(() => page.evaluate(() => (window as typeof window & { __aiInk: { ready(): boolean } }).__aiInk.ready())).toBe(true);
      const waiting = panel.getByRole('status', { name: 'AI 组员正在处理', exact: true });
      await expect(waiting).toBeVisible();
      await expect(panel.locator('[data-ai-thinking-status]')).toHaveCount(1);
      await expect(waiting.locator('[data-ai-thinking-dots]')).toHaveCount(1);
      await expect(waiting.locator('[data-ai-thinking-text]')).not.toContainText(/[.…⋯]/);
      const dots = waiting.locator('[data-ai-thinking-dots] i');
      await expect(dots).toHaveCount(3);
      if (reduced) await expect(dots.first()).toHaveCSS('animation-name', 'none');
      else await expect(dots.first()).toHaveCSS('animation-play-state', 'running');
      const push = (text: string) => page.evaluate(value => (window as typeof window & { __aiInk: { push(text: string): void } }).__aiInk.push(value), text);
      await push('  \n');
      await expect(waiting).toHaveCount(1);
      await expect(panel.getByRole('article', { name: 'AI 组员正在回答', exact: true })).toHaveCount(0);
      await push('先核对**观察时长**。');
      const answer = panel.getByRole('article', { name: 'AI 组员正在回答', exact: true });
      await expect(answer).toContainText('先核对观察时长。');
      await expect(waiting).toHaveCount(0);
      await expect(panel.locator('[data-ai-thinking-status]')).toHaveCount(0);
      if (reduced) await expect(answer.locator('[data-sd-animate]')).toHaveCount(0);
      else {
        await expect(answer.locator('[data-sd-animate]').first()).toBeAttached();
        const animation = await answer.locator('[data-sd-animate]').first().evaluate(element => ({
          name: getComputedStyle(element).animationName, duration: getComputedStyle(element).animationDuration,
        }));
        expect(animation.name).toContain('blurIn');
        expect(animation.duration).toBe('0.2s');
      }
      await push('先核对**观察时长**。\n\n再检查原始数量。');
      await expect(answer).toContainText('再检查原始数量。');
      await page.screenshot({ path: info.outputPath('ink-answer.png') });
      await page.evaluate(() => (window as typeof window & { __aiInk: { finish(): void } }).__aiInk.finish());
      await expect(answer).toHaveCount(0);
      await expect(panel.getByRole('log')).toContainText('再检查原始数量。');
      await expect(panel.getByRole('textbox')).toBeEnabled();
      await expect(panel.locator('[data-sd-animate]')).toHaveCount(0);
      await panel.getByRole('button', { name: '收起 AI 组员', exact: true }).click();
      if (codeMode) await page.getByRole('button', { name: 'AI 组员', exact: true }).click();
      else await openMember(page);
      await expect(panel.getByRole('log')).toContainText('再检查原始数量。');
      await expect(panel.locator('[data-sd-animate]')).toHaveCount(0);
      expect(audit.errors).toEqual([]);
      expect(audit.unexpected).toEqual([]);
      expect(audit.course.submissions?.[0]?.content).toBe('<p>已有学生记录，未经确认保持原样。</p>');
    });
  }
}

for (const codeMode of [false, true]) {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 576 }]) {
    test(`AI stream preserves manual reading in ${codeMode ? 'code' : 'document'} at ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
      await page.setViewportSize(viewport);
      await installInkAnswerStream(page, codeMode);
      const audit = await fixture(page, { codeMode, documentHtml: '<p>学生原始记录。</p>' });
      if (codeMode) await page.getByRole('button', { name: 'AI 组员', exact: true }).click();
      else await openMember(page);
      const panel = page.getByRole('region', { name: codeMode ? 'AI 代码组员工作区' : 'AI 组员工作区', exact: true });
      const log = panel.getByRole('log');
      await panel.getByRole('textbox').fill('请解释如何核对观察记录，保留我的原始内容。');
      await panel.getByRole('button', { name: '发送给 AI 组员', exact: true }).click();
      await expect.poll(() => page.evaluate(() => (window as typeof window & { __aiInk: { ready(): boolean } }).__aiInk.ready())).toBe(true);
      const paragraph = '请核对观察日期、地点、数量与观察时长，保留学生自己的原始记录与判断。\n\n';
      let answer = paragraph.repeat(30);
      const push = () => page.evaluate(text => (window as typeof window & { __aiInk: { push(text: string): void } }).__aiInk.push(text), answer);
      const gap = () => log.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop);
      await push();
      await expect.poll(gap).toBeLessThanOrEqual(2);
      await log.evaluate(element => { element.scrollTop -= 30; });
      answer += paragraph.repeat(5); await push();
      await expect.poll(gap).toBeLessThanOrEqual(2);

      await log.evaluate(element => { element.scrollTop -= 200; });
      const paused = await log.evaluate(element => element.scrollTop);
      const pageTop = await page.evaluate(() => document.scrollingElement?.scrollTop ?? 0);
      const arrow = page.getByRole('button', { name: '回到最新消息', exact: true });
      await expect(arrow).toBeVisible();
      for (let chunk = 0; chunk < 3; chunk++) {
        answer += paragraph.repeat(3); await push();
        await expect(log).toContainText('保留学生自己的原始记录与判断。');
        await expect.poll(() => log.evaluate(element => element.scrollTop)).toBeCloseTo(paused, 0);
      }
      const placement = await arrow.evaluate(element => {
        const rect = element.getBoundingClientRect();
        return { left: rect.left, right: rect.right, bottom: rect.bottom };
      });
      const visibleLog = await log.evaluate(element => {
        const rect = element.getBoundingClientRect();
        return { left: Math.max(0, rect.left), right: Math.min(innerWidth, rect.right), bottom: Math.min(innerHeight, rect.bottom) };
      });
      expect(Math.abs((placement.left + placement.right) / 2 - (visibleLog.left + visibleLog.right) / 2)).toBeLessThan(3);
      expect(placement.bottom).toBeLessThanOrEqual(visibleLog.bottom);
      expect(placement.bottom).toBeGreaterThan(visibleLog.bottom - 64);
      expect(await page.evaluate(() => document.scrollingElement?.scrollTop ?? 0)).toBe(pageTop);
      await page.screenshot({ path: info.outputPath('paused-reading.png') });

      await arrow.click();
      await expect.poll(gap).toBeLessThanOrEqual(2);
      await expect(arrow).toHaveCount(0);
      answer += paragraph.repeat(3); await push();
      await expect.poll(gap).toBeLessThanOrEqual(2);
      await log.evaluate(element => { element.scrollTop -= 200; });
      const beforeComplete = await log.evaluate(element => element.scrollTop);
      await page.evaluate(() => (window as typeof window & { __aiInk: { finish(): void } }).__aiInk.finish());
      await expect(panel.getByRole('article', { name: 'AI 组员正在回答', exact: true })).toHaveCount(0);
      await expect.poll(() => log.evaluate(element => element.scrollTop)).toBeCloseTo(beforeComplete, 0);
      await expect(arrow).toBeVisible();
      expect(audit.errors).toEqual([]);
      expect(audit.unexpected).toEqual([]);
    });
  }
}

const courseMemberSources: ProjectSupportDetails = {
  responseVersion: 2, retrievalStatus: 'textbook-supported', knowledgePointIds: ['observation-duration'],
  knowledgePoints: [{ id: 'observation-duration', label: '观察时长' }],
  // Historical metadata must not replace the current natural answer or become fixed sections.
  replyBlocks: [{ type: 'analysis', content: '旧版固定现状栏目', sourceIds: [] }],
  sources: [
    { id: 'lecture:observation', type: 'lecture', title: '实验设计讲授片段', locator: '本课 · 保持相同条件',
      excerpt: '比较两组记录时，应保持观察时长一致。', classroomId: 'native-learning-classroom', sceneId: 'native-scene' },
    { id: 'rubric:evidence', type: 'rubric', title: '本课证据要求', locator: '已公布评价要求 · 证据充分性',
      excerpt: '作品应记录观察对象、时间和原始计数。', templateVersionId: 'published-rubric' },
    { id: 'textbook:control', type: 'textbook', title: '科学观察教材原文', locator: '第 2 章 · 控制变量',
      excerpt: '除研究因素外，其他可影响结果的条件应尽量保持一致。', revisionId: 'bound-revision', sourceBlockId: 'control-source' },
  ],
};

for (const codeMode of [false, true]) {
  for (const viewport of [{ width: 1280, height: 720 }, { width: 1024, height: 576 }, { width: 390, height: 844 }]) {
    test(`course member v2 natural help and local evidence in ${codeMode ? 'code' : 'document'} at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await installInkAnswerStream(page, codeMode);
      const audit = await fixture(page, { codeMode, documentHtml: '<p>学生原始观察草稿。</p>' });
      const draft = codeMode ? page.locator('.monaco-editor .view-lines').first() : page.locator('[data-slate-editor="true"]').first();
      await expect(draft).toBeVisible({ timeout: 20_000 });
      if (codeMode) {
        await draft.click({ position: { x: 20, y: 10 } });
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.insertText('print("课程记录草稿")');
      } else await draft.fill('课程记录草稿：观察10分钟，2个龙头。');
      await expect(draft).toContainText('课程记录草稿');
      const originalDraft = await draft.textContent();
      await draft.evaluate(element => { element.setAttribute('data-v2-draft-anchor', 'true'); });
      if (codeMode) await page.getByRole('button', { name: 'AI 组员', exact: true }).click();
      else await openMember(page);
      const panel = page.getByRole('region', { name: codeMode ? 'AI 代码组员工作区' : 'AI 组员工作区', exact: true });
      const log = panel.getByRole('log');
      const ask = async (question: string, answer: string, support: ProjectSupportDetails) => {
        await panel.getByRole('textbox').fill(question);
        await panel.getByRole('button', { name: '发送给 AI 组员', exact: true }).click();
        await expect.poll(() => page.evaluate(() => (window as typeof window & { __aiInk: { ready(): boolean } }).__aiInk.ready())).toBe(true);
        await page.evaluate(text => (window as typeof window & { __aiInk: { push(text: string): void } }).__aiInk.push(text), answer);
        const liveAnswer = panel.getByRole('article', { name: 'AI 组员正在回答', exact: true });
        await expect(liveAnswer).toContainText(answer);
        await expect(panel.getByRole('textbox')).toBeDisabled();
        await page.evaluate(value => (window as typeof window & { __aiInk: { finish(support: ProjectSupportDetails): void } }).__aiInk.finish(value), support);
        await expect(liveAnswer).toHaveCount(0);
        await expect(panel.getByRole('textbox')).toBeEnabled();
        return log.getByRole('article').filter({ hasText: answer }).last();
      };
      const concept = '控制变量是只改变研究因素，并保持其他条件一致。本课观察任务需要保持两组观察时长相同。';
      const answer = await ask('控制变量是什么意思？如何联系本课观察任务？', concept, courseMemberSources);
      await expect(answer).toContainText(concept);
      await expect(answer.getByText('可以先做：', { exact: true })).toHaveCount(0);
      await expect(answer).not.toContainText(/旧版固定现状栏目|本轮关联知识|下一步验证/);
      await expect(answer.getByRole('heading')).toHaveCount(0);
      await panel.getByRole('textbox').fill('继续讨论的输入草稿');
      const url = page.url();
      for (const [index, source] of courseMemberSources.sources.entries()) {
        await answer.getByRole('link', { name: `查看参考 ${index + 1}：${source.title}`, exact: true }).click();
        await expect(answer.getByText(source.excerpt, { exact: true })).toBeVisible();
        await expect(panel.getByRole('textbox')).toHaveValue('继续讨论的输入草稿');
        expect(page.url()).toBe(url);
        await expect(page.locator('[data-v2-draft-anchor="true"]')).toHaveText(originalDraft!);
      }
      expect(page.context().pages()).toHaveLength(1);
      const action = '把两组记录的观察时长并排列出，核对是否一致。';
      const actionAnswer = await ask('我不知道先检查哪里。', '先检查两组记录是否在相同条件下取得。', {
        responseVersion: 2, sources: [], knowledgePoints: [], knowledgePointIds: [], retrievalStatus: 'not-needed', nextAction: action,
      });
      await expect(actionAnswer.getByText('可以先做：', { exact: true })).toHaveCount(1);
      await expect(actionAnswer).toContainText(action);
      await expect(actionAnswer.getByRole('button', { name: /可以先做|下一步/ })).toHaveCount(0);
      const repeated = await ask('请把这一步直接写在回复里。', `核对方法：${action}`, {
        responseVersion: 2, sources: [], knowledgePoints: [], knowledgePointIds: [], retrievalStatus: 'not-needed', nextAction: action,
      });
      await expect(repeated.getByText('可以先做：', { exact: true })).toHaveCount(0);
      await expect(repeated).toContainText(action);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      await expect(page.locator('[data-v2-draft-anchor="true"]')).toHaveText(originalDraft!);
      expect(audit.errors).toEqual([]);
      expect(audit.unexpected).toEqual([]);
    });
  }

  test(`course member v2 recovers one ${codeMode ? 'code' : 'document'} answer by the original receipt after a stream disconnect`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await installInkAnswerStream(page, codeMode, { recoverReceipt: true });
    const audit = await fixture(page, { codeMode, documentHtml: '<p>断连恢复期间保留学生文稿。</p>' });
    if (codeMode) await page.getByRole('button', { name: 'AI 组员', exact: true }).click();
    else await openMember(page);
    const panel = page.getByRole('region', { name: codeMode ? 'AI 代码组员工作区' : 'AI 组员工作区', exact: true });
    const question = '请解释如何核对原始记录，不修改作品。';
    const answer = '可以逐项核对日期、观察时长和计数，未记录的内容保持待核验。';
    await panel.getByRole('textbox').fill(question);
    await panel.getByRole('button', { name: '发送给 AI 组员', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as typeof window & { __aiInk: { ready(): boolean } }).__aiInk.ready())).toBe(true);
    await page.evaluate(text => (window as typeof window & { __aiInk: { push(text: string): void } }).__aiInk.push(text), answer);
    await expect(panel.getByRole('article', { name: 'AI 组员正在回答', exact: true })).toContainText(answer);
    await page.evaluate(() => (window as typeof window & { __aiInk: { disconnect(): void } }).__aiInk.disconnect());
    await expect.poll(() => page.evaluate(() => (window as typeof window & { __aiInk: { stats(): { polls: number } } }).__aiInk.stats().polls)).toBeGreaterThan(0);
    await page.evaluate(() => (window as typeof window & { __aiInk: { finish(support: ProjectSupportDetails): void } }).__aiInk.finish({
      responseVersion: 2, sources: [], knowledgePointIds: [], knowledgePoints: [], retrievalStatus: 'not-needed',
    }));
    await expect(panel.getByRole('textbox')).toBeEnabled();
    const log = panel.getByRole('log');
    await expect(log.getByText(question, { exact: true })).toHaveCount(1);
    await expect(log.getByText(answer, { exact: true })).toHaveCount(1);
    await panel.getByRole('button', { name: '收起 AI 组员', exact: true }).click();
    if (codeMode) await page.getByRole('button', { name: 'AI 组员', exact: true }).click();
    else await openMember(page);
    await expect(log.getByText(question, { exact: true })).toHaveCount(1);
    await expect(log.getByText(answer, { exact: true })).toHaveCount(1);
    const posts = await page.evaluate(() => (window as typeof window & { __aiInk: { stats(): { posts: string[] } } }).__aiInk.stats().posts);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toBeTruthy();
    expect(audit.course.submissions?.[0]?.content).toBe('<p>断连恢复期间保留学生文稿。</p>');
    expect(audit.errors).toEqual([]);
    expect(audit.unexpected).toEqual([]);
  });
}
