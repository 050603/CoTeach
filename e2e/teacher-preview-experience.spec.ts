import { workspaceReminderFixture } from '../scripts/lib/workspace-reminder-fixture.mjs';
import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { SignJWT } from 'jose';
import { authCookieName, authTokenAudience, isSecureCookieDeployment } from '../src/lib/auth/deployment';
import type { CourseMindMap } from '../src/lib/course-mind-map/types';
import type { LectureChatInput, LectureChatThread } from '../src/lib/courses/lecture-chat-types';

const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL || 'http://127.0.0.1:3000';
if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseURL).hostname)) {
  throw new Error('Teacher preview fixtures require a local acceptance service.');
}
const courseId = 'teacher-preview-experience';
const classroomId = 'teacher-preview-classroom';
const now = '2026-11-08T00:00:00.000Z';
test.use({ baseURL, serviceWorkers: 'block', reducedMotion: 'reduce', locale: 'zh-CN' });

function silentWav() {
  const bytes = 60 * 8_000 * 2, wav = Buffer.alloc(44 + bytes);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + bytes, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8_000, 24); wav.writeUInt32LE(16_000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(bytes, 40);
  return wav;
}

/** Real page and playback UI; API responses stay inside this fixture. */
async function mountPreview(page: Page, entry: 'detail' | 'generation') {
  await page.emulateMedia({ colorScheme: 'dark' });
  const errors: string[] = [], unexpected: string[] = [], learningWrites: string[] = [];
  const chatPosts: LectureChatInput[] = [], explanationPosts: Record<string, unknown>[] = [];
  const map: CourseMindMap = {
    schemaVersion: 1, sourceFingerprint: 'preview', bindingFingerprint: 'preview', rootId: 'root',
    nodes: [{ id: 'root', label: '科学观察', knowledgePointIds: [] },
      { id: 'observe', label: '观察记录', parentId: 'root', knowledgePointIds: ['observe'] },
      { id: 'duration', label: '统一观察时长', parentId: 'observe', knowledgePointIds: ['observe'] }],
    bindings: [{ sceneId: 'slide', defaultNodeId: 'duration', cues: [] }], relations: [], diagnostics: [],
  };
  const scenes = [{
    id: 'slide', outlineId: 'slide', stageId: classroomId, type: 'slide', title: '科学观察', order: 0,
    audience: 'student', stageKey: 'ai-learning', generationPurpose: 'knowledge-teaching', knowledgePointIds: ['observe'], actions: [
      { id: 'board-open', type: 'wb_open' },
      { id: 'board-text', type: 'wb_draw_text', content: '白板：统一观察时长', x: 80, y: 80, width: 800, height: 180, fontSize: 32 },
      { id: 'speech', type: 'speech', text: '比较两处记录前，要统一观察时长。', audioUrl: '/api/preview-audio.wav', audioDurationSec: 60 },
    ],
    content: { type: 'slide', canvas: { id: 'canvas', viewportSize: 1000, viewportRatio: 0.5625,
      theme: { backgroundColor: '#ffffff', fontName: 'Noto Sans SC', fontColor: '#29394f', themeColors: ['#16766d'] },
      elements: [{ id: 'definition', type: 'text', left: 50, top: 80, width: 850, height: 240, rotate: 0,
        content: '<p style="font-size:32px">记录日期、地点与数量，保持相同观察时长。</p>',
        defaultFontName: 'Noto Sans SC', defaultColor: '#29394f' }] } },
  }, {
    id: 'quiz', outlineId: 'quiz', stageId: classroomId, type: 'quiz', title: '观察小测', order: 1,
    audience: 'student', stageKey: 'ai-learning', generationPurpose: 'knowledge-teaching', knowledgePointIds: ['observe'], actions: [],
    content: { type: 'quiz', questions: [{ id: 'question', type: 'single', question: '怎样比较两处鸟类的数量？', points: 1,
      options: [{ value: 'A', label: '保持观察时长一致' }, { value: 'B', label: '只凭印象判断' }],
      answer: ['A'], analysis: '比较数量时应保持观察时长一致。', knowledgePointIds: ['observe'] }] },
  }];
  const classroom = { stage: { id: classroomId, name: '教师预览', createdAt: 1, updatedAt: 1,
    whiteboard: [{ id: 'whiteboard-scene:slide', viewportSize: 1000, viewportRatio: 16 / 9, elements: [{
      id: 'board-note', type: 'text', left: 80, top: 80, width: 800, height: 180, rotate: 0,
      content: '<p style="font-size:32px">白板：统一观察时长</p>', defaultFontName: 'Noto Sans SC', defaultColor: '#29394f',
    }] }] }, scenes };
  const course = { id: courseId, version: 1, teacherId: 'preview-teacher', name: '教师预览与学生体验同步', status: 'preparing',
    subject: '科学', grade: '初中', hours: 1, summary: '', drivingQuestion: '如何用观察记录支持判断？',
    createdAt: now, updatedAt: now, currentStageIndex: 0, aiLearningClassroomId: classroomId,
    stages: [{ key: 'ai-learning', label: '知识讲授', view: 'ai-learning' }], students: [], resources: [], groups: [],
    content: { courseMindMap: map, knowledgePoints: [{ id: 'observe', name: '科学观察' }], pblOutline: '', lessonOutline: [],
      evaluationPlan: { dimensions: [], overallRubric: '' }, _openmaicClassroomId: classroomId,
      _openmaicSceneOutlines: scenes.map(scene => ({ id: scene.id, title: scene.title, type: scene.type, order: scene.order,
        stageKey: 'ai-learning', audience: 'student', keyPoints: [], description: scene.title })) },
  };
  const secret = (await readFile(process.env.OPENPBL_E2E_JWT_SECRET_FILE || 'deploy/secrets/jwt_secret.txt', 'utf8')).trim();
  const token = await new SignJWT({ role: 'teacher', sv: 1, username: 'preview-teacher', displayName: '预览教师' })
    .setProtectedHeader({ alg: 'HS256' }).setSubject('preview-teacher').setIssuer('openpbl').setAudience(authTokenAudience())
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
  const scope = new URL('/', baseURL);
  if (isSecureCookieDeployment()) scope.protocol = 'https:';
  await page.context().addCookies([{ name: authCookieName('teacher'), value: token, url: scope.href, httpOnly: true, sameSite: 'Lax' }]);
  await page.addInitScript(() => {
    localStorage.setItem('theme', 'dark');
    localStorage.setItem('quizAnswers:quiz', JSON.stringify({ question: 'student-original' }));
    localStorage.setItem('quizResults:quiz', JSON.stringify([{ questionId: 'question', status: 'incorrect', earned: 0 }]));
  });
  await page.routeWebSocket(url => !url.pathname.startsWith('/_next/'), socket => socket.close());
  page.on('pageerror', error => errors.push(error.message));
  const threads = new Map<string, LectureChatThread>();
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/preview-audio.wav') return route.fulfill({ status: 200, contentType: 'audio/wav', body: silentWav() });
    if (path.endsWith('/lecture-chat')) {
      const input = request.method() === 'POST' ? request.postDataJSON() as LectureChatInput : null;
      expect(request.headers()['x-openpbl-role']).toBe('teacher');
      expect(input?.teacherPreview ?? url.searchParams.get('teacherPreview')).toBe(input ? true : 'true');
      const sceneId = input?.sceneId ?? url.searchParams.get('sceneId')!;
      const questionId = input?.teacherPreviewQuestionId ?? url.searchParams.get('teacherPreviewQuestionId') ?? '';
      const threadKey = `${sceneId}:${questionId}`;
      const thread = threads.get(threadKey) ?? { id: `preview-${threadKey}`, page: { classroomId, sceneId }, pageTitle: '科学观察', messages: [] };
      threads.set(threadKey, thread);
      if (!input) return json({ thread, requests: [], writable: true, pageFingerprint: 'preview-v1' });
      if (sceneId === 'quiz') {
        expect(input.teacherPreviewQuestionId).toBe('question');
        expect(input.message).toContain('我的预览作答是“A”');
      }
      chatPosts.push(input);
      thread.messages.push({ id: `${input.requestId}-question`, role: 'student', content: input.message, requestId: input.requestId,
        createdAt: now, position: { actionIndex: input.actionIndex } },
      { id: `${input.requestId}-answer`, role: 'assistant', content: '把两处的观察时长统一，再比较记录的数量。', requestId: input.requestId,
        createdAt: now, position: { actionIndex: input.actionIndex }, citations: [] });
      return route.fulfill({ status: 200, contentType: 'application/x-ndjson', body: JSON.stringify({ type: 'done', thread }) + '\n' });
    }
    if (path === '/api/knowledge-lecture') {
      const input = request.postDataJSON() as Record<string, unknown>;
      explanationPosts.push(input);
      expect(input).toMatchObject({ action: 'preview-explanation', courseId, classroomId, runtimeSceneId: 'quiz', questionId: 'question' });
      expect(request.headers()['x-openpbl-role']).toBe('teacher');
      return json({ explanation: { id: 'saved-explanation', source: 'reference', questionFingerprint: 'q-v1',
        text: '比较数量时应保持观察时长一致。', boardNotes: [] } });
    }
    if (/learning-events|openmaic\/progress/.test(path)) {
      learningWrites.push(`${request.method()} ${path}`);
      return json({});
    }
    if (request.method() === 'GET' && path === workspaceReminderFixture.path) return json(workspaceReminderFixture.empty);
    if (path === '/api/auth/me') return json({ user: { id: 'preview-teacher', role: 'teacher', displayName: '预览教师' } });
    if (path === '/api/courses') return json({ courses: [course], hydrated: true, user: { role: 'teacher', name: '预览教师' } });
    if (path.endsWith('/state')) return json({ course, eventCursor: '0' });
    if (path.endsWith('/events')) return json({ events: [], nextCursor: '0', hasMore: false, courseVersion: 1 });
    if (path.endsWith('/presence')) return json({ members: [] });
    if (path.endsWith('/resource-repair')) return json({ issues: [] });
    if (path.endsWith('/resource-package')) return json({ job: null });
    if (path.endsWith('/design-generation')) return json({ backgroundEnabled: true, job: {
      id: 'design-job', status: 'completed', step: 'completed', progress: 100, trace: [],
    } });
    if (path.endsWith('/generation')) return json({ backgroundEnabled: true, job: entry === 'generation' ? {
      id: 'content-job', status: 'running', step: 'generating_scenes', progress: 50, message: '页面生成中', events: [],
      preview: { classroomId, scenesCount: 2 }, scenesGenerated: 2, totalScenes: 4,
    } : null });
    if (path.endsWith('/design-workspace')) return json({ publication: { latestVersion: 1, draftVersion: 1, publishedVersion: null } });
    if (path.endsWith('/quality-review')) return json({ required: false, classroom });
    if (path === '/api/openmaic/classroom') return json({ success: true, classroom });
    if (path === '/api/knowledge-lecture/settings') return json({ settings: { ttsProviderId: 'browser' } });
    if (/provider|server-providers/.test(path)) return json({ providers: {}, tts: {}, asr: {}, pdf: {}, image: {}, video: {}, webSearch: {} });
    unexpected.push(`${request.method()} ${path}`);
    return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
  });
  await page.goto(`/teacher/prepare/${courseId}/${entry === 'detail' ? 'preview?view=content&stage=ai-learning&sceneId=slide' : 'verify'}`);
  if (entry === 'generation') await page.getByRole('button', { name: '预览已生成 2 页', exact: true }).click();
  const host = page.locator('[data-stage-host-mode="teacher-preview"]');
  await expect(host).toBeVisible();
  await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
  await expect(host).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  expect(await page.evaluate(() => localStorage.getItem('theme'))).toBe('dark');
  return { errors, unexpected, learningWrites, chatPosts, explanationPosts };
}

