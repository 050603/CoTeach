import assert from 'node:assert/strict';
import test from 'node:test';
import { createCompletionResponseTracker, isCompletionResponseCleanupCancellation, isCompletionConsoleNavigationCancellation } from './completion-review-response-tracker.mjs';

function fixture() {
  const completed = []; const failures = [];
  const tracker = createCompletionResponseTracker({ completed: response => completed.push(response),
    failed: (metadata, error) => failures.push({ metadata, error }) });
  return { tracker, completed, failures };
}

test('the same native failed request releases a stuck response.finished waiter', async () => {
  const { tracker, completed, failures } = fixture(); const request = {};
  tracker.response({ request: () => request, finished: () => new Promise(() => {}) }, { path: '/api/lecture-chat' });
  tracker.requestFailed(request);
  await tracker.drain(50);
  assert.equal(tracker.pending.size, 0); assert.deepEqual(completed, []); assert.deepEqual(failures, []);
});

test('an unrelated cancellation does not hide a genuinely pending response', async () => {
  const { tracker } = fixture();
  tracker.response({ request: () => ({}), finished: () => new Promise(() => {}) }, { client: 'student-2', path: '/api/public-discussion' });
  tracker.requestFailed({});
  await assert.rejects(tracker.drain(10), /student-2.*public-discussion/);
  assert.equal(tracker.pending.size, 1);
});

test('cancellation delivered before response does not register a dangling waiter', async () => {
  const { tracker } = fixture(); const request = {};
  tracker.requestFailed(request);
  tracker.response({ request: () => request, finished: () => new Promise(() => {}) }, {});
  await tracker.drain(50); assert.equal(tracker.pending.size, 0);
});

test('a completed response is retained once', async () => {
  const { tracker, completed, failures } = fixture(); const request = {};
  const response = { request: () => request, finished: async () => null };
  tracker.response(response, {}); await tracker.drain(50);
  assert.deepEqual(completed, [response]); assert.deepEqual(failures, []);
});

test('a finished collector error remains an explicit failure', async () => {
  const { tracker, failures } = fixture(); const error = new Error('transport measurement failed');
  tracker.response({ request: () => ({}), finished: async () => { throw error; } }, { path: '/api/courses' });
  await tracker.drain(50);
  assert.deepEqual(failures, [{ metadata: { path: '/api/courses' }, error }]);
});

test('draining also waits for asynchronous response diagnostic collection', async () => {
  let release; let retained = false;
  const tracker = createCompletionResponseTracker({ completed: async () => {
    await new Promise(resolve => { release = resolve; }); retained = true;
  }, failed: error => { throw error; } });
  tracker.response({ request: () => ({}), finished: async () => null }, {});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(tracker.pending.size, 1); release(); await tracker.drain(50);
  assert.equal(retained, true); assert.equal(tracker.pending.size, 0);
});

test('only same-client successful response closed by the explicit context cleanup is a collector cancellation', () => {
  const windows = [{ client: 'layout', reason: 'context-close', startedAtMs: 100, finishedAtMs: 150 }];
  const metadata = { client: 'layout', receivedHttpStatus: 200 }; const error = new Error('Target page, context or browser has been closed');
  assert.equal(isCompletionResponseCleanupCancellation(metadata, error, windows, 120), true);
  assert.equal(isCompletionResponseCleanupCancellation({ ...metadata, client: 'other' }, error, windows, 120), false);
  assert.equal(isCompletionResponseCleanupCancellation({ ...metadata, receivedHttpStatus: 503 }, error, windows, 120), false);
  assert.equal(isCompletionResponseCleanupCancellation(metadata, new Error('ECONNRESET'), windows, 120), false);
  assert.equal(isCompletionResponseCleanupCancellation(metadata, error, [{ ...windows[0], reason: 'reload' }], 120), false);
  assert.equal(isCompletionResponseCleanupCancellation(metadata, error, windows, 2000), false);
});

test('presence cancellation requires the corresponding native abort in the explicit reload window; real timeout remains an error', () => {
  const windows = [{ client: 'student-1', reason: 'reload', startedAtMs: 100, finishedAtMs: 150 }];
  const entry = { client: 'student-1', at: 125, console: '[presence] synchronization failed TypeError: Failed to fetch' };
  const row = { client: 'student-1', path: '/api/courses/course/presence', status: 0, networkFailure: 'net::ERR_ABORTED', finishedAtMs: 126 };
  assert.equal(isCompletionConsoleNavigationCancellation(entry, windows, [row]), true);
  assert.equal(isCompletionConsoleNavigationCancellation(entry, [], [row]), false);
  assert.equal(isCompletionConsoleNavigationCancellation(entry, windows, [{ ...row, path: '/api/learning-events' }]), false);
  assert.equal(isCompletionConsoleNavigationCancellation(entry, windows, [{ ...row, networkFailure: 'net::ERR_CONNECTION_RESET' }]), false);
  assert.equal(isCompletionConsoleNavigationCancellation({ ...entry, console: '[session] Course synchronization failed: TypeError: 服务器响应超时' }, windows, [row]), false);
});
