import { chromium, expect, test, type Page, type TestInfo } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { createServer, request as proxyRequest, type ServerResponse } from 'node:http';
import { SignJWT } from 'jose';
import { authCookieName, authTokenAudience } from '../src/lib/auth/deployment';
import { browserLearningEventReceipt } from '../scripts/lib/classroom-acceptance-action-receipts.mjs';

const timestamp = '2026-10-25T00:00:00.000Z';
const courseId = 'weak-network-fixture';
const classroomId = 'weak-network-classroom';
const studentId = 'weak-network-student';
const mediaPrefix = `/api/openmaic/classroom-media/${classroomId}/audio/`;

type AudioObservation = {
  id: number; event: string; at: number; src: string; pathname: string; currentTime: number;
  duration: number; bufferedEnd: number; paused: boolean; volume: number; errorCode: number | null;
};
declare global {
  interface Window {
    __weakAudio: { elements: HTMLAudioElement[]; observations: AudioObservation[] };
    __weakCacheFaultCalls: number;
  }
}

function narrationWav(durationSeconds = 8) {
  const sampleRate = 24_000;
  const samples = sampleRate * durationSeconds;
  const bytes = Buffer.alloc(44 + samples * 2);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(sampleRate, 24); bytes.writeUInt32LE(sampleRate * 2, 28);
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(samples * 2, 40);
  for (let index = 0; index < samples; index++) {
    bytes.writeInt16LE(Math.round(Math.sin(index / sampleRate * Math.PI * 440) * 300), 44 + index * 2);
  }
  return bytes;
}

type RecordedProgress = {
  requestId: string; courseId: string; studentId: string; classroomId: string;
  currentSceneIndex: number; totalScenes: number; completedScenes: string[];
};
type RecordedEvent = { id: string; idempotencyKey: string; courseId: string; studentId: string; type: string; sceneId?: string };

