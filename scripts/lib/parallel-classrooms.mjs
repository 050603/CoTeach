// A classroom receives its own verdict. Combining samples across classes
// could hide a class that is consistently delayed by the other one.
export const classroomProfiles = {
  routine: { rooms: 2, students: 40, rounds: 20, cadenceMs: 5_000 },
  burst: { rooms: 2, students: 40, rounds: 10, cadenceMs: 0 },
  stress: { rooms: 3, students: 40, rounds: 10, cadenceMs: 0 },
};

const modes = ['learning', 'draft'];
const within = (metric, count, p95, max = 5_000) => metric?.count === count
  && Number.isFinite(metric.p95Ms) && metric.p95Ms >= 0 && metric.p95Ms <= p95
  && Number.isFinite(metric.maxMs) && metric.maxMs >= metric.p95Ms && metric.maxMs <= max;

export function assessParallelClassrooms(profile, reports, preparation) {
  const { rooms, students, rounds, cadenceMs } = classroomProfiles[profile];
  const operations = rounds * students;
  const roomChecks = reports.map(room => {
    const metrics = room.metrics;
    const teacher = key => modes.every(mode => within(room.byMode[mode]?.[key], rounds, 500, 1_000));
    const reads = ['learning-state', 'draft-state', 'learning-projection-read'];
    const writes = ['draft-draft', 'learning-progress'];
    return {
      data: room.profile === profile && room.executionMode === 'incremental'
        && room.network.transportMode === 'isolated' && room.workload.students === students
        && room.rounds === rounds && room.errors.length === 0 && room.boundaryChecked === true
        && room.progressReceipts === operations && room.progressReadbacks === students
        && ['measured', 'latency-failed'].includes(room.outcome)
        && room.batches.length === rounds * modes.length
        && modes.every(mode => new Set(room.batches.filter(b => b.mode === mode).map(b => b.round)).size === rounds)
        && room.batches.every(b => b.projection.receivers === students + 2 && b.projection.websocket.count === students + 2),
      projection: teacher('projection') && teacher('lastReceiver'),
      join: within(metrics.join, students, 2_000),
      reads: reads.every(key => within(metrics[key], operations, cadenceMs ? 1_000 : 2_000)),
      saves: writes.every(key => within(metrics[key], operations, cadenceMs ? 2_000 : 3_000)),
      heartbeat: modes.every(mode => within(metrics[mode + '-heartbeat'], operations, 5_000)),
      recovery: within(metrics['recovery-state'], students, 1_000),
      // The closed-loop load must not silently slow down when the system is busy.
      cadence: !cadenceMs || room.batches.every(b => b.durationMs <= cadenceMs),
    };
  });
  const distinct = field => new Set(reports.map(room => room.fixture[field]).filter(Boolean)).size === rooms;
  const firstRoomStart = Math.min(...reports.map(room => Date.parse(room.startedAt)));
  const lastRoomFinish = Math.max(...reports.map(room => Date.parse(room.finishedAt)));
  const checks = {
    isolation: reports.length === rooms && distinct('instanceId') && distinct('offeringId') && distinct('classroomId')
      && reports.every(room => room.fixture.userIds.length === students + 2)
      && new Set(reports.flatMap(room => room.fixture.userIds)).size === rooms * (students + 2),
    overlap: reports.every(room => Date.parse(preparation.startedAt) <= Date.parse(room.startedAt)
      && Date.parse(preparation.stopObservedAt) >= Date.parse(room.finishedAt))
      && Math.max(...reports.map(room => Date.parse(room.startedAt))) < Math.min(...reports.map(room => Date.parse(room.finishedAt))),
    // Four page calls and one draft are eligible together. Serializing all
    // calls would also respect the quota but would leave usable slots idle.
    utilization: preparation.limit >= 2 && preparation.peakCalls === Math.min(5, preparation.limit)
      && preparation.draftLimit === 1 && preparation.peakDrafts === 1 && preparation.peakCourses === 2,
    preparation: preparation.providers === 'simulated' && preparation.drained === true
      && preparation.receipts === preparation.completed * 3
      && preparation.completed === preparation.teachers.reduce((sum, teacher) => sum + teacher.completed, 0)
      && preparation.teachers.length === 2 && new Set(preparation.teachers.map(t => t.id)).size === 2
      && preparation.teachers.every(t => t.completed > 0 && t.calls === 3 * t.completed
        && Date.parse(t.firstCallAt) <= firstRoomStart && Date.parse(t.lastCallAt) >= lastRoomFinish - 5_000
        && [t.maxGapMs, t.maxWaitMs].every(ms => Number.isFinite(ms) && ms >= 0 && ms <= 5_000)
        && preparation.beforeDrain.some(row => row.id === t.id && row.completed > 0)),
  };
  const passed = [...roomChecks, checks].every(group => Object.values(group).every(value => value === true));
  return { profile, passed, checks, roomChecks };
}
