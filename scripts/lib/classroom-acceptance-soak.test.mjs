import test from 'node:test';
import assert from 'node:assert/strict';
import { parseResourceSample, parseMainThreadCpuSample, mainThreadCpuInterval, resourceMetricLines } from './classroom-acceptance-soak.mjs';

const cpuMetrics = ({ user = 2, system = 0.25, supported = 1, available = 1, time = 1700000000, monotonic = 10 } = {}) => [
  `openpbl_process_main_thread_cpu_seconds{mode="user"} ${user}`,
  `openpbl_process_main_thread_cpu_seconds{mode="system"} ${system}`,
  `openpbl_process_main_thread_cpu_supported ${supported}`,
  `openpbl_process_main_thread_cpu_sample_available ${available}`,
  `openpbl_process_main_thread_cpu_sample_time_seconds ${time}`,
  `openpbl_process_main_thread_cpu_sample_monotonic_seconds ${monotonic}`,
].join('\n');

test('original resource capture retains worker generations, CPU and sample clocks including NaN without changing memory evidence', () => {
  const original = ['process_start_time_seconds 1000', 'process_resident_memory_bytes 200', 'nodejs_heap_size_used_bytes 100',
    'openpbl_process_external_memory_bytes 20', 'openpbl_process_array_buffer_bytes 10', cpuMetrics()];
  const worker = ['openpbl_course_read_worker_generation{slot="0"} 3',
    'openpbl_course_read_worker_cpu_microseconds{slot="0",kind="user"} 0',
    'openpbl_course_read_worker_cpu_microseconds{slot="0",kind="system"} 7',
    'openpbl_course_read_worker_sample_time_seconds{slot="0"} 1700000000.123',
    'openpbl_course_read_worker_sample_monotonic_seconds{slot="0"} 12.5',
    'openpbl_course_read_worker_cpu_microseconds{slot="1",kind="user"} Nan',
    'openpbl_course_read_worker_generation{slot="1"} Nan',
    'openpbl_course_read_worker_memory_bytes{slot="1",kind="heapUsed"} Nan',
    'openpbl_course_read_worker_state{state="enabled"} 1', 'openpbl_course_read_queue_oldest_seconds 0'];
  const selected = resourceMetricLines([...original, ...worker, 'unrelated_debug_metric 42', '# HELP worker private'].join('\n'));
  for (const line of worker) assert.ok(selected.includes(line));
  assert.ok(!selected.some(line => line.startsWith('unrelated') || line.startsWith('#')));
  assert.deepEqual(parseResourceSample(selected.join('\n')), parseResourceSample(original.join('\n')));
});

test('optional main-thread CPU retains cumulative values, capability and original clocks without inventing legacy samples', () => {
  assert.deepEqual(parseResourceSample(cpuMetrics()).mainThreadCpu, { status: 'measured', supported: true, sampleAvailable: true,
    userSeconds: 2, systemSeconds: 0.25, sampleTimeSeconds: 1700000000, sampleMonotonicSeconds: 10 });
  assert.deepEqual(parseMainThreadCpuSample(''), { status: 'unknown', supported: null, sampleAvailable: null,
    userSeconds: null, systemSeconds: null, sampleTimeSeconds: null, sampleMonotonicSeconds: null });
  assert.equal(parseMainThreadCpuSample(cpuMetrics({ user: 0, system: 0 })).userSeconds, 0);
  const unsupported = parseMainThreadCpuSample(cpuMetrics({ supported: 0, available: 0 }));
  assert.equal(unsupported.supported, false);
  assert.equal(unsupported.sampleAvailable, false);
  assert.equal(unsupported.userSeconds, null); // Stale values cannot override unknown capability.
  for (const text of [cpuMetrics({ available: 0 }), cpuMetrics({ user: 'NaN' }), cpuMetrics({ user: -1 }), cpuMetrics({ system: 'Infinity' }),
    cpuMetrics({ time: 0 }), cpuMetrics({ time: 'NaN' }), cpuMetrics({ monotonic: 'NaN' }), cpuMetrics({ monotonic: -1 }),
    cpuMetrics().replace(/^.*mode="system".*\n/m, ''), `${cpuMetrics()}\nopenpbl_process_main_thread_cpu_seconds{mode="user"} 3`]) {
    assert.equal(parseMainThreadCpuSample(text).status, 'unknown');
    assert.equal(parseMainThreadCpuSample(text).userSeconds, null);
  }
});

test('CPU interval uses native monotonic sample clocks and only the same actual process, with reset/missing/duplicate samples unknown', () => {
  const entry = options => ({ pid: 42, values: parseResourceSample(`process_start_time_seconds 1000\n${cpuMetrics(options)}`) });
  const previous = entry(); const current = entry({ user: 2.6, system: 0.65, time: 1700000004, monotonic: 12 });
  const interval = mainThreadCpuInterval(previous, current);
  assert.equal(interval.status, 'measured');
  assert.equal(interval.elapsedSeconds, 2); // Wall elapsed 4s is not the denominator.
  assert.ok(Math.abs(interval.averageCores - 0.5) < 1e-12);
  for (const damage of [
    sample => { delete sample.pid; }, sample => { sample.pid = 43; },
    sample => { delete sample.values.process_start_time_seconds; }, sample => { sample.values.process_start_time_seconds = 1001; },
    sample => { sample.values.mainThreadCpu = parseMainThreadCpuSample(''); },
    sample => { sample.values.mainThreadCpu.sampleMonotonicSeconds = 10; },
    sample => { sample.values.mainThreadCpu.sampleMonotonicSeconds = 9; },
    sample => { sample.values.mainThreadCpu.sampleTimeSeconds = 1699999999; },
    sample => { sample.values.mainThreadCpu.userSeconds = 1.9; }, sample => { sample.values.mainThreadCpu.systemSeconds = 0.1; },
    sample => { sample.values.mainThreadCpu.userSeconds = NaN; },
  ]) {
    const altered = structuredClone(current); damage(altered);
    const observed = mainThreadCpuInterval(previous, altered);
    assert.equal(observed.status, 'unknown');
    assert.equal(observed.averageCores, null);
  }
  assert.equal(mainThreadCpuInterval(previous, previous).status, 'unknown');
  assert.equal(mainThreadCpuInterval(undefined, current).status, 'unknown');
});
test('blank/malformed resource values stay unknown while explicit zero is observed', () => {
  for (const invalid of ['', ' ', '\t', 'NaN', '+Inf', 'Infinity', '0x10', '1 2']) {
    assert.equal(parseResourceSample(`process_resident_memory_bytes ${invalid}`).process_resident_memory_bytes, null, invalid);
  }
  for (const [raw, expected] of [['0', 0], ['0.0', 0], ['1.2e9', 1.2e9]]) {
    assert.equal(parseResourceSample(`process_resident_memory_bytes ${raw}`).process_resident_memory_bytes, expected);
  }
});