async function startFixture(upstreamUrl: string, initialMode: 'slow' | 'stalled' | 'fast', durationSeconds = 8, preparation = false, listenHost = '127.0.0.1') {
  const upstream = new URL(upstreamUrl);
  if (upstream.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(upstream.hostname)) {
    throw new Error('Weak-network acceptance requires a local HTTP application server');
  }
  const wav = narrationWav(durationSeconds);
  const etag = `"${createHash('sha256').update(wav).digest('base64url')}"`;
  const state = {
    mode: initialMode,
    unavailableUntil: 0,
    errors: [] as string[],
    preparationRequests: 0,
    classroomRequests: 0,
    progress: new Map<string, RecordedProgress>(),
    events: new Map<string, RecordedEvent>(),
    media: [] as { file: string; compact: boolean; range: string; ifNoneMatch?: string; ifRange?: string; status: number; startedAt: number; completedAt?: number; abortedAt?: number; bytes: number }[],
  };
  const activeMedia = new Set<ServerResponse>();
  const scenes = [{
    id: 'lecture', stageId: classroomId, outlineId: 'lecture', title: '观察与记录', type: 'slide', order: 0,
    audience: 'student', stageKey: 'ai-learning', generationPurpose: 'knowledge-teaching', ttsPolicy: 'target-duration',
    actions: [
      { id: 'first', type: 'speech', text: '先观察并完整记录证据，这是第一段讲解。', audioUrl: `${mediaPrefix}first.wav`, audioDurationSec: durationSeconds },
      { id: 'second', type: 'speech', text: '接着比较记录，这是第二段讲解。', audioUrl: `${mediaPrefix}second.wav`, audioDurationSec: durationSeconds },
    ],
    content: { type: 'slide', canvas: { id: 'weak-network-canvas', viewportSize: 1000, viewportRatio: 0.5625,
      theme: { backgroundColor: '#ffffff', themeColors: ['#16766d'], fontColor: '#29394f', fontName: 'Noto Sans SC' },
      background: { type: 'solid', color: '#ffffff' }, elements: [] } },
  }];
  const course = {
    id: courseId, version: 1, name: '校园共享网络音频验收', status: 'teaching', subject: '科学', grade: '初中', hours: 1,
    createdAt: timestamp, updatedAt: timestamp, currentStageIndex: 1, aiLearningClassroomId: classroomId,
    stages: [{ key: 'launch', label: '项目启动', view: 'simple-resource' }, { key: 'ai-learning', label: '知识讲授', view: 'ai-learning' }],
    students: [{ id: studentId, name: '弱网验收', joinedAt: timestamp, stageProgress: {} }],
    aiLearningProgress: { [studentId]: { classroomId, currentSceneIndex: 0, totalScenes: 1,
      completedScenes: [], completionModelVersion: 2, knowledgeLectureAttempts: [], lastActiveAt: timestamp } },
    content: { knowledgePoints: [], lessonOutline: [], pblOutline: '', evaluationPlan: { dimensions: [], overallRubric: '' } },
    resources: [], groups: [], submissions: [], activityLog: [], uiState: {},
  };
  const classroom = { success: true, classroom: { stage: { id: classroomId, name: course.name, createdAt: 1, updatedAt: 1 }, scenes } };
  const classroomEtag = `"${createHash('sha256').update(JSON.stringify(classroom)).digest('base64url')}"`;
  const mediaUrls = ['first.wav', 'second.wav'].map(file => `${mediaPrefix}${file}?audio=compact`);
  const manifest = {
    protocol: 1, studentId, courseId, classroomId, version: 'weak-network-fixture-v1',
    classroom: { url: `/api/openmaic/classroom?id=${classroomId}`, etag: classroomEtag, bytes: Buffer.byteLength(JSON.stringify(classroom)) },
    assets: mediaUrls.map(url => ({ url, kind: 'audio', bytes: wav.length, version: 'weak-network-audio-v1' })),
    sceneResources: [{ sceneId: 'lecture', urls: mediaUrls }],
  };
  const requestBody = async (request: AsyncIterable<Buffer | string>) => {
    const body: Buffer[] = [];
    for await (const chunk of request) body.push(Buffer.from(chunk));
    return Buffer.concat(body).toString('utf8');
  };
  const json = (response: ServerResponse, body: unknown, status = 200) => {
    response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify(body));
  };
  // A real same-origin HTTP stream preserves browser Range requests and cache.
  // Every business API is intercepted here, before any proxy forwarding.
  const server = createServer(async (request, response) => {
    const { pathname, searchParams } = new URL(request.url ?? '/', 'http://fixture');
    if (pathname === '/__cache-fixture__') {
      response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
      response.end('<!doctype html><title>Cache fault fixture</title>');
      return;
    }
    if (pathname.startsWith(mediaPrefix)) {
      if (Date.now() < state.unavailableUntil) {
        response.writeHead(503, { 'Cache-Control': 'no-store' });
        response.end();
        return;
      }
      const file = pathname.slice(mediaPrefix.length);
      const range = request.headers.range ?? '';
      const headers = { 'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, no-cache, must-revalidate', Vary: 'Cookie, Authorization', ETag: etag,
        'X-OpenPBL-Asset-Version': 'weak-network-audio-v1' };
      const record = { file, compact: searchParams.get('audio') === 'compact', range,
        ifNoneMatch: request.headers['if-none-match'], ifRange: request.headers['if-range'],
        status: 200, startedAt: Date.now(), bytes: 0 } as typeof state.media[number];
      state.media.push(record);
      if (request.headers['if-none-match']?.split(',').some(value => value.trim().replace(/^W\//, '') === etag)) {
        record.status = 304;
        record.completedAt = Date.now();
        response.writeHead(304, headers);
        response.end();
        return;
      }
      const match = request.headers['if-range'] && request.headers['if-range'] !== etag
        ? null : /^bytes=(\d+)-(\d*)$/.exec(range);
      const start = match ? Number(match[1]) : 0;
      const end = match?.[2] ? Math.min(Number(match[2]), wav.length - 1) : wav.length - 1;
      if (start > end || start >= wav.length) {
        response.writeHead(416, { 'Content-Range': `bytes */${wav.length}` });
        response.end();
        return;
      }
      record.status = match ? 206 : 200;
      response.writeHead(match ? 206 : 200, {
        ...headers, 'Content-Length': end - start + 1,
        ...(match ? { 'Content-Range': `bytes ${start}-${end}/${wav.length}` } : {}),
      });
      response.flushHeaders();
      activeMedia.add(response);
      const mode = state.mode;
      let offset = start;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const send = () => {
        if (response.destroyed) return;
        const next = Math.min(end + 1, offset + (mode === 'fast' ? wav.length : 16_384));
        response.write(wav.subarray(offset, next));
        record.bytes += next - offset;
        offset = next;
        if (offset > end) {
          record.completedAt = Date.now();
          response.end();
        } else timer = setTimeout(send, 250);
      };
      response.on('close', () => {
        activeMedia.delete(response);
        if (timer) clearTimeout(timer);
        if (!record.completedAt) record.abortedAt = Date.now();
      });
      if (mode !== 'stalled') send();
      return;
    }
    if (pathname.startsWith('/api/')) {
      if (pathname === '/api/auth/me') return json(response, { user: { id: studentId, role: 'student', displayName: '弱网验收' } });
      if (pathname === '/api/courses') return json(response, { courses: [course], hydrated: true, user: { role: 'student', name: '弱网验收' }, studentId, joinedCourseId: courseId });
      if (pathname === `/api/courses/${courseId}/state`) return json(response, { course, eventCursor: '0' });
      if (pathname.endsWith('/events')) return json(response, { events: [], nextCursor: '0', hasMore: false });
      if (pathname.endsWith('/presence')) return json(response, { members: [] });
      if (pathname.endsWith('/projection')) return json(response, { courseId, courseVersion: 1, projectionVersion: 0, resourceProjection: null, teacherResourceProjection: null });
      if (pathname === '/api/openmaic/classroom-preparation') {
        state.preparationRequests++;
        return preparation ? json(response, { success: true, manifest })
          : json(response, { success: false, error: 'PREPARATION_UNAVAILABLE' }, 403);
      }
      if (pathname === '/api/openmaic/classroom') {
        state.classroomRequests++;
        response.setHeader('ETag', classroomEtag);
        return json(response, classroom);
      }
      if (pathname === '/api/openmaic/progress') {
        if (request.method === 'POST') {
          const body = JSON.parse(await requestBody(request)) as RecordedProgress;
          if (!body.requestId || body.courseId !== courseId || body.studentId !== studentId || body.classroomId !== classroomId
            || body.currentSceneIndex !== 0 || body.totalScenes !== 1 || !Array.isArray(body.completedScenes)
            || body.completedScenes.some(id => id !== 'lecture')) {
            state.errors.push('Invalid progress request');
            return json(response, { error: 'INVALID_PROGRESS' }, 400);
          }
          const previous = state.progress.get(body.requestId);
          if (previous && JSON.stringify(previous) !== JSON.stringify(body)) {
            state.errors.push('Conflicting progress replay');
            return json(response, { error: 'IDEMPOTENCY_CONFLICT' }, 409);
          }
          state.progress.set(body.requestId, body);
          return json(response, { success: true, data: { progress: state.progress.get(body.requestId) } });
        }
        const latest = [...state.progress.values()].at(-1);
        return json(response, { success: true, data: { progress: latest ? { [studentId]: latest } : {} } });
      }
      if (pathname === '/api/knowledge-lecture/settings') return json(response, { settings: {} });
      if (pathname.endsWith('/lecture-chat')) return json(response, { thread: { id: 'weak-network-thread', messages: [] }, requests: [], writable: true });
      if (pathname === '/api/learning-events' && request.method === 'POST') {
        const raw = await requestBody(request);
        const receipt = browserLearningEventReceipt(raw, Date.now());
        if (receipt.status === 200) {
          const body = JSON.parse(raw) as { events: RecordedEvent[] };
          for (const event of body.events) {
            const previous = state.events.get(event.idempotencyKey);
            if (previous && JSON.stringify(previous) !== JSON.stringify(event)) {
              state.errors.push('Conflicting learning-event replay');
              return json(response, { error: 'LEARNING_EVENT_CONFLICT' }, 409);
            }
          }
          for (const event of body.events) state.events.set(event.idempotencyKey, event);
        } else state.errors.push(`Invalid learning-event batch: ${receipt.status}`);
        return json(response, receipt.body, receipt.status);
      }
      if (pathname.includes('learning-events') || pathname.includes('learning-analytics')) return json(response, { success: true });
      if (/provider|server-providers/.test(pathname)) return json(response, { providers: [], models: [], success: true });
      if (pathname.endsWith('/actions')) return json(response, { success: true, courseVersion: 1 });
      state.errors.push(`Missing fixture: ${request.method} ${pathname}`);
      return json(response, {}, 404);
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      state.errors.push(`Blocked non-API write: ${request.method} ${pathname}`);
      return json(response, {}, 405);
    }
    const proxied = proxyRequest(new URL(request.url ?? '/', upstream), {
      method: request.method, headers: { ...request.headers, host: upstream.host },
    }, incoming => {
      // Preserve the production CSP and encoded asset response unchanged.
      response.writeHead(incoming.statusCode ?? 502, incoming.headers);
      incoming.pipe(response);
    });
    proxied.on('error', error => {
      state.errors.push(`Application proxy: ${error.message}`);
      if (!response.headersSent) response.writeHead(502);
      response.end();
    });
    response.on('close', () => { if (!response.writableFinished) proxied.destroy(); });
    proxied.end();
  });
  server.on('upgrade', (_request, socket) => socket.destroy());
  await new Promise<void>(resolve => server.listen(0, listenHost, resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture port');
  return {
    baseURL: `http://${listenHost}:${address.port}`, state, mediaBytes: wav.length, manifest,
    disconnectFor(milliseconds: number) {
      state.unavailableUntil = Date.now() + milliseconds;
      for (const response of activeMedia) response.destroy();
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}

async function openClassroom(page: Page, baseURL: string, saveData = false) {
  const secret = (await readFile(process.env.OPENPBL_E2E_JWT_SECRET_FILE || process.env.LAYOUT_JWT_SECRET_FILE || 'deploy/secrets/jwt_secret.txt', 'utf8')).trim();
  const token = await new SignJWT({ role: 'student', sv: 1, userId: studentId, studentName: '弱网验收', displayName: '弱网验收', username: studentId })
    .setProtectedHeader({ alg: 'HS256' }).setSubject(studentId).setIssuer('openpbl').setAudience(authTokenAudience())
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
  await page.context().addCookies([{ name: authCookieName('student'), value: token, url: baseURL }]);
  await page.routeWebSocket('**/*', socket => socket.close());
  await page.addInitScript(({ saveData, studentId }) => {
    // The cleanup navigation to about:blank has no storage origin.
    if (location.protocol === 'about:') return;
    localStorage.setItem(`openpbl.learning-introduction.v1:${studentId}`, 'seen');
    localStorage.setItem('locale', 'zh-CN');
    if (saveData) Object.defineProperty(navigator, 'connection', { value: { saveData: true, effectiveType: '4g' } });
    const probe = { elements: [] as HTMLAudioElement[], observations: [] as AudioObservation[] };
    window.__weakAudio = probe;
    window.Audio = new Proxy(window.Audio, {
      construct(target, args) {
        const audio = Reflect.construct(target, args) as HTMLAudioElement;
        const id = probe.elements.push(audio) - 1;
        const observe = (event: string) => probe.observations.push({
          id, event, at: Date.now(), src: audio.currentSrc || audio.src,
          pathname: new URL(audio.currentSrc || audio.src || location.href).pathname, currentTime: audio.currentTime,
          duration: audio.duration, paused: audio.paused, volume: audio.volume, errorCode: audio.error?.code ?? null,
          bufferedEnd: audio.buffered.length ? audio.buffered.end(audio.buffered.length - 1) : 0,
        });
        for (const event of ['loadstart', 'progress', 'playing', 'timeupdate', 'waiting', 'pause', 'ended', 'error', 'emptied']) {
          audio.addEventListener(event, () => observe(event));
        }
        observe('created');
        return audio;
      },
    });
  }, { saveData, studentId });
  await page.goto(`${baseURL}/student/classroom/${courseId}`);
  await expect(page.getByRole('textbox', { name: '向这页 PPT 提问', exact: true })).toBeVisible();
  await page.evaluate(() => { performance.mark('classroom-interactive'); });
  await page.getByRole('button', { name: '继续讲解', exact: true }).click();
}

async function saveEvidence(page: Page, fixture: Awaited<ReturnType<typeof startFixture>>, testInfo: TestInfo) {
  const interactiveMs = await page.evaluate(() => performance.getEntriesByName('classroom-interactive')[0]?.startTime ?? null).catch(() => null);
  const observations = await page.evaluate(() => window.__weakAudio?.observations ?? []).catch(() => []);
  const evidencePath = testInfo.outputPath('real-http-audio-observations.json');
  await writeFile(evidencePath, JSON.stringify({ interactiveMs, media: fixture.state.media, errors: fixture.state.errors,
    preparationRequests: fixture.state.preparationRequests, classroomRequests: fixture.state.classroomRequests,
    progress: [...fixture.state.progress.values()], events: [...fixture.state.events.values()], observations }, null, 2));
  await testInfo.attach('real-http-audio-observations', {
    path: evidencePath, contentType: 'application/json',
  });
}


async function expectFallbackPlaybackAndWrites(page: Page, fixture: Awaited<ReturnType<typeof startFixture>>) {
  for (const file of ['first.wav', 'second.wav']) {
    await expect.poll(() => page.evaluate(name => window.__weakAudio.observations.some(item =>
      item.pathname.endsWith(`/${name}`) && item.event === 'timeupdate' && item.volume > 0.01 && item.currentTime > 0.1), file),
    { timeout: 10_000 }).toBe(true);
    expect(fixture.state.media.some(item => item.file === file && item.bytes > 0)).toBe(true);
  }
  await expect.poll(() => [...fixture.state.progress.values()].some(progress => progress.completedScenes.includes('lecture')),
    { timeout: 15_000 }).toBe(true);
  await expect.poll(() => [...fixture.state.events.values()].some(event => event.type === 'scene-complete' && event.sceneId === 'lecture'),
    { timeout: 15_000 }).toBe(true);
  expect([...fixture.state.events.values()].every(event => event.courseId === courseId && event.studentId === studentId)).toBe(true);
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage)
    .filter(key => key.startsWith('openpbl.learning-outbox.v1:')).length), { timeout: 10_000 }).toBe(0);
  expect(fixture.state.errors).toEqual([]);
}

test.describe('AI classroom on a shared slow connection', () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test.setTimeout(65_000);


  for (const fault of ['rejects', 'never settles'] as const) {
    test(`falls back to HTTP and uploads learning records when CacheStorage.open ${fault}`, async ({ page, baseURL }, testInfo) => {
      const fixture = await startFixture(baseURL!, 'fast', 4, true);
      try {
        // Fault only the optional browser cache. Native audio, HTTP, IndexedDB,
        // localStorage and the server's receipt handling all remain real.
        await page.addInitScript(mode => {
          if (location.protocol === 'about:') return;
          window.__weakCacheFaultCalls = 0;
          Object.defineProperty(CacheStorage.prototype, 'open', { configurable: true, value() {
            window.__weakCacheFaultCalls++;
            return mode === 'rejects'
              ? Promise.reject(new DOMException('Fixture cache unavailable', 'QuotaExceededError'))
              : new Promise<Cache>(() => {});
          } });
        }, fault);
        const enteredAt = Date.now();
        await openClassroom(page, fixture.baseURL);
        await expect.poll(() => page.evaluate(() => window.__weakCacheFaultCalls)).toBeGreaterThan(0);
        expect(fixture.state.preparationRequests).toBeGreaterThan(0);
        expect(fixture.state.classroomRequests).toBeGreaterThan(0);
        // A cache failure may not consume the classroom's 15-second read budget.
        expect(Date.now() - enteredAt).toBeLessThan(15_000);
        await expectFallbackPlaybackAndWrites(page, fixture);
      } finally {
        await saveEvidence(page, fixture, testInfo);
        await page.goto('about:blank');
        await fixture.close();
      }
    });
  }


  test('replaces a corrupt authorized classroom cache with HTTP and keeps uploading learning records', async ({ page, baseURL }, testInfo) => {
    const fixture = await startFixture(baseURL!, 'fast', 4, true);
    try {
      // Use real browser storage, with a valid fresh scope/ETag but damaged JSON.
      // No app is loaded on this same-origin setup document.
      await page.goto(`${fixture.baseURL}/__cache-fixture__`);
      await page.evaluate(async manifest => {
        const scope = { studentId: manifest.studentId, courseId: manifest.courseId, classroomId: manifest.classroomId, version: manifest.version };
        const cache = await caches.open(`openpbl-classroom-resources-v1:${JSON.stringify(Object.values(scope))}`);
        await cache.put('/__openpbl_local_classroom_metadata__', new Response(JSON.stringify({ scope, expiresAt: Date.now() + 60_000 }), {
          headers: { 'Content-Type': 'application/json' },
        }));
        const corrupted = '{"success":true,"classroom":'.padEnd(manifest.classroom.bytes, ' ');
        await cache.put(manifest.classroom.url, new Response(corrupted, {
          headers: { 'Content-Type': 'application/json', ETag: manifest.classroom.etag, 'Content-Length': String(manifest.classroom.bytes),
            'X-OpenPBL-Cached-At': String(Date.now()), 'X-Fixture-Corrupt': '1' },
        }));
      }, fixture.manifest);
      await page.addInitScript(() => {
        if (location.protocol === 'about:') return;
        window.__weakCacheFaultCalls = 0;
        const match = Cache.prototype.match;
        Cache.prototype.match = async function (...args) {
          const response = await match.apply(this, args);
          if (response?.headers.get('X-Fixture-Corrupt') === '1') window.__weakCacheFaultCalls++;
          return response;
        };
      });
      const enteredAt = Date.now();
      await openClassroom(page, fixture.baseURL);
      await expect.poll(() => page.evaluate(() => window.__weakCacheFaultCalls)).toBeGreaterThan(0);
      expect(fixture.state.classroomRequests).toBeGreaterThan(0);
      expect(Date.now() - enteredAt).toBeLessThan(15_000);
      await expectFallbackPlaybackAndWrites(page, fixture);
    } finally {
      await saveEvidence(page, fixture, testInfo);
      await page.goto('about:blank');
      await fixture.close();
    }
  });


  test('recovers from a real cached-audio decoder error through HTTP without a second Play click', async ({ page, baseURL }, testInfo) => {
    const fixture = await startFixture(baseURL!, 'fast', 4, true);
    try {
      await page.goto(`${fixture.baseURL}/__cache-fixture__`);
      await page.evaluate(async manifest => {
        const scope = { studentId: manifest.studentId, courseId: manifest.courseId, classroomId: manifest.classroomId, version: manifest.version };
        const cache = await caches.open(`openpbl-classroom-resources-v1:${JSON.stringify(Object.values(scope))}`);
        await cache.put('/__openpbl_local_classroom_metadata__', new Response(JSON.stringify({ scope, expiresAt: Date.now() + 60_000 }), {
          headers: { 'Content-Type': 'application/json' },
        }));
        const asset = manifest.assets[0];
        // Matching authorized version, TTL and byte count pass storage checks.
        // Actual undecodable bytes must fail the native browser media decoder.
        await cache.put(asset.url, new Response(new Uint8Array(asset.bytes), {
          headers: { 'Content-Type': 'audio/wav', 'Content-Length': String(asset.bytes),
            'X-OpenPBL-Asset-Version': asset.version, 'X-OpenPBL-Cached-At': String(Date.now()), 'X-Fixture-Corrupt': '1' },
        }));
      }, fixture.manifest);
      await page.addInitScript(() => {
        if (location.protocol === 'about:') return;
        window.__weakCacheFaultCalls = 0;
        const match = Cache.prototype.match;
        Cache.prototype.match = async function (...args) {
          const response = await match.apply(this, args);
          if (response?.headers.get('X-Fixture-Corrupt') === '1') window.__weakCacheFaultCalls++;
          return response;
        };
      });
      await openClassroom(page, fixture.baseURL);
      await expect.poll(() => page.evaluate(() => window.__weakAudio.observations.some(item =>
        item.src.startsWith('blob:') && item.event === 'error' && (item.errorCode === 3 || item.errorCode === 4))),
      { timeout: 8_000 }).toBe(true);
      expect(await page.evaluate(() => window.__weakCacheFaultCalls)).toBeGreaterThan(0);
      await expectFallbackPlaybackAndWrites(page, fixture);
      const decoderFailure = await page.evaluate(() => window.__weakAudio.observations.find(item =>
        item.src.startsWith('blob:') && item.event === 'error')!);
      const recovered = await page.evaluate(() => window.__weakAudio.observations.find(item =>
        item.pathname.endsWith('/first.wav') && item.event === 'timeupdate' && item.volume > 0.01 && item.currentTime > 0.1)!);
      expect(recovered.at).toBeGreaterThanOrEqual(decoderFailure.at);
      await expect(page.getByText(/语音加载超时|语音播放中断/).first()).toHaveCount(0);
    } finally {
      await saveEvidence(page, fixture, testInfo);
      await page.goto('about:blank');
      await fixture.close();
    }
  });


  test('streams before download completion and hands over the one buffered next element', async ({ page, baseURL }, testInfo) => {
    const fixture = await startFixture(baseURL!, 'slow');
    try {
      await openClassroom(page, fixture.baseURL);
      await expect.poll(() => page.evaluate(() => window.__weakAudio.observations.some(item =>
        item.pathname.endsWith('/first.wav') && item.event === 'timeupdate' && item.volume > 0.01 && item.currentTime > 0)),
      { timeout: 10_000 }).toBe(true);
      const firstAudible = await page.evaluate(() => window.__weakAudio.observations.find(item =>
        item.pathname.endsWith('/first.wav') && item.event === 'timeupdate' && item.volume > 0.01 && item.currentTime > 0)!);

      await expect.poll(() => fixture.state.media.filter(item => item.file === 'second.wav').length, { timeout: 10_000 }).toBe(1);
      const firstDownload = fixture.state.media.find(item => item.file === 'first.wav' && item.bytes === fixture.mediaBytes)!;
      expect(firstAudible.at).toBeLessThan(firstDownload.completedAt!);
      expect(firstAudible.bufferedEnd).toBeLessThan(firstAudible.duration);
      const nextRequest = fixture.state.media.find(item => item.file === 'second.wav')!;
      const beforeNext = await page.evaluate(at => window.__weakAudio.observations.filter(item =>
        item.pathname.endsWith('/first.wav') && item.at <= at && item.bufferedEnd >= item.duration - 0.05), nextRequest.startedAt);
      expect(beforeNext.length).toBeGreaterThan(0);
      const preloadId = await page.evaluate(() => window.__weakAudio.observations.find(item => item.pathname.endsWith('/second.wav'))!.id);
      await expect.poll(() => page.evaluate(() => window.__weakAudio.observations.some(item =>
        item.pathname.endsWith('/second.wav') && item.event === 'playing' && item.volume > 0.01)), { timeout: 15_000 }).toBe(true);
      const nextIds = await page.evaluate(() => [...new Set(window.__weakAudio.observations.filter(item => item.pathname.endsWith('/second.wav')).map(item => item.id))]);
      expect(nextIds).toEqual([preloadId]);
      expect(fixture.state.media.filter(item => item.file === 'second.wav')).toHaveLength(1);
      expect(fixture.state.media.every(item => item.compact)).toBe(true);
      expect(fixture.state.errors).toEqual([]);
      await page.getByRole('button', { name: '暂停讲解', exact: true }).click();
    } finally {
      await saveEvidence(page, fixture, testInfo);
      await page.goto('about:blank');
      await fixture.close();
    }
  });

  test('keeps a stalled speech retryable after bounded media and fallback waits', async ({ page, baseURL }, testInfo) => {
    const fixture = await startFixture(baseURL!, 'stalled');
    try {
      await openClassroom(page, fixture.baseURL);
      await expect(page.getByText(/语音加载超时/).first()).toBeVisible({ timeout: 35_000 });
      expect(fixture.state.media.filter(item => item.file === 'second.wav')).toHaveLength(0);
      expect(fixture.state.media.some(item => item.abortedAt)).toBe(true);
      await expect(page.getByRole('region', { name: '本课学习完成' })).toHaveCount(0);
      fixture.state.mode = 'fast';
      await page.getByRole('button', { name: '继续讲解', exact: true }).click();
      await expect.poll(() => page.evaluate(() => window.__weakAudio.observations.some(item =>
        item.pathname.endsWith('/first.wav') && item.event === 'timeupdate' && item.volume > 0.01 && item.currentTime > 0.1)),
      { timeout: 8_000 }).toBe(true);
      await expect(page.getByText('先观察并完整记录证据，这是第一段讲解。', { exact: true }).first()).toBeVisible();
      expect(fixture.state.errors).toEqual([]);
      await page.getByRole('button', { name: '暂停讲解', exact: true }).click();
    } finally {
      await saveEvidence(page, fixture, testInfo);
      await page.goto('about:blank');
      await fixture.close();
    }
  });

  test('continues the current narration after a real connection loss and short outage without a second Play click', async ({ page, baseURL }, testInfo) => {
    // A longer clip ensures bytes remain in flight when audible playback starts.
    const fixture = await startFixture(baseURL!, 'slow', 24);
    try {
      await openClassroom(page, fixture.baseURL, true);
      await expect.poll(() => page.evaluate(() => window.__weakAudio.elements.some(audio =>
        new URL(audio.src || location.href).pathname.endsWith('/first.wav') && audio.volume > 0.01 && audio.currentTime > 1)),
      { timeout: 10_000 }).toBe(true);
      const interruptedAt = await page.evaluate(() => window.__weakAudio.elements.find(audio =>
        new URL(audio.src || location.href).pathname.endsWith('/first.wav'))!.currentTime);
      const disconnectedAt = Date.now();
      fixture.disconnectFor(2_000);

      await expect.poll(() => page.evaluate(at => window.__weakAudio.observations.some(item =>
        item.pathname.endsWith('/first.wav') && item.event === 'error' && item.at >= at), disconnectedAt),
      { timeout: 8_000 }).toBe(true);
      await expect.poll(() => page.evaluate(({ at, position }) => window.__weakAudio.observations.some(item =>
        item.pathname.endsWith('/first.wav') && item.event === 'timeupdate' && item.at > at + 2_000
        && item.currentTime > position + 0.4 && item.volume > 0.01),
      { at: disconnectedAt, position: interruptedAt }), { timeout: 10_000 }).toBe(true);
      const resumed = await page.evaluate(at => window.__weakAudio.observations.find(item =>
        item.pathname.endsWith('/first.wav') && item.event === 'playing' && item.at > at + 2_000), disconnectedAt);
      expect(resumed).toBeDefined();
      expect(resumed!.currentTime).toBeGreaterThanOrEqual(interruptedAt - 0.15);
      expect(fixture.state.media.some(item => item.file === 'first.wav' && item.abortedAt)).toBe(true);
      await expect(page.getByText(/语音播放中断|语音缓冲超时/).first()).toHaveCount(0);
      expect(fixture.state.errors).toEqual([]);
      await page.getByRole('button', { name: '暂停讲解', exact: true }).click();
    } finally {
      await saveEvidence(page, fixture, testInfo);
      await page.goto('about:blank');
      await fixture.close();
    }
  });

  test('does not download the next clip with Save-Data enabled', async ({ page, baseURL }, testInfo) => {
    const fixture = await startFixture(baseURL!, 'fast');
    try {
      await openClassroom(page, fixture.baseURL, true);
      await expect.poll(() => page.evaluate(() => window.__weakAudio.observations.some(item =>
        item.pathname.endsWith('/first.wav') && item.event === 'timeupdate' && item.volume > 0.01 && item.currentTime > 1)),
      { timeout: 8_000 }).toBe(true);
      expect(fixture.state.media.filter(item => item.file === 'second.wav')).toHaveLength(0);
      expect(fixture.state.errors).toEqual([]);
      await page.getByRole('button', { name: '暂停讲解', exact: true }).click();
    } finally {
      await saveEvidence(page, fixture, testInfo);
      await page.goto('about:blank');
      await fixture.close();
    }
  });

  test('cancels a real speculative transfer when the student pauses', async ({ page, baseURL }, testInfo) => {
    const fixture = await startFixture(baseURL!, 'slow');
    try {
      await openClassroom(page, fixture.baseURL);
      await expect.poll(() => fixture.state.media.filter(item => item.file === 'second.wav').length,
        { timeout: 12_000 }).toBe(1);
      await page.getByRole('button', { name: '暂停讲解', exact: true }).click();
      await expect.poll(() => fixture.state.media.find(item => item.file === 'second.wav')?.abortedAt).toBeTruthy();
      expect(fixture.state.media.find(item => item.file === 'second.wav')?.completedAt).toBeUndefined();
      const playing = await page.evaluate(() => window.__weakAudio.elements.filter(audio => !audio.paused).length);
      expect(playing).toBe(0);
      await expect(page.getByRole('button', { name: '继续讲解', exact: true })).toBeVisible();
      expect(fixture.state.errors).toEqual([]);
    } finally {
      await saveEvidence(page, fixture, testInfo);
      await page.goto('about:blank');
      await fixture.close();
    }
  });
});


test.describe('Classroom on an ordinary campus HTTP origin', () => {
  // A real non-loopback IP preserves Chromium's ordinary HTTP security
  // classification. No secure-origin or web-security bypass is used.
  test.setTimeout(45_000);

  test('plays and uploads records without secure-context cache, crypto digest or locks', async ({ baseURL, browserName }, testInfo) => {
    test.skip(browserName !== 'chromium', 'This isolated browser fixture uses Chromium; audio regressions above run on all configured browsers.');
    const campusAddress = Object.values(networkInterfaces()).flat().find(address => address?.family === 'IPv4'
      && !address.internal && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(address.address))?.address;
    test.skip(!campusAddress, 'A real private non-loopback IPv4 interface is required for the HTTP campus-origin regression.');
    const fixture = await startFixture(baseURL!, 'fast', 4, true, campusAddress!);
    const campusBrowser = await chromium.launch({
      ...(process.env.PRELAUNCH_E2E_EXECUTABLE_PATH ? { executablePath: process.env.PRELAUNCH_E2E_EXECUTABLE_PATH } : {}),
      args: ['--no-proxy-server'],
    });
    const page = await campusBrowser.newPage({ viewport: { width: 1440, height: 900 } });
    const browserErrors: string[] = [];
    page.on('response', response => { if (response.status() >= 400) browserErrors.push(`${response.status()} ${response.url()}`); });
    page.on('pageerror', error => browserErrors.push(error.stack ?? error.message));
    page.on('console', message => { if (message.type() === 'error') browserErrors.push(message.text()); });
    page.on('requestfailed', request => browserErrors.push(`${request.method()} ${request.url()}: ${request.failure()?.errorText}`));
    const campusURL = new URL(fixture.baseURL);
    try {
      // Inspect the actual browser APIs before loading any application code.
      await page.goto(`${campusURL.origin}/__cache-fixture__`);
      const capabilities = await page.evaluate(() => ({
        origin: location.origin,
        isSecureContext: window.isSecureContext,
        cacheStorage: typeof window.caches,
        cryptoSubtle: typeof window.crypto?.subtle,
        locks: typeof navigator.locks,
      }));
      await testInfo.attach('ordinary-http-browser-capabilities', {
        body: JSON.stringify(capabilities, null, 2), contentType: 'application/json',
      });
      expect(capabilities).toEqual({ origin: campusURL.origin, isSecureContext: false,
        cacheStorage: 'undefined', cryptoSubtle: 'undefined', locks: 'undefined' });
      const enteredAt = Date.now();
      await openClassroom(page, campusURL.origin);
      expect(Date.now() - enteredAt).toBeLessThan(15_000);
      expect(fixture.state.classroomRequests).toBeGreaterThan(0);
      await expectFallbackPlaybackAndWrites(page, fixture);
      expect(fixture.state.preparationRequests).toBe(0);
    } finally {
      await saveEvidence(page, fixture, testInfo);
      await testInfo.attach('ordinary-http-browser-errors', {
        body: JSON.stringify({ url: page.url(), body: await page.locator('body').innerText(), browserErrors }, null, 2), contentType: 'application/json',
      });
      await page.goto('about:blank');
      await campusBrowser.close();
      await fixture.close();
    }
  });
});
