import { browserLearningEventReceipt } from '../scripts/lib/classroom-acceptance-action-receipts.mjs';
import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { SignJWT } from 'jose';
import { authCookieName, authTokenAudience, isSecureCookieDeployment } from '../src/lib/auth/deployment';
import type { LectureChatInput, LectureChatMessage, LectureChatThread } from '../src/lib/courses/lecture-chat-types';
import type { CourseMindMap } from '../src/lib/course-mind-map/types';

const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL || 'http://127.0.0.1:3000';
const courseId = 'lecture-chat-fixture';
const classroomId = 'lecture-chat-classroom';
const now = '2026-10-15T00:00:00.000Z';

type ReaderStream = { push: (text: string) => void; finish: () => void; ready: () => boolean };

// Keep the production NDJSON reader and player DOM, while controlling when each
// response chunk arrives. No model requests or student records are written.
async function installReaderStream(page: Page) {
  await page.addInitScript(({ courseId, classroomId, now }) => {
    const originalFetch = window.fetch.bind(window);
    const encoder = new TextEncoder();
    let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
    let input: LectureChatInput;
    let content = '';
    const messages: LectureChatMessage[] = [];
    const emit = (event: unknown) => controller!.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
    (window as typeof window & { __lectureReader: ReaderStream }).__lectureReader = {
      ready: () => controller !== null,
      push: (text) => { content += text; emit({ type: 'delta', text }); },
      finish: () => {
        const common = { requestId: input.requestId, createdAt: now, position: { actionIndex: input.actionIndex } };
        messages.push({ ...common, id: `${input.requestId}-student`, role: 'student', content: input.message },
          { ...common, id: `${input.requestId}-assistant`, role: 'assistant', content, citations: [] });
        emit({ type: 'done', thread: { id: input.sceneId, page: { classroomId, sceneId: input.sceneId }, pageTitle: '科学观察', messages } });
        controller!.close();
        controller = null;
      },
    };
    window.fetch = async (resource, options) => {
      const url = new URL(typeof resource === 'string' ? resource : resource instanceof URL ? resource.href : resource.url, location.href);
      if (url.pathname !== `/api/courses/${courseId}/lecture-chat` || options?.method !== 'POST') return originalFetch(resource, options);
      input = JSON.parse(options.body as string) as LectureChatInput;
      content = '';
      return new Response(new ReadableStream<Uint8Array>({ start(value) {
        controller = value;
        emit({ type: 'status', message: '正在组织回答…' });
      } }), { headers: { 'Content-Type': 'application/x-ndjson' } });
    };
  }, { courseId, classroomId, now });
}

const lectureClips = [
  ['先确定观察对象。', '选好观察地点。', '记下观察日期。'],
  ['比较两个地点。', '保持相同的观察时长。', '记录各自的数量。'],
  ['检查记录是否完整。', '再比较两组数据。', '最后说明观察结论。'],
];
// Deliberately uneven timings make text-length estimates fail the seek checks.
const boundariesMs = [0, 5_000, 13_000, 24_000];
const lectureAudioPath = `/api/openmaic/classroom-media/${classroomId}/audio/lecture-`;
type ObservedLecture = Window & { lecturePlayback?: { audio: HTMLAudioElement; startMs: number; plays: number } };

async function installLectureAudio(page: Page) {
  // Observe native play() before the media clock advances. Playback, buffering,
  // pause and seek are all performed by the browser on real PCM WAV files.
  await page.addInitScript(prefix => {
    const play = HTMLMediaElement.prototype.play;
    const observed = window as ObservedLecture;
    HTMLMediaElement.prototype.play = function () {
      if (this instanceof HTMLAudioElement && this.src.includes(prefix)) {
        observed.lecturePlayback = { audio: this, startMs: Math.round(this.currentTime * 1000),
          plays: (observed.lecturePlayback?.plays ?? 0) + 1 };
      }
      return play.call(this);
    };
  }, lectureAudioPath);
  const duration = boundariesMs.at(-1)! / 1000;
  const bytes = duration * 8_000 * 2;
  const wav = Buffer.alloc(44 + bytes);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + bytes, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8_000, 24); wav.writeUInt32LE(16_000, 28); wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(bytes, 40);
  const actions = lectureClips.map((sentences, clip) => {
    let char = 0;
    const spans = sentences.map((text, index) => {
      const startChar = char;
      char += text.length;
      return { text, startChar, endChar: char, startMs: boundariesMs[index], endMs: boundariesMs[index + 1] };
    });
    return { id: `speech-${clip}`, type: 'speech', text: sentences.join(''), audioDurationSec: duration,
      audioUrl: `${lectureAudioPath}${clip}.wav`, speechAlignment: { status: 'aligned', spans } };
  });
  return { actions, wav };
}

