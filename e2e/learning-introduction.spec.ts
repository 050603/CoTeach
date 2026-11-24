import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { browserLearningEventReceipt } from '../scripts/lib/classroom-acceptance-action-receipts.mjs';
import { DEFAULT_STAGES, type Course } from '../src/lib/session/types';
import { normalizePblCourseConfig } from '../src/lib/pbl-course-config';

const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL || 'http://127.0.0.1:3000';
if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseURL).hostname)) {
  throw new Error('Learning introduction fixtures require a local acceptance service');
}
test.use({ baseURL, serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });
const prefix = 'openpbl.learning-introduction.v1';
const at = '2026-11-09T00:00:00.000Z';
const courseId = 'learning-introduction-example', classroomId = 'learning-introduction-classroom';
const title = '课堂功能演示';
const dialog = (page: Page) => page.getByRole('dialog', { name: title });
const player = (page: Page) => page.locator('[data-openpbl-embed]');
const question = (page: Page) => page.getByRole('textbox', { name: '向这页 PPT 提问', exact: true });

function narration() {
  const rate = 8_000, samples = rate * 30, wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
  return wav;
}

/** Every business request is answered locally; synthetic identities never reach the service. */
async function fixture(page: Page, seen = false) {
  let studentId = 'introduction-student';
  const course = {
    id: courseId, name: '学习说明验收', status: 'teaching', version: 1,
    subject: '科学', grade: '七年级', hours: 1, summary: '', drivingQuestion: '如何比较观察证据？',
    stages: DEFAULT_STAGES.map(stage => ({ ...stage })), currentStageIndex: 1,
    aiLearningClassroomId: classroomId,
    pblConfig: normalizePblCourseConfig({ makeArtifactMode: 'document' }),
    students: [{ id: studentId, name: '说明验收学生', joinedAt: at, stageProgress: {} }],
    resources: [], groups: [], submissions: [], activityLog: [], uiState: {},
    content: { pblOutline: '用统一的方法记录观察证据。', knowledgePoints: [], lessonOutline: [],
      evaluationPlan: { dimensions: [], overallRubric: '' } }, createdAt: at, updatedAt: at,
  } as Course;
  const scenes = [{
    id: 'introduction-page', stageId: classroomId, outlineId: 'introduction-page', type: 'slide',
    title: '统一观察方法', order: 0, audience: 'student', stageKey: 'ai-learning', generationPurpose: 'knowledge-teaching',
    actions: [{ id: 'introduction-speech', type: 'speech', text: '观察时，记录日期、地点和数量，并保持相同观察时长。',
      audioUrl: `/api/openmaic/classroom-media/${classroomId}/audio/narration.wav`, audioDurationSec: 30 }],
    content: { type: 'slide', canvas: { id: 'introduction-canvas', viewportSize: 1000, viewportRatio: 0.5625,
      theme: { backgroundColor: '#ffffff', themeColors: ['#16766d'], fontColor: '#23473a', fontName: 'Noto Sans SC' },
      background: { type: 'solid', color: '#ffffff' }, elements: [{ id: 'introduction-title', type: 'text',
        left: 48, top: 50, width: 860, height: 110, rotate: 0, defaultFontName: 'Noto Sans SC', defaultColor: '#23473a',
        content: '<p style="font-size:36px">统一观察方法</p>' }] } },
  }];
  const secret = readFileSync(process.env.OPENPBL_E2E_JWT_SECRET_FILE || 'deploy/secrets/jwt_secret.txt', 'utf8').trim();
  async function setStudent(id: string) {
    studentId = id;
    course.students = [{ id, name: '说明验收学生', joinedAt: at, stageProgress: {} }];
    const token = await new SignJWT({ role: 'student', sv: 1, userId: id, studentName: '说明验收学生' })
      .setProtectedHeader({ alg: 'HS256' }).setSubject(id).setIssuer('openpbl').setAudience('openpbl-app')
      .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
    await page.context().addCookies([{ name: 'openpbl_student', value: token, url: baseURL }]);
  }
  await setStudent(studentId);
  if (seen) await page.addInitScript(({ prefix, studentId }) => localStorage.setItem(`${prefix}:${studentId}`, 'seen'), { prefix, studentId });
  const errors: string[] = [], unexpected: string[] = [], requests: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.context().routeWebSocket(/.*/, socket => {
    if (new URL(socket.url()).pathname.startsWith('/_next/')) { socket.connectToServer(); return; }
    socket.close();
  });
  const audio = narration();
  await page.context().route('**/*', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname, method = request.method();
    requests.push(`${method} ${path}`);
    const json = (value: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
    if (url.origin !== new URL(baseURL).origin) { unexpected.push(request.url()); return route.abort(); }
    if (!path.startsWith('/api/') && ['GET', 'HEAD'].includes(method)) return route.continue();
    if (path === '/api/auth/me' || path === '/api/platform/auth/student-profile') return json({ user: { id: studentId, role: 'student', name: '说明验收学生', displayName: '说明验收学生' } });
    if (path === '/api/courses') return json({ courses: [course], user: { role: 'student', name: '说明验收学生' }, studentId, studentName: '说明验收学生', joinedCourseId: courseId, hydrated: true });
    if (path === `/api/courses/${courseId}/state`) return json({ course, eventCursor: '0' });
    if (path === `/api/courses/${courseId}/events`) return json({ events: [], nextCursor: '0', hasMore: false, courseVersion: course.version });
    if (path === `/api/courses/${courseId}/presence`) return json({ members: [], degraded: false });
    if (path === `/api/courses/${courseId}/projection`) return json({ courseId, courseVersion: course.version, projectionVersion: 0, resourceProjection: null, teacherResourceProjection: null });
    if (path === `/api/courses/${courseId}/actions`) return json({ success: true, courseVersion: course.version });
    if (path === '/api/openmaic/classroom') return json({ success: true, classroom: { stage: { id: classroomId, name: course.name, createdAt: at, updatedAt: at }, scenes } });
    if (path === '/api/openmaic/classroom-preparation' && method === 'GET') return json({ success: false }, 404);
    if (path === `/api/openmaic/classroom-media/${classroomId}/audio/narration.wav`) return route.fulfill({ contentType: 'audio/wav', body: audio });
    if (path === '/api/openmaic/progress') return json({ data: { progress: {} } });
    if (path === '/api/knowledge-lecture/settings') return json({ settings: {} });
    if (path === `/api/courses/${courseId}/lecture-chat` && method === 'GET') return json({ thread: { id: 'introduction-thread', page: { classroomId, sceneId: 'introduction-page' }, pageTitle: '统一观察方法', messages: [] }, requests: [], writable: true, pageFingerprint: 'introduction-page-v1' });
    if (path === '/api/learning-events' && method === 'POST') {
      const receipt = browserLearningEventReceipt(request.postData(), Date.now());
      return json(receipt.body, receipt.status);
    }
    if (path.includes('learning-events') || path.includes('learning-analytics')) return json({ success: true });
    if (['/api/openmaic/provider-config', '/api/openmaic/server-providers', '/api/server-providers'].includes(path)) return json({ success: true, providers: [], models: [] });
    if (path === '/api/ai-collaboration/document' && method === 'GET') return json({ conversationId: 'introduction-document', messages: [], commentThreads: [], memories: [], starters: [], proactiveReviewEnabled: false });
    if (path === '/api/ai-collaboration/memory' && method === 'GET') return json({ memories: [] });
    if (path === '/api/ai-collaboration/events' && method === 'GET') return json({ events: [] });
    if (path === '/api/project-practice/content-monitor/events' && method === 'GET') return json({ events: [], pendingCount: 0 });
    unexpected.push(`${method} ${path}`);
    return route.abort();
  });
  return { course, errors, unexpected, requests, setStudent,
    path: `/student/classroom/${courseId}`,
    standalone: `/student/ai-learning/${classroomId}?courseId=${courseId}`,
    classroomReads: () => requests.filter(value => value === 'GET /api/openmaic/classroom').length,
    assertClean() {
      expect(errors).toEqual([]); expect(unexpected).toEqual([]);
      expect(requests.some(value => value.includes('/student/guide'))).toBe(false);
    },
  };
}

