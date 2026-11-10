import assert from 'node:assert/strict';

/** Campus Wi-Fi still shares one link. These are explicit simulation inputs,
 * never a measurement or promise about a school's actual access point. */
export function stage2LinkProfile(name, { megabitsPerSecond, rttMs } = {}) {
  assert.ok(['shared', 'campus', 'unshaped'].includes(name), 'Unknown stage-2 network profile');
  if (name !== 'campus') {
    assert.ok(megabitsPerSecond === undefined && rttMs === undefined, 'Link overrides require the campus profile');
    return name === 'shared' ? { megabitsPerSecond: 10, rttMs: 100 } : undefined;
  }
  const rate = megabitsPerSecond === undefined ? 100 : Number(megabitsPerSecond);
  const latency = rttMs === undefined ? 10 : Number(rttMs);
  assert.ok(Number.isFinite(rate) && rate > 0 && rate <= 1_000, 'Campus bandwidth must be in (0, 1000] Mbps');
  assert.ok(Number.isFinite(latency) && latency >= 0 && latency <= 10_000
    && rttMs !== '', 'Campus RTT must be in [0, 10000] ms');
  return { megabitsPerSecond: rate, rttMs: latency };
}

/** A successful login immediately replaces the document. Its CDP response body
 * may already be gone; prove identity with the fresh authenticated /auth/me.
 * Failed logins remain on the page and retain their diagnostic code. */
export async function stage2LoginResponseEvidence(response, { username, passwordLength }) {
  const submitted = response.request().postDataJSON();
  const status = response.status();
  const error = status === 200 ? null : await response.json();
  return { status, usernameMatches: submitted.username === username, usernameLength: submitted.username?.length ?? 0,
    passwordLength: submitted.password?.length ?? 0, expectedPasswordLength: passwordLength,
    errorCode: error?.code ?? error?.errorCode ?? null };
}

export async function dismissStage2Toasts(page) {
  for (let i = 0; i < 4; i++) {
    const close = page.getByRole('button', { name: 'Close toast', exact: true }).first();
    // Snapshot without waiting: a toast may expire between visibility and
    // element lookup; waiting for a replacement blocks unrelated assertions.
    const [button] = await close.elementHandles();
    if (!button) return;
    try { if (await button.isVisible()) await button.click(); }
    catch (error) {
      // Only accept expiration after confirming this exact button detached.
      if (!/detached|not attached/i.test(error.message) || await button.evaluate(element => element.isConnected).catch(() => true)) throw error;
    } finally { await button.dispose(); }
  }
}

export function stage2ResourceCategory(path, mime = '') {
  return /javascript/.test(mime) || /\.m?js$/.test(path) ? 'js' : /css/.test(mime) || /\.css$/.test(path) ? 'css'
    : /json/.test(mime) ? 'json' : /font|woff/.test(mime) || /\.(woff2?|ttf|otf)$/.test(path) ? 'font'
      : /^image\//.test(mime) || /\.(png|jpe?g|webp|avif|svg|ico)$/.test(path) ? 'image'
        : /^audio\//.test(mime) || /\.(wav|mp3|m4a|aac|ogg|opus|flac)$/.test(path) ? 'audio' : 'other';
}

/** Select upcoming material without truncating the manifest or source lesson. */
export function stage2PreparedTargets(manifest, { audioPaths, imagePath }) {
  assert.equal(manifest?.protocol, 1);
  assert.ok(manifest.studentId && manifest.courseId && manifest.classroomId && manifest.version);
  const assets = [...audioPaths, imagePath].map(path => {
    const asset = manifest.assets.find(candidate => new URL(candidate.url, 'https://lesson.invalid').pathname === path);
    assert.ok(asset && asset.version && asset.version !== 'missing', `Upcoming asset absent from authorized manifest: ${path}`);
    return asset;
  });
  assert.deepEqual(assets.map(asset => asset.kind), ['audio', 'audio', 'image']);
  return [{ url: manifest.classroom.url, version: manifest.classroom.etag, bytes: manifest.classroom.bytes, classroom: true }, ...assets];
}

/** Progressive learning permits the real queue to finish future material, but
 * prepared current resources and every foreground read must stay local. */