async function mountLecture(page: Page, stream = false, courseMindMap?: CourseMindMap, withNarration = false) {
  const narration = withNarration ? await installLectureAudio(page) : null;
  // Q&A scenarios resume learning after the student's initial explanation.
  await page.addInitScript(id => localStorage.setItem(`openpbl.learning-introduction.v1:${id}`, 'seen'), 'lecture-chat-student');
  const errors: string[] = [];
  const cancelledReads = new Set<string>();
  const failedReads: string[] = [];
  const posts: LectureChatInput[] = [];
  const threads = new Map<string, LectureChatThread>();
  let failNext = false;
  let supplementaryGate: Promise<void> = Promise.resolve();
  const scene = (id: string, order: number) => ({
    id, stageId: classroomId, outlineId: id, type: 'slide', title: `科学观察第${order + 1}页`, order,
    audience: 'student', stageKey: 'ai-learning', generationPurpose: 'knowledge-teaching',
    actions: order === 0 && narration ? narration.actions : [], knowledgePointIds: ['observe'],
    content: { type: 'slide', canvas: { id: `canvas-${id}`, viewportSize: 1000, viewportRatio: 0.5625,
      theme: { backgroundColor: '#ffffff', themeColors: ['#344A6A'], fontColor: '#1F2933', fontName: 'Noto Sans SC' },
      background: { type: 'solid', color: '#ffffff' }, elements: [
        { id: 'title', type: 'text', left: 48, top: 50, width: 860, height: 100, rotate: 0,
          defaultFontName: 'Noto Sans SC', defaultColor: '#1F2933', content: `<p style="font-size:36px">科学观察第${order + 1}页</p>` },
        { id: 'body', type: 'text', left: 48, top: 190, width: 850, height: 220, rotate: 0,
          defaultFontName: 'Noto Sans SC', defaultColor: '#1F2933', content: '<p style="font-size:24px">记录日期、地点与数量；保持相同观察时长，才能合理比较。</p>' },
      ] } },
  });
  const scenes = [scene('page-1', 0), scene('page-2', 1), {
    id: 'quiz', stageId: classroomId, outlineId: 'quiz', type: 'quiz', title: '小测', order: 2, actions: [],
    audience: 'student', stageKey: 'ai-learning', generationPurpose: 'knowledge-teaching',
    content: { type: 'quiz', questions: [{ id: 'q', type: 'single', question: '观察时长应该怎样？', points: 1,
      options: [{ value: 'A', label: '保持一致' }, { value: 'B', label: '随意变化' }], answer: ['A'] }] },
  }];
  const course = {
    id: courseId, version: 1, name: '随课提问验收', status: 'teaching', subject: '科学', grade: '初中', hours: 1,
    createdAt: now, updatedAt: now, currentStageIndex: 1, aiLearningClassroomId: classroomId,
    stages: [{ key: 'launch', label: '项目启动', view: 'simple-resource' }, { key: 'ai-learning', label: '知识讲授', view: 'ai-learning' }],
    students: [{ id: 'lecture-chat-student', name: '答疑验收', joinedAt: now, stageProgress: {} }],
    content: { courseMindMap, knowledgePoints: [{ id: 'observe', name: '科学观察' }], lessonOutline: [], pblOutline: '',
      evaluationPlan: { dimensions: [], overallRubric: '' } },
    resources: [], groups: [], submissions: [], activityLog: [], uiState: {},
  };
  const secret = (await readFile(process.env.OPENPBL_E2E_JWT_SECRET_FILE || process.env.LAYOUT_JWT_SECRET_FILE || 'deploy/secrets/jwt_secret.txt', 'utf8')).trim();
  const token = await new SignJWT({ role: 'student', sv: 1, userId: 'lecture-chat-student', studentName: '答疑验收', displayName: '答疑验收', username: 'lecture-chat-student' })
    .setProtectedHeader({ alg: 'HS256' }).setSubject('lecture-chat-student').setIssuer('openpbl').setAudience(authTokenAudience())
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
  await page.context().addCookies([{ name: authCookieName('student'), value: token, domain: new URL(baseURL).hostname,
    path: '/', secure: isSecureCookieDeployment(), httpOnly: true, sameSite: 'Lax' }]);
  await page.routeWebSocket(url => !url.pathname.startsWith('/_next/'), socket => socket.close());
  page.on('pageerror', error => errors.push(error.message));
  page.on('requestfailed', request => {
    const url = new URL(request.url());
    if (request.method() === 'GET' && ['events', 'projection', 'presence']
      .some(endpoint => url.pathname === `/api/courses/${courseId}/${endpoint}`)) {
      const failure = request.failure()?.errorText ?? 'unknown';
      failedReads.push(`${url.pathname}: ${failure}`);
      if (/cancelled|canceled|abort/i.test(failure)) cancelledReads.add(url.pathname);
    }
  });
  await page.route('**/api/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const pathname = url.pathname;
    const json = (value: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
    if (pathname.startsWith('/api/openmaic/interactive-runtime/')) return route.continue();
    if (narration && pathname.startsWith(lectureAudioPath)) {
      const { wav } = narration;
      const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers().range ?? '');
      const start = range ? Number(range[1]) : 0;
      const end = range?.[2] ? Math.min(Number(range[2]), wav.length - 1) : wav.length - 1;
      return route.fulfill({ contentType: 'audio/wav', status: range ? 206 : 200, body: wav.subarray(start, end + 1),
        headers: { 'Accept-Ranges': 'bytes', ...(range ? { 'Content-Range': `bytes ${start}-${end}/${wav.length}` } : {}) } });
    }
    if (pathname === `/api/courses/${courseId}/lecture-chat`) {
      if (request.method() === 'GET') {
        const id = url.searchParams.get('sceneId')!;
        const thread = threads.get(id) ?? { id, page: { classroomId, sceneId: id }, pageTitle: '科学观察', messages: [] };
        return json({ thread, requests: [...new Set(thread.messages.map(message => message.requestId))]
          .map(requestId => ({ requestId, status: 'COMPLETED' })), writable: true, pageFingerprint: `fixture:${id}` });
      }
      const body = request.postDataJSON() as LectureChatInput;
      posts.push(body);
      if (failNext) { failNext = false; return json({ error: 'AI_BUSY', message: '课堂 AI 正忙，请重试' }, 503); }
      const supplementary = body.message === '什么是劣构问题？';
      if (supplementary) await supplementaryGate;
      const thread = threads.get(body.sceneId) ?? { id: body.sceneId, page: { classroomId, sceneId: body.sceneId }, pageTitle: '科学观察', messages: [] };
      if (!thread.messages.some(message => message.requestId === body.requestId)) {
        const common = { requestId: body.requestId, createdAt: now, position: { actionIndex: body.actionIndex } };
        const references = body.referenceElementIds?.map(elementId => ({ elementId, type: 'text',
          text: elementId === 'title' ? `科学观察第${body.sceneId === 'page-1' ? 1 : 2}页` : '记录日期、地点与数量；保持相同观察时长，才能合理比较。',
          pageFingerprint: body.referencePageFingerprint! }));
        thread.messages.push({ ...common, id: `${body.requestId}-student`, role: 'student', content: body.message,
          ...(references?.length ? { references } : {}) },
          { ...common, id: `${body.requestId}-assistant`, role: 'assistant',
            content: supplementary ? '劣构问题的目标、条件或评价标准不完全明确，通常存在多种合理的解决方案。例如如何设计一次校园环保活动，需要权衡预算、参与度和实际效果。'
              : '应保持相同观察时长。例如比较两个地点，各观察十分钟，再记录数量。\n\n平均数可写为 $\\bar{x}=\\frac{1}{n}\\sum x_i$。',
            citations: supplementary ? [] : [
              { id: 'S1', textbookTitle: '科学观察教材', revisionId: 'rev-1', sectionPath: ['观察方法'], quote: '比较观察结果时，应保持相同观察时长。'.repeat(30) },
              { id: 'S2', textbookTitle: '科学观察教材', revisionId: 'rev-1', sectionPath: ['记录条件'], quote: '记录观察时长与天气条件。' },
              { id: 'S3', textbookTitle: '科学活动手册', revisionId: 'rev-2', sectionPath: ['比较与分析'], quote: '比较前应确认观察条件一致。' },
            ] } as LectureChatMessage);
      }
      threads.set(body.sceneId, thread);
      return route.fulfill({ contentType: 'application/x-ndjson', body: [
        { type: 'status', message: '正在组织回答…' },
        { type: 'delta', text: thread.messages.at(-1)!.content }, { type: 'done', thread },
      ].map(event => JSON.stringify(event)).join('\n') + '\n' });
    }
    if (pathname === '/api/auth/me') return json({ user: { id: 'lecture-chat-student', role: 'student', displayName: '答疑验收' } });
    if (pathname === '/api/courses') return json({ courses: [course], hydrated: true,
      user: { role: 'student', name: '答疑验收' }, studentId: 'lecture-chat-student', joinedCourseId: courseId });
    if (pathname.endsWith('/state')) return json({ course, eventCursor: '0' });
    if (pathname.endsWith('/events')) return json({ events: [], nextCursor: '0', hasMore: false });
    if (pathname.endsWith('/presence')) return json({ members: [] });
    if (pathname.endsWith('/projection')) return json({ courseId, courseVersion: 1, projectionVersion: 0, resourceProjection: null, teacherResourceProjection: null });
    if (pathname === '/api/openmaic/classroom') return json({ success: true, classroom: { stage: { id: classroomId, name: course.name, createdAt: 1, updatedAt: 1 }, scenes } });
    if (pathname === '/api/openmaic/classroom-preparation' && request.method() === 'GET') return json({ success: false }, 404);
    if (pathname === '/api/openmaic/progress') {
      if (request.method() === 'POST') {
        return json({ success: true, data: { progress: request.postDataJSON() } });
      }
      return json({ success: true, data: { progress: {} } });
    }
    if (pathname === '/api/learning-events' && request.method() === 'POST') {
      const receipt = browserLearningEventReceipt(request.postData(), Date.now());
      return json(receipt.body, receipt.status);
    }
    if (pathname.includes('learning-events') || pathname.includes('learning-analytics')) return json({ success: true });
    if (/provider|server-providers/.test(pathname)) return json({ providers: [], models: [], success: true });
    if (pathname.endsWith('/actions')) return json({ success: true, courseVersion: 1 });
    errors.push(`Missing fixture: ${request.method()} ${pathname}`);
    return json({}, 404);
  });
  if (stream) await installReaderStream(page);
  await page.goto(`${baseURL}/student/classroom/${courseId}`);
  const questionBox = page.getByRole('textbox', { name: '向这页 PPT 提问', exact: true });
  const reminder = page.getByRole('button', { name: '关闭提醒，继续学习' });
  await expect(reminder.or(questionBox).first()).toBeVisible({ timeout: 25_000 });
  if (await reminder.isVisible()) await reminder.click();
  await expect(questionBox).toBeVisible({ timeout: 25_000 });
  return {
    // WebKit reports intentionally aborted background polling during reload as
    // an access-control error. Ignore only a matching, confirmed cancellation;
    // lecture requests and all other JavaScript/network errors remain failures.
    get errors() { return errors.filter(message => !message.includes('due to access control checks.')
      || ![...cancelledReads].some(path => message.includes(path))); },
    posts, failedReads, fail() { failNext = true; },
    holdSupplementaryAnswer() {
      let release!: () => void;
      supplementaryGate = new Promise<void>(resolve => { release = resolve; });
      return release;
    },
  };
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 480 }, { width: 390, height: 844 }]) {
  test.describe(`随课续播 ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport, ...(viewport.width < 640 ? { hasTouch: true,
      ...(process.env.PRELAUNCH_E2E_BROWSER === 'firefox' ? {} : { isMobile: true }) } : {}) });
    test('sentence navigation and exact resume after questions in the student player', async ({ page }, info) => {
      test.setTimeout(60_000);
      const fixture = await mountLecture(page, false, undefined, true);
      const dock = page.getByRole('complementary', { name: 'AI 授课字幕与播放控制' });
      const button = (name: string) => dock.getByRole('button', { name, exact: true });
      const input = dock.getByRole('textbox', { name: '向这页 PPT 提问' });
      const slider = dock.getByRole('slider', { name: '按句定位' });
      const active = dock.locator('[data-active-line="true"]');
      const clock = () => page.evaluate(() => {
        const playback = (window as ObservedLecture).lecturePlayback;
        if (!playback) return null;
        const { audio, startMs, plays } = playback;
        return { file: audio.src.split('?')[0].split('/').at(-1), startMs, plays,
          timeMs: Math.round(audio.currentTime * 1000), paused: audio.paused, rate: audio.playbackRate };
      });
      const expectSentence = async (number: number) => {
        const clip = Math.floor((number - 1) / 3), sentence = (number - 1) % 3;
        await expect(slider).toHaveValue(String(number));
        await expect(active).toHaveText(lectureClips[clip][sentence]);
        await expect.poll(clock).toMatchObject({ file: `lecture-${clip}.wav`, startMs: boundariesMs[sentence], paused: false });
      };
      const ask = async (text: string, count: number) => {
        await input.fill(text);
        await button('发送问题').click();
        await expect(dock.locator('[data-answer-complete="true"]')).toHaveCount(count);
        await expect(button('继续学习')).toBeInViewport({ ratio: 1 });
        await expect(button('重听本句')).toBeInViewport({ ratio: 1 });
      };

      await expect(slider).toBeInViewport({ ratio: 1 });
      await expect(slider).toHaveAttribute('min', '1');
      await expect(slider).toHaveAttribute('max', '9');
      await expect(slider).toHaveAttribute('step', '1');
      await expect(button('上一句')).toBeDisabled();
      await button('切换播放倍速').click();
      await button('切换播放倍速').click();
      await slider.press('End');
      await expectSentence(9);
      await expect(button('下一句')).toBeDisabled();
      await expect.poll(async () => (await clock())?.timeMs).toBeGreaterThan(13_600);
      await input.click();
      await expect(input).toBeFocused();
      const focused = (await clock())!;
      expect(focused).toMatchObject({ paused: true, rate: 1.5 });
      await ask('如何解释观察结论？', 1);
      await button('收起答疑').click();
      await expect(active).toHaveText(lectureClips[2][2]);
      await expect(active).toBeInViewport({ ratio: 0.5 });
      expect(await clock()).toEqual(focused);
      await page.screenshot({ path: info.outputPath('paused-sentence.png') });
      await button('继续讲解').click();
      await expect.poll(clock).toMatchObject({ file: focused.file, paused: false, rate: 1.5, startMs: focused.timeMs });
      await expect.poll(async () => (await clock())?.timeMs).toBeGreaterThan(focused.timeMs + 150);
      await button('上一句').click();
      await expectSentence(8);

      await expect.poll(async () => (await clock())?.timeMs).toBeGreaterThan(5_700);
      await button('暂停讲解').click();
      const paused = (await clock())!;
      expect(paused.paused).toBe(true);
      await ask('这两组数据如何比较？', 2);
      expect(await clock()).toEqual(paused);
      await button('继续学习').click();
      await expect.poll(clock).toMatchObject({ file: paused.file, paused: false, rate: 1.5, startMs: paused.timeMs });
      await expect.poll(async () => (await clock())?.timeMs).toBeGreaterThan(paused.timeMs + 150);
      await button('查看本页问答记录').click();
      expect((await clock())?.paused).toBe(true);
      await button('重听本句').click();
      await expectSentence(8);

      await slider.press('ArrowLeft');
      await expectSentence(7);
      await button('上一句').click();
      await expectSentence(6);
      await button('下一句').click();
      await expectSentence(7);
      await slider.press('ArrowRight');
      await expectSentence(8);
      await expect.poll(async () => (await clock())?.timeMs).toBeGreaterThan(5_400);
      const beforeReplay = (await clock())!;
      await active.click();
      await expect.poll(async () => (await clock())?.plays).toBeGreaterThan(beforeReplay.plays);
      await expectSentence(8);
      if (viewport.width < 640) {
        await slider.tap();
        await expectSentence(5);
      }
      if (viewport.width === 1440) {
        // Preview several sentences without playing them. Release at the
        // midpoint of the native range to commit a single seek to sentence 5.
        await slider.press('End');
        await expectSentence(9);
        const before = (await clock())!;
        const bounds = (await slider.boundingBox())!;
        const y = bounds.y + bounds.height / 2;
        await page.mouse.move(bounds.x + bounds.width - 8, y);
        await page.mouse.down();
        await page.mouse.move(bounds.x + bounds.width / 2, y, { steps: 10 });
        await expect(slider).toHaveValue('5');
        await expect(active).toHaveText(lectureClips[1][1]);
        expect(await clock()).toMatchObject({ paused: true, plays: before.plays });
        await page.mouse.up();
        await expectSentence(5);
        expect((await clock())?.plays).toBe(before.plays + 1);
      }
      expect(fixture.posts).toHaveLength(2);
      expect(fixture.errors).toEqual([]);
    });
  });
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 480 }, { width: 390, height: 640 }]) {
  test.describe(`PPT references ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });
    test('selects real elements, restores references and sends a durable multi-reference question', async ({ page }, info) => {
      test.setTimeout(60_000);
      const fixture = await mountLecture(page);
      const input = page.getByRole('textbox', { name: '向这页 PPT 提问', exact: true });
      await page.getByRole('button', { name: '引用页面内容', exact: true }).click();
      await expect(page.locator('[data-canvas-play-hint]')).toHaveCount(0);
      const title = page.locator('[data-lecture-reference-element="title"]');
      const body = page.locator('[data-lecture-reference-element="body"]');
      await expect(title).toBeVisible();
      await title.click();
      await body.click();
      await expect(title).toHaveAttribute('aria-pressed', 'true');
      await expect(body).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('list', { name: '已选引用', exact: true }).locator('li')).toHaveCount(2);
      await page.screenshot({ path: info.outputPath('ppt-reference-selection.png') });
      await page.getByRole('button', { name: '完成选择', exact: true }).click();
      await expect(input).toBeFocused();
      await page.getByRole('button', { name: '收起答疑', exact: true }).click();
      await expect(page.getByRole('list', { name: '已选引用', exact: true }).locator('li')).toHaveCount(2);
      await page.reload();
      await expect(page.getByRole('list', { name: '已选引用', exact: true }).locator('li')).toHaveCount(2);
      await page.getByRole('button', { name: '继续选择', exact: true }).click();
      await page.locator('[data-lecture-reference-element="title"]').focus();
      await page.keyboard.press('Space');
      await expect(page.getByRole('list', { name: '已选引用', exact: true }).locator('li')).toHaveCount(1);
      await page.keyboard.press('Space');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('button', { name: '完成选择', exact: true })).toHaveCount(0);
      await input.fill('这两个内容能举个例子吗？');
      await page.getByRole('button', { name: '发送问题', exact: true }).click();
      await expect.poll(() => fixture.posts.length).toBe(1);
      expect(fixture.posts[0].referenceElementIds).toEqual(['body', 'title']);
      expect(fixture.posts[0].referencePageFingerprint).toBe('fixture:page-1');
      await expect(page.getByRole('list', { name: '问题引用', exact: true }).locator('li')).toHaveCount(2);
      await expect(page.getByRole('list', { name: '已选引用', exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: '继续学习', exact: true })).toBeVisible();
      const entry = await page.locator('[data-lecture-chat-entry]').boundingBox();
      expect(entry!.x).toBeGreaterThanOrEqual(0);
      expect(entry!.y + entry!.height).toBeLessThanOrEqual(viewport.height + 1);
      await page.screenshot({ path: info.outputPath('ppt-reference-question.png') });
      expect(fixture.errors).toEqual([]);
    });
  });
}