type Clip = 'question' | 'reference' | 'collaboration';
async function assertVideo(page: Page, clip: Clip, autoPlay = true) {
  const video = dialog(page).locator('video[data-learning-demonstration]');
  await expect(video).toHaveAttribute('data-learning-demonstration', clip);
  await expect(video).toHaveAttribute('src', `/learning-introduction/${clip}.mp4`);
  await expect.poll(() => video.evaluate(element => (element as HTMLVideoElement).readyState)).toBeGreaterThanOrEqual(2);
  const metadata = await video.evaluate(element => {
    const video = element as HTMLVideoElement;
    return { width: video.videoWidth, height: video.videoHeight, duration: video.duration,
      muted: video.muted, playsInline: video.playsInline, autoPlay: video.autoplay, error: video.error?.code ?? null };
  });
  expect(metadata).toMatchObject({ width: 1424, height: 784, muted: true, playsInline: true, autoPlay, error: null });
  expect(metadata.duration).toBeGreaterThanOrEqual(4);
  expect(metadata.duration).toBeLessThanOrEqual(9);
  await expect(video).toBeInViewport({ ratio: 1 });
  return video;
}

async function finishClip(page: Page) {
  await dialog(page).locator('video').evaluate(element => {
    const video = element as HTMLVideoElement;
    video.currentTime = video.duration - 0.25;
  });
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 1180, height: 820 }]) {
  test(`automatically demonstrates real operations without student input at ${viewport.width}`, async ({ page }, info) => {
    test.setTimeout(60_000);
    await page.setViewportSize(viewport);
    const state = await fixture(page);
    await page.goto(state.path);
    const popup = dialog(page);
    await expect(popup).toBeVisible();
    await expect(player(page)).toHaveCount(0);
    expect(state.classroomReads()).toBe(0);
    await expect(popup.locator('nav, ol, input, textarea')).toHaveCount(0);
    await expect(popup.getByRole('button')).toHaveCount(7);
    await expect(popup.getByRole('group', { name: '选择功能介绍' }).getByRole('button')).toHaveCount(3);
    await expect(popup.getByRole('button', { name: '第 1 页：随课答疑' })).toHaveAttribute('aria-current', 'step');
    await expect(page.locator('iframe')).toHaveCount(0);
    const first = await assertVideo(page, 'question');
    await expect.poll(() => first.evaluate(element => (element as HTMLVideoElement).currentTime)).toBeGreaterThan(0.3);
    await popup.getByRole('button', { name: '暂停演示', exact: true }).click();
    await expect.poll(() => first.evaluate(element => (element as HTMLVideoElement).paused)).toBe(true);
    const stoppedAt = await first.evaluate(element => (element as HTMLVideoElement).currentTime);
    await page.waitForTimeout(350);
    expect(await first.evaluate(element => (element as HTMLVideoElement).currentTime)).toBeCloseTo(stoppedAt, 1);
    await popup.getByRole('button', { name: '播放演示', exact: true }).click();
    await expect.poll(() => first.evaluate(element => (element as HTMLVideoElement).currentTime)).toBeGreaterThan(stoppedAt + 0.2);
    await popup.getByRole('button', { name: '暂停演示', exact: true }).click();
    await first.evaluate(async element => {
      const video = element as HTMLVideoElement;
      await new Promise<void>(resolve => {
        video.addEventListener('seeked', () => resolve(), { once: true });
        video.currentTime = video.duration - 1;
      });
    });
    await expect(popup.locator('[data-learning-caption]')).toBeVisible();
    await expect.poll(() => popup.locator('[data-learning-caption]').evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(22);
    await expect(popup.locator('[data-learning-caption]')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(popup.locator('[data-learning-caption]')).toHaveCSS('border-left-width', '0px');
    await popup.locator('[data-learning-caption]').evaluate(async element => {
      await Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {})));
    });
    await page.screenshot({ path: info.outputPath(`real-operation-video-${viewport.width}.png`) });
    // Seek only the prerecorded media clock; real ended events advance the sequence.
    await popup.getByRole('button', { name: '播放演示', exact: true }).click();
    await finishClip(page);
    await assertVideo(page, 'reference');
    await expect(popup.getByRole('button', { name: '第 2 页：选中材料提问' })).toHaveAttribute('aria-current', 'step');
    await finishClip(page);
    await assertVideo(page, 'collaboration');
    await expect(popup.getByRole('button', { name: '第 3 页：AI 组员协作' })).toHaveAttribute('aria-current', 'step');
    await finishClip(page);
    await assertVideo(page, 'question');
    await popup.getByRole('button', { name: '下一页介绍', exact: true }).click();
    await assertVideo(page, 'reference');
    await popup.getByRole('button', { name: '暂停演示', exact: true }).click();
    await page.keyboard.press('ArrowRight');
    await assertVideo(page, 'collaboration', false);
    await popup.getByRole('button', { name: '第 1 页：随课答疑' }).click();
    await assertVideo(page, 'question', false);
    const bounds = (await popup.getByRole('region', { name: '课堂功能介绍' }).boundingBox())!;
    const swipe = async (from: number, to: number) => {
      await page.mouse.move(bounds.x + bounds.width * from, bounds.y + bounds.height * 0.4);
      await page.mouse.down();
      await page.mouse.move(bounds.x + bounds.width * to, bounds.y + bounds.height * 0.4, { steps: 8 });
      await page.mouse.up();
    };
    await swipe(0.7, 0.3);
    await assertVideo(page, 'reference', false);
    await swipe(0.3, 0.7);
    await assertVideo(page, 'question', false);
    await popup.getByRole('button', { name: '上一页介绍', exact: true }).click();
    await assertVideo(page, 'collaboration', false);
    expect(state.classroomReads()).toBe(0);
    expect(await popup.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    if (viewport.width === 1440) await popup.getByRole('button', { name: '关闭学习说明', exact: true }).click();
    else await page.keyboard.press('Escape');
    await expect(popup).toBeHidden();
    await expect(question(page)).toBeVisible();
    await expect.poll(() => page.evaluate(prefix => localStorage.getItem(`${prefix}:introduction-student`), prefix)).toBe('seen');
    state.assertClean();
  });
}

