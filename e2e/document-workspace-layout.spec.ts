import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import type { Course } from '../src/lib/session/types';
import { nativeLearningFixture } from './fixtures/native-learning';

const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL || 'http://127.0.0.1:3000';
if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseURL).hostname)) {
  throw new Error('Document workspace fixtures require a local service');
}
test.use({ baseURL, serviceWorkers: 'block', reducedMotion: 'reduce' });
test.setTimeout(60_000);

/** Exercise shipped UI while keeping every business request in this fixture. */
async function fixture(page: Page, { startInClassroom = false, recoverClassroomRead = false } = {}) {
  const baseline = nativeLearningFixture();
  baseline.setMode(startInClassroom ? 'quiz' : 'document');
  baseline.recoverSave();
  const course = (baseline.response('/api/courses', 'GET', {})!.body as { courses: Course[] }).courses[0]!;
  const studentId = course.students[0]!.id;
  course.submissions = [{ id: 'layout-draft', courseId: course.id, studentId, stageKey: 'make', type: 'document',
    title: '观察记录', content: '<p>我的观察记录：保持相同观察时长并核验原始计数。</p>'.repeat(55),
    status: 'draft', version: 1, createdAt: course.createdAt, updatedAt: course.updatedAt }];
  const secret = readFileSync(process.env.OPENPBL_E2E_JWT_SECRET_FILE || 'deploy/secrets/jwt_secret.txt', 'utf8').trim();
  const token = await new SignJWT({ role: 'student', sv: 1, userId: studentId, studentName: '组员工作台验收' })
    .setProtectedHeader({ alg: 'HS256' }).setSubject(studentId).setIssuer('openpbl').setAudience('openpbl-app')
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
  await page.context().addCookies([{ name: 'openpbl_student', value: token, url: baseURL }]);
  const errors: string[] = [], unexpected: string[] = [], requests: string[] = [];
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
    requests.push(`${request.method()} ${path}`);
    if (path === '/api/auth/me') return route.fulfill({ json: { user: { id: studentId, role: 'student', name: '组员工作台验收' } } });
    const result = baseline.response(path, request.method(), request.postData() ? request.postDataJSON() : {});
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
    if (result) return route.fulfill({ status: result.status, json: result.body });
    unexpected.push(`${request.method()} ${path}`);
    return route.fulfill({ status: 404, json: { error: 'Unexpected layout fixture request' } });
  });
  await page.goto(startInClassroom ? `/student/classroom/${course.id}` : `/student/ai-collaboration/${course.id}`);
  const workspace = page.locator('[data-document-workspace]');
  try {
    if (startInClassroom) await expect(page.locator('[data-stage-host-mode="student"]')).toBeVisible({ timeout: 15_000 });
    else await expect(workspace).toHaveAttribute('data-member-state', 'closed', { timeout: 15_000 });
  }
  catch (error) {
    await test.info().attach('workspace-bootstrap', { body: JSON.stringify({ errors, unexpected, requests }), contentType: 'application/json' });
    throw new Error(`Workspace bootstrap failed: ${JSON.stringify({ errors, unexpected, requests })}`, { cause: error });
  }
  if (!startInClassroom) await expect(page.getByRole('button', { name: '唤醒 AI 组员', exact: true })).toBeVisible();
  return { workspace, studentId, errors, unexpected, get classroomReads() { return classroomReads; }, async advanceToProject() {
    await expect.poll(() => Boolean(sendCourseUpdate)).toBe(true);
    baseline.setMode('document');
    baseline.recoverSave();
    course.version = (course.version ?? 0) + 1;
    sendCourseUpdate!({ type: 'course-event', courseId: course.id, event: {
      type: 'course-updated', payload: { actionType: 'ADVANCE_STAGE', courseVersion: course.version },
    } });
  } };
}

test('restores the light document canvas after a dark classroom advances to project practice', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.addInitScript(() => localStorage.setItem('theme', 'system'));
  const audit = await fixture(page, { startInClassroom: true });
  await expect(page.locator('html')).toHaveClass(/\bdark\b/);
  await audit.advanceToProject();
  await expect(audit.workspace).toHaveAttribute('data-member-state', 'closed', { timeout: 15_000 });
  await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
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
  expect(audit.errors).toEqual([]);
  expect(audit.unexpected).toEqual([]);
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

for (const viewport of [
  { width: 1440, height: 900 }, { width: 1280, height: 720 }, { width: 1024, height: 768 },
  { width: 768, height: 1024 }, { width: 754, height: 720 }, { width: 752, height: 720 },
  { width: 390, height: 844 }, { width: 844, height: 390 },
]) {
  test(`document and teammate share available space at ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    const audit = await fixture(page);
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
