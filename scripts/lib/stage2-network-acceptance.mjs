/** Real isolated classroom traffic over one shared link. This is a synthetic
 * campus-link scenario, not proof about physical computers or campus Wi-Fi.
 * Called by verify-prelaunch-functional.mjs with PRELAUNCH_STAGE2_NETWORK=1,
 * PRELAUNCH_WEBSOCKET=1, STAGE2_NETWORK_INGRESS=nginx and an explicit saved
 * STAGE2_NETWORK_CLASSROOM_SOURCE. Run the default `cold` scenario and separate
 * STAGE2_NETWORK_SCENARIO=prepared|progressive against the same immutable build.
 * recovery with STAGE2_NETWORK_STUDENTS=2 checks real quiz ACK/auth/cache cleanup
 * in one Chrome and one Edge, without repeating the full capacity scenario. This
 * observes the real application's queue; it never writes test bytes to caches. */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { hash } from '@node-rs/argon2';
import { chromium, expect } from '@playwright/test';
import { createCapacityAudioSink } from '../capacity-audio-sink.mjs';
import { capacityBrowserEnvironment } from '../capacity-network.mjs';
import { inspectBrowserIdentity } from './prelaunch-browser.mjs';
import { inspectCompletionLearningQueue } from './completion-review-delivery.mjs';
import { assertStage2CompactAudioWire, assertStage2PreparationRanges, dismissStage2Toasts, inspectStage2PreparedCache, stage2LoginResponseEvidence, stage2PreparedTargets, stage2ProgressiveReadEvidence, stage2ResourceCategory, stage2WireSummary } from './stage2-network-contract.mjs';
import * as classroomStorage from '../../src/lib/openmaic/server/classroom-storage.ts';

const { normalizePersistedClassroom } = classroomStorage.default ?? classroomStorage;

