import assert from 'node:assert/strict';
import test from 'node:test';
import { checkReleaseReady } from '../../deploy/check-release-ready.mjs';

test('requires authorized readiness and the unique named database leader, without forwarding credentials to the runner', async () => {
  const calls = [];
  const request = async (url, options) => {
    calls.push(url);
    const web = url.endsWith('/api/health/ready');
    assert.equal(options.headers?.authorization, web ? 'Bearer synthetic' : undefined);
    assert.equal(options.redirect, 'error');
    return Response.json(web ? { status: 'ready' } : { ok: true });
  };
  const check = (row, overrides) => checkReleaseReady({
    appPort: '3147', runnerPort: '3148', token: 'synthetic', request,
    database: { $queryRaw: async () => [row] }, ...overrides,
  });
  const healthy = { owners: 1, leaders: 1 };
  await check(healthy);
  assert.deepEqual(calls, ['http://127.0.0.1:3147/api/health/ready', 'http://127.0.0.1:3148/health']);
  for (const row of [{ owners: 0, leaders: 0 }, { owners: 1, leaders: 0 }, { owners: 2, leaders: 1 }]) {
    await assert.rejects(check(row), /leader/);
  }
  await assert.rejects(check(healthy, { request: async () => Response.json({ status: 'not_ready' }) }), /not ready/);
  await assert.rejects(check(healthy, { request: async () => Response.json({ status: 'ready' }) }), /runner/);
  await check(healthy, { runnerPort: undefined });
});