test('keeps the mind map separate from its toolbar while a multiline question grows', async ({ page }, info) => {
  test.setTimeout(120_000);
  const map: CourseMindMap = {
    schemaVersion: 1, sourceFingerprint: 'preview-layout', bindingFingerprint: 'preview-layout', rootId: 'root',
    nodes: [
      { id: 'root', label: '科学观察', knowledgePointIds: [] },
      { id: 'observe', label: '观察记录', parentId: 'root', knowledgePointIds: ['observe'] },
      ...Array.from({ length: 8 }, (_, order) => ({
        id: `concept-${order}`, order, parentId: 'observe', knowledgePointIds: ['observe'],
        label: order === 0 ? '统一观察条件并完整记录日期、地点与数量' : `观察要点${order}`,
      })),
    ],
    bindings: [{ sceneId: 'page-1', defaultNodeId: 'concept-0', cues: [] },
      { sceneId: 'page-2', defaultNodeId: 'observe', cues: [] }], relations: [], diagnostics: [],
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  const fixture = await mountLecture(page, false, map);
  const input = page.getByRole('textbox', { name: '向这页 PPT 提问', exact: true });
  const preview = page.getByLabel('课程思维导图缩略图', { exact: true });
  const toolbar = preview.locator('[data-mind-map-toolbar]');
  const trigger = preview.getByRole('button', { name: '完整浏览课程思维导图' });
  const check = async (width: number) => {
    const bar = (await toolbar.boundingBox())!;
    const frame = (await preview.boundingBox())!;
    expect(bar.height).toBeGreaterThanOrEqual(44);
    expect((await input.boundingBox())!.y).toBeGreaterThanOrEqual(frame.y + frame.height - 1);
    const contentHeight = await page.locator('[data-teaching-rail-content]').evaluate(element => element.getBoundingClientRect().height);
    const current = preview.locator('[data-active-concept]');
    if (width >= 1280 && contentHeight >= 188) {
      await expect(current).toBeVisible();
      for (const row of await preview.locator('[data-active-concept], [data-context-concept], [data-map-continuation]').all()) {
        const bounds = (await row.boundingBox())!;
        expect(bounds.y).toBeGreaterThanOrEqual(bar.y + bar.height);
        expect(bounds.y + bounds.height).toBeLessThanOrEqual(frame.y + frame.height + 1);
      }
      await expect(preview.getByRole('listitem', { name: '还有后续概念' })).toBeVisible();
      const continuation = preview.locator('[data-map-continuation]');
      const continuationBounds = (await continuation.boundingBox())!;
      expect(continuationBounds.height).toBeCloseTo(20, 1);
      expect(frame.y + frame.height - continuationBounds.y - continuationBounds.height, JSON.stringify(await preview.evaluate(element => ({
        viewport: [innerWidth, innerHeight],
        frame: element.getBoundingClientRect().toJSON(),
        inner: element.querySelector('[aria-label="当前讲授思维导图"]')?.getBoundingClientRect().toJSON(),
        rows: [...element.querySelectorAll('[data-concept-id], [data-map-continuation]')].map(row => ({ text: row.textContent, box: row.getBoundingClientRect().toJSON() })),
      })))).toBeLessThan(40.5);
      await expect(continuation.locator('svg')).toHaveCount(0);
      const continuationStyle = await continuation.locator('div').evaluate(element => {
        const style = getComputedStyle(element);
        return { border: style.borderTopWidth, background: style.backgroundColor };
      });
      expect(continuationStyle).toEqual({ border: '0px', background: 'rgba(0, 0, 0, 0)' });
      await expect(preview).not.toContainText(/另有|展开查看/);
      const background = await current.evaluate(element => getComputedStyle(element.closest('[aria-label="当前讲授思维导图"]')!).backgroundColor);
      expect(background).toBe('rgba(0, 0, 0, 0)');
    } else await expect(current).not.toBeVisible();
    if (width >= 1280) {
      const gradient = await preview.evaluate(element => getComputedStyle(element.closest('aside')!).backgroundImage);
      expect(gradient).toContain('linear-gradient');
      expect(gradient).toContain('radial-gradient');
      expect(await preview.evaluate(element => getComputedStyle(element).backgroundImage)).toBe('none');
    }
    expect(await trigger.evaluate(button => {
      const bounds = button.getBoundingClientRect();
      const hit = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      return hit !== null && button.contains(hit);
    })).toBe(true);
  };
  for (const viewport of [{ width: 1920, height: 1080 }, { width: 1440, height: 900 }, { width: 1366, height: 768 },
    { width: 1280, height: 720 }, { width: 1280, height: 640 }, { width: 1280, height: 480 }, { width: 390, height: 844 }]) {
    await input.fill('');
    await page.setViewportSize(viewport);
    await expect.poll(() => input.evaluate(element => element.getBoundingClientRect().height)).toBe(44);
    await expect(async () => { await check(viewport.width); }).toPass({ timeout: 5000 });
    await input.fill(Array.from({ length: 9 }, () => '请解释为什么需要保持相同观察条件，并给出一个具体例子。').join('\n'));
    await expect.poll(() => input.evaluate(element => element.getBoundingClientRect().height)).toBeGreaterThan(44);
    await expect(async () => { await check(viewport.width); }).toPass({ timeout: 5000 });
    if (viewport.width === 1440 && viewport.height === 900) {
      // A full question draft still leaves room for a real following concept.
      // Keep that row visible rather than leaving a blank below an early ellipsis.
      await expect(preview.locator('[data-context-concept]')).toHaveCount(1);
      const continuation = (await preview.locator('[data-map-continuation]').boundingBox())!;
      const frame = (await preview.boundingBox())!;
      expect(frame.y + frame.height - continuation.y - continuation.height).toBeLessThan(20);
    }
    await info.attach(`mind-map-draft-${viewport.width}x${viewport.height}`, {
      body: await page.screenshot({ path: info.outputPath(`mind-map-draft-${viewport.width}x${viewport.height}.png`) }), contentType: 'image/png',
    });
    await trigger.click();
    await expect(page.getByRole('dialog', { name: '课程思维导图' })).toBeVisible();
    await page.getByRole('button', { name: '关闭对话框', exact: true }).click();
    await expect(input).not.toHaveValue('');
  }
  // A short branch preview must use the space for a named child before its dots.
  await page.setViewportSize({ width: 1440, height: 800 });
  await input.fill('');
  await page.getByRole('button', { name: '下一页', exact: true }).click();
  await expect(preview.locator('[data-active-concept]')).toHaveAttribute('data-concept-id', 'observe');
  await expect(async () => {
    await check(1440);
    await expect(preview.locator('[data-context-concept]')).toHaveCount(1);
    await expect(preview.locator('[data-context-concept="concept-0"]')).toBeVisible();
  }).toPass({ timeout: 5000 });
  await page.screenshot({ path: info.outputPath('mind-map-child-and-ellipsis.png') });
  expect(fixture.posts).toEqual([]);
  expect(fixture.errors).toEqual([]);
});

test('maximizes the second-stage lesson without clipping slides or playback controls', async ({ page }, info) => {
  test.setTimeout(60_000);
  const viewports = [{ width: 1920, height: 1080 }, { width: 1366, height: 768 }, { width: 1280, height: 480 },
    { width: 768, height: 1024 }, { width: 390, height: 844 }, { width: 844, height: 390 }];
  await page.setViewportSize(viewports[0]);
  const fixture = await mountLecture(page);
  const slide = page.locator('[class~="group/canvas"] .select-none > .absolute').first();
  const measure = () => slide.evaluate(node => {
    const bounds = node.getBoundingClientRect();
    const frame = node.parentElement!.getBoundingClientRect();
    const host = node.closest('[data-stage-host-mode]')!.getBoundingClientRect();
    return { slide: bounds.toJSON(), frame: frame.toJSON(), host: host.toJSON(),
      fill: bounds.width / Math.min(frame.width, frame.height * 16 / 9),
      overflow: document.documentElement.scrollWidth - innerWidth };
  });
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await expect(slide).toBeVisible();
    await expect.poll(async () => (await measure()).host.right).toBeGreaterThan(viewport.width / 2);
    await expect.poll(async () => (await measure()).fill).toBeGreaterThan(0.99);
    const geometry = await measure();
    await info.attach(`lesson-${viewport.width}x${viewport.height}`, {
      body: JSON.stringify(geometry), contentType: 'application/json',
    });
    await page.screenshot({ path: info.outputPath(`lesson-${viewport.width}x${viewport.height}.png`) });
    expect(geometry.host.x).toBeLessThanOrEqual(9);
    expect(viewport.width - geometry.host.right).toBeLessThanOrEqual(9);
    expect(geometry.slide.width / geometry.slide.height).toBeCloseTo(16 / 9, 2);
    expect(geometry.slide.x).toBeGreaterThanOrEqual(geometry.frame.x - 1);
    expect(geometry.slide.right).toBeLessThanOrEqual(geometry.frame.right + 1);
    expect(geometry.slide.y).toBeGreaterThanOrEqual(geometry.frame.y - 1);
    expect(geometry.slide.bottom).toBeLessThanOrEqual(geometry.frame.bottom + 1);
    expect(geometry.overflow).toBeLessThanOrEqual(1);
    await expect(page.getByRole('textbox', { name: '向这页 PPT 提问', exact: true })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('button', { name: /下一页/ })).toBeInViewport({ ratio: 1 });
    await page.getByRole('button', { name: /下一页/ }).click({ trial: true });
  }
  const next = page.getByRole('button', { name: '下一页', exact: true });
  await next.hover();
  await expect(next).toHaveCSS('box-shadow', 'none');
  await expect(next).toHaveCSS('translate', 'none');
  await next.click();
  await expect(slide.locator('[data-slide-element-id="title"]')).toHaveText('科学观察第2页');
  const previous = page.getByRole('button', { name: '上一页', exact: true });
  await page.keyboard.press('Tab');
  await previous.focus();
  await expect(previous).toHaveCSS('outline-style', 'solid');
  await expect(previous).toHaveCSS('box-shadow', 'none');
  await expect(previous).toHaveCSS('translate', 'none');
  await previous.press('Enter');
  await expect(slide.locator('[data-slide-element-id="title"]')).toHaveText('科学观察第1页');
  const auto = page.getByRole('button', { name: '自动', exact: true });
  const pressed = await auto.getAttribute('aria-pressed');
  await auto.click();
  await expect(auto).toHaveAttribute('aria-pressed', pressed === 'true' ? 'false' : 'true');
  await expect(auto).toHaveCSS('box-shadow', 'none');
  await expect(auto).toHaveCSS('translate', 'none');
  expect(fixture.errors).toEqual([]);
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 480 }, { width: 768, height: 1024 }, { width: 1024, height: 768 },
  { width: 390, height: 844 }, { width: 390, height: 480 }, { width: 320, height: 568 }, { width: 844, height: 390 }, { width: 568, height: 320 }]) {
  test.describe(`随课提问 ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport, ...(viewport.width <= 1024 ? { hasTouch: true,
      ...(process.env.PRELAUNCH_E2E_BROWSER === 'firefox' ? {} : { isMobile: true }) } : {}) });
    test('quiet input, IME, evidence, recovery and page isolation in the actual player', async ({ page }, info) => {
      test.setTimeout(60_000);
      const fixture = await mountLecture(page);
      const input = page.getByRole('textbox', { name: '向这页 PPT 提问', exact: true });
      const entry = page.locator('[data-lecture-chat-entry]');
      const initialEntryHeight = (await entry.boundingBox())!.height;
      await expect(page.getByText('应保持相同观察时长。', { exact: true })).toHaveCount(0);
      await input.fill('这里为什么要保持一致？');
      await expect(page.getByText(/^关于：/)).toHaveCount(0);
      await expect(page.getByRole('button', { name: '继续学习', exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: '继续讲解', exact: true })).toBeVisible();
      await page.getByRole('button', { name: '继续讲解', exact: true }).click({ trial: true });
      await input.dispatchEvent('compositionstart');
      await input.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true });
      await expect.poll(() => fixture.posts.length).toBe(0);
      await input.dispatchEvent('compositionend');
      await page.getByRole('button', { name: '发送问题', exact: true }).click();
      await expect(page.getByText('这里为什么要保持一致？', { exact: true })).toBeVisible();
      const sources = page.getByRole('group', { name: '教材出处', exact: true });
      await expect(sources.getByRole('button')).toHaveCount(2);
      await expect(page.getByRole('dialog', { name: '教材来源', exact: true })).toHaveCount(0);
      await sources.getByRole('button', { name: '查看教材来源：科学观察教材', exact: true }).click();
      const source = page.getByRole('dialog', { name: '教材来源', exact: true });
      await expect(source.getByText('观察方法', { exact: true })).toBeVisible();
      await expect(source.locator('details[open]')).toHaveCount(0);
      await source.getByText('查看原文', { exact: true }).first().click();
      await expect(source.getByText('比较观察结果时，应保持相同观察时长。'.repeat(30), { exact: true })).toBeVisible();
      // Opening the quote changes its height before the popover repositions.
      await expect(async () => {
        const sourceBounds = (await source.boundingBox())!;
        expect(sourceBounds.x).toBeGreaterThanOrEqual(0);
        expect(sourceBounds.y).toBeGreaterThanOrEqual(0);
        expect(sourceBounds.x + sourceBounds.width).toBeLessThanOrEqual(viewport.width + 1);
        expect(sourceBounds.y + sourceBounds.height).toBeLessThanOrEqual(viewport.height + 1);
      }).toPass({ timeout: 5000 });
      await source.getByRole('button', { name: '关闭教材来源', exact: true }).click();
      await expect(page.locator('.katex').first()).toBeVisible();
      const dock = page.getByRole('complementary', { name: 'AI 授课字幕与播放控制' });
      await expect(dock.locator('[data-rail-header]')).toBeHidden();
      await expect(dock.locator('[data-subtitle-controls]')).toBeHidden();
      const expanded = await entry.evaluate(element => {
        const dock = element.closest('aside')!;
        const panel = dock.querySelector('[aria-label="本页随课问答"]')!.getBoundingClientRect();
        const resume = element.querySelector('button')!.getBoundingClientRect();
        return { topGap: panel.y - dock.getBoundingClientRect().y,
          resumeGap: resume.y - element.getBoundingClientRect().y };
      });
      expect(expanded.topGap).toBeGreaterThanOrEqual(0);
      expect(expanded.topGap).toBeLessThanOrEqual(16);
      expect(expanded.resumeGap).toBeLessThanOrEqual(2);
      const geometry = await input.evaluate(element => ({ overflow: document.documentElement.scrollWidth - innerWidth,
        input: element.getBoundingClientRect().toJSON(), height: innerHeight }));
      expect(geometry.overflow).toBeLessThanOrEqual(2);
      expect(geometry.input.bottom).toBeLessThanOrEqual(geometry.height);
      const canvas = page.locator('[class~="group/canvas"]').filter({ visible: true }).first();
      await expect(canvas.locator('[data-slide-element-id="title"]').getByText('科学观察第1页', { exact: true })).toBeVisible();
      expect((await canvas.boundingBox())!.height).toBeGreaterThan(80);
      await info.attach('答疑展开', { body: await page.screenshot({ path: info.outputPath('answer.png') }), contentType: 'image/png' });
      await page.getByRole('button', { name: '收起答疑', exact: true }).click();
      await expect(page.getByText(/^关于：/)).toHaveCount(0);
      await expect(page.getByRole('button', { name: '继续学习', exact: true })).toHaveCount(0);
      await page.getByRole('button', { name: '继续讲解', exact: true }).click();
      const history = page.getByRole('button', { name: '查看本页问答记录', exact: true });
      await expect(history).toHaveText('');
      await expect(history.locator('svg')).toBeVisible();
      await expect(history).toBeInViewport({ ratio: 1 });
      await history.click({ trial: true });
      const collapsed = await entry.evaluate(element => {
        const input = element.querySelector('textarea')!.getBoundingClientRect();
        const historyButton = element.querySelector<HTMLButtonElement>('button[aria-label="查看本页问答记录"]')!;
        const history = historyButton.getBoundingClientRect();
        const referenceButton = element.querySelector<HTMLButtonElement>('[data-lecture-chat-toolbar] button')!;
        const reference = referenceButton.getBoundingClientRect();
        const composer = element.querySelector('form')!.getBoundingClientRect();
        const entryStyle = getComputedStyle(element);
        const map = document.querySelector('[aria-label="课程思维导图缩略图"]')!.getBoundingClientRect();
        const controls = element.closest('aside')!.querySelector('[data-subtitle-controls]')!;
        const bounds = element.getBoundingClientRect();
        return { height: bounds.height, referenceCenter: reference.y + reference.height / 2,
          historyCenter: history.y + history.height / 2, historyHeight: history.height, historyWidth: history.width,
          historyBottom: history.bottom, inputTop: input.top, historyRight: history.right, composerRight: composer.right,
          composerWidth: composer.width, availableWidth: bounds.width - parseFloat(entryStyle.paddingLeft) - parseFloat(entryStyle.paddingRight),
          commonStyle: ['border-radius', 'font-size', 'font-weight', 'height'].every(property =>
            getComputedStyle(referenceButton).getPropertyValue(property) === getComputedStyle(historyButton).getPropertyValue(property)),
          separated: bounds.y >= map.bottom, border: entryStyle.borderTopWidth, borderColor: entryStyle.borderTopColor,
          icons: element.querySelectorAll('form svg, button[aria-label="查看本页问答记录"] svg').length,
          playbackGap: controls.getBoundingClientRect().y - bounds.bottom,
          entrySurface: entryStyle.backgroundColor, controlsSurface: getComputedStyle(controls).backgroundColor,
          controlsBorder: getComputedStyle(controls).borderTopColor,
          sidebarGradient: getComputedStyle(element.closest('aside')!).backgroundImage };
      });
      expect(collapsed.height).toBeCloseTo(initialEntryHeight, 0);
      expect(Math.abs(collapsed.referenceCenter - collapsed.historyCenter)).toBeLessThanOrEqual(1);
      expect(collapsed.historyBottom).toBeLessThanOrEqual(collapsed.inputTop);
      expect(Math.abs(collapsed.historyRight - collapsed.composerRight)).toBeLessThanOrEqual(1);
      expect(Math.abs(collapsed.composerWidth - collapsed.availableWidth)).toBeLessThanOrEqual(1);
      expect(collapsed.commonStyle).toBe(true);
      expect(collapsed.historyHeight).toBeGreaterThanOrEqual(44);
      expect(collapsed.historyWidth).toBeLessThanOrEqual(44);
      expect(collapsed.separated).toBe(true);
      expect(collapsed.border).toBe('1px');
      expect(collapsed.borderColor).toBe('rgba(0, 0, 0, 0)');
      expect(collapsed.icons).toBe(2);
      expect(Math.abs(collapsed.playbackGap)).toBeLessThanOrEqual(1);
      expect(collapsed.entrySurface).toBe('rgba(0, 0, 0, 0)');
      expect(collapsed.controlsSurface).toBe('rgb(255, 255, 255)');
      expect(collapsed.controlsBorder).not.toBe('rgba(0, 0, 0, 0)');
      expect(collapsed.sidebarGradient).toContain('linear-gradient');
      await info.attach('问答记录收起', { body: await page.screenshot({ path: info.outputPath('collapsed.png') }), contentType: 'image/png' });
      if (viewport.width === 1440 && viewport.height === 900) {
        await page.evaluate(() => document.documentElement.classList.add('dark'));
        try {
          await expect(entry).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
          await expect(entry).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
          await expect(dock.locator('[data-subtitle-controls]')).toHaveCSS('background-color', 'rgb(2, 6, 23)');
          const darkGradient = await dock.evaluate(element => getComputedStyle(element).backgroundImage);
          expect(darkGradient).toContain('linear-gradient');
          expect(darkGradient).not.toBe(collapsed.sidebarGradient);
          await page.screenshot({ path: info.outputPath('sidebar-dark.png') });
        } finally { await page.evaluate(() => document.documentElement.classList.remove('dark')); }
      }
      await history.click();
      await expect(page.getByRole('log')).toBeVisible();
      await page.getByRole('button', { name: '收起答疑', exact: true }).click();
      await page.getByRole('button', { name: /下一页/ }).click();
      await expect(input).toHaveValue('');
      await expect(page.getByText('这里为什么要保持一致？', { exact: true })).toHaveCount(0);
      await page.getByRole('button', { name: /上一页/ }).click();
      await page.reload();
      await page.getByRole('button', { name: /本页问答/ }).click();
      await expect(page.getByText('这里为什么要保持一致？', { exact: true })).toBeVisible();
      fixture.fail();
      await input.fill('再举一个例子');
      await page.getByRole('button', { name: '发送问题', exact: true }).click();
      await expect(page.getByText(/课堂 AI 正忙/)).toBeVisible();
      await page.getByRole('button', { name: /重试/ }).click();
      await expect(page.getByText('再举一个例子', { exact: true })).toBeVisible();
      await expect.poll(() => fixture.posts.length).toBe(3);
      expect(fixture.posts[1].requestId).toBe(fixture.posts[2].requestId);
      // WebKit can emit pageerror before the matching requestfailed cancellation.
      await expect.poll(() => fixture.errors, { message: fixture.failedReads.join('\n') }).toEqual([]);
    });
  });
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 480 },
  { width: 390, height: 844 }, { width: 568, height: 320 }]) {
  test.describe(`随课长输入 ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport, ...(viewport.width <= 1024 ? { hasTouch: true,
      ...(process.env.PRELAUNCH_E2E_BROWSER === 'firefox' ? {} : { isMobile: true }) } : {}) });
    test('grows, stays bounded and scrollable, restores drafts and shrinks after sending', async ({ page }, info) => {
      test.setTimeout(60_000);
      const fixture = await mountLecture(page);
      const input = page.getByRole('textbox', { name: '向这页 PPT 提问', exact: true });
      const send = page.getByRole('button', { name: '发送问题', exact: true });
      const measure = () => input.evaluate(element => ({ height: element.getBoundingClientRect().height,
        scrollHeight: element.scrollHeight, clientHeight: element.clientHeight, scrollTop: element.scrollTop,
        scrollbar: getComputedStyle(element).scrollbarWidth, maxHeight: Number.parseFloat(getComputedStyle(element).maxHeight) }));
      await expect.poll(async () => (await measure()).height).toBe(44);
      await input.fill('这里的概念');
      await input.press('Shift+Enter');
      await page.keyboard.insertText('请再解释一下');
      const question = '这里的概念\n请再解释一下';
      await expect(input).toHaveValue(question);
      expect(fixture.posts).toHaveLength(0);
      await expect.poll(async () => (await measure()).height).toBeGreaterThan(44);
      const twoLines = await measure();
      expect(twoLines.scrollHeight).toBeLessThanOrEqual(twoLines.clientHeight + 1);
      await info.attach('多行输入', { body: await input.locator('..').screenshot({ path: info.outputPath('multiline-composer.png') }), contentType: 'image/png' });

      const longDraft = '我想进一步理解这页的概念，以及它在实际情境中应该怎样应用。\n'.repeat(15);
      await input.fill(longDraft);
      await expect.poll(async () => (await measure()).height).toBe((await measure()).maxHeight);
      const capped = await measure();
      expect(capped.scrollHeight).toBeGreaterThan(capped.clientHeight);
      expect(capped.scrollbar).toBe('none');
      await input.evaluate(element => { element.scrollTop = 0; });
      await input.hover();
      await page.mouse.wheel(0, 300);
      await expect.poll(async () => (await measure()).scrollTop).toBeGreaterThan(0);
      const inputBounds = (await input.boundingBox())!;
      const sendBounds = (await send.boundingBox())!;
      expect(Math.abs(inputBounds.y + inputBounds.height - sendBounds.y - sendBounds.height)).toBeLessThanOrEqual(1);
      expect(sendBounds.y + sendBounds.height).toBeLessThanOrEqual(viewport.height + 1);
      await send.click({ trial: true });

      await page.reload();
      await expect(input).toHaveValue(longDraft);
      await expect.poll(async () => (await measure()).height).toBe(capped.height);
      if (viewport.width === 390) {
        const wrappedDraft = '如何把这页讲到的概念应用到实际情境中？'.repeat(7);
        await input.fill(wrappedDraft);
        const narrowHeight = (await measure()).height;
        await page.setViewportSize({ width: 1024, height: viewport.height });
        await expect.poll(async () => (await measure()).height).toBeLessThan(narrowHeight);
        await expect(input).toHaveValue(wrappedDraft);
        await page.setViewportSize(viewport);
        await expect.poll(async () => (await measure()).height).toBe(narrowHeight);
      }
      await input.fill('');
      await expect.poll(async () => (await measure()).height).toBe(44);
      await expect(send).toBeDisabled();
      await input.fill(question);
      await send.click();
      await expect.poll(() => fixture.posts.length).toBe(1);
      expect(fixture.posts[0].message).toBe(question);
      await expect(input).toHaveValue('');
      await expect.poll(async () => (await measure()).height).toBe(44);
      await expect.poll(() => fixture.errors, { message: fixture.failedReads.join('\n') }).toEqual([]);
    });
  });
}

