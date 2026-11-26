import { workspaceReminderFixture } from '../scripts/lib/workspace-reminder-fixture.mjs';
import { expect, test, type Locator } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { SignJWT } from 'jose';
import { animationManuscriptFingerprint } from '../src/lib/openmaic/teaching-animation/resource';
import type { TeachingAnimationResource } from '../src/lib/openmaic/teaching-animation/types';
import type { Scene } from '../src/lib/openmaic/types/stage';

const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL || 'http://localhost:3000';
const courseId = 'animation-surface-fixture';
const classroomId = 'animation-surface-classroom';
const finalMarker = 'FINAL_POSTER_MARKER';
const initialText = '先观察初始条件';
const futureText = '完成推演后的最终结论';
const timestamp = '2026-11-05T00:00:00.000Z';
test.use({ baseURL, serviceWorkers: 'block' });

function fixture() {
  const speech = { id: 'animation-speech', type: 'speech' as const,
    text: '先观察初始条件。接着开始推演。完成推演后的最终结论。讲解结束。',
    audioUrl: `/api/openmaic/classroom-media/${classroomId}/audio/held.wav`, audioDurationSec: 12 };
  const binding = (quote: string) => ({ speechId: speech.id, speechAnchor: { quote } });
  const initialPose = { layerId: 'condition', x: 120, y: 150 };
  const animation: TeachingAnimationResource = { kind: 'teaching-animation', version: 1, id: 'surface-animation',
    title: '完整页面动画', question: '如何从条件得到结论？', rationale: '观察完整推演', visualIdea: '条件保持，结论逐步出现',
    sourceBasis: ['合成教材：从条件推导结论'], manuscriptFingerprint: animationManuscriptFingerprint([speech]), width: 1280, height: 720,
    layers: [{ id: 'condition', kind: 'text', text: initialText, label: '初始条件', fontSize: 42, width: 900, height: 80 },
      { id: 'result', kind: 'text', text: futureText, label: '最终结论', fontSize: 42, width: 900, height: 80 }],
    beats: [{ id: 'initial', goal: '观察条件', explanation: '先看初始条件再推演', durationMs: 800,
      ...binding('接着开始推演'), keyframes: [{ at: 0, poses: [initialPose] }], poses: [initialPose] },
    { id: 'result', goal: '得到结论', explanation: '推演完成后才显示结论', durationMs: 800,
      ...binding(futureText), poses: [initialPose, { layerId: 'result', x: 120, y: 420 }] }], exit: binding('讲解结束') };
  const poster = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="562"><rect width="1000" height="562" fill="#ff00aa"/><text x="50" y="280" font-size="60" fill="white">${finalMarker}</text></svg>`)}`;
  const scene: Scene = { id: 'animation-page', outlineId: 'animation-page', stageId: classroomId, type: 'slide', order: 0,
    title: '互动白板整页讲解', stageKey: 'ai-learning', audience: 'student', generationPurpose: 'knowledge-teaching',
    teachingSurface: 'animation', ttsPolicy: 'target-duration',
    actions: [speech], teachingAnimations: [animation], content: { type: 'slide', canvas: {
      id: 'final-poster-canvas', viewportSize: 1000, viewportRatio: 0.5625,
      theme: { backgroundColor: '#ffffff', themeColors: ['#16766d'], fontColor: '#29394f', fontName: 'Noto Sans SC' },
      elements: [{ id: 'export-poster', type: 'image', src: poster, left: 0, top: 0, width: 1000, height: 562.5, rotate: 0, fixedRatio: true }],
    } } };
  const outline = { id: scene.id, type: 'slide', title: scene.title, description: '从条件推导结论', keyPoints: [initialText, futureText],
    order: 0, audience: 'student', stageKey: 'ai-learning', generationPurpose: 'knowledge-teaching' };
  const course = { id: courseId, version: 1, teacherId: 'animation-teacher', name: '互动白板页面回归', subject: '科学', grade: '初中',
    hours: 1, status: 'preparing', createdAt: timestamp, updatedAt: timestamp, aiLearningClassroomId: classroomId,
    stages: [{ key: 'ai-learning', label: '知识讲授', view: 'ai-learning' }], currentStageIndex: 0, students: [], resources: [], groups: [],
    content: { pblOutline: '', knowledgePoints: [], lessonOutline: [], evaluationPlan: { dimensions: [], overallRubric: '' },
      _openmaicClassroomId: classroomId, _openmaicSceneOutlines: [outline] } };
  return { course, classroom: { id: classroomId, stage: { id: classroomId, name: course.name, createdAt: 1, updatedAt: 1 }, scenes: [scene] } };
}

