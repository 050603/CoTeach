import assert from 'node:assert/strict';
import test from 'node:test';
import { stage2LinkProfile, assertStage2CompactAudioWire, assertStage2PreparationRanges, dismissStage2Toasts, inspectStage2PreparedCache, stage2LoginResponseEvidence, stage2PreparedTargets, stage2ProgressiveReadEvidence, stage2ResourceCategory, stage2WireSummary } from './stage2-network-contract.mjs';

test('login evidence survives a successful hard navigation without reading the recycled CDP body', async () => {
  const response = { status: () => 200, request: () => ({ postDataJSON: () => ({ username: 'student', password: 'secret' }) }),
    json: async () => { throw new Error('No resource with given identifier found'); } };
  assert.deepEqual(await stage2LoginResponseEvidence(response, { username: 'student', passwordLength: 6 }),
    { status: 200, usernameMatches: true, usernameLength: 7, passwordLength: 6, expectedPasswordLength: 6, errorCode: null });
  const error = await stage2LoginResponseEvidence({ ...response, status: () => 400, json: async () => ({ code: 'INVALID_INPUT' }) },
    { username: 'another-student', passwordLength: 6 });
  assert.equal(error.usernameMatches, false); assert.equal(error.errorCode, 'INVALID_INPUT');
});

const manifest = { protocol: 1, studentId: 'student', courseId: 'course', classroomId: 'lesson', version: 'v1',
  classroom: { url: '/api/openmaic/classroom?id=lesson', etag: '"lesson"', bytes: 414470 },
  assets: [{ url: '/media/one.wav?audio=compact', kind: 'audio', version: 'one' },
    { url: '/media/two.wav?audio=compact', kind: 'audio', version: 'two' }, { url: '/media/image.png', kind: 'image', version: 'image' }] };