export function stage2ProgressiveReadEvidence(traffic, { targets, origin, startedAtEpochMs, finishedAtEpochMs, nextPagePreparedAtEpochMs }) {
  assert.equal(targets.length, 4);
  assert.ok(nextPagePreparedAtEpochMs >= startedAtEpochMs && nextPagePreparedAtEpochMs <= finishedAtEpochMs);
  const keys = targets.map(target => { const url = new URL(target.url, origin); return url.pathname + url.search; });
  const reads = traffic.filter(row => row.method === 'GET' && row.startedAtEpochMs >= startedAtEpochMs
    && row.startedAtEpochMs <= finishedAtEpochMs && keys.includes(row.path + row.query));
  const violations = reads.filter(row => keys.slice(0, 2).includes(row.path + row.query)
    || row.startedAtEpochMs >= nextPagePreparedAtEpochMs || row.prepare !== '1');
  return { violations, backgroundPreparationReads: reads.filter(row => !violations.includes(row)),
    protectedWindows: [{ startedAtEpochMs, finishedAtEpochMs: nextPagePreparedAtEpochMs, resources: keys.slice(0, 2) },
      { startedAtEpochMs: nextPagePreparedAtEpochMs, finishedAtEpochMs, resources: keys }] };
}

/** Runs in the real page. This only reads browser storage; it never starts a
 * download or populates a cache in place of the application's preparation queue. */
export async function inspectStage2PreparedCache({ studentId, courseId, classroomId, version, targets = [], verifyBody = false }) {
  const matching = (await caches.keys()).filter(name => {
    if (!name.startsWith('openpbl-classroom-resources-v1:')) return false;
    try {
      const [student, course, classroom, storedVersion] = JSON.parse(name.slice('openpbl-classroom-resources-v1:'.length));
      return student === studentId && course === courseId && classroom === classroomId && (!version || version === storedVersion);
    } catch { return false; }
  });
  const entries = [];
  for (const name of matching) {
    for (const target of targets) {
      // CacheStorage.match does not create a cache. open(name) would recreate
      // an empty namespace if the application deleted it after keys() resolved.
      const response = await caches.match(new URL(target.url, location.origin).href, { cacheName: name });
      if (!response) continue;
      const declaredBytes = Number(response.headers.get('Content-Length'));
      const version = response.headers.get(target.classroom ? 'ETag' : 'X-OpenPBL-Asset-Version');
      const bodyBytes = verifyBody ? (await response.blob()).size : null;
      entries.push({ url: target.url, version, expectedVersion: target.version, declaredBytes, bodyBytes,
        complete: version === target.version && declaredBytes > 0 && (!target.classroom || declaredBytes === target.bytes)
          && (!verifyBody || bodyBytes === declaredBytes), mimeType: response.headers.get('Content-Type') });
    }
  }
  return { names: matching, entries, complete: targets.length > 0 && targets.every(target => entries.some(entry => entry.url === target.url && entry.complete)) };
}

/** CDP pending snapshots can later become failed requests during teardown.
 * Count each native request once; partial body bytes are separate from completed
 * encoded HTTP bytes and never presented as a complete response measurement. */
export function stage2WireSummary({ wireResources, failedWireResources, outstandingResources = [] }) {
  const unique = new Map();
  for (const [state, rows] of [['pending', outstandingResources], ['failed', failedWireResources], ['completed', wireResources]]) {
    for (const row of rows) {
      assert.ok(row.requestKey, 'CDP request identity is required for complete/partial byte accounting');
      unique.set(row.requestKey, { ...row, state });
    }
  }
  const summarize = rows => ({ requests: rows.length, completed: rows.filter(row => row.state === 'completed').length,
    failed: rows.filter(row => row.state === 'failed').length, pending: rows.filter(row => row.state === 'pending').length,
    completedEncodedHttpBytes: rows.filter(row => row.state === 'completed').reduce((sum, row) => sum + row.encodedWireBytesIncludingHeaders, 0),
    incompleteObservedBodyBytes: rows.filter(row => row.state !== 'completed').reduce((sum, row) => sum + (row.encodedBodyBytesObserved ?? 0), 0) });
  const rows = [...unique.values()];
  const categories = Object.fromEntries([...new Set(rows.map(row => row.category ?? 'unknown'))].map(category => [category, summarize(rows.filter(row => (row.category ?? 'unknown') === category))]));
  const fonts = rows.filter(row => row.category === 'font');
  return { total: summarize(rows), categories,
    phases: Object.fromEntries([...new Set(rows.map(row => row.phase))].map(phase => [phase, summarize(rows.filter(row => row.phase === phase))])),
    fonts: { ...summarize(fonts),
    clients: Object.fromEntries([...new Set(fonts.map(row => row.client))].map(client => [client, summarize(fonts.filter(row => row.client === client))])) } };
}