async function expectAnimationCoversPoster(host: Locator) {
  const player = host.locator('[data-teaching-animation="surface-animation"]');
  await expect(player).toBeVisible();
  await player.scrollIntoViewIfNeeded();
  await expect(player.getByText(initialText, { exact: true })).toBeVisible();
  await expect(player.locator('[data-animation-layer="result"]')).toHaveCount(0);
  await expect(player).toHaveAttribute('data-animation-progress', '0');
  const coverage = await host.evaluate((element) => {
    const player = element.querySelector('[data-teaching-animation="surface-animation"]')!;
    const surface = player.closest('[data-teaching-animation-layer]') ?? player;
    const canvas = element.querySelector('[class~="group/canvas"] > div > div')!;
    const bounds = canvas.getBoundingClientRect(), cover = surface.getBoundingClientRect();
    // The teacher's fixed navigation and publication bar can cover part of
    // the scrolled mobile preview. Probe only its actually visible viewport
    // intersection, while retaining the full-canvas surface coverage check.
    const navigation = document.querySelector('header')?.getBoundingClientRect();
    const publication = document.querySelector('.pbl-safe-bottom.fixed')?.getBoundingClientRect();
    const visible = { left: Math.max(0, bounds.left), right: Math.min(innerWidth, bounds.right),
      top: Math.max(0, bounds.top, navigation?.bottom ?? 0),
      bottom: Math.min(innerHeight, bounds.bottom, publication?.top ?? innerHeight) };
    const samples = [[0.15, 0.25], [0.85, 0.25], [0.15, 0.75], [0.85, 0.75]];
    return { width: bounds.width, height: bounds.height,
      visibleWidth: visible.right - visible.left, visibleHeight: visible.bottom - visible.top,
      covers: cover.left <= bounds.left + 2 && cover.top <= bounds.top + 2
        && cover.right >= bounds.right - 2 && cover.bottom >= bounds.bottom - 2,
      foreground: samples.map(([x, y]) => surface.contains(document.elementFromPoint(
        visible.left + (visible.right - visible.left) * x, visible.top + (visible.bottom - visible.top) * y))) };
  });
  expect(coverage.width).toBeGreaterThan(100);
  expect(coverage.height).toBeGreaterThan(100);
  expect(coverage.visibleWidth).toBeGreaterThan(100);
  expect(coverage.visibleHeight).toBeGreaterThan(40);
  expect(coverage.covers).toBe(true);
  expect(coverage.foreground.every(Boolean)).toBe(true);
}