const seconds = 18;
export function stage2PcmFixture() {
  const rate = 24000; const samples = rate * seconds; const bytes = Buffer.alloc(44 + samples * 2);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 2, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) bytes.writeInt16LE(Math.round(Math.sin(i * 2 * Math.PI * 220 / rate) * 1800), 44 + i * 2);
  return bytes;
}
function observeAudio() {
  const NativeAudio = window.Audio; const entries = [];
  window.__stage2NetworkInitialCaches = typeof caches === 'undefined' ? Promise.resolve({ supported: false, names: [] })
    : caches.keys().then(names => ({ supported: true, names, atEpochMs: Date.now() }));
  function ObservedAudio(...args) {
    const audio = new NativeAudio(...args); const events = [];
    entries.push({ audio, events });
    for (const type of ['playing', 'waiting', 'stalled', 'ended', 'error', 'pause']) audio.addEventListener(type, () => events.push({ type, atEpochMs: Date.now(), currentTime: audio.currentTime, source: audio.currentSrc || audio.src }));
    return audio;
  }
  ObservedAudio.prototype = NativeAudio.prototype; Object.setPrototypeOf(ObservedAudio, NativeAudio); window.Audio = ObservedAudio;
  window.__stage2NetworkAudio = () => entries.map(({ audio, events }) => ({ source: audio.currentSrc || audio.src,
    currentTime: audio.currentTime, duration: Number.isFinite(audio.duration) ? audio.duration : null,
    ended: audio.ended, paused: audio.paused, error: audio.error?.message, events }));
}
async function settle(work) {
  const outcomes = await Promise.allSettled(work);
  const failures = outcomes.filter(x => x.status === 'rejected');
  if (failures.length) throw new AggregateError(failures.map(x => x.reason), `${failures.length} operations failed: ${failures[0].reason.message}`);
  return outcomes.map(x => x.value);
}
const distribution = values => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const at = q => sorted.length ? sorted[Math.ceil(sorted.length * q) - 1] : null;
  return { count: sorted.length, p50Ms: at(.5), p95Ms: at(.95), maxMs: at(1) };
};
export async function runStage2NetworkAcceptance({ root, origin, env, output, db, password, buildId, request, record, proxy }) {
  const count = Number(process.env.STAGE2_NETWORK_STUDENTS || 30);
  const scenario = process.env.STAGE2_NETWORK_SCENARIO || 'cold';
  assert.ok(['cold', 'prepared', 'progressive', 'recovery'].includes(scenario), 'STAGE2_NETWORK_SCENARIO must be cold, prepared, progressive or recovery');
  const prepared = scenario !== 'cold';
  const progressive = scenario === 'progressive';
  const recovery = scenario === 'recovery';
  const campus = process.env.STAGE2_NETWORK_PROFILE === 'campus';
  assert.ok(Number.isInteger(count) && count >= 2 && count <= 40);
  if (recovery) assert.equal(count, 2, 'Focused recovery uses one real Chrome and one real Edge context');
  const runId = `stage2-network-${randomUUID()}`;
  const report = { runId, buildId, scenario, status: 'running', students: count, startedAtEpochMs: Date.now(), checks: [], failures: [],
    topology: proxy.evidence ? `One shared TLS/TCP downlink before real Nginx TLS/HTTP2/gzip, then ${proxy.evidence.diagnosticHop ? 'the explicit diagnostic HTTP proxy and ' : ''}the disposable application` : 'One loopback HTTP/1 proxy and one global FIFO packet/downlink token bucket for all browser contexts; independent private audio sinks',
    limitations: [`Synthetic shared link; not physical PCs, campus Wi-Fi or actual campus NAT proof.${proxy.evidence ? '' : ' This variant uses HTTP/1 without TLS or production Nginx gzip.'}`,
      'Buffered playback across the outage does not prove recovery from an in-flight truncated audio response; that has a separate browser regression.'],
    gates: { projectionDeadlineMs: 750, readP95Ms: 1000, firstPlayMs: 8000 }, traffic: [], browserErrors: [],
    mediaWire: [], wireResources: [], failedWireResources: [], audio: [], manifests: [], network: await proxy.networkSnapshot() };
  if (campus) report.webSockets = [];
  if (recovery) report.limitations.push('Focused two-browser recovery regression only; does not replace the preserved 30-student capacity, playback or 180-second preparation results.');
  const file = path.join(output, 'stage2-network.json');
  const browsers = []; const contexts = []; const sinks = []; const students = []; const collectors = []; const pendingResources = [];
  let phase = 'setup'; let saveFlight = Promise.resolve();
  const save = () => { saveFlight = saveFlight.then(() => writeFile(file, JSON.stringify(report, null, 2), { mode: 0o600 })); return saveFlight; };
  const check = async (name, operation) => {
    try { const detail = await operation(); report.checks.push({ name, status: 'passed', detail }); record(`stage2-network-${name}`, '通过', detail, 'browser-real-backend'); return detail; }
    catch (error) { report.failures.push({ name, message: error.message }); report.checks.push({ name, status: 'failed', message: error.message }); record(`stage2-network-${name}`, '失败', error.message, 'browser-real-backend'); return null; }
    finally { await save(); }
  };
  const audio = async student => (await Promise.all(student.page.frames().map(frame => frame.evaluate(() => window.__stage2NetworkAudio?.() ?? []).catch(() => [])))).flat();
  const summarizeTraffic = () => {
    const fault = r => report.outage && r.startedAtEpochMs <= report.outage.restoredAtEpochMs && r.finishedAtEpochMs >= report.outage.startedAtEpochMs;
    const measured = report.traffic.filter(r => r.phase !== 'setup' && (!report.performanceEndAtEpochMs || r.startedAtEpochMs <= report.performanceEndAtEpochMs));
    const projection = measured.filter(r => r.path.endsWith('/projection'));
    report.latency = { measuredThroughEpochMs: report.performanceEndAtEpochMs ?? null, projection750: { all: distribution(projection.map(r => r.elapsedMs)), allFailures: projection.filter(r => !r.status || r.status >= 400 || r.elapsedMs > 750),
      outsideInjectedOutageFailures: projection.filter(r => !fault(r) && (!r.status || r.status >= 400 || r.elapsedMs > 750)) },
      reads: distribution(measured.filter(r => r.method === 'GET' && r.path.startsWith('/api/') && !r.path.includes('/classroom-media/')).map(r => r.elapsedMs)) };
    report.outstandingResources = pendingResources.flatMap(snapshot => snapshot());
    report.wireSummary = stage2WireSummary(report);
  };
  const latencyGate = () => check('unchanged-read-and-projection-gates', async () => {
    summarizeTraffic();
    assert.equal(report.latency.projection750.outsideInjectedOutageFailures.length, 0, 'Projection requests failed/exceeded 750ms outside the injected outage');
    assert.ok(Number.isFinite(report.latency.reads.p95Ms) && report.latency.reads.p95Ms <= 1000, `Read P95 exceeded 1s or was not measured: ${report.latency.reads.p95Ms}ms`);
    return report.latency;
  });
  const watch = async (context, page, client) => {
    const requests = new WeakMap();
    context.on('request', r => requests.set(r, { startedAtEpochMs: Date.now(), phase }));
    context.on('requestfinished', r => {
      const task = (async () => {
        const begun = requests.get(r); if (!begun) return;
        const url = new URL(r.url()); if (url.origin !== origin) return;
        const response = await r.response(); const timing = r.timing(); const headers = response.headers(); const sent = r.headers();
        report.traffic.push({ client, ...begun, finishedAtEpochMs: Date.now(), method: r.method(), path: url.pathname,
          query: url.search, prepare: sent['x-openpbl-prepare'] ?? null, range: sent.range ?? null,
          compact: url.searchParams.get('audio') === 'compact', status: response.status(), elapsedMs: timing.responseEnd,
          browserTiming: timing, serverTiming: headers['server-timing'] ?? null, mimeType: headers['content-type'] ?? null,
          contentRange: headers['content-range'] ?? null, etag: headers.etag ?? null, assetVersion: headers['x-openpbl-asset-version'] ?? null });
      })(); collectors.push(task); task.catch(error => report.failures.push({ name: 'traffic-collector', message: error.message }));
    });
    context.on('requestfailed', r => {
      const begun = requests.get(r); if (!begun) return;
      const url = new URL(r.url()); if (url.origin !== origin) return;
      report.traffic.push({ client, ...begun, finishedAtEpochMs: Date.now(), method: r.method(), path: url.pathname,
        query: url.search, prepare: r.headers()['x-openpbl-prepare'] ?? null, range: r.headers().range ?? null,
        compact: url.searchParams.get('audio') === 'compact', status: 0, elapsedMs: Date.now() - begun.startedAtEpochMs, failure: r.failure()?.errorText });
    });
    context.on('response', response => {
      const url = new URL(response.url());
      if (url.origin !== origin || url.pathname !== '/api/openmaic/classroom-preparation') return;
      const task = (async () => {
        const data = await response.json().catch(() => null);
        report.manifests.push({ client, phase, status: response.status(), observedAtEpochMs: Date.now(), manifest: data?.manifest ?? null });
      })(); collectors.push(task); task.catch(error => report.failures.push({ name: 'manifest-observer', message: error.message }));
    });
    page.on('pageerror', error => report.browserErrors.push({ client, phase, atEpochMs: Date.now(), type: 'pageerror', message: error.message }));
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) {
      report.navigations ??= []; report.navigations.push({ student: client, phase, url: frame.url(), atEpochMs: Date.now() });
    } });
    page.on('console', message => { if (message.type() === 'error') report.browserErrors.push({ client, phase, atEpochMs: Date.now(), type: 'console', message: message.text() }); });
    const cdp = await context.newCDPSession(page); const wire = new Map();
    await cdp.send('Network.enable');
    if (campus) {
      const sockets = new Map();
      cdp.on('Network.webSocketCreated', event => {
        const url = new URL(event.url);
        const httpOrigin = `${url.protocol === 'wss:' ? 'https:' : 'http:'}//${url.host}`;
        if (httpOrigin !== origin || url.pathname !== '/ws') return;
        const row = { student: client, requestId: event.requestId, createdAtEpochMs: Date.now(), phase,
          role: url.searchParams.get('role'), requests: [], subscriptions: [], errors: [] };
        sockets.set(event.requestId, row); report.webSockets.push(row);
      });
      cdp.on('Network.webSocketWillSendHandshakeRequest', event => {
        const row = sockets.get(event.requestId);
        if (row) row.handshakeStartedAtEpochMs = event.wallTime * 1000;
      });
      cdp.on('Network.webSocketHandshakeResponseReceived', event => {
        const row = sockets.get(event.requestId);
        if (row) row.handshake = { status: event.response.status, atEpochMs: Date.now(), phase };
      });
      const frame = (event, sent) => {
        const row = sockets.get(event.requestId);
        if (!row || event.response.opcode !== 1) return;
        const atEpochMs = Date.now();
        try {
          const message = JSON.parse(event.response.payloadData);
          if (sent && message?.type === 'subscribe') row.requests.push({ courseId: message.courseId, atEpochMs, phase });
          if (!sent && message?.type === 'subscribed') row.subscriptions.push({ courseId: message.courseId, atEpochMs, phase });
          if (!sent && message?.type === 'error') row.errors.push({ kind: 'server-error', code: message.code,
            message: String(message.message ?? '').slice(0, 500), atEpochMs, phase });
        } catch {
          row.errors.push({ kind: 'invalid-json-frame', direction: sent ? 'sent' : 'received', atEpochMs, phase });
        }
      };
      cdp.on('Network.webSocketFrameSent', event => frame(event, true));
      cdp.on('Network.webSocketFrameReceived', event => frame(event, false));
      cdp.on('Network.webSocketFrameError', event => {
        const row = sockets.get(event.requestId);
        if (row) row.errors.push({ kind: 'transport-error', message: event.errorMessage, atEpochMs: Date.now(), phase });
      });
      cdp.on('Network.webSocketClosed', event => {
        const row = sockets.get(event.requestId);
        if (row) row.closedAtEpochMs = Date.now();
      });
    }
    pendingResources.push(() => [...wire.values()]);
    cdp.on('Network.requestWillBeSent', event => {
      const url = new URL(event.request.url); if (url.origin !== origin) return;
      wire.set(event.requestId, { requestKey: `${client}:${event.requestId}`, client, phase, path: url.pathname,
        query: url.search, category: stage2ResourceCategory(url.pathname),
        compact: url.searchParams.get('audio') === 'compact', startedAtEpochMs: event.wallTime * 1000, encodedBodyBytesObserved: 0, decodedBodyBytesObserved: 0 });
    });
    cdp.on('Network.responseReceived', event => {
      const url = new URL(event.response.url); if (url.origin !== origin) return;
      const mime = event.response.mimeType;
      const header = name => Object.entries(event.response.headers).find(([key]) => key.toLowerCase() === name)?.[1] ?? null;
      const category = stage2ResourceCategory(url.pathname, mime);
      wire.set(event.requestId, { ...wire.get(event.requestId), requestKey: `${client}:${event.requestId}`, client, phase: wire.get(event.requestId)?.phase ?? phase, path: url.pathname, query: url.search, category,
        compact: url.searchParams.get('audio') === 'compact', status: event.response.status, mimeType: mime, protocol: event.response.protocol,
        ...(url.pathname === '/_next/image' ? { imageOptimization: {
          brandIcon: url.searchParams.get('url') === '/brand/coteach/icon-color.png', width: Number(url.searchParams.get('w')),
        } } : {}),
        fromDiskCache: event.response.fromDiskCache ?? false, fromServiceWorker: event.response.fromServiceWorker ?? false,
        contentRange: header('content-range'), contentLength: header('content-length'), etag: header('etag'), assetVersion: header('x-openpbl-asset-version'),
        contentEncoding: header('content-encoding') ?? 'identity' });
    });
    cdp.on('Network.dataReceived', event => { const row = wire.get(event.requestId); if (row) {
      row.encodedBodyBytesObserved += event.encodedDataLength;
      // On HTTP/2 encodedDataLength also counts DATA-frame overhead. dataLength
      // measures decoded entity bytes; compact MPEG uses identity encoding.
      row.decodedBodyBytesObserved += event.dataLength;
    } });
    cdp.on('Network.loadingFinished', event => { const row = wire.get(event.requestId); if (row) {
      const measured = { ...row, finishedAtEpochMs: Date.now(), encodedWireBytesIncludingHeaders: event.encodedDataLength }; report.wireResources.push(measured);
      if (row.category === 'audio') report.mediaWire.push(measured); wire.delete(event.requestId);
    } });
    cdp.on('Network.loadingFailed', event => { const row = wire.get(event.requestId); if (row) {
      report.failedWireResources.push({ ...row, failedAtEpochMs: Date.now(), errorText: event.errorText, canceled: event.canceled ?? false });
      wire.delete(event.requestId);
    } });
  };
  const checkCampusSubscriptions = () => check('campus-every-student-websocket-101-and-course-subscription', async () => {
    const courseId = report.fixture.instanceId;
    const checkedAtEpochMs = Date.now();
    const overlapsOutage = (from, to) => report.outage && from <= report.outage.restoredAtEpochMs && to >= report.outage.startedAtEpochMs;
    const proofs = students.map(student => {
      const rows = report.webSockets.filter(row => row.student === student.index);
      for (const row of rows) {
        assert.equal(row.role, 'student', `Student ${student.index} opened a websocket for another role`);
        if (row.handshake && row.handshake.status !== 101) {
          assert.ok(overlapsOutage(row.handshakeStartedAtEpochMs ?? row.createdAtEpochMs, row.handshake.atEpochMs),
            `Student ${student.index} websocket handshake rejected outside the injected outage: ${row.handshake.status}`);
        }
        for (const error of row.errors) {
          const from = row.handshake?.status === 101 ? error.atEpochMs : row.handshakeStartedAtEpochMs ?? row.createdAtEpochMs;
          assert.ok(error.kind === 'transport-error' && overlapsOutage(from, error.atEpochMs),
            `Student ${student.index} websocket error: ${JSON.stringify(error)}`);
        }
        assert.ok(row.requests.every(message => message.courseId === courseId), `Student ${student.index} requested another course`);
        assert.ok(row.subscriptions.every(message => message.courseId === courseId), `Student ${student.index} received another course subscription`);
      }
      const active = rows.findLast(row => !row.closedAtEpochMs && row.handshake?.status === 101
        && row.subscriptions.some(ack => ack.courseId === courseId && ack.atEpochMs >= row.handshake.atEpochMs
          && row.requests.some(request => request.courseId === courseId && request.atEpochMs <= ack.atEpochMs)));
      assert.ok(active, `Student ${student.index} has no live websocket with HTTP 101 and its own matching course subscribe/subscribed exchange`);
      return { student: student.index, studentId: student.user.id, requestId: active.requestId, courseId,
        handshake: active.handshake, subscription: active.subscriptions.find(ack => ack.courseId === courseId), checkedAtEpochMs };
    });
    report.webSocketSubscriptionProof = proofs;
    assert.equal(proofs.length, count);
    return { students: count, handshakes101: proofs.length, matchingLiveSubscriptions: proofs.length, checkedAtEpochMs };
  });
  await mkdir(output, { recursive: true }); await save();
  try {
    const configurations = [
      { label: 'google-chrome', executablePath: path.join(root, '.cache/browsers/chrome/opt/google/chrome/chrome') },
      { label: 'microsoft-edge', executablePath: path.join(root, '.cache/browsers/edge/opt/microsoft/msedge/msedge') },
    ];
    for (let i = 0; i < (recovery ? 2 : Math.ceil(count / 10)); i++) {
      const configuration = configurations[i % 2]; const sink = await createCapacityAudioSink(); sinks.push(sink);
      const browser = await chromium.launch({ executablePath: configuration.executablePath, headless: true,
        handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false, env: { ...capacityBrowserEnvironment(), ...sink.env },
        args: ['--no-proxy-server', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
      browsers.push(browser);
      const probe = await browser.newContext();
      report.browsers ??= []; report.browsers.push(await inspectBrowserIdentity(configuration, probe)); await probe.close();
    }
    const passwordHash = await hash(password);
    const username = `${runId}-teacher`;
    await db.user.create({ data: { username, usernameKey: username, displayName: '共享链路验收教师', role: 'TEACHER', passwordHash } });
    const teacher = await browsers[0].newContext({ ignoreHTTPSErrors: Boolean(proxy.evidence) }); contexts.push(teacher);
    await request(teacher, 'POST', '/api/platform/auth/teacher-login', { username, password });
    const classroomId = `${runId}-classroom`; const sectionId = `${runId}-section`; const quizId = `${runId}-quiz`;
    const titles = ['相同观察条件', '记录证据并比较', '观察方法检测']; const ids = [`${runId}-one`, `${runId}-two`, quizId];
    const pcm = stage2PcmFixture();
    await mkdir(path.join(env.CLASSROOM_DATA_DIR, classroomId, 'audio'), { recursive: true });
    const scenes = ids.slice(0, 2).map((id, index) => ({ id, stageId: classroomId, outlineId: id, title: titles[index], type: 'slide', order: index,
      audience: 'student', stageKey: 'ai-learning', generationPurpose: 'knowledge-teaching', actions: [{ id: `${id}-speech`, type: 'speech', text: titles[index],
        audioUrl: `/api/openmaic/classroom-media/${classroomId}/audio/stage2-${index + 1}.wav`, audioDurationSec: seconds }],
      content: { type: 'slide', canvas: { id: `canvas-${index}`, viewportSize: 1000, viewportRatio: .5625,
        theme: { backgroundColor: '#ffffff', themeColors: ['#16766d'], fontColor: '#29394f', fontName: 'Noto Sans SC' }, background: { type: 'solid', color: '#ffffff' },
        elements: [{ id: `body-${index}`, type: 'text', left: 60, top: 70, width: 880, height: 400, rotate: 0, defaultFontName: 'Noto Sans SC', defaultColor: '#29394f',
          content: `<p style="font-size:32px">${titles[index]}</p><p>在相同观察时长下记录日期、地点和数量，以原始证据比较。</p>` }] } } }));
    scenes.push({ id: quizId, stageId: classroomId, outlineId: quizId, lectureSectionId: sectionId, title: titles[2], type: 'quiz', order: 2,
      audience: 'student', stageKey: 'ai-learning', generationPurpose: 'knowledge-teaching', actions: [], content: { type: 'quiz', questions: [
        { id: 'conditions', type: 'single', points: 4, score: 4, question: '比较观察结果时，应该控制什么条件？观察速率 $r=\\frac{N}{T}$。', options: [{ value: 'A', label: '观察时长' }, { value: 'B', label: '凭印象比较' }], answer: ['A'], analysis: '控制观察时长，并保留原始证据。' },
      ] } });
    const sourcePath = process.env.STAGE2_NETWORK_CLASSROOM_SOURCE;
    assert.ok(sourcePath && path.isAbsolute(sourcePath), 'Stage-2 acceptance requires an explicit read-only saved classroom source');
    const sourceBytes = await readFile(sourcePath);
    const source = normalizePersistedClassroom(JSON.parse(sourceBytes));
    assert.ok(source.scenes.length >= 12, 'Saved classroom source must contain at least 12 authentic pages');
    const normalizedBodyBytes = Buffer.byteLength(JSON.stringify({ success: true, classroom: source }));
    assert.ok(normalizedBodyBytes >= 400_000, 'Saved classroom API payload must represent the measured >=400KB lesson');
    // Retain complete original canvases, narration, visual actions, media and
    // alignment together. Three explicit synthetic scenario pages precede the
    // authentic catalog; this does not claim pedagogical playback of that course.
    await cp(path.join(path.dirname(sourcePath), source.id), path.join(env.CLASSROOM_DATA_DIR, classroomId), { recursive: true });
    const catalog = JSON.parse(JSON.stringify(source.scenes).split(`/api/openmaic/classroom-media/${source.id}/`).join(`/api/openmaic/classroom-media/${classroomId}/`));
    let upcomingImage;
    const findImage = value => {
      if (!value || typeof value !== 'object' || upcomingImage) return;
      if (value.type === 'image' && typeof value.src === 'string' && value.src.startsWith(`/api/openmaic/classroom-media/${classroomId}/`)) upcomingImage = value;
      else Object.values(value).forEach(findImage);
    };
    findImage(catalog);
    assert.ok(upcomingImage, 'The complete source lesson must contain a real local course image');
    if (prepared) {
      // The prepared scenario previews this existing source image on the second
      // upcoming page. Its original catalog page and all source assets remain.
      scenes[1].content.canvas.elements.push({ ...upcomingImage, id: 'prepared-source-image', left: 580, top: 300, width: 280, height: 158 });
    }
    for (const [index, scene] of catalog.entries()) scenes.push({ ...scene, stageId: classroomId, order: index + 3 });
    report.sourcePayload = { sourceSha256: createHash('sha256').update(sourceBytes).digest('hex'), sourceScenes: source.scenes.length,
      sourceNormalizedBodyBytes: normalizedBodyBytes, scenarioPages: 3, catalogPagesNotClaimedAsFullCoursePlayback: catalog.length,
      sourceAudioAndAlignmentPreserved: true, preparedUpcomingSourceImage: prepared ? upcomingImage.src : null };
    await Promise.all([1, 2].map(index => writeFile(path.join(env.CLASSROOM_DATA_DIR, classroomId, 'audio', `stage2-${index}.wav`), pcm)));
    await writeFile(path.join(env.CLASSROOM_DATA_DIR, `${classroomId}.json`), JSON.stringify({ id: classroomId, revision: 1, createdAt: new Date().toISOString(),
      stage: { id: classroomId, name: '共享校园链路知识讲授验收', mode: 'playback', createdAt: Date.now(), updatedAt: Date.now() }, scenes }));
    const template = await request(teacher, 'POST', '/api/platform/templates', { title: runId, snapshot: { schemaVersion: 2, kind: 'pbl-course', design: {
      name: runId, subject: '科学', grade: '七年级', hours: 1, drivingQuestion: '如何依据相同观察条件比较？', aiLearningClassroomId: classroomId,
      stages: [{ key: 'launch', label: '项目启动', view: 'simple-resource' }, { key: 'ai-learning', label: '知识讲授', view: 'ai-learning' }],
      pblConfig: { makeArtifactMode: 'document' }, content: { pblOutline: runId, lessonOutline: [], knowledgePoints: [],
        _openmaicSceneOutlines: scenes.map(s => ({ id: s.id, title: s.title, type: s.type, order: s.order, stageKey: 'ai-learning', audience: 'student', keyPoints: [] })),
        knowledgeLectureSections: [{ id: sectionId, title: titles[2], order: 0, quizOutlineId: quizId, sceneOutlineIds: ids.slice(0, 2), estimatedMinutes: 2, knowledgePointIds: [] }], evaluationPlan: { dimensions: [], overallRubric: '' } },
    } } }, 201);
    const offering = (await request(teacher, 'POST', '/api/platform/offerings', { name: runId }, 201)).offering;
    await request(teacher, 'PATCH', `/api/platform/offerings/${offering.id}`, { status: 'open' });
    const chapter = (await request(teacher, 'POST', `/api/platform/offerings/${offering.id}/chapters`, { title: runId }, 201)).chapter;
    await request(teacher, 'PATCH', `/api/platform/chapters/${chapter.id}`, { isOpen: true });
    const activity = (await request(teacher, 'POST', `/api/platform/offerings/${offering.id}/chapters/${chapter.id}/activities`, { type: 'Classroom', title: runId, templateVersionId: template.versions[0].id }, 201)).activity;
    await request(teacher, 'PATCH', `/api/platform/activities/${activity.id}`, { isOpen: true });
    const instance = await db.classroomInstance.findFirstOrThrow({ where: { activityId: activity.id } });
    await request(teacher, 'POST', `/api/platform/classroom-instances/${instance.id}/start`, {});
    if (!prepared || recovery) await request(teacher, 'POST', `/api/courses/${instance.id}/actions`, { requestId: randomUUID(), action: { type: 'SET_STAGE', payload: { id: instance.id, index: 1 } } });
    report.fixture = { classroomId, instanceId: instance.id, sectionId, quizId, sceneIds: ids, audio: { rate: 24000, bits: 16, channels: 1, seconds, pcmBytesPerFile: pcm.length } };
    await settle(Array.from({ length: count }, async (_, index) => {
      const name = `${runId}-student-${index}`;
      const user = await db.user.create({ data: { username: name, usernameKey: name, displayName: `共享链路学生${index}`, role: 'STUDENT', passwordHash } });
      await db.enrollment.create({ data: { offeringId: offering.id, userId: user.id } });
      const context = await browsers[recovery ? index % 2 : Math.floor(index / 10)].newContext({ viewport: { width: 1366, height: 768 }, locale: 'zh-CN', ignoreHTTPSErrors: Boolean(proxy.evidence) }); contexts.push(context);
      context.setDefaultTimeout(15_000);
      await context.addInitScript(studentId => { if (location.protocol.startsWith('http')) { localStorage.setItem('locale', 'zh-CN'); localStorage.setItem(`openpbl.learning-introduction.v1:${studentId}`, 'seen'); } }, user.id);
      await context.addInitScript(observeAudio);
      await request(context, 'POST', '/api/platform/auth/login', { username: name, password });
      if (prepared) {
        const before = Date.now();
        await request(context, 'GET', `/api/openmaic/classroom-preparation?courseId=${instance.id}`, undefined, 403);
        report.preEntryAuthorization ??= [];
        report.preEntryAuthorization.push({ student: index, status: 403, elapsedMs: Date.now() - before });
      }
      const participation = (await request(context, 'POST', `/api/platform/classroom-instances/${instance.id}/enter`, {})).participation;
      const page = await context.newPage(); await watch(context, page, index);
      students.push({ index, user, username: name, participation, context, page });
    }));
    students.sort((a, b) => a.index - b.index);
    record('stage2-network-fixture', '通过', report.fixture, 'browser-real-backend'); await save();
    phase = 'cold'; report.coldStartedAtEpochMs = Date.now();
    const coldReady = await check(prepared ? 'thirty-real-entry-preparation-pages' : 'thirty-simultaneous-cold-loads', async () => {
      await settle(students.map(async student => {
        const began = Date.now(); student.navigationStartedAtEpochMs = began;
        await student.page.goto(`${origin}/student/classroom/${instance.id}`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
        student.domContentLoadedAtEpochMs = Date.now();
        if (prepared) await expect.poll(() => report.manifests.some(row => row.client === student.index && row.status === 200 && row.manifest?.courseId === instance.id), { timeout: 180_000 }).toBe(true);
        else await expect(student.page.getByRole('button', { name: '继续讲解', exact: true })).toBeVisible({ timeout: 180_000 });
        student.readyAtEpochMs = Date.now(); student.coldMs = Date.now() - began;
      }));
      return { students: count, cold: distribution(students.map(x => x.coldMs)) };
    });
    if (proxy.evidence) await check('real-http2-and-gzip-ingress', async () => {
      const documents = report.wireResources.filter(row => row.path === `/student/classroom/${instance.id}`);
      assert.equal(new Set(documents.filter(row => row.protocol === 'h2').map(row => row.client)).size, count, 'Every student document must use real HTTP/2');
      if (!prepared) {
        const classrooms = report.wireResources.filter(row => row.path === '/api/openmaic/classroom' && row.status === 200);
        assert.equal(new Set(classrooms.filter(row => row.contentEncoding === 'gzip').map(row => row.client)).size, count, 'Every first classroom JSON must traverse actual Nginx gzip');
      }
      return { documents: count, alpn: 'h2', gzipClassrooms: prepared ? 'verified after real background preparation' : count, ingress: proxy.evidence };
    });
    if (!coldReady) {
      report.performanceEndAtEpochMs = Date.now();
      if (prepared) report.partialPreparationAtFailure = await Promise.all(students.map(async student => {
        const manifest = report.manifests.find(row => row.client === student.index && row.status === 200)?.manifest;
        const targets = manifest ? stage2PreparedTargets(manifest, { audioPaths: [1, 2].map(index => `/api/openmaic/classroom-media/${classroomId}/audio/stage2-${index}.wav`), imagePath: upcomingImage.src }) : [];
        return { student: student.index, manifestObserved: Boolean(manifest),
          cache: await student.page.evaluate(inspectStage2PreparedCache, { studentId: student.user.id, courseId: instance.id, classroomId,
            version: manifest?.version, targets, verifyBody: true }).catch(error => ({ diagnosticError: error.message })) };
      }));
      report.coldFailurePages = await Promise.all(students.map(async student => ({ student: student.index,
        url: student.page.url(), text: await student.page.locator('body').innerText({ timeout: 3000 }).catch(error => error.message),
        readyAtEpochMs: student.readyAtEpochMs ?? null })));
      const failedStudents = students.filter(student => !student.readyAtEpochMs);
      await Promise.allSettled(failedStudents.slice(0, 3).flatMap(student => [
        student.page.screenshot({ path: path.join(output, `cold-failure-${student.index}.png`), timeout: 5000 }),
        student.page.content().then(html => writeFile(path.join(output, `cold-failure-${student.index}.html`), html, { mode: 0o600 })),
      ]));
      throw new Error('Cold-start acceptance failed; dependent playback, outage and quiz steps were not run');
    }
    await check('fresh-student-context-local-caches-start-empty', async () => {
      report.initialLocalCaches = await settle(students.map(async student => ({ student: student.index,
        ...await student.page.evaluate(() => window.__stage2NetworkInitialCaches) })));
      assert.ok(report.initialLocalCaches.every(row => row.supported && row.names.length === 0), 'Every independent student must start with an explicitly observed empty local browser cache');
      return report.initialLocalCaches;
    });
    if (prepared) {
      phase = 'preparation'; report.preparationStartedAtEpochMs = Date.now();
      report.preparationDeadlineAtEpochMs = report.preparationStartedAtEpochMs + 180_000;
      const ready = await check(progressive ? 'real-queue-prepares-first-play-without-waiting-for-next-page' : 'real-queue-completes-upcoming-material', async () => {
        assert.equal(report.preEntryAuthorization.length, count);
        await settle(students.map(async student => {
          const manifest = report.manifests.find(row => row.client === student.index && row.status === 200)?.manifest;
          assert.equal(manifest.studentId, student.user.id); assert.equal(manifest.courseId, instance.id); assert.equal(manifest.classroomId, classroomId);
          student.cacheTargets = stage2PreparedTargets(manifest, { audioPaths: [1, 2].map(index => `/api/openmaic/classroom-media/${classroomId}/audio/stage2-${index}.wav`), imagePath: upcomingImage.src });
          student.cacheInput = { studentId: student.user.id, courseId: instance.id, classroomId, version: manifest.version, targets: student.cacheTargets };
          const entryInput = recovery ? { ...student.cacheInput, targets: student.cacheTargets.slice(0, 1) }
            : progressive ? { ...student.cacheInput, targets: student.cacheTargets.slice(0, 2) } : student.cacheInput;
          await expect.poll(async () => (await student.page.evaluate(inspectStage2PreparedCache, entryInput)).complete,
            { timeout: Math.max(1, report.preparationDeadlineAtEpochMs - Date.now()), intervals: [1000, 2000] }).toBe(true);
          student.preparedAtEpochMs = Date.now();
          student.cacheEvidence = await student.page.evaluate(inspectStage2PreparedCache, { ...entryInput, verifyBody: true });
          student.entryBodiesVerifiedAtEpochMs = Date.now();
          assert.equal(student.cacheEvidence.complete, true, 'Full cached bodies must match their declared length and authorized version');
          assert.ok(student.cacheEvidence.entries.filter(entry => !entry.url.includes('/api/openmaic/classroom?') && entry.url.includes('/audio/')).every(entry => entry.mimeType === 'audio/mpeg'));
        }));
        await Promise.allSettled(collectors);
        report.preparation = { authorizedOnlyAfterRealEnter: true, entireSourceAndManifestRetained: true,
          upcoming: students.map(student => ({ student: student.index, preparedAtEpochMs: student.preparedAtEpochMs,
            bodiesVerifiedAtEpochMs: student.entryBodiesVerifiedAtEpochMs,
            sinceEntryPageStartedMs: student.preparedAtEpochMs - report.coldStartedAtEpochMs, cache: student.cacheEvidence })),
          ranges: assertStage2PreparationRanges(report.traffic, students[0].cacheTargets.slice(0, recovery ? 1 : progressive ? 2 : 4), count),
          manifestLatency: distribution(report.traffic.filter(row => row.path === '/api/openmaic/classroom-preparation').map(row => row.elapsedMs)),
          completionMs: Date.now() - report.preparationStartedAtEpochMs,
          scope: recovery ? 'Focused recovery: real complete classroom JSON only' : progressive ? 'Only the complete first clip and classroom JSON; no next-page completion gate' : 'All four upcoming resources' };
        const upcoming = new Set(students[0].cacheTargets.map(target => { const url = new URL(target.url, origin); return url.pathname + url.search; }));
        const resources = report.wireResources.filter(row => upcoming.has(row.path + row.query));
        report.preparation.upcomingCompletedEncodedHttpBytes = resources.reduce((sum, row) => sum + row.encodedWireBytesIncludingHeaders, 0);
        report.preparation.upcomingHttpRequests = resources.length;
        report.preparation.perStudentWireBytes = students.map(student => ({ student: student.index,
          bytes: resources.filter(row => row.client === student.index).reduce((sum, row) => sum + row.encodedWireBytesIncludingHeaders, 0) }));
        return report.preparation;
      });
      if (!ready) throw new Error('Real preparation queue did not complete the upcoming material; cached playback was not claimed');
      if (proxy.evidence) await check('background-classroom-uses-real-gzip', async () => {
        const resources = report.wireResources.filter(row => row.path === '/api/openmaic/classroom' && row.status === 200 && row.contentEncoding === 'gzip');
        assert.equal(new Set(resources.map(row => row.client)).size, count);
        return { students: count, protocol: 'h2', contentEncoding: 'gzip' };
      });
      phase = 'prepared-learning'; report.cachedLearningStartedAtEpochMs = Date.now();
      report.preparation.teacherAdvanceRequestedAtEpochMs = Date.now();
      if (!recovery) await request(teacher, 'POST', `/api/courses/${instance.id}/actions`, { requestId: randomUUID(), action: { type: 'SET_STAGE', payload: { id: instance.id, index: 1 } } });
      report.preparation.teacherAdvanceCommittedAtEpochMs = Date.now();
      await settle(students.map(student => expect(student.page.getByRole('button', { name: '继续讲解', exact: true })).toBeVisible({ timeout: 30_000 })));
      await settle(students.map(async student => {
        const automatic = student.page.getByRole('button', { name: '自动', exact: true });
        await expect(automatic).toBeVisible();
        if (await automatic.getAttribute('aria-pressed') === 'true') await automatic.click();
        await expect(automatic).toHaveAttribute('aria-pressed', 'false');
      }));
      report.preparation.manualAdvanceViaRealControl = true;
    }
    if (process.env.STAGE2_NETWORK_EXPECT_OPTIMIZED_ICON === '1') await check('actual-sized-brand-icon', async () => {
      const icons = report.wireResources.filter(row => row.status === 200 && row.imageOptimization?.brandIcon);
      assert.equal(new Set(icons.map(row => row.client)).size, count, 'Every cold student must receive the sized icon over real HTTP');
      assert.ok(icons.every(row => row.imageOptimization.width <= 96 && row.encodedWireBytesIncludingHeaders > 0
        && row.encodedWireBytesIncludingHeaders < 474_905), 'The sized icon did not reduce real wire bytes');
      await settle(students.map(student => expect.poll(() => student.page.locator('img[alt="CoTeach"]').evaluateAll(images => images.some(image => image.currentSrc.includes('/_next/image?')
        && image.currentSrc.includes('icon-color') && image.complete && image.naturalWidth > 0))).toBe(true)));
      // The browser's automatic tab icon is a separate transfer from the logo.
      // Optimizing only the visible logo used to leave a 475KB favicon per user.
      await expect.poll(() => new Set(report.wireResources.filter(row => row.status === 200 && row.path === '/icon')
        .map(row => row.client)).size).toBe(count);
      const favicons = report.wireResources.filter(row => row.status === 200 && row.path === '/icon');
      assert.ok(favicons.every(row => row.mimeType === 'image/png' && row.encodedWireBytesIncludingHeaders > 0
        && row.encodedWireBytesIncludingHeaders < 16_384), 'Browser metadata icon exceeded its small PNG budget');
      await settle(students.map(student => expect(student.page.locator('link[rel="icon"][sizes="64x64"]')).toHaveCount(1)));
      return { students: count, measurements: icons.map(row => ({ student: row.client, width: row.imageOptimization.width, wireBytes: row.encodedWireBytesIncludingHeaders })),
        browserIcons: favicons.map(row => ({ student: row.client, wireBytes: row.encodedWireBytesIncludingHeaders })) };
    });
    if (!recovery) {
    phase = 'first-play';
    await check('first-play-real-audio', async () => {
      await settle(students.map(async student => {
        student.playRequestedAtEpochMs = Date.now();
        await student.page.getByRole('button', { name: '继续讲解', exact: true }).click();
      }));
      await settle(students.map(async student => {
        await expect.poll(async () => (await audio(student)).some(a => a.events.some(e => e.type === 'playing')), { timeout: 30_000 }).toBe(true);
        const events = (await audio(student)).flatMap(a => a.events).filter(e => e.type === 'playing');
        student.firstPlayMs = Math.min(...events.map(e => e.atEpochMs)) - student.playRequestedAtEpochMs;
        student.firstPlaySource = events.toSorted((a, b) => a.atEpochMs - b.atEpochMs)[0].source;
      }));
      const firstPlay = distribution(students.map(s => s.firstPlayMs)); report.firstPlay = firstPlay;
      report.firstPlaySources = students.map(student => ({ student: student.index, source: student.firstPlaySource,
        kind: student.firstPlaySource?.startsWith('blob:') ? 'browser-local-blob' : 'native-http' }));
      if (prepared) assert.ok(report.firstPlaySources.every(row => row.kind === 'browser-local-blob'), 'Prepared first audio must actually play from the student browser Blob');
      assert.ok(firstPlay.maxMs <= report.gates.firstPlayMs, `First playing exceeded ${report.gates.firstPlayMs}ms: ${JSON.stringify(firstPlay)}`);
      return firstPlay;
    });
    if (students.some(student => !Number.isFinite(student.firstPlayMs))) {
      throw new Error('First playback did not start for the full roster; dependent outage, ending and quiz steps were not run');
    }
    if (progressive) await check('actual-first-playing-before-next-page-image-finishes', async () => {
      report.progressiveStart = { startedAtEpochMs: Date.now(), sinceEntryPageStartedMs: Date.now() - report.coldStartedAtEpochMs,
        preparationElapsedMs: Date.now() - report.preparationStartedAtEpochMs, remainingPreparationBudgetMs: report.preparationDeadlineAtEpochMs - Date.now(), students: [] };
      await settle(students.map(async student => {
        const snapshot = await student.page.evaluate(inspectStage2PreparedCache, { ...student.cacheInput, targets: [student.cacheTargets[3]], verifyBody: true });
        const now = Date.now(); const observations = await audio(student);
        const playing = observations.some(entry => !entry.paused && !entry.ended && entry.events.some(event => event.type === 'playing' && event.source.startsWith('blob:')));
        report.progressiveStart.students.push({ student: student.index, atEpochMs: now, actuallyPlayingLocalBlob: playing, upcomingImage: snapshot });
        assert.equal(playing, true, 'The first local clip must be playing while next-page preparation continues');
        assert.equal(snapshot.complete, false, 'This scenario must observe the incomplete upcoming image while actual first playback has started');
      }));
      return report.progressiveStart;
    });
    phase = 'outage';
    report.outage = { startedAtEpochMs: Date.now(), durationMs: 2000, playingAtStart: (await Promise.all(students.map(audio))).filter(entries => entries.some(a => !a.paused && !a.ended)).length };
    await proxy.setNetworkBlocked(true); await delay(2000); await proxy.setNetworkBlocked(false);
    report.outage.restoredAtEpochMs = Date.now(); phase = 'recovery'; await save();
    await check('audio-ended-after-shared-link-restoration', async () => {
      await settle(students.map(async student => {
        await expect.poll(async () => (await audio(student)).some(a => a.events.some(e => e.type === 'ended')), { timeout: 60_000 }).toBe(true);
      }));
      return { ended: count, bufferedPlaybackMaySpanOutage: true };
    });
    // Observe throughout the existing cold entry/playback/recovery timeline;
    // no extra wait or quiet traffic extends the original performance window.
    if (campus) await checkCampusSubscriptions();
    if (prepared) {
      if (progressive) {
        phase = 'progressive-prefetch';
        report.progressivePreparationProgress = { deadlineAtEpochMs: report.preparationDeadlineAtEpochMs, completedStudents: [] };
        const ready = await check('next-page-prepares-during-learning-within-original-budget', async () => {
          await settle(students.map(async student => {
            await expect.poll(async () => (await student.page.evaluate(inspectStage2PreparedCache, student.cacheInput)).complete,
              { timeout: Math.max(1, report.preparationDeadlineAtEpochMs - Date.now()), intervals: [1000, 2000] }).toBe(true);
            student.nextPagePreparedAtEpochMs = Date.now();
            student.cacheEvidence = await student.page.evaluate(inspectStage2PreparedCache, { ...student.cacheInput, verifyBody: true });
            assert.equal(student.cacheEvidence.complete, true);
            report.progressivePreparationProgress.completedStudents.push({ student: student.index,
              completedAtEpochMs: student.nextPagePreparedAtEpochMs, cache: student.cacheEvidence });
          }));
          report.nextPagePreparedAtEpochMs = Date.now();
          report.progressivePreparation = { deadlineAtEpochMs: report.preparationDeadlineAtEpochMs,
            completedAtEpochMs: report.nextPagePreparedAtEpochMs, elapsedMs: report.nextPagePreparedAtEpochMs - report.preparationStartedAtEpochMs,
            remainingBudgetMs: report.preparationDeadlineAtEpochMs - report.nextPagePreparedAtEpochMs,
            ranges: assertStage2PreparationRanges(report.traffic, students[0].cacheTargets, count),
            students: students.map(student => ({ student: student.index, completeAtEpochMs: student.nextPagePreparedAtEpochMs, cache: student.cacheEvidence })) };
          assert.ok(report.nextPagePreparedAtEpochMs <= report.preparationDeadlineAtEpochMs, 'The shared preparation budget may not reset after first playback');
          return report.progressivePreparation;
        });
        if (!ready) throw new Error('Upcoming preparation did not finish within the original total budget; next-page Blob playback was not claimed');
      }
      phase = 'cached-second-page';
      await check('second-cached-audio-and-real-source-image', async () => {
        await settle(students.map(async student => {
          await dismissStage2Toasts(student.page);
          await student.page.getByRole('button', { name: '下一页', exact: true }).click();
          await student.page.getByRole('button', { name: '继续讲解', exact: true }).click();
          await expect.poll(async () => (await audio(student)).filter(entry => entry.events.some(event => event.type === 'ended'
            && event.source.startsWith('blob:'))).length, { timeout: 60_000 }).toBeGreaterThanOrEqual(2);
          await expect.poll(async () => (await Promise.all(student.page.frames().map(frame => frame.evaluate(() => [...document.images].some(image => image.src.startsWith('blob:')
            && image.complete && image.naturalWidth > 0)).catch(() => false)))).some(Boolean), { timeout: 15_000 }).toBe(true);
          student.cachedImageEvidence = (await Promise.all(student.page.frames().map(frame => frame.evaluate(() => [...document.images]
            .filter(image => image.src.startsWith('blob:') && image.complete && image.naturalWidth > 0)
            .map(image => ({ source: image.currentSrc || image.src, naturalWidth: image.naturalWidth, naturalHeight: image.naturalHeight }))).catch(() => [])))).flat();
        }));
        report.cachedImageEvidence = students.map(student => ({ student: student.index, originalSource: upcomingImage.src, images: student.cachedImageEvidence }));
        return { students: count, twoActualAudioEndsFromLocalBlobs: true, sourceCourseImageDecodedFromBlob: true };
      });
    }
    phase = 'projection';
    await check('projection-and-stop-all-students', async () => {
      const course = (await request(teacher, 'GET', `/api/courses/${instance.id}/state`)).course;
      const projection = { classroomId, sceneId: ids[0], stageKey: 'ai-learning', sceneType: 'slide', title: '共享链路全班投屏', startedAt: new Date().toISOString(), mode: 'forced', engineMode: 'idle', version: 1 };
      await request(teacher, 'POST', `/api/courses/${instance.id}/actions`, { requestId: randomUUID(), expectedVersion: course.version,
        action: { type: 'SET_UI_STATE', payload: { courseId: instance.id, patch: { teacherResourceProjection: projection }, projectionControl: { clientId: `${runId}-controller`, baseStageVersion: course.stageVersion ?? 1, stageKey: 'ai-learning' } } } });
      const began = Date.now();
      await settle(students.map(s => expect(s.page.getByRole('dialog', { name: /教师投屏/ })).toBeVisible({ timeout: 10_000 })));
      report.projectionAllVisibleMs = Date.now() - began;
      await request(teacher, 'POST', `/api/courses/${instance.id}/actions`, { requestId: randomUUID(), action: { type: 'SET_UI_STATE', payload: { courseId: instance.id,
        patch: { teacherResourceProjection: null }, projectionControl: { clientId: `${runId}-controller`, baseStageVersion: course.stageVersion ?? 1, stageKey: 'ai-learning' } } } });
      await settle(students.map(s => expect(s.page.getByRole('dialog', { name: /教师投屏/ })).toHaveCount(0, { timeout: 10_000 })));
      assert.ok(report.projectionAllVisibleMs <= 1000, `Loaded projection delivery exceeded 1s: ${report.projectionAllVisibleMs}ms`);
      return { visible: count, stopped: count, allVisibleMs: report.projectionAllVisibleMs };
    });
    }
    phase = 'quiz';
    if (campus && recovery) await checkCampusSubscriptions();
    if (recovery) {
      report.lostAcknowledgement = [];
      await settle(students.map(async student => {
        await student.context.route('**/api/learning-events', async route => {
          try {
            const body = route.request().postData();
            if (!student.lostAck) {
              const input = JSON.parse(body); const eventIds = input.events.map(event => event.id);
              const evidence = student.lostAck = { student: student.index, requestSha256: createHash('sha256').update(body).digest('hex'), eventIds,
                idempotencyKeys: input.events.map(event => `legacy:${createHash('sha256').update(JSON.stringify([instance.id, event.idempotencyKey])).digest('hex')}`) };
              report.lostAcknowledgement.push(evidence);
              const committed = await route.fetch();
              assert.equal(committed.status(), 200);
              const receipt = await committed.json(); assert.deepEqual([...receipt.acceptedIds].sort(), [...eventIds].sort());
              evidence.committedAtEpochMs = Date.now(); evidence.realServerStatus = 200;
              evidence.pendingBeforeLostAck = await student.page.evaluate(inspectCompletionLearningQueue,
                { courseId: instance.id, studentId: student.user.id, fromEpochMs: report.coldStartedAtEpochMs, toEpochMs: Date.now() });
              assert.ok(evidence.pendingBeforeLostAck.batchEntries > 0 && eventIds.every(id => evidence.pendingBeforeLostAck.pendingEventIds.includes(id)),
                'A real immutable checkpoint must remain pending while the committed response is withheld');
              await route.abort('failed'); evidence.abortedAtEpochMs = Date.now();
              return;
            }
            if (!student.lostAck.replayedAtEpochMs) {
              assert.equal(createHash('sha256').update(body).digest('hex'), student.lostAck.requestSha256, 'Lost ACK must replay exactly the same immutable batch');
              assert.equal(route.request().headers()['x-openpbl-learning-replay'], '1');
              student.lostAck.replayedAtEpochMs = Date.now();
            }
            await route.continue();
          } catch (error) {
            report.failures.push({ name: `lost-ack-probe-${student.index}`, message: error.message });
            await route.abort('failed').catch(() => {});
          }
        });
      }));
    }
    await check('quiz-and-durable-learning-records', async () => {
      await settle(students.map(async student => {
        // Normal controls enter the real quiz; answers are submitted by its UI.
        await dismissStage2Toasts(student.page);
        for (let step = 0; step < 3; step++) {
          const start = student.page.getByRole('button', { name: '开始答题', exact: true });
          if (await start.isVisible()) break;
          const resume = student.page.getByRole('button', { name: '继续讲解', exact: true });
          if (await resume.isVisible()) await resume.click();
          await student.page.getByRole('button', { name: '下一页', exact: true }).click();
        }
        await student.page.getByRole('button', { name: '开始答题', exact: true }).click();
        await expect.poll(async () => (await Promise.all(student.page.frames().map(frame => frame.evaluate(async () => {
          await document.fonts.ready;
          const formula = [...document.querySelectorAll('.katex')].find(element => element.getBoundingClientRect().width > 0);
          return Boolean(formula && document.body.textContent.includes('观察速率') && document.body.textContent.includes('观察时长'));
        }).catch(() => false)))).some(Boolean), { timeout: 15_000 }).toBe(true);
        if ([0, 10].includes(student.index)) await student.page.screenshot({ path: path.join(output, `chinese-formula-${student.index}.png`) });
        await student.page.getByRole('button', { name: /观察时长/ }).click();
        await student.page.getByRole('button', { name: '提交答案', exact: true }).click();
        await expect(student.page.getByRole('button', { name: '我已经理解，可以继续', exact: true })).toBeVisible({ timeout: 20_000 });
        await dismissStage2Toasts(student.page);
        await student.page.getByRole('button', { name: '我已经理解，可以继续', exact: true }).click();
      }));
      await delay(5000);
      const facts = await settle(students.map(async student => {
        const state = (await request(student.context, 'GET', `/api/courses/${instance.id}/state`)).course;
        assert.ok(Object.keys(state.aiLearningProgress ?? {}).every(id => id === student.user.id), 'Cross-student progress leaked');
        const progress = state.aiLearningProgress?.[student.user.id];
        assert.equal(progress?.knowledgeLectureAttempts?.length, 1, 'Missing/duplicate real quiz attempt');
        assert.equal(progress.knowledgeLectureAttempts[0].score, 4);
        const events = await db.learningEvent.findMany({ where: { classroomInstanceId: instance.id, userId: student.user.id } });
        assert.ok(events.length > 0 && events.every(e => e.participationId === student.participation.id));
        assert.equal(new Set(events.map(e => e.idempotencyKey)).size, events.length, 'Duplicated event identity');
        const queued = await student.page.evaluate(inspectCompletionLearningQueue, { courseId: instance.id, studentId: student.user.id, fromEpochMs: report.coldStartedAtEpochMs, toEpochMs: Date.now() });
        return { student: student.index, events: events.length, queue: queued, attempts: progress.knowledgeLectureAttempts.length };
      }));
      report.durableRecords = facts;
      report.chineseAndFormula = { renderedStudents: count, chinese: '观察速率、观察时长', formula: 'r=N/T', actualKatexVisible: true,
        documentFontsReady: true, screenshotStudents: [0, 10].filter(index => index < count) };
      if (!recovery) {
        await settle(students.map(async student => {
          await dismissStage2Toasts(student.page);
          const pause = student.page.getByRole('button', { name: '暂停讲解', exact: true });
          if (await pause.isVisible()) await pause.click();
          await expect.poll(async () => (await audio(student)).every(entry => entry.paused || entry.ended),
            { timeout: 5_000 }).toBe(true);
        }));
        const cutoff = Date.now();
        // Delivery observation must not dilute the original latency samples
        // with an extra quiet polling window. In-flight requests that started
        // before this cutoff retain their actual failures and response times.
        report.performanceEndAtEpochMs = cutoff;
        report.durableDrain = { trigger: 'existing-pagehide-flush-hook', toEpochMs: cutoff,
          startedAtEpochMs: Date.now(), deadlineMs: 30_000, students: [] };
        await settle(students.map(async student => {
          const scope = { courseId: instance.id, studentId: student.user.id,
            fromEpochMs: report.coldStartedAtEpochMs, toEpochMs: cutoff };
          const fact = facts.find(row => row.student === student.index);
          const snapshot = { student: student.index, before: await student.page.evaluate(inspectCompletionLearningQueue, scope) };
          report.durableDrain.students.push(snapshot);
          await student.page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
          await expect.poll(async () => {
            snapshot.after = await student.page.evaluate(inspectCompletionLearningQueue, scope);
            return snapshot.after.pendingWindowEventIds.length;
          }, { timeout: 30_000 }).toBe(0);
          // Ongoing visible-page heartbeats after the cutoff may remain; each
          // pre-cutoff fact must have a real ACK and exactly one owned DB row.
          const events = await db.learningEvent.findMany({ where: { classroomInstanceId: instance.id, userId: student.user.id } });
          assert.ok(events.length > 0 && events.every(event => event.participationId === student.participation.id));
          assert.equal(new Set(events.map(event => event.idempotencyKey)).size, events.length, 'Duplicated event identity');
          const pendingIds = new Set([...fact.queue.pendingWindowEventIds, ...snapshot.before.pendingWindowEventIds]);
          for (const id of pendingIds) {
            const matching = events.filter(event => event.metadata?.legacy?.id === id);
            assert.equal(matching.length, 1, 'An acknowledged pending learning fact must persist exactly once');
            const event = matching[0]; const legacy = event.metadata.legacy;
            assert.equal(legacy.courseId, instance.id); assert.equal(legacy.studentId, student.user.id);
            assert.equal(event.idempotencyKey, `legacy:${createHash('sha256').update(JSON.stringify([instance.id, legacy.idempotencyKey])).digest('hex')}`);
          }
          snapshot.verifiedPendingEvents = pendingIds.size;
          snapshot.finishedAtEpochMs = Date.now();
          fact.initialQueue = fact.queue; fact.queue = snapshot.after; fact.events = events.length;
        }));
        report.durableDrain.finishedAtEpochMs = Date.now();
        assert.ok(facts.every(fact => fact.queue.pendingWindowEventIds.length === 0), 'Fixed-window durable learning outbox did not drain');
      }
      return { students: count, attempts: count, ownershipVerified: true, idempotencyVerified: true,
        pendingEvents: facts.reduce((sum, fact) => sum + fact.queue.pendingEventIds.length, 0),
        ...(!recovery ? { pendingWindowEvents: facts.reduce((sum, fact) => sum + fact.queue.pendingWindowEventIds.length, 0),
          deliveryDeadlineMs: 30_000, cutoffAtEpochMs: report.durableDrain.toEpochMs } : {}),
        ...(recovery ? { fault: 'First real committed learning-event response deliberately aborted; real replay ACK is asserted separately within 30 seconds' } : {}) };
    });
    if (recovery) await check('normal-pagehide-flush-and-real-fixed-window-acknowledgements', async () => {
      const cutoff = Date.now();
      report.recoveryDrain = { trigger: 'existing-pagehide-flush-hook', toEpochMs: cutoff, startedAtEpochMs: Date.now(), students: [] };
      await settle(students.map(async student => {
        const pause = student.page.getByRole('button', { name: '暂停讲解', exact: true });
        if (await pause.isVisible()) await pause.click();
        const scope = { courseId: instance.id, studentId: student.user.id, fromEpochMs: report.coldStartedAtEpochMs, toEpochMs: cutoff };
        const snapshot = { student: student.index, before: await student.page.evaluate(inspectCompletionLearningQueue, scope) };
        report.recoveryDrain.students.push(snapshot);
        await student.page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
        await expect.poll(async () => { snapshot.after = await student.page.evaluate(inspectCompletionLearningQueue, scope);
          return snapshot.after.eventEntries + snapshot.after.batchEntries;
        }, { timeout: 30_000 }).toBe(0);
        assert.equal(snapshot.after.pendingWindowEventIds.length, 0);
        const facts = await db.learningEvent.findMany({ where: { classroomInstanceId: instance.id, userId: student.user.id }, select: { idempotencyKey: true } });
        assert.equal(new Set(facts.map(row => row.idempotencyKey)).size, facts.length);
        assert.ok(student.lostAck?.committedAtEpochMs && student.lostAck?.replayedAtEpochMs, 'The real committed response must be lost and the immutable batch actually replayed');
        for (const key of student.lostAck.idempotencyKeys) assert.equal(facts.filter(row => row.idempotencyKey === key).length, 1, 'Lost ACK replay must persist each fact exactly once');
        student.lostAck.acknowledgedAtEpochMs = Date.now();
        snapshot.finishedAtEpochMs = Date.now();
      }));
      report.recoveryDrain.finishedAtEpochMs = Date.now(); return report.recoveryDrain;
    });
    if (prepared && !recovery) {
      report.cachedLearningFinishedAtEpochMs = Date.now();
      await check('upcoming-learning-reads-local-material', async () => {
        await Promise.allSettled(collectors);
        const upcoming = new Set(students[0].cacheTargets.map(target => {
          const url = new URL(target.url, origin); return url.pathname + url.search;
        }));
        const networkReads = report.traffic.filter(row => row.startedAtEpochMs >= report.cachedLearningStartedAtEpochMs
          && row.startedAtEpochMs <= report.cachedLearningFinishedAtEpochMs && row.method === 'GET' && upcoming.has(row.path + row.query));
        const wire = report.wireResources.filter(row => row.startedAtEpochMs >= report.cachedLearningStartedAtEpochMs
          && row.startedAtEpochMs <= report.cachedLearningFinishedAtEpochMs && upcoming.has(row.path + row.query));
        report.cachedLearning = { startedAtEpochMs: report.cachedLearningStartedAtEpochMs, finishedAtEpochMs: report.cachedLearningFinishedAtEpochMs,
          upcomingGetCount: networkReads.length, upcomingCompletedEncodedHttpBytes: wire.reduce((sum, row) => sum + row.encodedWireBytesIncludingHeaders, 0), networkReads,
          perStudent: students.map(student => ({ student: student.index, upcomingGetCount: networkReads.filter(row => row.client === student.index).length,
            upcomingCompletedEncodedHttpBytes: wire.filter(row => row.client === student.index).reduce((sum, row) => sum + row.encodedWireBytesIncludingHeaders, 0) })),
          localBodies: students.map(student => ({ student: student.index, entries: student.cacheEvidence.entries })) };
        report.authorizationFreshness = students.map(student => ({ student: student.index,
          localEntryBodiesVerifiedAtEpochMs: student.entryBodiesVerifiedAtEpochMs,
          teacherAdvanceRequestedAtEpochMs: report.preparation.teacherAdvanceRequestedAtEpochMs,
          freshManifestReads: report.traffic.filter(row => row.client === student.index && row.startedAtEpochMs >= report.cachedLearningStartedAtEpochMs
            && row.path === '/api/openmaic/classroom-preparation'),
          hostClassroomReads: networkReads.filter(row => row.client === student.index && row.path === '/api/openmaic/classroom'),
          interpretation: 'A foreground classroom read remains a failed local-read gate, even if a fresh manifest exceeded the Host authorization/cache budget.' }));
        if (progressive) {
          const evidence = stage2ProgressiveReadEvidence(report.traffic, { targets: students[0].cacheTargets, origin,
            startedAtEpochMs: report.cachedLearningStartedAtEpochMs, finishedAtEpochMs: report.cachedLearningFinishedAtEpochMs,
            nextPagePreparedAtEpochMs: report.nextPagePreparedAtEpochMs });
          report.cachedLearning.progressive = { ...evidence,
            perStudent: students.map(student => ({ student: student.index,
              protectedUpcomingGetCount: evidence.violations.filter(row => row.client === student.index).length,
              backgroundPreparationGetCount: evidence.backgroundPreparationReads.filter(row => row.client === student.index).length })) };
          assert.equal(evidence.violations.length, 0, 'Progressive learning made a foreground media read or re-fetched already prepared resources');
        } else assert.equal(networkReads.length, 0, 'Prepared upcoming lesson/audio/image still issued HTTP GET requests during learning');
        return report.cachedLearning;
      });
    }
    phase = 'drain'; await delay(1000); await Promise.allSettled(collectors);
    if (!recovery && process.env.STAGE2_NETWORK_EXPECT_COMPACT === '1') await check('actual-compact-http-bytes', async () => {
      const measurements = assertStage2CompactAudioWire({ wire: report.mediaWire, failedWire: report.failedWireResources,
        path: `/api/openmaic/classroom-media/${classroomId}/audio/stage2-1.wav`, count, pcmBytes: pcm.length });
      return { students: count, source: prepared ? 'real background Range requests; playback uses complete local Blob' : 'real MPEG HTTP 200/206 preparation or native playback; first Play may use a locally prepared Blob', mimeType: 'audio/mpeg', pcmSourceBytesPerFile: pcm.length,
        measurements, partialByteLimit: 'Incomplete responses expose CDP body bytes only; they do not include unobserved HTTP headers.' };
    });
    report.audio = await settle(students.map(async s => ({ student: s.index, coldMs: s.coldMs, firstPlayMs: s.firstPlayMs, observations: await audio(s) })));
    // Keep cleanup navigation separate from performance measurement; original
    // API failures and slow successful responses remain in the raw report.
    report.performanceEndAtEpochMs ??= Date.now();
    await latencyGate();
    if (prepared) {
      phase = 'logout-cleanup';
      await check('real-logout-clears-all-thirty-course-caches', async () => {
        report.cacheNamespaceCleanup = { logout: [], finish: [] };
        await settle(students.map(async student => {
          const before = await student.page.evaluate(inspectStage2PreparedCache, { ...student.cacheInput, version: undefined, targets: [] });
          assert.ok(before.names.length > 0, 'Logout must clear a real existing browser namespace');
          const previousCookie = (await student.context.cookies(origin)).find(cookie => cookie.name === 'openpbl_student');
          assert.ok(previousCookie, 'The real student cookie must exist before logout');
          student.previousCookieDigest = createHash('sha256').update(previousCookie.value).digest('hex');
          await student.page.getByRole('button', { name: '个人信息', exact: true }).click();
          await student.page.getByRole('button', { name: '退出登录', exact: true }).click();
          await expect.poll(async () => (await student.context.cookies(origin)).some(cookie => cookie.name === 'openpbl_student')).toBe(false);
          // DashboardShell deliberately lands at /student after logout. Settle
          // that real navigation, then explicitly load the genuine login UI so
          // an anonymous dashboard redirect cannot race the next signed login.
          await expect(student.page).toHaveURL(/\/student(?:\/login)?(?:\?|$)/, { timeout: 20_000 });
          await student.page.goto(`${origin}/student/login?redirect=${encodeURIComponent(`/student/classroom/${instance.id}`)}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
          await expect(student.page.getByLabel('学号', { exact: true })).toBeVisible();
          await student.page.waitForFunction(() => [...document.querySelectorAll('form input')].length >= 2
            && [...document.querySelectorAll('form input')].every(input => Object.keys(input).some(key => key.startsWith('__reactProps$'))));
          await request(student.context, 'GET', '/api/auth/me', undefined, 401);
          await expect.poll(async () => (await student.page.evaluate(inspectStage2PreparedCache, { ...student.cacheInput, version: undefined, targets: [] })).names.length, { timeout: 5000 }).toBe(0);
          const after = await student.page.evaluate(inspectStage2PreparedCache, { ...student.cacheInput, version: undefined, targets: [] });
          report.cacheNamespaceCleanup.logout.push({ student: student.index, beforeNames: before.names, afterNames: after.names,
            cookieAbsent: true, anonymousAuthMeStatus: 401, previousCookieSha256: student.previousCookieDigest, atEpochMs: Date.now() });
        }));
        return { students: count, realLogoutUi: true, remainingCourseNamespaces: 0 };
      });
      phase = 'after-cleanup-reload'; const reloadedAtEpochMs = Date.now();
      await check('cleared-material-falls-back-to-real-http', async () => {
        report.reloginIdentityProof = [];
        await settle(students.map(async student => {
          assert.equal((await student.context.cookies(origin)).some(cookie => cookie.name === 'openpbl_student'), false,
            'Re-login must begin after the previous signed cookie was removed');
          const submittedAtEpochMs = Date.now();
          await student.page.getByLabel('学号', { exact: true }).fill(student.username);
          await student.page.getByLabel('密码', { exact: true }).fill(password);
          const loginResponse = student.page.waitForResponse(response => new URL(response.url()).pathname === '/api/platform/auth/login'
            && response.request().method() === 'POST');
          await student.page.getByRole('button', { name: '登录', exact: true }).click();
          const actualLoginResponse = await loginResponse;
          const login = await stage2LoginResponseEvidence(actualLoginResponse, { username: student.username, passwordLength: password.length });
          report.loginPayloadEvidence ??= [];
          report.loginPayloadEvidence.push({ student: student.index, ...login });
          assert.equal(actualLoginResponse.status(), 200, `Real UI login failed: ${JSON.stringify(report.loginPayloadEvidence.at(-1))}`);
          assert.ok(login.usernameMatches && login.passwordLength === password.length, 'The hydrated real UI must submit the intended credentials');
          const cookie = (await student.context.cookies(origin)).find(cookie => cookie.name === 'openpbl_student');
          assert.ok(cookie, 'The real login response must set the browser context cookie');
          const me = await request(student.context, 'GET', '/api/auth/me');
          const persisted = await db.user.findUniqueOrThrow({ where: { id: student.user.id }, select: { sessionVersion: true } });
          assert.equal(me.user?.sub, student.user.id); assert.equal(me.user?.role, 'student'); assert.equal(me.user?.sv, persisted.sessionVersion);
          report.reloginIdentityProof.push({ student: student.index, actualLoginHttpStatus: 200, signedAuthMeStatus: 200,
            subject: me.user.sub, role: me.user.role, sessionVersion: me.user.sv, persistedSessionVersion: persisted.sessionVersion,
            cookieSha256: createHash('sha256').update(cookie.value).digest('hex'), previousCookieWasAbsent: true,
            source: 'real-login-ui-with-classroom-redirect', submittedAtEpochMs, loginResponseAtEpochMs: Date.now() });
          await Promise.all([
            expect(student.page).toHaveURL(`${origin}/student/classroom/${instance.id}`, { timeout: 30_000 }),
            expect(student.page.getByRole('button', { name: '自动', exact: true })).toBeVisible({ timeout: 30_000 }),
            expect.poll(() => report.traffic.some(row => row.client === student.index && row.startedAtEpochMs >= reloadedAtEpochMs
              && row.path === '/api/openmaic/classroom' && row.status === 200), { timeout: 30_000 }).toBe(true),
          ]);
          report.reloginIdentityProof.find(row => row.student === student.index).classroomReadyAtEpochMs = Date.now();
        }));
        return { students: count, source: 'real lesson page after logout and login', classroomHttp200: count };
      });
      phase = 'finish-cleanup';
      await check('real-classroom-finish-clears-all-thirty-course-caches', async () => {
        await settle(students.map(student => expect.poll(async () => (await student.page.evaluate(inspectStage2PreparedCache,
          { ...student.cacheInput, targets: [student.cacheTargets[0]], verifyBody: true })).complete, { timeout: 30_000 }).toBe(true)));
        const before = await settle(students.map(student => student.page.evaluate(inspectStage2PreparedCache, { ...student.cacheInput, version: undefined, targets: [] })));
        assert.ok(before.every(snapshot => snapshot.names.length > 0), 'Finish must clear actual namespaces re-created by the application after login');
        await request(teacher, 'POST', `/api/platform/classroom-instances/${instance.id}/finish`, {});
        await settle(students.map(async student => {
          await expect(student.page.getByRole('heading', { name: '课堂已结束', exact: true })).toBeVisible({ timeout: 30_000 });
          await expect.poll(async () => (await student.page.evaluate(inspectStage2PreparedCache, { ...student.cacheInput, version: undefined, targets: [] })).names.length, { timeout: 5000 }).toBe(0);
          const after = await student.page.evaluate(inspectStage2PreparedCache, { ...student.cacheInput, version: undefined, targets: [] });
          report.cacheNamespaceCleanup.finish.push({ student: student.index, beforeNames: before[student.index].names, afterNames: after.names, atEpochMs: Date.now() });
        }));
        return { students: count, teacherFinishPersisted: true, remainingCourseNamespaces: 0 };
      });
    }
  } catch (error) { report.failures.push({ name: 'fatal', message: error.message }); throw error; }
  finally {
    report.performanceEndAtEpochMs ??= Date.now();
    await Promise.allSettled(collectors);
    if (prepared) report.finalLocalCacheSnapshots = await Promise.all(students.map(async student => ({ student: student.index,
      inspectedAtEpochMs: Date.now(), cache: student.cacheInput
        ? await student.page.evaluate(inspectStage2PreparedCache, { ...student.cacheInput, verifyBody: true }).catch(error => ({ diagnosticError: error.message }))
        : { notInspected: true, reason: 'No target scope established before the failing acceptance step' } })));
    if (report.cachedLearningStartedAtEpochMs && !report.authorizationFreshness) report.authorizationFreshness = students.map(student => ({ student: student.index,
      localEntryBodiesVerifiedAtEpochMs: student.entryBodiesVerifiedAtEpochMs,
      teacherAdvanceRequestedAtEpochMs: report.preparation?.teacherAdvanceRequestedAtEpochMs,
      freshManifestReads: report.traffic.filter(row => row.client === student.index && row.startedAtEpochMs >= report.cachedLearningStartedAtEpochMs
        && row.startedAtEpochMs <= report.performanceEndAtEpochMs && row.path === '/api/openmaic/classroom-preparation'),
      hostClassroomReads: report.traffic.filter(row => row.client === student.index && row.startedAtEpochMs >= report.cachedLearningStartedAtEpochMs
        && row.startedAtEpochMs <= report.performanceEndAtEpochMs && row.path === '/api/openmaic/classroom' && row.prepare !== '1') }));
    if (!report.initialLocalCaches) report.initialLocalCaches = await Promise.all(students.map(async student => ({ student: student.index,
      ...await student.page.evaluate(() => window.__stage2NetworkInitialCaches).catch(error => ({ diagnosticError: error.message })) })));
    if (!report.audio.length) report.audio = await Promise.all(students.map(async student => ({ student: student.index,
      coldMs: student.coldMs, firstPlayMs: student.firstPlayMs,
      observations: await audio(student).catch(error => ({ diagnosticError: error.message })) })));
    summarizeTraffic();
    if (report.coldStartedAtEpochMs && !report.checks.some(row => row.name === 'unchanged-read-and-projection-gates')) await latencyGate();
    report.network = await proxy.networkSnapshot().catch(() => report.network);
    report.finishedAtEpochMs = Date.now(); report.status = report.failures.length ? 'failed' : 'passed';
    await Promise.allSettled(contexts.map(c => c.close()));
    await Promise.allSettled(browsers.map(b => b.close()));
    await Promise.allSettled(sinks.map(s => s.stop()));
    await Promise.allSettled(collectors);
    summarizeTraffic();
    report.status = report.failures.length ? 'failed' : 'passed';
    await save();
  }
  if (report.failures.length) throw new Error(`${report.failures.length} stage-2 shared-network checks failed; preserved ${file}`);
  return report;
}