for (const entry of ['detail', 'generation'] as const) {
  for (const viewport of [{ width: 1920, height: 1080 }, { width: 1280, height: 480 }, { width: 390, height: 640 }]) {
    test(`${entry} preview shares maps, questions, quiz explanations and isolated answers at ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
      test.setTimeout(90_000);
      page.setDefaultTimeout(15_000);
      await page.setViewportSize(viewport);
      const fixture = await mountPreview(page, entry);
      const host = page.locator('[data-stage-host-mode="teacher-preview"]');
      const input = host.getByRole('textbox', { name: '向这页 PPT 提问', exact: true });
      await expect(input).toBeVisible();
      if (entry === 'detail') {
        const padding = viewport.width < 768 ? 12 : 24;
        const brand = (await page.getByRole('link', { name: 'CoTeach', exact: true }).boundingBox())!;
        expect(brand.x).toBeCloseTo(padding, 0);
      }
      const map = host.getByLabel('课程思维导图缩略图', { exact: true });
      await expect(map).toBeVisible();
      if (viewport.width >= 1280 && viewport.height >= 650) {
        await expect(map.locator('[data-active-concept][data-concept-id="duration"]')).toBeVisible();
      } else {
        await map.getByRole('button', { name: '完整浏览课程思维导图', exact: true }).click();
        const graph = page.getByRole('dialog', { name: '课程思维导图', exact: true });
        await expect(graph).toBeVisible();
        await expect(graph.getByText('统一观察时长', { exact: true }).first()).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(graph).toBeHidden();
      }
      await host.getByRole('button', { name: '继续讲解', exact: true }).click();
      await expect(host.getByText('白板：统一观察时长', { exact: true })).toBeVisible();
      await host.getByRole('button', { name: '暂停讲解', exact: true }).click();
      await page.screenshot({ path: info.outputPath('whiteboard.png') });
      await host.getByTitle('最小化白板', { exact: true }).first().click();
      await input.fill('怎样比较这两处的观察数量？');
      await host.getByRole('button', { name: '发送问题', exact: true }).click();
      await expect(host.getByRole('log')).toContainText('把两处的观察时长统一');
      await host.getByRole('button', { name: '收起答疑', exact: true }).click();
      await page.screenshot({ path: info.outputPath('student-map-and-chat.png') });

      if (entry === 'detail') {
        await page.getByRole('button', { name: '全屏预览', exact: true }).click();
        await expect.poll(() => page.evaluate(() => document.fullscreenElement === document.documentElement)).toBe(true);
      }
      const directory = host.getByRole('button', { name: '展开页面目录', exact: true });
      if (await directory.isVisible()) await directory.click();
      await host.getByRole('button', { name: /观察小测/ }).click();
      const start = host.getByRole('button', { name: /开始测验|开始答题/ });
      if (await start.isVisible()) await start.click();
      await host.getByText('保持观察时长一致', { exact: true }).click();
      await host.getByRole('button', { name: /提交/ }).click();
      await host.getByRole('button', { name: /助教讲解|听助教讲解/ }).first().click();
      const board = page.getByRole('dialog', { name: '助教题目讲解', exact: true });
      await expect(board).toBeVisible();
      await expect(board.getByLabel('统一题目讲解', { exact: true })).toHaveText('比较数量时应保持观察时长一致。');
      await expect(board.getByPlaceholder('把不明白的地方告诉助教…')).toBeVisible();
      await board.getByPlaceholder('把不明白的地方告诉助教…').fill('请换个简单例子');
      await board.getByRole('button', { name: '发送追问', exact: true }).click();
      await expect(board.getByText('把两处的观察时长统一，再比较记录的数量。', { exact: true })).toBeVisible();
      await page.screenshot({ path: info.outputPath('quiz-explanation.png') });
      await board.getByRole('button', { name: '关闭讲解', exact: true }).click();
      if (entry === 'detail') await page.getByRole('button', { name: '退出全屏预览', exact: true }).click();
      expect(fixture.chatPosts).toHaveLength(2);
      expect(fixture.explanationPosts).toHaveLength(1);
      expect(fixture.learningWrites).toEqual([]);
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('quizAnswers:quiz')!))).toEqual({ question: 'student-original' });
      expect(fixture.errors).toEqual([]);
      expect(fixture.unexpected).toEqual([]);
    });
  }
}

for (const viewport of [
  { width: 1920, height: 1080 }, { width: 1366, height: 768 },
  { width: 1024, height: 768 }, { width: 768, height: 1024 },
  { width: 390, height: 844 }, { width: 844, height: 390 },
  { width: 1280, height: 480 }, { width: 390, height: 640 },
]) {
  test(`detail preview adapts and retains its player in fullscreen at ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
    test.setTimeout(60_000);
    await page.setViewportSize(viewport);
    const fixture = await mountPreview(page, 'detail');
    const host = page.locator('[data-stage-host-mode="teacher-preview"]');
    const input = host.getByRole('textbox', { name: '向这页 PPT 提问', exact: true });
    await expect(input).toBeVisible();
    const originalHost = await host.elementHandle();
    const normal = (await host.boundingBox())!;
    expect(normal.width).toBeLessThanOrEqual(viewport.width);
    expect(normal.height).toBeGreaterThan(Math.min(560, viewport.height * 0.8) - 110);
    if (viewport.width === 390 || viewport.height === 390) {
      const canvas = host.locator('[class~="group/canvas"]').filter({ visible: true }).first();
      await expect(canvas).toBeVisible();
      await expect.poll(async () => {
        const slide = await canvas.boundingBox();
        const toggle = host.locator('[data-course-directory-toggle]');
        const directory = await toggle.isVisible() ? await toggle.boundingBox() : null;
        return Boolean(slide && slide.width >= 200 && slide.height >= 120 && slide.y >= 0
          && slide.y + slide.height <= viewport.height + 1
          && (!directory || directory.y + directory.height <= slide.y + 1));
      }).toBe(true);
    }
    if (viewport.width >= 1280 && viewport.height >= 768) {
      const workspace = (await page.locator('[data-course-detail-workspace]').boundingBox())!;
      expect(normal.y + normal.height).toBeCloseTo(workspace.y + workspace.height, -1);
    }
    await input.fill('保留这条预览草稿');
    await page.screenshot({ path: info.outputPath('normal-preview.png') });
    await page.getByRole('button', { name: '全屏预览', exact: true }).click();
    const expanded = page.locator('[data-course-preview-fullscreen]');
    await expect(expanded).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement === document.documentElement)).toBe(true);
    const frame = (await expanded.boundingBox())!;
    expect(frame.x).toBe(0);
    expect(frame.y).toBe(0);
    expect(frame.width).toBe(viewport.width);
    expect(frame.height).toBe(viewport.height);
    const fullscreenHost = (await host.boundingBox())!;
    expect(fullscreenHost.height).toBeGreaterThanOrEqual(viewport.height - 110);
    expect(fullscreenHost.y + fullscreenHost.height).toBeCloseTo(viewport.height, 0);
    await expect(input).toHaveValue('保留这条预览草稿');
    expect(await originalHost!.evaluate(node => node === document.querySelector('[data-stage-host-mode="teacher-preview"]'))).toBe(true);
    // Player dialogs portal to the body and must stay usable in fullscreen.
    await host.getByRole('button', { name: '完整浏览课程思维导图', exact: true }).click();
    const graph = page.getByRole('dialog', { name: '课程思维导图', exact: true });
    await expect(graph).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(graph).toBeHidden();
    await expect(expanded).toBeVisible();
    await page.screenshot({ path: info.outputPath('fullscreen-preview.png') });
    await page.getByRole('button', { name: '退出全屏预览', exact: true }).click();
    await expect(expanded).toHaveCount(0);
    await expect(input).toHaveValue('保留这条预览草稿');
    await expect(page.getByRole('tab', { name: '课程总览', exact: true })).toBeVisible();
    // Native exit (including browser Esc) also restores the ordinary layout.
    await page.getByRole('button', { name: '全屏预览', exact: true }).click();
    await expect(expanded).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement === document.documentElement)).toBe(true);
    await page.evaluate(() => document.exitFullscreen());
    await expect(expanded).toHaveCount(0);
    expect(await originalHost!.evaluate(node => node === document.querySelector('[data-stage-host-mode="teacher-preview"]'))).toBe(true);
    expect(fixture.learningWrites).toEqual([]);
    expect(fixture.errors).toEqual([]);
    expect(fixture.unexpected).toEqual([]);
  });
}
