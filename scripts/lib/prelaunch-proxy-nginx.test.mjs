import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { connect } from 'node:http2';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import { promisify } from 'node:util';
import { startPrelaunchNginxProxy } from './prelaunch-proxy-nginx.mjs';
const root = path.resolve(import.meta.dirname, '../..');
const execute = promisify(execFile);
async function port() { const s = createServer(); s.listen(0, '127.0.0.1'); await once(s, 'listening'); const p = s.address().port; await new Promise(r => s.close(r)); return p; }
async function get(front, resource) {
  const session = connect(`https://localhost:${front}`, { family: 4, rejectUnauthorized: false });
  session.on('error', () => {});
  try {
    await new Promise((resolve, reject) => { session.once('connect', resolve); session.once('error', reject); session.setTimeout(10_000, () => reject(new Error('TLS fixture timed out'))); });
    assert.equal(session.alpnProtocol, 'h2');
    return await new Promise((resolve, reject) => {
      const request = session.request({ ':path': resource, 'accept-encoding': 'gzip' }); const body = []; let headers;
      request.on('response', h => { headers = h; }); request.on('data', b => body.push(b));
      request.once('error', reject); request.once('end', () => resolve({ headers, body: Buffer.concat(body) })); request.end();
    });
  } finally { session.destroy(); }
}
test('production-template Nginx retains HTTP2/gzip through one TLS wire shaper and reconnects after outage', { timeout: 90_000 }, async t => {
  try { await execute('docker', ['image', 'inspect', 'nginx:1.28.0-alpine'], { timeout: 10_000 }); }
  catch { t.skip('Requires the existing local Nginx image; no image is pulled'); return; }
  const payload = JSON.stringify({ text: randomBytes(96 * 1024).toString('base64') });
  const application = createServer((req, res) => { res.setHeader('Content-Type', 'application/json'); res.end(payload); });
  application.listen(0, '127.0.0.1'); await once(application, 'listening');
  t.after(() => { application.closeAllConnections(); application.close(); });
  await mkdir(path.join(root, '.cache'), { recursive: true });
  const directory = await mkdtemp(path.join(root, '.cache/nginx-shared-test-'));
  const output = path.join(root, 'test-results/nginx-shared-test', randomUUID()); await mkdir(output, { recursive: true });
  t.after(() => rm(directory, { recursive: true, force: true }));
  const ports = []; for (let i = 0; i < 6; i++) { let next; do { next = await port(); } while (ports.includes(next)); ports.push(next); }
  const [front, websocketPort, nginxPort, diagnosticPort, redirectPort, monitorPort] = ports;
  const proxy = await startPrelaunchNginxProxy({ root, directory, output, port: front, appPort: application.address().port,
    websocketPort, nginxPort, diagnosticPort, redirectPort, monitorPort,
    networkProfile: { megabitsPerSecond: 4, rttMs: 100 } });
  t.after(() => proxy.close());
  const began = performance.now();
  const responses = await Promise.all([get(front, '/api/openmaic/classroom'), get(front, '/api/openmaic/classroom')]);
  for (const response of responses) {
    assert.equal(response.headers[':status'], 200); assert.equal(response.headers['content-encoding'], 'gzip');
    assert.equal(gunzipSync(response.body).toString(), payload); assert.ok(response.body.length < Buffer.byteLength(payload));
  }
  assert.ok(performance.now() - began >= 450, 'TLS responses escaped the global shared bandwidth and RTT');
  const before = await proxy.networkSnapshot(); assert.equal(before.transport, 'transparent-tls-tcp');
  assert.ok(before.profile.bodyBytes >= responses.reduce((n, x) => n + x.body.length, 0), 'TLS/HTTP2 overhead was omitted from shared wire accounting');
  await proxy.setNetworkBlocked(true); await assert.rejects(get(front, '/api/openmaic/classroom'));
  await proxy.setNetworkBlocked(false);
  assert.equal(gunzipSync((await get(front, '/api/openmaic/classroom')).body).toString(), payload);
  assert.deepEqual((await proxy.networkSnapshot()).outages.map(x => x.blocked), [true, false]);
});