const select = () => stage2PreparedTargets(manifest, { audioPaths: ['/media/one.wav', '/media/two.wav'], imagePath: '/media/image.png' });
test('upcoming selection retains representation query and rejects missing source media', () => {
  assert.equal(select().length, 4); assert.equal(select()[1].url, '/media/one.wav?audio=compact');
  assert.throws(() => stage2PreparedTargets(manifest, { audioPaths: ['/absent', '/media/two.wav'], imagePath: '/media/image.png' }));
});
test('font totals include all clients and partial failures exactly once', () => {
  const complete = { requestKey: '0:a', client: 0, category: 'font', encodedWireBytesIncludingHeaders: 123 };
  const failed = { requestKey: '1:b', client: 1, category: 'font', encodedBodyBytesObserved: 40 };
  const pending = { requestKey: '2:c', client: 2, category: 'font', encodedBodyBytesObserved: 20 };
  const summary = stage2WireSummary({ wireResources: [complete], failedWireResources: [failed], outstandingResources: [failed, pending] });
  assert.deepEqual([summary.fonts.requests, summary.fonts.completed, summary.fonts.failed, summary.fonts.pending], [3, 1, 1, 1]);
  assert.equal(summary.fonts.completedEncodedHttpBytes, 123); assert.equal(summary.fonts.incompleteObservedBodyBytes, 60);
});
test('fonts canceled before response headers still contribute to full font totals', () => {
  assert.equal(stage2ResourceCategory('/_next/static/media/chinese.woff2'), 'font');
  assert.equal(stage2ResourceCategory('/api/openmaic/classroom-media/lesson/picture.png'), 'image');
  assert.equal(stage2ResourceCategory('/api/openmaic/classroom-media/lesson/audio.wav'), 'audio');
});
test('native range evidence requires every learner, strong validators and matching version', () => {
  const targets = select();
  const traffic = Array.from({ length: 2 }, (_, client) => targets.slice(1).map(target => ({ client,
    path: new URL(target.url, 'https://lesson.invalid').pathname, query: new URL(target.url, 'https://lesson.invalid').search,
    prepare: '1', status: 206, range: 'bytes=0-65535', contentRange: 'bytes 0-65535/65536', assetVersion: target.version, etag: '"strong"' }))).flat();
  assert.equal(assertStage2PreparationRanges(traffic, targets, 2).length, 6);
  assert.throws(() => assertStage2PreparationRanges(traffic.slice(1), targets, 2));
  assert.throws(() => assertStage2PreparationRanges(traffic.map(row => ({ ...row, etag: 'W/"weak"' })), targets, 2));
  assert.throws(() => assertStage2PreparationRanges(traffic.map(row => ({ ...row, contentRange: 'bytes 0-65535/145000' })), targets, 2));
});
test('read-only browser inspection verifies whole bodies and never writes or downloads', async () => {
  const previous = { caches: globalThis.caches, location: globalThis.location };
  let reads = 0;
  globalThis.location = { origin: 'https://lesson.invalid' };
  globalThis.caches = { keys: async () => ['openpbl-classroom-resources-v1:["student","course","lesson","v1"]'],
    open: async () => { throw new Error('Read-only inspection must never create a cache'); },
    match: async () => { reads++; return new Response('short', { headers: { 'Content-Length': '9', 'X-OpenPBL-Asset-Version': 'one' } }); } };
  try {
    const result = await inspectStage2PreparedCache({ ...manifest, targets: [select()[1]], verifyBody: true });
    assert.equal(reads, 1); assert.equal(result.complete, false); assert.equal(result.entries[0].bodyBytes, 5);
  } finally { globalThis.caches = previous.caches; globalThis.location = previous.location; }
});
test('cache inspection cannot recreate an empty namespace deleted between keys and lookup', async () => {
  const previous = { caches: globalThis.caches, location: globalThis.location };
  const name = 'openpbl-classroom-resources-v1:["student","course","lesson","v1"]';
  const names = new Set([name]); let opens = 0;
  globalThis.location = { origin: 'https://lesson.invalid' };
  globalThis.caches = { keys: async () => { const observed = [...names]; names.clear(); return observed; },
    open: async cacheName => { opens++; names.add(cacheName); return { match: async () => undefined }; },
    match: async (_url, { cacheName }) => { assert.equal(cacheName, name); return undefined; } };
  try {
    const result = await inspectStage2PreparedCache({ ...manifest, targets: [select()[1]], verifyBody: true });
    assert.equal(result.complete, false); assert.deepEqual(result.entries, []);
    assert.equal(opens, 0); assert.equal(names.size, 0);
    await inspectStage2PreparedCache({ ...manifest, targets: [] });
    assert.equal(opens, 0); assert.equal(names.size, 0);
  } finally { globalThis.caches = previous.caches; globalThis.location = previous.location; }
});
test('compact proof accepts a native full 206 or genuine background chunk ranges', () => {
  const row = { path: '/first.wav', status: 206, mimeType: 'audio/mpeg', encodedWireBytesIncludingHeaders: 150, encodedBodyBytesObserved: 109, decodedBodyBytesObserved: 100,
    contentEncoding: 'identity', etag: '"mp3"', assetVersion: 'mp3-v1' };
  const wire = [{ ...row, client: 0, contentRange: 'bytes 0-99/100' },
    { ...row, client: 1, decodedBodyBytesObserved: 60, contentRange: 'bytes 0-59/100' },
    { ...row, client: 1, decodedBodyBytesObserved: 40, contentRange: 'bytes 60-99/100' }];
  assert.equal(assertStage2CompactAudioWire({ wire, path: '/first.wav', count: 2, pcmBytes: 1000 }).length, 2);
  assert.throws(() => assertStage2CompactAudioWire({ wire: wire.slice(0, 2), path: '/first.wav', count: 2, pcmBytes: 1000 }));
  assert.throws(() => assertStage2CompactAudioWire({ wire: wire.map((row, index) => index === 2 ? { ...row, assetVersion: 'changed' } : row), path: '/first.wav', count: 2, pcmBytes: 1000 }));
});
test('compact proof rejects URL-only claims and incomplete full response bodies', () => {
  const row = { client: 0, path: '/first.wav', status: 200, mimeType: 'audio/mpeg', encodedWireBytesIncludingHeaders: 150, contentLength: '100', encodedBodyBytesObserved: 109, decodedBodyBytesObserved: 100,
    contentEncoding: 'identity', etag: '"mp3"', assetVersion: 'mp3-v1' };
  assert.equal(assertStage2CompactAudioWire({ wire: [row], path: '/first.wav', count: 1, pcmBytes: 1000 }).length, 1);
  assert.throws(() => assertStage2CompactAudioWire({ wire: [{ ...row, mimeType: 'audio/wav' }], path: '/first.wav', count: 1, pcmBytes: 1000 }));
  assert.throws(() => assertStage2CompactAudioWire({ wire: [{ ...row, decodedBodyBytesObserved: 99 }], path: '/first.wav', count: 1, pcmBytes: 1000 }));
});
test('toast expiration is accepted only for the confirmed detached element', async () => {
  const create = (message, connected) => {
    let disposed = 0; let visible = true;
    const button = { isVisible: async () => visible, click: async () => { visible = false; throw new Error(message); }, evaluate: async () => connected, dispose: async () => { disposed++; } };
    return { page: { getByRole: () => ({ first: () => ({ elementHandles: async () => visible ? [button] : [] }) }) }, disposed: () => disposed };
  };
  const expired = create('Element is not attached to the DOM', false);
  await dismissStage2Toasts(expired.page); assert.equal(expired.disposed(), 1);
  const stillAttached = create('Element is not attached to the DOM', true);
  await assert.rejects(dismissStage2Toasts(stillAttached.page), /not attached/);
  const otherFailure = create('Timeout waiting for a stable element', false);
  await assert.rejects(dismissStage2Toasts(otherFailure.page), /Timeout/);
});
test('an already expired toast never waits for a replacement element', async () => {
  await dismissStage2Toasts({ getByRole: () => ({ first: () => ({ elementHandles: async () => [] }) }) });
});
test('progressive playback allows future background preparation but never foreground or prepared-resource HTTP', () => {
  const window = { targets: select(), origin: 'https://lesson.invalid', startedAtEpochMs: 100, nextPagePreparedAtEpochMs: 200, finishedAtEpochMs: 300 };
  const background = { client: 0, method: 'GET', path: '/media/image.png', query: '', prepare: '1', startedAtEpochMs: 150 };
  const allowed = stage2ProgressiveReadEvidence([background], window);
  assert.equal(allowed.violations.length, 0); assert.equal(allowed.backgroundPreparationReads.length, 1);
  const prematureForeground = { ...background, prepare: null };
  const currentAudioRefetch = { ...background, path: '/media/one.wav', query: '?audio=compact' };
  const futureRefetchAfterReady = { ...background, startedAtEpochMs: 210 };
  assert.equal(stage2ProgressiveReadEvidence([background, prematureForeground, currentAudioRefetch, futureRefetchAfterReady], window).violations.length, 3);
  assert.throws(() => stage2ProgressiveReadEvidence([], { ...window, nextPagePreparedAtEpochMs: 301 }));
});


test('campus link inputs stay explicit without relaxing the preserved weak-network baseline', () => {
  assert.deepEqual(stage2LinkProfile('shared'), { megabitsPerSecond: 10, rttMs: 100 });
  assert.equal(stage2LinkProfile('unshaped'), undefined);
  assert.deepEqual(stage2LinkProfile('campus'), { megabitsPerSecond: 100, rttMs: 10 });
  assert.deepEqual(stage2LinkProfile('campus', { megabitsPerSecond: '50', rttMs: '0' }), { megabitsPerSecond: 50, rttMs: 0 });
  for (const megabitsPerSecond of ['', 'NaN', '0', '-1', 'Infinity', '1001']) {
    assert.throws(() => stage2LinkProfile('campus', { megabitsPerSecond }));
  }
  for (const rttMs of ['', 'NaN', '-1', 'Infinity', '10001']) assert.throws(() => stage2LinkProfile('campus', { rttMs }));
  assert.throws(() => stage2LinkProfile('wifi'));
  assert.throws(() => stage2LinkProfile('shared', { megabitsPerSecond: '100' }));
  assert.throws(() => stage2LinkProfile('unshaped', { rttMs: '10' }));
});
