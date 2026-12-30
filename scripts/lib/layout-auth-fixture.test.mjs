import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { require as requireTypeScript } from 'tsx/cjs/api';
import { layoutAuthCookies, stopLayoutTrace } from './layout-auth-fixture.mjs';

const { verifyProxyCookie } = requireTypeScript('../../src/lib/auth/proxy-claims.ts', import.meta.url);
const localURL = 'http://127.0.0.1:3000';

test('layout sessions match the page gate for unnamed, named HTTP and named HTTPS deployments', async t => {
  const original = process.env;
  t.after(() => { process.env = original; });
  process.env = { ...original, NODE_ENV: 'production', LAYOUT_JWT_SECRET: 'local-layout-test-only-session-key' };
  const key = new TextEncoder().encode(process.env.LAYOUT_JWT_SECRET);
  for (const [deployment, publicURL, prefix, protocol] of [
    ['', localURL, 'openpbl_', 'http:'],
    ['campus', localURL, 'openpbl_campus_', 'http:'],
    ['campus', 'https://campus.example.test', '__Host-openpbl_campus_', 'https:'],
  ]) {
    process.env.OPENPBL_DEPLOYMENT_ID = deployment;
    process.env.PUBLIC_BASE_URL = publicURL;
    const cookies = await layoutAuthCookies(localURL);
    assert.deepEqual(cookies.map(cookie => cookie.name), [prefix + 'teacher', prefix + 'student']);
    for (const { name, value, url } of cookies) {
      assert.equal(new URL(url).origin, protocol + '//127.0.0.1:3000');
      const claims = await verifyProxyCookie(value, key);
      assert.equal(claims?.role, name.slice(prefix.length));
    }
    process.env.OPENPBL_DEPLOYMENT_ID = 'other';
    assert.equal(await verifyProxyCookie(cookies[0].value, key), null);
  }
  await assert.rejects(layoutAuthCookies('https://campus.example.test'), /local instance/);
});

test('failed traces retain diagnostics without the fixture cookies', async t => {
  const output = await mkdtemp(path.join(tmpdir(), 'layout-fixture-test-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const destination = path.join(output, 'report.zip');
  const source = new JSZip();
  source.file('trace.network', 'request A-fixture B-fixture A-fixture');
  source.file('resources/screenshot', Buffer.from([0, 253, 1]));
  const tracing = { stop: async ({ path }) => writeFile(path, await source.generateAsync({ type: 'nodebuffer' })) };
  await stopLayoutTrace({ tracing }, destination, [{ value: 'A-fixture' }, { value: 'B-fixture' }]);
  const report = await JSZip.loadAsync(await readFile(destination));
  assert.equal(await report.file('trace.network').async('string'), 'request ********* ********* *********');
  assert.deepEqual(await report.file('resources/screenshot').async('nodebuffer'), Buffer.from([0, 253, 1]));
});