test('remembers dismissal per account and offers it to a different student', async ({ page }) => {
  test.setTimeout(60_000);
  const state = await fixture(page);
  await page.goto(state.path);
  await dialog(page).getByRole('button', { name: '关闭学习说明' }).click();
  await expect(question(page)).toBeVisible();
  await page.reload();
  await expect(question(page)).toBeVisible();
  await expect(dialog(page)).toBeHidden();
  await state.setStudent('introduction-another-student');
  await page.reload();
  await expect(dialog(page)).toBeVisible();
  await expect(player(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(prefix => localStorage.getItem(`${prefix}:introduction-another-student`), prefix)).toBeNull();
  await page.keyboard.press('Escape');
  await expect(question(page)).toBeVisible();
  state.assertClean();
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  const hasTouch = viewport.width < 600;
  test.describe(`lecture subtitle ${viewport.width}px`, () => {
    test.use({ viewport, hasTouch, ...(hasTouch && process.env.PRELAUNCH_E2E_BROWSER !== 'firefox' ? { isMobile: true } : {}) });

    test('keeps the subtitle flat when replaying its cue', async ({ page }) => {
      const state = await fixture(page, true);
      await page.goto(state.path);
      if (hasTouch) await page.getByRole('button', { name: '关闭提醒，继续学习' }).tap();
      const subtitle = page.getByRole('button', { name: '从此处重新播放：观察时，记录日期、地点和数量，并保持相同观察时长。', exact: true });
      const pause = page.getByRole('button', { name: '暂停讲解', exact: true });
      await expect(subtitle).toHaveAttribute('data-active-line', 'true');
      const restingTranslate = await subtitle.evaluate(element => getComputedStyle(element).translate);

      if (hasTouch) {
        await subtitle.tap();
      } else {
        await subtitle.hover();
        await expect(subtitle).toHaveCSS('box-shadow', 'none');
        await expect(subtitle).toHaveCSS('translate', restingTranslate);
        await subtitle.click();
      }
      await expect(pause).toBeVisible();
      await expect(subtitle).toHaveCSS('box-shadow', 'none');
      await expect(subtitle).toHaveCSS('translate', restingTranslate);

      if (!hasTouch) {
        await pause.hover();
        await expect(pause).toHaveCSS('box-shadow', 'none');
        await expect(pause).toHaveCSS('translate', 'none');
        await pause.click();
        await page.keyboard.press('Tab');
        await subtitle.focus();
        await expect(subtitle).toHaveCSS('text-decoration-line', 'underline');
        await expect(subtitle).toHaveCSS('box-shadow', 'none');
        await expect(subtitle).toHaveCSS('translate', restingTranslate);
        await subtitle.press('Enter');
        await expect(pause).toBeVisible();
      }
      state.assertClean();
    });
  });
}

test('touch gestures switch pages horizontally while vertical gestures keep the current page', async ({ browser }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 1180, height: 820 }, hasTouch: true, reducedMotion: 'reduce', serviceWorkers: 'block' });
  try {
    const page = await context.newPage(), state = await fixture(page);
    await page.goto(state.path);
    await expect(dialog(page)).toBeVisible();
    await assertVideo(page, 'question', false);
    const bounds = (await dialog(page).getByRole('region', { name: '课堂功能介绍' }).boundingBox())!;
    const session = await context.newCDPSession(page);
    const swipe = async (x1: number, y1: number, x2: number, y2: number) => {
      const point = (fraction: number) => ({ x: bounds.x + bounds.width * (x1 + (x2 - x1) * fraction), y: bounds.y + bounds.height * (y1 + (y2 - y1) * fraction), id: 1 });
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(0)] });
      for (let step = 1; step <= 8; step++) await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(step / 8)] });
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    await swipe(0.45, 0.3, 0.46, 0.7);
    await assertVideo(page, 'question', false);
    await swipe(0.7, 0.4, 0.3, 0.4);
    await assertVideo(page, 'reference', false);
    await expect(dialog(page).getByRole('button', { name: '第 2 页：选中材料提问' })).toHaveAttribute('aria-current', 'step');
    await swipe(0.3, 0.4, 0.7, 0.4);
    await assertVideo(page, 'question', false);
    await page.keyboard.press('Escape');
    await expect(question(page)).toBeVisible();
    state.assertClean();
  } finally { await context.close(); }
});

