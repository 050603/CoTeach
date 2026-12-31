import assert from 'node:assert/strict';
import test from 'node:test';
import { assessParallelClassrooms, classroomProfiles } from './parallel-classrooms.mjs';

function fixture(profile = 'routine') {
  const { rooms, rounds, students } = classroomProfiles[profile];
  const count = rounds * students;
  const metric = (n, ms = 200) => ({ count: n, p95Ms: ms, maxMs: ms });
  const modes = ['learning', 'draft'];
  const reports = Array.from({ length: rooms }, (_, room) => ({
    profile, rounds, executionMode: 'incremental', network: { transportMode: 'isolated' },
    startedAt: '2026-12-01T10:01Z', finishedAt: '2026-12-01T10:05Z',
    workload: { students }, outcome: 'measured', errors: [], boundaryChecked: true, progressReceipts: count, progressReadbacks: students,
    fixture: { instanceId: 'room' + room, offeringId: 'offering' + room, classroomId: 'slides' + room,
      userIds: Array.from({ length: students + 2 }, (_, i) => room + '-' + i) },
    byMode: Object.fromEntries(modes.map(mode => [mode, { projection: metric(rounds), lastReceiver: metric(rounds) }])),
    batches: modes.flatMap(mode => Array.from({ length: rounds }, (_, round) => ({
      mode, round, durationMs: 4200, projection: { receivers: students + 2, websocket: metric(students + 2) },
    }))),
    metrics: { join: metric(students), 'recovery-state': metric(students), 'draft-draft': metric(count),
      'learning-state': metric(count), 'learning-progress': metric(count), 'learning-projection-read': metric(count),
      'draft-state': metric(count), 'draft-heartbeat': metric(count), 'learning-heartbeat': metric(count) },
  }));
  const preparation = { startedAt: '2026-12-01T10:00Z', stopObservedAt: '2026-12-01T10:06Z', providers: 'simulated',
    drained: true, peakCourses: 2, peakCalls: 4, limit: 4, peakDrafts: 1, draftLimit: 1, completed: 40, receipts: 120,
    beforeDrain: ['A', 'B'].map(id => ({ id, completed: 19 })),
    teachers: ['A', 'B'].map(id => ({ id, completed: 20, calls: 60, maxGapMs: 700, maxWaitMs: 300,
      firstCallAt: '2026-12-01T10:00Z', lastCallAt: '2026-12-01T10:05Z' })) };
  return { reports, preparation, check: () => assessParallelClassrooms(profile, reports, preparation) };
}

test('each class and phase must independently meet latency and receipt targets', () => {
  const { reports, check } = fixture();
  assert.equal(check().passed, true);
  reports[0].metrics['draft-state'].p95Ms = reports[0].metrics['draft-state'].maxMs = 1_001;
  reports[1].byMode.learning.lastReceiver.maxMs = 1_001;
  reports[1].progressReceipts--;
  const result = check();
  assert.equal(result.passed, false);
  assert.equal(result.roomChecks[0].reads, false);
  assert.equal(result.roomChecks[1].projection, false);
  assert.equal(result.roomChecks[1].data, false);
});

test('missing samples, cross-class identity, hidden timeouts and stalled preparation cannot pass', () => {
  for (const mutate of [
    ([a]) => { delete a.metrics['learning-progress']; },
    ([a]) => { a.metrics['learning-state'].p95Ms = null; },
    ([a]) => { a.metrics['draft-heartbeat'].count--; },
    ([a]) => { a.batches[0].projection.receivers--; },
    ([a]) => { a.progressReadbacks--; },
    ([a]) => { a.batches[0].durationMs = 5_001; },
    ([a]) => { a.errors.push('cross-classroom delivery'); },
    ([a, b]) => { a.fixture.userIds[0] = b.fixture.userIds[0]; },
    ([a, b]) => { b.fixture.instanceId = a.fixture.instanceId; },
    (_, prep) => { prep.stopObservedAt = '2026-12-01T10:02Z'; },
    (_, prep) => { prep.teachers[0].maxGapMs = 5_001; },
    (_, prep) => { prep.teachers[0].maxWaitMs = null; },
    (_, prep) => { prep.teachers[1].firstCallAt = '2026-12-01T10:02Z'; },
    (_, prep) => { prep.teachers[0].lastCallAt = '2026-12-01T10:04Z'; },
    (_, prep) => { prep.completed--; prep.receipts -= 3; },
    (_, prep) => { prep.receipts--; },
    (_, prep) => { prep.peakCalls++; },
    (_, prep) => { prep.peakCalls = 1; },
    (_, prep) => { prep.peakDrafts = 2; },
    (_, prep) => { prep.drained = false; },
  ]) {
    const { reports, preparation, check } = fixture();
    mutate(reports, preparation);
    assert.equal(check().passed, false, String(mutate));
  }
});

test('a synchronized burst is separately labelled and still requires post-burst recovery', () => {
  const { reports, check } = fixture('burst');
  reports[0].outcome = 'latency-failed';
  reports[0].metrics['learning-progress'].p95Ms = reports[0].metrics['learning-progress'].maxMs = 2_500;
  assert.equal(check().passed, true);
  assert.equal(reports[0].outcome, 'latency-failed');
  delete reports[1].metrics['recovery-state'];
  assert.equal(check().passed, false);
  const stress = fixture('stress');
  assert.equal(stress.check().passed, true);
  stress.reports.pop();
  assert.equal(stress.check().passed, false);
});