export function assertStage2PreparationRanges(traffic, targets, count) {
  const measurements = [];
  for (let client = 0; client < count; client++) for (const target of targets.filter(target => !target.classroom)) {
    const url = new URL(target.url, 'https://lesson.invalid');
    const ranges = traffic.filter(row => row.client === client && row.path === url.pathname && row.query === url.search
      && row.prepare === '1' && row.status === 206);
    assert.ok(ranges.length, `Student ${client} has no real preparation range for ${url.pathname}`);
    assert.ok(ranges.every(row => /^bytes=\d+-\d+$/.test(row.range ?? '') && /^bytes \d+-\d+\/\d+$/.test(row.contentRange ?? '')
      && row.assetVersion === target.version && row.etag && !row.etag.startsWith('W/')), 'Preparation needs bounded ranges and a stable version/strong ETag');
    assert.equal(new Set(ranges.map(row => row.etag)).size, 1, 'Preparation validator changed across ranges');
    const blocks = ranges.map(row => /^bytes (\d+)-(\d+)\/(\d+)$/.exec(row.contentRange).slice(1).map(Number)).sort((a, b) => a[0] - b[0]);
    assert.equal(new Set(blocks.map(block => block[2])).size, 1);
    let covered = 0;
    for (const [start, end] of blocks) {
      assert.ok(start <= covered && end >= start && end - start < 65536, 'Preparation range has a gap or exceeds its bound');
      covered = Math.max(covered, end + 1);
    }
    assert.equal(covered, blocks[0][2], 'Actual successful range responses did not cover the whole upcoming resource');
    measurements.push({ client, path: url.pathname, requests: ranges.length, completeRepresentationBytes: covered, mimeTypes: [...new Set(ranges.map(row => row.mimeType))] });
  }
  return measurements;
}

/** A cold arrival may prepare its first clip before the Play gesture. Accept
 * full 200 or valid 206 transfers, then require complete MPEG wire coverage;
 * a query parameter or server-side cache hit alone is never proof. */
export function assertStage2CompactAudioWire({ wire, failedWire = [], path, count, pcmBytes }) {
  const measurements = [];
  for (let client = 0; client < count; client++) {
    const responses = wire.filter(row => row.client === client && row.path === path && [200, 206].includes(row.status));
    assert.ok(responses.length, `Student ${client} has no actual compact audio HTTP transfer`);
    assert.ok(responses.every(row => row.mimeType === 'audio/mpeg'), 'Compact URL did not deliver actual MPEG audio');
    assert.ok(responses.every(row => row.contentEncoding === 'identity' && row.etag && !row.etag.startsWith('W/') && row.assetVersion), 'MPEG proof requires identity encoding and strong entity/version validators');
    assert.equal(new Set(responses.map(row => `${row.etag}:${row.assetVersion}`)).size, 1, 'MPEG entity changed between completed transfers');
    let complete = false;
    const ranges = [];
    for (const row of responses) {
      assert.ok(row.encodedWireBytesIncludingHeaders > 0);
      if (row.status === 200) {
        assert.ok(Number(row.contentLength) > 0 && row.decodedBodyBytesObserved === Number(row.contentLength), 'Full MPEG response body was not completely measured');
        complete = true;
      } else {
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(row.contentRange ?? '');
        assert.ok(range, 'MPEG 206 requires an explicit complete Content-Range');
        const [start, end, total] = range.slice(1).map(Number);
        assert.ok(end >= start && end < total && row.decodedBodyBytesObserved === end - start + 1, 'MPEG range body is incomplete');
        ranges.push([start, end, total]);
      }
    }
    if (!complete) {
      assert.equal(new Set(ranges.map(range => range[2])).size, 1, 'MPEG representation size changed');
      let covered = 0;
      for (const [start, end] of ranges.sort((a, b) => a[0] - b[0])) {
        assert.ok(start <= covered, 'Actual MPEG HTTP ranges have a gap');
        covered = Math.max(covered, end + 1);
      }
      assert.equal(covered, ranges[0][2], 'Actual MPEG HTTP ranges did not cover the complete clip');
    }
    const completedEncodedHttpBytes = responses.reduce((sum, row) => sum + row.encodedWireBytesIncludingHeaders, 0);
    const incompleteObservedBodyBytes = failedWire.filter(row => row.client === client && row.path === path)
      .reduce((sum, row) => sum + row.encodedBodyBytesObserved, 0);
    assert.ok(completedEncodedHttpBytes + incompleteObservedBodyBytes < pcmBytes, 'Aggregate compact HTTP bytes did not reduce the PCM source size');
    measurements.push({ student: client, completedHttpRequests: responses.length, statuses: [...new Set(responses.map(row => row.status))],
      completedEncodedHttpBytes, incompleteObservedBodyBytes, completeMpegCoverage: true });
  }
  return measurements;
}