test('manual demonstrations retain the live player and question draft while pausing narration', async ({ page }, info) => {
  test.setTimeout(60_000);
  const state = await fixture(page, true);
  await page.goto(state.path);
  await expect(question(page)).toBeVisible();
  const host = await player(page).elementHandle();
  await page.getByRole('button', { name: '继续讲解', exact: true }).click();
  await expect(page.getByRole('button', { name: '暂停讲解', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '学习说明', exact: true }).click();
  await expect(dialog(page)).toBeVisible();
  await expect.poll(() => page.getByRole('button', { name: '继续讲解', exact: true, includeHidden: true }).count()).toBe(1);
  await dialog(page).getByRole('button', { name: '关闭学习说明' }).click();
  await expect(page.getByRole('button', { name: '继续讲解', exact: true })).toBeVisible();
  expect(await host!.evaluate(element => element.isConnected)).toBe(true);
  const draft = '保留我的问题草稿，演示弹窗不会发送它。';
  await question(page).fill(draft);
  const input = await question(page).elementHandle(), reads = state.classroomReads();
  await page.getByRole('button', { name: '学习说明', exact: true }).click();
  await dialog(page).getByRole('button', { name: '第 3 页：AI 组员协作', exact: true }).click();
  const video = await assertVideo(page, 'collaboration');
  await dialog(page).getByRole('button', { name: '暂停演示', exact: true }).click();
  await video.evaluate(async element => {
    const video = element as HTMLVideoElement;
    await new Promise<void>(resolve => {
      video.addEventListener('seeked', () => resolve(), { once: true });
      video.currentTime = video.duration - 1;
    });
  });
  await dialog(page).locator('[data-learning-caption]').evaluate(async element => {
    await Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {})));
  });
  await page.screenshot({ path: info.outputPath('manual-collaboration-video.png') });
  await page.keyboard.press('Escape');
  await expect(question(page)).toHaveValue(draft);
  expect(await input!.evaluate(element => element.isConnected)).toBe(true);
  expect(await host!.evaluate(element => element.isConnected)).toBe(true);
  expect(state.classroomReads()).toBe(reads);
  expect(state.requests.some(value => value === `POST /api/courses/${courseId}/lecture-chat`)).toBe(false);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('button', { name: '学习说明', exact: true })).toBeHidden();
  await page.getByRole('button', { name: '个人信息', exact: true }).click();
  await page.getByRole('button', { name: '学习说明', exact: true }).click();
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(question(page)).toHaveValue(draft);
  state.assertClean();
});