for (const width of [1280, 390]) test(`keeps the final export poster covered before the animation starts (${width}px)`, async ({ page }, info) => {
  const { course, classroom } = fixture();
  const unexpected: string[] = [], errors: string[] = [];
  const secretFile = process.env.OPENPBL_E2E_JWT_SECRET_FILE || process.env.LAYOUT_JWT_SECRET_FILE;
  const secret = secretFile ? (await readFile(secretFile, 'utf8')).trim()
    : process.env.JWT_SECRET || (await readFile('deploy/secrets/jwt_secret.txt', 'utf8')).trim();
  const token = await new SignJWT({ role: 'teacher', sv: 1, username: 'animation-teacher', displayName: '动画回归教师' })
    .setProtectedHeader({ alg: 'HS256' }).setSubject('animation-teacher').setIssuer('openpbl').setAudience('openpbl-app')
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
  await page.context().addCookies([{ name: 'openpbl_teacher', value: token, url: baseURL }]);
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.addInitScript(() => localStorage.setItem('locale', 'zh-CN'));
  await page.routeWebSocket((url) => !url.pathname.includes('_next'), (socket) => socket.onMessage(() => undefined));
  page.on('pageerror', error => errors.push(error.message));
  let releaseAudio!: () => void, audioRequests = 0;
  const heldAudio = new Promise<void>(resolve => { releaseAudio = resolve; });
  await page.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path.endsWith('/audio/held.wav')) { audioRequests++; await heldAudio; await route.abort().catch(() => {}); return; }
    if (request.method() === 'GET' && path === workspaceReminderFixture.path) return json(workspaceReminderFixture.empty);
    if (path === '/api/auth/me') return json({ user: { id: 'animation-teacher', role: 'teacher', name: '动画回归教师' } });
    if (path === '/api/courses') return json({ courses: [course], user: { role: 'teacher', name: '动画回归教师' }, hydrated: true, updatedAt: timestamp });
    if (path.endsWith('/state')) return json({ course, eventCursor: '0' });
    if (path.endsWith('/events')) return json({ events: [], nextCursor: '0', hasMore: false, courseVersion: 1 });
    if (path.endsWith('/presence')) return json({ members: [], degraded: false });
    if (path.endsWith('/resource-repair')) return json({ issues: [] });
    if (path.endsWith('/generation')) return json({ backgroundEnabled: false, job: null });
    if (path.endsWith('/design-workspace')) return json({ publication: { latestVersion: 1, publishedVersion: null, draftVersion: 1 } });
    if (path.endsWith('/quality-review')) return json({ required: false, classroom, quality: null, renderReview: null });
    if (path === '/api/openmaic/classroom') return json({ success: true, classroom });
    if (path === '/api/openmaic/progress') return json({ data: { progress: {} } });
    if (path === '/api/knowledge-lecture/settings') return json({ settings: {} });
    if (path.endsWith('/lecture-chat')) return json({ thread: { id: 'animation-chat', messages: [] }, requests: [], writable: true });
    if (/provider|server-providers/.test(path)) return json({ providers: [], models: [], success: true });
    unexpected.push(`${request.method()} ${path}`);
    return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
  });
  try {
    await page.goto(`/teacher/prepare/${courseId}/preview?view=content&stage=ai-learning&sceneId=animation-page`);
    const host = page.locator('[data-stage-host-mode="teacher-preview"]');
    await expectAnimationCoversPoster(host);
    await page.screenshot({ path: info.outputPath('initial-frame.png') });
    await host.getByRole('button', { name: '继续讲解', exact: true }).click();
    await expect(host.locator('[data-teaching-animation-layer="live"]')).toBeVisible();
    await expect.poll(() => audioRequests).toBeGreaterThan(0);
    await expectAnimationCoversPoster(host);
    await host.getByRole('button', { name: '收起教学动画', exact: true }).click();
    await expect(host.locator('[data-teaching-animation-layer]')).toHaveCount(0);
    const poster = host.locator(`img[src*="${finalMarker}"]`);
    await expect(poster).toBeVisible();
    await expect.poll(() => poster.evaluate(image => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0)).toBe(true);
    expect(errors).toEqual([]);
    expect(unexpected).toEqual([]);
  } finally { releaseAudio(); }
});

/** Complete PCM audio exercises Chromium's real media clock and seek events;
 * neither synthesis nor an artificial playback/store clock is involved. */
function mixedSilentWav(seconds: number): Buffer {
  const sampleRate = 8_000, bytes = seconds * sampleRate * 2;
  const wav = Buffer.alloc(44 + bytes);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + bytes, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24); wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(bytes, 40);
  return wav;
}

