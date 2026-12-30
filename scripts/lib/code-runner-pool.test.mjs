import { test } from "node:test";
import assert from "node:assert/strict";
import { createRunnerPool } from "./code-runner-pool.mjs";

test("bounds in-flight and waiting work, rotates students and releases exactly once", async () => {
  const pool = createRunnerPool({ concurrency: 1, maxWaiting: 2 });
  const signal = new AbortController().signal;
  const finish = await pool.admit("one", signal);
  const second = pool.admit("two", signal);
  assert.equal(await pool.admit("one", signal), null);
  assert.equal(await pool.admit("two", signal), null);
  const third = pool.admit("three", signal);
  assert.equal(await pool.admit("four", signal), null);
  finish(); finish();
  assert.deepEqual(pool.stats(), { active: 1, waiting: 1, concurrency: 1, maxWaiting: 2 });
  (await second)();
  (await third)();
  assert.equal(pool.stats().active, 0);
});

test("canceled, expired and shutdown work never starts", async () => {
  const pool = createRunnerPool({ concurrency: 1, waitMs: 10 });
  const signal = new AbortController().signal;
  const finish = await pool.admit("one", signal);
  const abort = new AbortController();
  const canceled = pool.admit("two", abort.signal);
  abort.abort();
  assert.equal(await canceled, null);
  assert.equal(await pool.admit("two", signal), null);
  const stopped = pool.admit("three", signal);
  pool.close();
  assert.equal(await stopped, null);
  finish();
  assert.equal(await pool.admit("four", signal), null);
  assert.equal(pool.stats().active + pool.stats().waiting, 0);
});