test('shows supplementary knowledge without invented textbook sources and still renders a later textbook answer', async ({ page }) => {
  const fixture = await mountLecture(page);
  const release = fixture.holdSupplementaryAnswer();
  await page.getByRole('textbox', { name: '向这页 PPT 提问', exact: true }).fill('什么是劣构问题？');
  await page.getByRole('button', { name: '发送问题', exact: true }).click();
  try { await expect(page.getByRole('log').getByRole('status').locator('[data-ai-thinking-text]')).toHaveText('正在组织回答'); }
  finally { release(); }
  await expect(page.getByText(/劣构问题的目标、条件或评价标准不完全明确/)).toBeVisible();
  await expect(page.getByRole('log').getByRole('group', { name: '教材出处', exact: true })).toHaveCount(0);
  await expect(page.getByRole('log').getByText('随课答疑', { exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: '向这页 PPT 提问', exact: true }).fill('比较观察结果时为什么要保持一致？');
  await page.getByRole('button', { name: '发送问题', exact: true }).click();
  await page.getByRole('button', { name: '查看教材来源：科学观察教材', exact: true }).click();
  const source = page.getByRole('dialog', { name: '教材来源', exact: true });
  await expect(source.locator('details[open]')).toHaveCount(0);
  await source.getByText('查看原文', { exact: true }).first().click();
  await expect(source.getByText('比较观察结果时，应保持相同观察时长。'.repeat(30), { exact: true })).toBeVisible();
  await expect(source.locator('details')).toHaveCount(2);
  await source.getByRole('button', { name: '关闭教材来源', exact: true }).click();
  await expect(page.locator('.katex').first()).toBeVisible();
  expect(fixture.posts).toHaveLength(2);
  await expect.poll(() => fixture.errors, { message: fixture.failedReads.join('\n') }).toEqual([]);
});

test('the player reads history again after a gateway interruption while keeping the typed question', async ({ page }) => {
  const fixture = await mountLecture(page);
  let reads = 0;
  await page.route('**/api/courses/*/lecture-chat?**', async route => {
    if (++reads < 3) return route.fulfill({ status: 502, body: 'Bad Gateway' });
    const sceneId = new URL(route.request().url()).searchParams.get('sceneId')!;
    return route.fulfill({ json: { thread: { id: 'archived', page: { sceneId, classroomId }, pageTitle: '科学观察',
      messages: [{ id: 'asked', requestId: 'completed', role: 'student', content: '先前的问题', createdAt: now, position: { actionIndex: 0 } },
        { id: 'previous', requestId: 'completed', role: 'assistant', content: '原来保存的回答。', createdAt: now, position: { actionIndex: 0 } }] },
      requests: [{ requestId: 'completed', status: 'COMPLETED' }], writable: true, pageFingerprint: 'fixture' } });
  });
  await page.reload();
  const draft = page.getByRole('textbox', { name: '向这页 PPT 提问', exact: true });
  await draft.fill('正在写的追问');
  const history = page.getByRole('button', { name: '查看本页问答记录', exact: true });
  await expect(history).toBeVisible({ timeout: 12_000 });
  await expect(draft).toHaveValue('正在写的追问');
  await history.click();
  await expect(page.getByText('原来保存的回答。', { exact: true })).toBeVisible();
  expect(fixture.posts).toHaveLength(0);
});

test('textbook icons preview on hover, pin for reading and close with Escape in the actual player', async ({ page }) => {
  const fixture = await mountLecture(page);
  await page.getByRole('textbox', { name: '向这页 PPT 提问', exact: true }).fill('为什么要记录观察时长？');
  await page.getByRole('button', { name: '发送问题', exact: true }).click();
  const trigger = page.getByRole('button', { name: '查看教材来源：科学观察教材', exact: true });
  const source = page.getByRole('dialog', { name: '教材来源', exact: true });
  await trigger.hover();
  await expect(source.getByText('科学观察教材', { exact: true })).toBeVisible();
  await expect(source.locator('details[open]')).toHaveCount(0);
  await source.getByText('观察方法', { exact: true }).hover();
  await expect(source).toBeVisible();
  await page.getByRole('link', { name: '返回课程空间', exact: true }).hover();
  await expect(source).toHaveCount(0);
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(source).toBeVisible();
  await expect(source.getByRole('button', { name: '关闭教材来源', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(source.locator('summary').first()).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(source.locator('details[open]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(source).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect.poll(() => fixture.errors, { message: fixture.failedReads.join('\n') }).toEqual([]);
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 568, height: 320 }]) {
  test.describe(`回答阅读位置 ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });
    test('follows streamed text until the student scrolls up and resumes from the jump control', async ({ page }) => {
      const fixture = await mountLecture(page, true);
      const input = page.getByRole('textbox', { name: '向这页 PPT 提问', exact: true });
      const reader = page.getByRole('log');
      const jump = page.getByRole('button', { name: '回到最新消息', exact: true });
      const stream = (operation: 'push' | 'finish', text = '') => page.evaluate(({ operation, text }) => {
        const controller = (window as typeof window & { __lectureReader: ReaderStream }).__lectureReader;
        if (operation === 'push') controller.push(text);
        else controller.finish();
      }, { operation, text });
      const position = () => reader.evaluate(element => ({
        scrollTop: element.scrollTop, height: element.clientHeight, scrollHeight: element.scrollHeight,
        gap: Math.max(0, element.scrollHeight - element.clientHeight - element.scrollTop),
      }));
      const atLatest = () => expect.poll(async () => (await position()).gap).toBeLessThan(2);
      const paragraph = '例如比较校园里两个地点的鸟类数量，每个地点都观察十分钟，记录日期、地点和数量，再比较所得结果。'.repeat(3) + '\n\n';
      await input.fill('请详细解释为什么观察时长要一致');
      await page.getByRole('button', { name: '发送问题', exact: true }).click();
      await expect.poll(() => page.evaluate(() => (window as typeof window & { __lectureReader: ReaderStream }).__lectureReader.ready())).toBe(true);
      await expect(reader.getByRole('status')).toHaveCount(1);
      await expect(reader.getByRole('status').locator('[data-ai-thinking-text]')).toHaveText('正在组织回答');
      await expect(input).toHaveAttribute('placeholder', '这页没听懂？随手问问');
      await expect(input).toBeDisabled();
      await stream('push', ' \n ');
      await expect(reader.getByRole('status')).toHaveCount(1);
      await expect(reader.locator('[data-answer-complete="false"]')).toHaveCount(0);
      await stream('push', '先从问题的核心解释：比较观察结果时，需要让观察时长保持一致。\n\n' + paragraph.repeat(3));
      await expect(reader.locator('[data-answer-complete="false"]')).toBeVisible();
      await expect(reader.getByRole('status')).toHaveCount(0);
      await atLatest();
      const initial = await position();
      expect(initial.scrollTop).toBeGreaterThan(0);
      for (let index = 0; index < 2; index++) {
        await stream('push', paragraph);
        await expect(reader.locator('[data-answer-complete="false"] p')).toHaveCount(index + 6);
        await atLatest();
      }
      expect((await position()).scrollHeight).toBeGreaterThan(initial.scrollHeight);

      // A small adjustment within three to four lines keeps following.
      await reader.hover();
      await page.mouse.wheel(0, -30);
      await page.waitForTimeout(150);
      await stream('push', paragraph);
      await atLatest();
      await expect(jump).toHaveCount(0);

      const beforeWheel = await position();
      await page.mouse.wheel(0, -240);
      await expect.poll(async () => (await position()).scrollTop).toBeLessThan(beforeWheel.scrollTop - 100);
      await page.waitForTimeout(150);
      const manual = await position();
      await expect(jump).toBeVisible();
      const readerBounds = (await reader.boundingBox())!;
      const jumpBounds = (await jump.boundingBox())!;
      expect(Math.abs(jumpBounds.x + jumpBounds.width / 2 - (readerBounds.x + readerBounds.width / 2))).toBeLessThan(3);
      expect(jumpBounds.y + jumpBounds.height).toBeLessThanOrEqual(Math.min(readerBounds.y + readerBounds.height, viewport.height) + 1);
      await stream('push', paragraph);
      await expect(reader.locator('[data-answer-complete="false"] p')).toHaveCount(9);
      expect(Math.abs((await position()).scrollTop - manual.scrollTop)).toBeLessThan(2);
      await stream('push', paragraph);
      await expect(reader.locator('[data-answer-complete="false"] p')).toHaveCount(10);
      expect(Math.abs((await position()).scrollTop - manual.scrollTop)).toBeLessThan(2);

      await jump.click();
      await atLatest();
      await expect(jump).toHaveCount(0);
      await stream('push', paragraph);
      await expect(reader.locator('[data-answer-complete="false"] p')).toHaveCount(11);
      await atLatest();

      // Replacing the streamed draft with the saved answer also leaves an
      // earlier reading position alone, then reopening returns to the latest.
      await reader.hover();
      await page.mouse.wheel(0, -240);
      await expect(jump).toBeVisible();
      await page.waitForTimeout(150);
      const beforeCompletion = await position();
      await stream('finish');
      await expect(reader.locator('[data-answer-complete="true"]')).toHaveCount(1);
      await expect(reader.getByRole('status')).toHaveCount(0);
      await expect(input).toBeEnabled();
      expect(Math.abs((await position()).scrollTop - beforeCompletion.scrollTop)).toBeLessThan(2);
      await expect(jump).toBeVisible();
      await jump.click();
      await atLatest();
      await page.getByRole('button', { name: '收起答疑', exact: true }).click();
      await page.getByRole('button', { name: /本页问答/ }).click();
      await atLatest();
      const inputBounds = (await input.boundingBox())!;
      expect(inputBounds.y + inputBounds.height).toBeLessThanOrEqual(viewport.height + 1);
      await expect.poll(() => fixture.errors, { message: fixture.failedReads.join('\n') }).toEqual([]);
    });
  });
}

test('typing cancels an already queued auto advance until explicit continue; quiz has no input', async ({ page }) => {
  const fixture = await mountLecture(page);
  await page.getByRole('button', { name: '继续讲解', exact: true }).click();
  await expect(page.getByText('即将播放下一页')).toBeVisible();
  await page.getByRole('textbox', { name: '向这页 PPT 提问', exact: true }).fill('等一下');
  await page.waitForTimeout(1800); // The 1.5s advance deadline must expire without switching.
  await expect(page.locator('[data-stage-host-mode="student"]')).toHaveAttribute('data-active-scene-id', 'page-1');
  await expect(page.getByText(/^关于：/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: '继续学习', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '继续讲解', exact: true }).click();
  await expect(page.locator('[data-stage-host-mode="student"]')).toHaveAttribute('data-active-scene-id', 'page-2');
  await page.getByRole('button', { name: /下一页/ }).click();
  await expect(page.getByRole('textbox', { name: '向这页 PPT 提问', exact: true })).toHaveCount(0);
  await expect.poll(() => fixture.errors, { message: fixture.failedReads.join('\n') }).toEqual([]);
});