function mixedFixture() {
  const result = fixture();
  const sentences = ['先看课件中的比较条件。', '现在切入白板展示推演。', '继续在白板得到推演结果。', '返回课件观察结果图。', '本页讲解结束。'];
  const boundaries = [0, 3000, 6000, 9000, 13000, 15000];
  let char = 0;
  const speech = { id: 'mixed-speech', type: 'speech' as const, text: sentences.join(''),
    audioUrl: `/api/openmaic/classroom-media/${classroomId}/audio/mixed.wav`, audioDurationSec: 15,
    speechAlignment: { version: 'synthetic-mixed-v1', status: 'aligned' as const, textHash: 'fixture-text', audioHash: 'fixture-audio',
      spans: sentences.map((text, index) => { const startChar = char; char += text.length;
        return { text, startChar, endChar: char, startMs: boundaries[index], endMs: boundaries[index + 1] }; }) } };
  const binding = (index: number) => ({ speechId: speech.id, speechAnchor: { quote: sentences[index] } });
  const animation = result.classroom.scenes[0].teachingAnimations![0];
  animation.id = 'mixed-animation'; animation.manuscriptFingerprint = animationManuscriptFingerprint([speech]);
  animation.beats[0] = { ...animation.beats[0], ...binding(1) };
  animation.beats[1] = { ...animation.beats[1], ...binding(2) };
  animation.exit = binding(3);
  const scene = result.classroom.scenes[0];
  scene.teachingSurface = 'mixed'; scene.title = '混合PPT与白板讲解';
  scene.actions = [{ id: 'mixed-spotlight', type: 'spotlight', elementId: 'comparison-conditions',
    ...binding(0), endSpeechAnchor: { quote: sentences[0] }, speechOffsetMs: 0, endSpeechOffsetMs: 3000 },
  { id: 'mixed-laser', type: 'laser', elementId: 'comparison-result', ...binding(3),
    endSpeechAnchor: { quote: sentences[3] }, speechOffsetMs: 9000, endSpeechOffsetMs: 13000, duration: 4000 }, speech];
  if (scene.content.type !== 'slide') throw new Error('Mixed fixture requires a slide');
  scene.content.canvas.elements = [{ id: 'comparison-conditions', type: 'text', left: 80, top: 90, width: 840, height: 120, rotate: 0,
    content: '<p style="font-size:38px">比较条件：相同观察时长，记录日期和数量</p>', defaultFontName: 'Noto Sans SC', defaultColor: '#29394f' },
  { id: 'comparison-result', type: 'image', left: 120, top: 280, width: 760, height: 200, rotate: 0, fixedRatio: true,
    src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="760" height="200"><rect x="0" y="0" width="760" height="200" rx="20" fill="#e0f2fe"/><circle cx="180" cy="100" r="50" fill="#16766d"/><path d="M300 100 H590" stroke="#29394f" stroke-width="8"/><path d="M560 70 L590 100 L560 130" fill="none" stroke="#29394f" stroke-width="8"/></svg>')}` }];
  return result;
}

test('restores PPT spotlight and laser around a mixed whiteboard segment, including pause and reverse seek', async ({ page }, info) => {
  const { course, classroom } = mixedFixture();
  const errors: string[] = [], unexpected: string[] = [], evidence: unknown[] = [];
  const secretFile = process.env.OPENPBL_E2E_JWT_SECRET_FILE || process.env.LAYOUT_JWT_SECRET_FILE;
  const secret = secretFile ? (await readFile(secretFile, 'utf8')).trim()
    : process.env.JWT_SECRET || (await readFile('deploy/secrets/jwt_secret.txt', 'utf8')).trim();
  const token = await new SignJWT({ role: 'teacher', sv: 1, username: 'animation-teacher', displayName: '动画回归教师' })
    .setProtectedHeader({ alg: 'HS256' }).setSubject('animation-teacher').setIssuer('openpbl').setAudience('openpbl-app')
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
  await page.context().addCookies([{ name: 'openpbl_teacher', value: token, url: baseURL }]);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.addInitScript(() => {
    localStorage.setItem('locale', 'zh-CN');
    const NativeAudio = window.Audio, observed: HTMLAudioElement[] = [];
    const InstrumentedAudio = function (src?: string) { const audio = new NativeAudio(src); observed.push(audio); return audio; };
    InstrumentedAudio.prototype = NativeAudio.prototype; Object.setPrototypeOf(InstrumentedAudio, NativeAudio);
    window.Audio = InstrumentedAudio as unknown as typeof Audio;
    (window as typeof window & { __mixedAnimationAudio: HTMLAudioElement[] }).__mixedAnimationAudio = observed;
  });
  await page.routeWebSocket((url) => !url.pathname.includes('_next'), (socket) => socket.onMessage(() => undefined));
  page.on('pageerror', error => errors.push(error.message));
  const wav = mixedSilentWav(15);
  await page.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path.endsWith('/audio/mixed.wav')) return route.fulfill({ status: 200, contentType: 'audio/wav', body: wav,
      headers: { 'Content-Length': String(wav.length), 'Accept-Ranges': 'bytes' } });
    if (request.method() === 'GET' && path === workspaceReminderFixture.path) return json(workspaceReminderFixture.empty);
    if (path === '/api/auth/me') return json({ user: { id: 'animation-teacher', role: 'teacher', name: '动画回归教师' } });
    if (path === '/api/courses') return json({ courses: [course], user: { role: 'teacher', name: '动画回归教师' }, hydrated: true, updatedAt: timestamp });
    if (path.endsWith('/state')) return json({ course, eventCursor: '0' });
    if (path.endsWith('/events')) return json({ events: [], nextCursor: '0', hasMore: false, courseVersion: 1 });
    if (path.endsWith('/presence')) return json({ members: [], degraded: false });
    if (path.endsWith('/resource-repair')) return json({ issues: [] });
    if (path.endsWith('/generation')) return json({ backgroundEnabled: false, job: null });
    if (path.endsWith('/design-workspace')) return json({ publication: { latestVersion: 1, publishedVersion: null, draftVersion: 1 } });
    if (path.endsWith('/quality-review')) return json({ required: false, classroom, quality: null, renderReview: null });
    if (path === '/api/openmaic/classroom') return json({ success: true, classroom });
    if (path === '/api/openmaic/progress') return json({ data: { progress: {} } });
    if (path === '/api/knowledge-lecture/settings') return json({ settings: {} });
    if (path.endsWith('/lecture-chat')) return json({ thread: { id: 'animation-chat', messages: [] }, requests: [], writable: true });
    if (/provider|server-providers/.test(path)) return json({ providers: [], models: [], success: true });
    unexpected.push(`${request.method()} ${path}`);
    return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
  });
  const record = async (label: string) => evidence.push(await page.evaluate((label) => ({ label,
    audio: (window as typeof window & { __mixedAnimationAudio: HTMLAudioElement[] }).__mixedAnimationAudio.map(audio => ({
      time: audio.currentTime, duration: audio.duration, paused: audio.paused, readyState: audio.readyState, error: audio.error?.code })),
    cues: [...document.querySelectorAll('[data-visual-cue]')].map(element => ({ kind: element.getAttribute('data-visual-cue'),
      target: element.getAttribute('data-visual-target-id'), opacity: getComputedStyle(element).opacity,
      bounds: element.getBoundingClientRect().toJSON() })),
    boards: [...document.querySelectorAll('[data-teaching-animation-layer]')].map(element => element.getAttribute('data-teaching-animation-layer')),
  }), label));
  const seek = async (seconds: number) => page.evaluate((seconds) => {
    const audio = (window as typeof window & { __mixedAnimationAudio: HTMLAudioElement[] }).__mixedAnimationAudio
      .filter(audio => Number.isFinite(audio.duration) && audio.duration > 0).at(-1);
    if (!audio) throw new Error('Real speech audio unavailable');
    audio.currentTime = seconds;
  }, seconds);
  try {
    await page.goto(`/teacher/prepare/${courseId}/preview?view=content&stage=ai-learning&sceneId=animation-page`);
    const host = page.locator('[data-stage-host-mode="teacher-preview"]');
    const spotlight = host.locator('[data-visual-cue="spotlight"]'), laser = host.locator('[data-visual-cue="laser"]');
    const board = host.locator('[data-teaching-animation-layer="live"]');
    await expect(host.getByText('比较条件：相同观察时长，记录日期和数量', { exact: true })).toBeVisible();
    await expect(board).toHaveCount(0);
    await host.getByRole('button', { name: '继续讲解', exact: true }).click();
    await expect(spotlight).toBeVisible(); await expect(spotlight).toHaveAttribute('data-visual-target-id', 'comparison-conditions');
    await expect(spotlight).toHaveCSS('opacity', '1'); await record('ppt-spotlight-playing');
    await page.screenshot({ path: info.outputPath('mixed-before-board.png') });
    await host.getByRole('button', { name: '暂停讲解', exact: true }).click();
    await expect(spotlight).toBeHidden(); await record('ppt-spotlight-hidden-while-paused');
    await host.getByRole('button', { name: '继续讲解', exact: true }).click();
    await expect(spotlight).toBeVisible(); await expect(spotlight).toHaveCSS('opacity', '1');
    await seek(4.2);
    await expect(board).toBeVisible(); await expect(spotlight).toBeHidden(); await expect(laser).toBeHidden();
    await record('whiteboard-with-ppt-cues-hidden'); await page.screenshot({ path: info.outputPath('mixed-board.png') });
    await seek(9.5);
    await expect(board).toHaveCount(0); await expect(laser).toBeVisible(); await expect(spotlight).toBeHidden();
    await expect(laser).toHaveCSS('opacity', '1'); await record('ppt-laser-playing-after-board');
    await page.screenshot({ path: info.outputPath('mixed-after-board.png') });
    await host.getByRole('button', { name: '暂停讲解', exact: true }).click();
    await expect(laser).toBeHidden(); await record('ppt-laser-hidden-while-paused');
    await host.getByRole('button', { name: '继续讲解', exact: true }).click();
    await expect(laser).toBeVisible(); await expect(laser).toHaveCSS('opacity', '1');
    await seek(1.0);
    await expect(spotlight).toBeVisible(); await expect(laser).toBeHidden(); await expect(board).toHaveCount(0);
    await record('ppt-spotlight-restored-on-reverse-seek');
    expect(errors).toEqual([]); expect(unexpected).toEqual([]);
  } finally {
    await record('final').catch(() => undefined);
    await writeFile(info.outputPath('mixed-state.json'), JSON.stringify({ errors, unexpected, evidence }, null, 2));
  }
});
