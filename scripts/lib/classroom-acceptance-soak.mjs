const RESOURCE_METRICS = ['process_start_time_seconds', 'process_resident_memory_bytes', 'nodejs_heap_size_used_bytes',
  'openpbl_process_external_memory_bytes', 'openpbl_process_array_buffer_bytes'];

/** Preserve the original scrape, including unknown values and worker clocks.
 * This does not issue a request or change the existing collection cadence.
 */
export function resourceMetricLines(text) {
  return text.split('\n').filter(line => /^(process_(cpu|resident|heap|start)|nodejs_(heap|eventloop|external)|classroom_(ai|ws|persistence)|openpbl_(process|document_review|pending_save|runtime_asset|published_design_cache|course_admission|course_read_worker|course_read_queue|learning_event_batch|mutation_phase_seconds))/.test(line));
}

export function parseResourceSample(text) {
  const values = {};
  for (const name of RESOURCE_METRICS) {
    const line = text.split('\n').find(value => value.startsWith(`${name} `));
    const token = line?.slice(name.length + 1).trim();
    const value = token && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(token) ? Number(token) : null;
    values[name] = value !== null && Number.isFinite(value) ? value : null;
  }
  values.mainThreadCpu = parseMainThreadCpuSample(text);
  return values;
}

/** Optional diagnosis only: old applications/unsupported runtimes have no CPU
 * observation. The raw resource journal already retains openpbl_process_*.
 */
export function parseMainThreadCpuSample(text) {
  const lines = text.split('\n');
  const number = name => {
    const matches = lines.filter(line => line.startsWith(`${name} `));
    const token = matches.length === 1 ? matches[0].slice(name.length + 1).trim() : '';
    const value = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(token) ? Number(token) : null;
    return value !== null && Number.isFinite(value) && value >= 0 ? value : null;
  };
  const prefix = 'openpbl_process_main_thread_cpu';
  const supported = number(`${prefix}_supported`);
  const available = number(`${prefix}_sample_available`);
  const user = number(`${prefix}_seconds{mode="user"}`);
  const system = number(`${prefix}_seconds{mode="system"}`);
  const time = number(`${prefix}_sample_time_seconds`);
  const monotonic = number(`${prefix}_sample_monotonic_seconds`);
  const measured = supported === 1 && available === 1 && user !== null && system !== null && time > 0 && monotonic !== null;
  return { status: measured ? 'measured' : 'unknown',
    supported: supported === 1 ? true : supported === 0 ? false : null,
    sampleAvailable: available === 1 ? true : available === 0 ? false : null,
    userSeconds: measured ? user : null, systemSeconds: measured ? system : null,
    sampleTimeSeconds: measured ? time : null, sampleMonotonicSeconds: measured ? monotonic : null };
}

/** Native cumulative readings are usable only within the same actual process.
 * This is a sampled interval average, never CPU ownership of a request.
 */
export function mainThreadCpuInterval(previous, current) {
  const unknown = reason => ({ status: 'unknown', reason, userSeconds: null, systemSeconds: null, elapsedSeconds: null, averageCores: null });
  const before = previous?.values?.mainThreadCpu; const after = current?.values?.mainThreadCpu;
  if (before?.status !== 'measured' || after?.status !== 'measured') return unknown('missing-or-invalid-sample');
  if (!Number.isSafeInteger(previous.pid) || previous.pid <= 0 || previous.pid !== current.pid
    || !(previous.values.process_start_time_seconds > 0) || !Number.isFinite(previous.values.process_start_time_seconds)
    || previous.values.process_start_time_seconds !== current.values.process_start_time_seconds) return unknown('unknown-or-changed-process');
  const numbers = ['userSeconds', 'systemSeconds', 'sampleTimeSeconds', 'sampleMonotonicSeconds'];
  if (numbers.some(key => !Number.isFinite(before[key]) || before[key] < 0 || !Number.isFinite(after[key]) || after[key] < 0)
    || before.sampleTimeSeconds <= 0 || after.sampleTimeSeconds < before.sampleTimeSeconds
    || after.sampleMonotonicSeconds <= before.sampleMonotonicSeconds) return unknown('invalid-or-nonadvancing-clock');
  if (after.userSeconds < before.userSeconds || after.systemSeconds < before.systemSeconds) return unknown('counter-regressed');
  const userSeconds = after.userSeconds - before.userSeconds; const systemSeconds = after.systemSeconds - before.systemSeconds;
  const elapsedSeconds = after.sampleMonotonicSeconds - before.sampleMonotonicSeconds;
  return { status: 'measured', userSeconds, systemSeconds, elapsedSeconds, averageCores: (userSeconds + systemSeconds) / elapsedSeconds };
}
