import assert from 'node:assert/strict';
import test from 'node:test';
import { pairCapacityRequestTiming } from './capacity-request-timing.mjs';

test('pairs each request without adding nested action phases or different requests', () => {
  const first = pairCapacityRequestTiming({ category: 'draft-projection', requestId: 'first', elapsedMs: 600,
    serverTiming: 'authenticate;dur=3, action;dur=30, write;dur=4, proxy;dur=5, dispatch;dur=100, handler;dur=50' });
  const second = pairCapacityRequestTiming({ category: 'draft-projection', requestId: 'second', elapsedMs: 120,
    serverTiming: 'proxy;dur=10, dispatch;dur=20, handler;dur=80' });
  assert.equal(first.outsideMeasuredMs, 445);
  assert.equal(second.outsideMeasuredMs, 10);
  assert.equal(first.requestId, 'first');
  assert.equal(first.phases.action, 30);
});

test('missing outer phases leave the residual unmeasured', () => {
  for (const serverTiming of [null, 'action;dur=5', 'proxy;dur=1, dispatch;dur=2']) {
    assert.equal(Object.hasOwn(pairCapacityRequestTiming({ elapsedMs: 20, serverTiming }), 'outsideMeasuredMs'), false);
  }
});

test('keeps small negative residuals visible rather than hiding clock rounding', () => {
  const result = pairCapacityRequestTiming({ elapsedMs: 9.5, serverTiming: 'proxy;dur=1, dispatch;dur=2, handler;dur=7' });
  assert.equal(result.outsideMeasuredMs, -0.5);
});

test('keeps queue and worker spans with offsets, including failed and repeated attempts', () => {
  const timing = pairCapacityRequestTiming({ elapsedMs: 100, serverTiming:
    'course-queue;dur=23.500;desc="start=4;end=27.5;outcome=ok", worker-courses-read;dur=4.000;desc="worker-start=0;worker-end=4;outcome=ok", '
    + 'progress-read;dur=15.2;desc="start=30;end=45.2;outcome=error", progress-read;dur=8.7;desc="start=78;end=86.7;outcome=ok", handler;dur=94' });
  assert.deepEqual(timing.phases, { 'course-queue': 23.5, 'worker-courses-read': 4, 'progress-read': 15.2, 'progress-read#2': 8.7, handler: 94 });
});