test('does not automatically open during launch, project work or a finished lesson', async ({ page }) => {
  test.setTimeout(90_000);
  const state = await fixture(page);
  for (const stage of [0, 2]) {
    state.course.currentStageIndex = stage;
    await page.goto(state.path);
    await expect(page.getByRole('progressbar', { name: '课堂学习进度' })).toHaveAttribute('aria-valuenow', String(stage + 1));
    await expect(dialog(page)).toBeHidden();
    if (stage === 2) await expect(page.getByRole('button', { name: '学习说明', exact: true })).toBeVisible();
  }
  state.course.status = 'finished'; state.course.currentStageIndex = 1;
  await page.goto(state.standalone);
  await expect(player(page)).toBeVisible();
  await expect(dialog(page)).toBeHidden();
  expect(await page.evaluate(prefix => localStorage.getItem(`${prefix}:introduction-student`), prefix)).toBeNull();
  state.assertClean();
});

test('standalone lessons respect reduced motion and allow students to play the demonstration', async ({ page }, info) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const state = await fixture(page);
  await page.goto(state.standalone);
  await expect(dialog(page)).toBeVisible();
  const video = await assertVideo(page, 'question', false);
  await expect.poll(() => video.evaluate(element => (element as HTMLVideoElement).paused)).toBe(true);
  await expect(dialog(page).getByRole('button', { name: '播放演示', exact: true })).toBeVisible();
  await page.waitForTimeout(350);
  expect(await video.evaluate(element => (element as HTMLVideoElement).currentTime)).toBe(0);
  await expect(video).toHaveAttribute('poster', '/learning-introduction/question.png');
  await dialog(page).getByRole('button', { name: '播放演示', exact: true }).click();
  await expect.poll(() => video.evaluate(element => (element as HTMLVideoElement).currentTime)).toBeGreaterThan(0.3);
  await dialog(page).getByRole('button', { name: '暂停演示', exact: true }).click();
  await expect.poll(() => video.evaluate(element => (element as HTMLVideoElement).paused)).toBe(true);
  await page.screenshot({ path: info.outputPath('reduced-motion-video.png') });
  await page.keyboard.press('Escape');
  await expect(question(page)).toBeVisible();
  await page.getByRole('button', { name: '学习说明', exact: true }).click();
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByRole('button', { name: '播放演示', exact: true })).toBeVisible();
  await dialog(page).getByRole('button', { name: '关闭学习说明' }).click();
  state.assertClean();
});

test('learning help and the player frame follow the classroom theme', async ({ page }, info) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const state = await fixture(page, true);
  await page.goto(state.path);
  await expect(question(page)).toBeVisible();
  const help = page.getByRole('button', { name: '学习说明', exact: true });
  const frame = page.locator('section').filter({ has: player(page) }).first();
  await expect(help).toHaveCSS('background-color', 'rgb(255, 255, 255)');

  await page.getByRole('button', { name: '切换到深色模式', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-student-classroom-theme', 'dark');
  await expect(frame).toHaveCSS('border-top-color', 'rgb(51, 65, 85)');
  await expect(help).toHaveCSS('background-color', 'rgb(24, 34, 53)');
  await expect(help).toHaveCSS('border-top-color', 'rgb(51, 65, 85)');
  await expect(help).toHaveCSS('color', 'rgb(134, 239, 172)');
  const contrast = () => help.evaluate(element => {
    const style = getComputedStyle(element);
    const luminance = (color: string) => {
      const rgb = color.match(/[\d.]+/g)!.slice(0, 3).map(value => {
        const channel = Number(value) / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
    };
    const values = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => a - b);
    return (values[1] + 0.05) / (values[0] + 0.05);
  });
  expect(await contrast()).toBeGreaterThanOrEqual(4.5);
  await help.hover();
  await expect(help).toHaveCSS('background-color', 'rgb(21, 60, 50)');
  expect(await contrast()).toBeGreaterThanOrEqual(4.5);
  await page.mouse.move(0, 0);
  await help.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(help).toBeFocused();
  expect(await help.evaluate(element => element.matches(':focus-visible'))).toBe(true);
  expect(await help.evaluate(element => getComputedStyle(element).boxShadow)).not.toBe('none');
  expect(await contrast()).toBeGreaterThanOrEqual(4.5);
  await page.screenshot({ path: info.outputPath('dark-learning-window.png') });

  await help.press('Enter');
  await expect(dialog(page)).toHaveCSS('background-color', 'rgb(24, 34, 53)');
  await expect(dialog(page).getByRole('button', { name: '关闭学习说明' })).toHaveCSS('color', 'rgb(181, 194, 212)');
  // Film annotations sit over the light prerecorded canvas in either shell theme.
  await expect(dialog(page).locator('[data-learning-caption]')).toHaveCSS('color', 'rgb(10, 98, 90)');
  await page.screenshot({ path: info.outputPath('dark-learning-introduction.png') });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '切换到浅色模式', exact: true }).click();
  await page.mouse.move(0, 0);
  await expect(help).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(help).toHaveCSS('color', 'rgb(22, 101, 52)');
  await expect(frame).toHaveCSS('border-top-color', 'rgb(231, 229, 228)');

  await page.getByRole('button', { name: '切换到深色模式', exact: true }).click();
  await page.goto(state.standalone);
  await expect(question(page)).toBeVisible();
  await expect(help).toHaveCSS('background-color', 'rgb(24, 34, 53)');
  await help.click();
  await expect(dialog(page)).toHaveCSS('background-color', 'rgb(24, 34, 53)');
  await page.keyboard.press('Escape');
  state.assertClean();
});
