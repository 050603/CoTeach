import { createHash } from 'node:crypto';
import { designHandoffFingerprint, type HandoffSource } from '@/lib/course-design/handoff-identity';
import { fingerprintGenerationValue } from './page-checkpoints';
import type { GenerationRecoveryState } from './recovery-policy';
import type { ClassroomGenerationScope } from './generation-scope';

export type SubmissionJobVersion = {
  jobId: string; courseId: string; kind: 'COURSE_DESIGN' | 'COURSE_CONTENT'; version: number;
  createdAt: Date; ticketTime: Date | null; status: string | null; attempt: number | null;
  completedAt: Date | null; classroomId: string | null; teacherReviewAt: Date | null;
  firstPassSealRecorded: boolean; teacher: boolean | null; requestedBy?: string | null; ledgerComplete: boolean | null;
  request: HandoffSource & { generationScope?: ClassroomGenerationScope; designHandoffId?: string;
    updateTarget?: boolean; generationRecovery?: GenerationRecoveryState };
};
export type SubmissionReceipt = {
  jobId: string; step: string; handoff: string | null; executionId: string | null;
  callId: string | null; recoveryId: string | null; tokens: number | null; source: string | null;
  stage?: string | null; purpose?: string | null; attempt?: number | null; transportRetry?: boolean | null;
  inputTokens?: number | null; outputTokens?: number | null; cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null; reasoningTokens?: number | null;
  firstPreview: number | null; allComplete: number | null; providerOutcome: string | null;
  jobVersion?: number; authoringRequestId?: string | null; sectionFirstExecutable?: boolean | null;
  localReplayOutcome?: 'validated' | 'rejected';
  reservedCallIds?: string[];
};
export type SubmissionCharges = { amountMicroCny: number; callId: string }[];
type Scope = ClassroomGenerationScope | 'unknown';
type Version = { row: SubmissionJobVersion; handoff: string | null; time: Date | null; owner?: Original };
type Original = { key: string; authorId: string; design: Version[]; content: Version[]; conflicted: boolean;
  receipts: SubmissionReceipt[]; attributionIncomplete: boolean; ambiguousFirstPath?: boolean };

const sectionStep = /^section-evidence:(spoken-section:[1-9]\d*)$/u;
const replayStep = /^local-blueprint-replay:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const recoveryPrefix = 'recovery-call:v1:';
const key = (...parts: unknown[]) => JSON.stringify(parts);
const inWindow = (date: Date | null, since: Date, until: Date) => date !== null && date >= since && date < until;
const scopeOf = (row: SubmissionJobVersion): Scope => row.request.generationScope === 'full-course' || row.request.generationScope === 'test-lesson'
  ? row.request.generationScope : 'unknown';

function append<K, V>(map: Map<K, V[]>, id: K, value: V) {
  const list = map.get(id);
  if (list) list.push(value);
  else map.set(id, [value]);
}

function remember<K, V>(map: Map<K, Set<V>>, id: K, value: V) {
  const values = map.get(id);
  if (values) values.add(value);
  else map.set(id, new Set([value]));
}

function indexSubmissions(rows: readonly SubmissionJobVersion[]) {
  const slots = new Map<string, Version[]>();
  const originals = new Map<string, Original>();
  const handoffs = new Map<string, Set<Original>>();
  const observations = new Set<string>();
  const versions = [...rows].sort((a, b) => a.jobId.localeCompare(b.jobId) || a.version - b.version);
  for (const row of versions) {
    const observation = fingerprintGenerationValue({ ...row, createdAt: row.createdAt.getTime(), ticketTime: row.ticketTime?.getTime(),
      completedAt: row.completedAt?.getTime(), teacherReviewAt: row.teacherReviewAt?.getTime() });
    if (observations.has(observation)) continue;
    observations.add(observation);
    const { request } = row;
    const design = row.kind === 'COURSE_DESIGN';
    const scope = scopeOf(row);
    const handoff = design
      ? request.authoringRequestId && scope !== 'unknown' ? designHandoffFingerprint(row.jobId, request, scope) : null
      : request.updateTarget ? null : request.designHandoffId ?? null;
    const v: Version = { row, handoff, time: row.ticketTime ?? (!slots.has(row.jobId) ? row.createdAt : null) };
    append(slots, row.jobId, v);
    if (!design || !request.authoringRequestId) continue;
    const id = key(row.jobId, request.authoringRequestId);
    const orig: Original = originals.get(id) ?? { key: id, authorId: request.authoringRequestId, design: [], content: [],
      receipts: [], conflicted: false, attributionIncomplete: false };
    originals.set(id, orig);
    orig.design.push(v);
    v.owner = orig;
    if (handoff) remember(handoffs, handoff, orig);
  }
  for (const orig of originals.values()) {
    const rows = orig.design.map(v => v.row);
    // Promotion from a trial keeps one original teacher submission. Its confirmed source and author must agree.
    orig.conflicted = new Set(rows.map(r => r.courseId)).size > 1
      || new Set(rows.map(r => r.requestedBy).filter(Boolean)).size > 1
      || new Set(rows.map(r => r.teacher).filter(value => value !== null)).size > 1
      || new Set(rows.map(r => designHandoffFingerprint(r.jobId, r.request, 'full-course'))).size > 1
      || new Set(rows.filter(r => r.request.generationScope === 'test-lesson').map(r => r.request.testSectionId ?? null)).size > 1;
  }
  for (const history of slots.values()) {
    const byVersion = new Map<number, Version[]>();
    for (const v of history) append(byVersion, v.row.version, v);
    for (const records of byVersion.values()) {
      if (records.length > 1) for (const v of records) if (v.owner) v.owner.conflicted = true;
    }
    for (const v of history) {
      if (v.row.kind !== 'COURSE_CONTENT' || !v.handoff) continue;
      const matches = handoffs.get(v.handoff);
      if (matches?.size !== 1) continue;
      const [orig] = matches;
      if (orig.conflicted || byVersion.get(v.row.version)!.length > 1 || orig.design[0]!.row.courseId !== v.row.courseId
        || v.row.requestedBy && orig.design.some(d => d.row.requestedBy && d.row.requestedBy !== v.row.requestedBy)
        || v.row.request.authoringRequestId && v.row.request.authoringRequestId !== orig.authorId) continue;
      const design = orig.design.find(d => d.handoff === v.handoff)!.row;
      const claimed = v.row.request;
      if (claimed.generationScope && claimed.generationScope !== design.request.generationScope) continue;
      if (claimed.resourcePackage || claimed.confirmedPreparation || claimed.sourceContractRepair) {
        const sources = { ...design.request, resourcePackage: claimed.resourcePackage ?? design.request.resourcePackage,
          confirmedPreparation: claimed.confirmedPreparation ?? design.request.confirmedPreparation,
          sourceContractRepair: claimed.sourceContractRepair ?? design.request.sourceContractRepair };
        if (designHandoffFingerprint(design.jobId, sources, design.request.generationScope!) !== v.handoff) continue;
      }
      orig.content.push(v);
      v.owner = orig;
    }
  }
  return { originals, slots };
}

function attribute(receipt: SubmissionReceipt, slot: readonly Version[]) {
  if ((sectionStep.test(receipt.step) || replayStep.test(receipt.step))
    && (receipt.jobVersion == null || !receipt.handoff && !receipt.authoringRequestId)) return;
  let candidates = slot;
  const version = receipt.jobVersion;
  if (version !== undefined) {
    if (!Number.isSafeInteger(version) || version < 1) return;
    let upper = version;
    if (receipt.authoringRequestId && replayStep.test(receipt.step)) {
      // A local recompile seals the pre-recovery version. Replacement snapshots record the
      // final version of each occupant, so require both its interval and its original author.
      upper = slot.find(v => v.row.version >= version)?.row.version ?? version;
    }
    candidates = slot.filter(v => v.row.version === upper);
  }
  const eligible = candidates.filter(v => (receipt.authoringRequestId == null || v.owner?.authorId === receipt.authoringRequestId)
    && (receipt.handoff == null || v.handoff === receipt.handoff));
  const owners = new Set(eligible.map(v => v.owner));
  if (owners.size !== 1) return;
  const [owner] = owners;
  if (!owner || owner.conflicted) return;
  const handoffs = new Set(eligible.map(v => v.handoff));
  const handoff = handoffs.size === 1 ? eligible[0]!.handoff : null;
  return { owner, receipt: { ...receipt, handoff } };
}

function modelUsage(r: SubmissionReceipt) {
  return r.step.startsWith('model-usage:') && r.step !== 'model-usage:status';
}

function validUsage(r: SubmissionReceipt) {
  return Boolean(r.callId && r.step === 'model-usage:' + r.callId && r.tokens !== null && Number.isSafeInteger(r.tokens)
    && r.tokens >= 0 && (r.source === 'provider' || r.source === 'estimated'));
}

function reservedCalls(r: SubmissionReceipt): string[] {
  return [...new Set([r.callId, ...(r.reservedCallIds ?? [])].filter((id): id is string => typeof id === 'string' && Boolean(id.trim())))];
}

function performanceExecution(r: SubmissionReceipt) {
  return r.executionId && r.step === 'performance:v1:' + r.executionId ? r.executionId : null;
}

function receiptClaims(receipts: readonly SubmissionReceipt[], slots: Map<string, Version[]>) {
  const calls = new Map<string, Set<string>>(), reservations = new Map<string, Set<string>>();
  const replays = new Map<string, Set<string>>();
  const performance = new Map<string, { sources: Set<string>; firstPreview: Set<number>; allComplete: Set<number> }>();
  for (const raw of receipts) {
    const reservation = raw.step.startsWith(recoveryPrefix);
    const execution = performanceExecution(raw);
    if (!raw.callId && !reservation && !execution && !replayStep.test(raw.step)) continue;
    const located = attribute(raw, slots.get(raw.jobId) ?? []);
    const identity = [raw.jobId, located?.owner.key ?? null, located?.receipt.handoff ?? raw.handoff];
    if (execution) {
      const record = performance.get(execution) ?? { sources: new Set<string>(), firstPreview: new Set<number>(), allComplete: new Set<number>() };
      record.sources.add(key(...identity));
      if (raw.firstPreview != null) record.firstPreview.add(raw.firstPreview);
      if (raw.allComplete != null) record.allComplete.add(raw.allComplete);
      performance.set(execution, record);
    }
    if (replayStep.test(raw.step)) remember(replays, raw.step.toLowerCase(), key(...identity));
    if (reservation) {
      for (const id of reservedCalls(raw)) remember(reservations, id, key(...identity, raw.step, raw.recoveryId));
    }
    if (!raw.callId) continue;
    if (modelUsage(raw)) remember(calls, raw.callId,
      key(...identity, raw.step, raw.executionId, raw.recoveryId, raw.source, raw.tokens, raw.providerOutcome,
        raw.stage, raw.purpose, raw.attempt, raw.transportRetry, ...tokenDetails.map(field => raw[field])));
  }
  return { calls, reservations, replays, performance };
}

function recoveryRequests(versions: readonly Version[]) {
  const requests = new Map<string, { strategies: Set<string>; automatic: Set<boolean>; jobId: string; requestId: string }>();
  const observe = (jobId: string, cycleId: string, attempt: { requestId: string; strategy: string; automatic?: boolean }) => {
    if (!attempt.requestId) return;
    const id = key(jobId, cycleId, attempt.requestId);
    const record = requests.get(id) ?? { strategies: new Set<string>(), automatic: new Set<boolean>(), jobId, requestId: attempt.requestId };
    record.strategies.add(attempt.strategy);
    if (typeof attempt.automatic === 'boolean') record.automatic.add(attempt.automatic);
    requests.set(id, record);
  };
  for (const { row } of versions) {
    const state = row.request.generationRecovery;
    for (const [cycleId, cycle] of Object.entries(state?.cycles ?? {})) {
      for (const attempt of cycle.attempts ?? []) observe(row.jobId, cycleId, attempt);
    }
    if (state?.current) observe(row.jobId, state.current.cycleId, state.current);
  }
  const records = [...requests.values()];
  const automatic = records.filter(r => r.automatic.size === 1 && r.automatic.has(true));
  return { total: records.length, explicit: records.filter(r => r.automatic.size === 1 && r.automatic.has(false)).length,
    automatic,
    localRecompileRequests: records.filter(r => r.strategies.size === 1 && r.strategies.has('recompile')).length };
}

function observedStages(receipts: readonly SubmissionReceipt[], owners: Map<string, Set<string>>) {
  const stages = new Map<string, Set<boolean>>(), replays = new Map<string, Set<string>>();
  for (const r of receipts) {
    const step = sectionStep.exec(r.step)?.[1];
    if (step) {
      const observed = stages.get(step) ?? new Set<boolean>();
      if (typeof r.sectionFirstExecutable === 'boolean') observed.add(r.sectionFirstExecutable);
      stages.set(step, observed);
    } else if (replayStep.test(r.step)) {
      const id = r.step.toLowerCase();
      const observed = replays.get(id) ?? new Set<string>();
      if (r.localReplayOutcome === 'validated' || r.localReplayOutcome === 'rejected') observed.add(r.localReplayOutcome);
      replays.set(id, observed);
    }
  }
  const sectionFirstExecutable = [...stages].map(([stage, values]) => ({
    stage, outcome: values.size !== 1 ? 'unknown' as const : values.has(true) ? 'supported' as const : 'failed' as const,
  })).sort((a,b) => Number(a.stage.split(':')[1]) - Number(b.stage.split(':')[1]));
  const localBlueprintReplays = { observed: replays.size, validated: 0, rejected: 0, unknown: 0 };
  for (const [id, values] of replays) {
    if (values.size !== 1 || owners.get(id)?.size !== 1) localBlueprintReplays.unknown++;
    else if (values.has('validated')) localBlueprintReplays.validated++;
    else localBlueprintReplays.rejected++;
  }
  return { sectionFirstExecutable, conflictingSectionEvidence: [...stages.values()].filter(values => values.size > 1).length, localBlueprintReplays };
}

// Restrict labels to host-owned stages. Never expose arbitrary provider,
// source, course or page identifiers from an old or malformed checkpoint.
const knownStages = new Set([
  'legacy-course-authoring', 'knowledge-structure', 'ai-duration-planning', 'teaching-blueprint',
  'classic-course-outline', 'generate-classroom', 'generate-classroom-interactive', 'teaching-narration',
  'scene-content', 'scene-actions', 'agent-profiles', 'course-mind-map', 'web-search-query-rewrite', 'native-render-repair',
]);
const tokenDetails = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens'] as const;
type TokenDetail = typeof tokenDetails[number];
type TokenTotals = { calls: number; totalTokens: number | null; observed: Record<TokenDetail, number> }
  & Record<TokenDetail, number | null>;
function emptyTokens(): TokenTotals {
  return { calls: 0, totalTokens: null, inputTokens: null, outputTokens: null, cacheReadTokens: null,
    cacheWriteTokens: null, reasoningTokens: null,
    observed: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 } };
}
function emptyStage() {
  return { provider: emptyTokens(), estimated: emptyTokens(), repairCalls: 0, transportRetryCalls: 0,
    failedCalls: 0, abortedCalls: 0, matchedInvoiceCalls: 0, matchedInvoiceMicroCny: null as number | null };
}
type StageUsage = Record<string, ReturnType<typeof emptyStage>>;
const repairPurposes = new Set(['repair', 'native-render-repair', 'source-widget-repair', 'source-diagram-repair',
  'teaching-animation-resource-authoring', 'interactive-runtime-patch']);
const repairCall = (r: SubmissionReceipt) => Boolean(r.recoveryId || r.stage === 'native-render-repair'
  || r.purpose && repairPurposes.has(r.purpose));
const transportRetry = (r: SubmissionReceipt) => r.transportRetry === true || (r.attempt ?? 0) > 1;

function byStage(calls: readonly SubmissionReceipt[], charges: ReadonlyMap<string, number>) {
  const stages: StageUsage = {};
  for (const call of calls) {
    const stage = call.stage && knownStages.has(call.stage) ? call.stage : 'unknown';
    const metrics = stages[stage] ??= emptyStage();
    const tokens = call.source === 'provider' ? metrics.provider : metrics.estimated;
    tokens.calls++;
    tokens.totalTokens = (tokens.totalTokens ?? 0) + call.tokens!;
    // Cache and reasoning are subsets. Keep coverage per field so missing
    // detail is never interpreted as zero or added to the billed total.
    for (const field of tokenDetails) {
      const value = call[field];
      if (value == null || !Number.isSafeInteger(value) || value < 0) continue;
      tokens[field] = (tokens[field] ?? 0) + value;
      tokens.observed[field]++;
    }
    if (repairCall(call)) metrics.repairCalls++;
    if (transportRetry(call)) metrics.transportRetryCalls++;
    if (call.providerOutcome === 'failed') metrics.failedCalls++;
    if (call.providerOutcome === 'aborted') metrics.abortedCalls++;
    const amount = charges.get(call.callId!);
    if (amount !== undefined) {
      metrics.matchedInvoiceCalls++;
      metrics.matchedInvoiceMicroCny = (metrics.matchedInvoiceMicroCny ?? 0) + amount;
    }
  }
  return stages;
}

function aggregateStages(rows: readonly StageUsage[]) {
  const totals: StageUsage = {};
  for (const row of rows) for (const [stage, metrics] of Object.entries(row)) {
    const result = totals[stage] ??= emptyStage();
    for (const field of ['repairCalls', 'transportRetryCalls', 'failedCalls', 'abortedCalls', 'matchedInvoiceCalls'] as const) {
      result[field] += metrics[field];
    }
    if (metrics.matchedInvoiceMicroCny !== null) {
      result.matchedInvoiceMicroCny = (result.matchedInvoiceMicroCny ?? 0) + metrics.matchedInvoiceMicroCny;
    }
    for (const source of ['provider', 'estimated'] as const) {
      const tokens = result[source], usage = metrics[source];
      tokens.calls += usage.calls;
      if (usage.totalTokens !== null) tokens.totalTokens = (tokens.totalTokens ?? 0) + usage.totalTokens;
      for (const field of tokenDetails) {
        if (usage[field] !== null) tokens[field] = (tokens[field] ?? 0) + usage[field];
        tokens.observed[field] += usage.observed[field];
      }
    }
  }
  return totals;
}

function usageFor(orig: Original, claims: ReturnType<typeof receiptClaims>, charges: ReadonlyMap<string, number>) {
  const calls = new Map<string, SubmissionReceipt>(), conflicts = new Set<string>();
  const reservations = new Map<string, SubmissionReceipt[]>();
  let invalidUsageReceipts = 0;
  for (const r of orig.receipts) {
    if (r.step.startsWith(recoveryPrefix)) append(reservations, key(r.jobId, r.step), r);
    if (!modelUsage(r)) continue;
    if (!validUsage(r)) invalidUsageReceipts++;
    if (r.callId && claims.calls.get(r.callId)?.size !== 1) conflicts.add(r.callId);
    else if (validUsage(r)) calls.set(r.callId!, r);
  }
  let meteredReplacementCalls = 0;
  let meteredReservations = 0;
  for (const records of reservations.values()) {
    const r = records[0]!;
    if (!r.recoveryId || !r.handoff || new Set(records.map(other => other.callId).filter(Boolean)).size > 1
      || records.some(other => other.recoveryId !== r.recoveryId || other.handoff !== r.handoff)) continue;
    // An explicit transport refusal can lead to another physical call under this one reservation.
    const ids = new Set(records.flatMap(reservedCalls));
    let matched = 0;
    for (const id of ids) {
      const call = calls.get(id);
      if (call?.source === 'provider' && call.jobId === r.jobId && call.recoveryId === r.recoveryId
        && call.handoff === r.handoff && claims.reservations.get(id)?.size === 1) matched++;
    }
    if (matched) meteredReservations++;
    meteredReplacementCalls += matched;
  }
  const valid = [...calls.values()];
  const missingContentLedger = orig.design.some(v => v.row.status?.toLowerCase() === 'completed'
    && (!v.handoff || !orig.content.some(content => content.handoff === v.handoff)));
  const reconciled = !orig.attributionIncomplete && !conflicts.size && !invalidUsageReceipts
    && !missingContentLedger
    && [...orig.design, ...orig.content].every(v => v.row.ledgerComplete === true);
  const provider = valid.filter(v => v.source === 'provider'), estimated = valid.filter(v => v.source === 'estimated');
  const priced = [...calls.keys()].filter(id => charges.has(id));
  const subtotal = (records: SubmissionReceipt[]) => records.length || reconciled ? records.reduce((sum, r) => sum + r.tokens!, 0) : null;
  return { replacementReservations: reservations.size, meteredReplacementCalls,
    reservationsWithoutMeteringEvidence: reservations.size - meteredReservations,
    usage: { observedCalls: valid.length, conflictingCalls: conflicts.size, invalidUsageReceipts,
      byStage: byStage(valid, charges), repairCalls: valid.filter(repairCall).length,
      transportRetryCalls: valid.filter(transportRetry).length,
      unsuccessfulCalls: valid.filter(call => call.providerOutcome === 'failed' || call.providerOutcome === 'aborted').length,
      providerReportedCalls: provider.length, providerReportedTokens: subtotal(provider), estimatedCalls: estimated.length, estimatedTokens: subtotal(estimated),
      ledgerState: reconciled ? 'reconciled-jobs' : 'unknown-or-incomplete', matchedInvoiceCalls: priced.length,
      matchedInvoiceMicroCny: priced.length ? priced.reduce((sum, id) => sum + charges.get(id)!, 0) : null } };
}

function summarize(orig: Original, claims: ReturnType<typeof receiptClaims>, charges: ReadonlyMap<string, number>) {
  const first = orig.design[0]!, last = orig.design.at(-1)!;
  const versions = [...orig.design, ...orig.content];
  const contentVersions = orig.content.filter(v => v.handoff === last.handoff);
  const content = new Set(contentVersions.map(v => v.row.jobId)).size === 1 ? contentVersions.at(-1)?.row : undefined;
  const submittedAt = first.time!;
  const recovery = recoveryRequests(versions);
  const usage = usageFor(orig, claims, charges);
  const observations = observedStages(orig.receipts, claims.replays);
  const status = last.row.status?.toLowerCase(), contentStatus = content?.status?.toLowerCase();
  const completed = status === 'completed' && contentStatus === 'completed' && Boolean(content?.classroomId);
  const singleClaim = orig.design.length === 1 && orig.content.length === 1 && versions.every(v => v.row.attempt === 1);
  const recoveryMetering = orig.receipts.some(r => modelUsage(r) && Boolean(r.recoveryId));
  const knownPath = completed && !orig.ambiguousFirstPath && !observations.conflictingSectionEvidence
    && usage.usage.ledgerState === 'reconciled-jobs';
  const originalExecution = knownPath && singleClaim && !recovery.total && !recoveryMetering
    && !usage.replacementReservations && !observations.localBlueprintReplays.observed;
  const direct = originalExecution && !usage.usage.repairCalls && !usage.usage.transportRetryCalls
    && !usage.usage.unsuccessfulCalls && !observations.sectionFirstExecutable.some(s => s.outcome === 'failed');
  // A local model patch may happen in the original execution. Later attempts
  // need an explicit automatic receipt for this same job and request. Never
  // attribute a spare retry, trial promotion or orphan recovery to automation.
  const automaticPath = knownPath && recovery.total > 0 && recovery.automatic.length === recovery.total
    && orig.design.length === 1 && orig.content.length === 1
    && versions.every(({ row }) => row.attempt != null && row.attempt >= 1
      && row.attempt <= 1 + recovery.automatic.filter(r => r.jobId === row.jobId).length)
    && orig.receipts.every(r => !(modelUsage(r) || r.step.startsWith(recoveryPrefix)) || !r.recoveryId
      || recovery.automatic.some(a => a.jobId === r.jobId && a.requestId === r.recoveryId));
  const repaired = (originalExecution || automaticPath) && usage.usage.repairCalls > 0;
  const transportOnly = originalExecution && !usage.usage.repairCalls && usage.usage.transportRetryCalls > 0
    && !observations.sectionFirstExecutable.some(s => s.outcome === 'failed');
  const active = new Set(['pending', 'queued', 'running', 'paused', 'cancelling', 'review_available']);
  let outcome = 'unknown';
  if (status === 'cancelled' || contentStatus === 'cancelled') outcome = 'cancelled';
  else if (status === 'failed' || contentStatus === 'failed') outcome = 'failed';
  else if (completed) outcome = recovery.explicit ? 'completedAfterExplicitRecovery'
    : direct ? 'firstCompletionSupported' : repaired ? 'completedWithAutomaticRepair'
      : transportOnly ? 'completedAfterTransportRetry' : automaticPath ? 'completedAfterAutomaticRecovery' : 'completedPathUncertain';
  else if (status === 'completed' && !content) outcome = 'unmatchedHandoff';
  else if (active.has(status ?? '') || status === 'completed' && active.has(contentStatus ?? '')) outcome = 'inProgress';

  const perf = orig.receipts.filter(r => performanceExecution(r) && r.handoff
    && orig.content.some(v => v.row.jobId === r.jobId && v.handoff === r.handoff));
  const milestone = (r: SubmissionReceipt, name: 'firstPreview' | 'allComplete') => {
    const record = claims.performance.get(r.executionId!);
    if (record?.sources.size !== 1 || record[name].size !== 1) return null;
    return [...record[name]][0];
  };
  const duration = (times: Array<number | null | undefined>) => {
    const valid = times.filter((at): at is number => at != null && Number.isFinite(at) && at >= submittedAt.getTime());
    return valid.length ? Math.min(...valid) - submittedAt.getTime() : null;
  };
  const finalTimes = perf.filter(r => r.jobId === content?.jobId && r.handoff === last.handoff).map(r => milestone(r, 'allComplete'));
  return {
    submissionId: createHash('sha256').update('original-course-submission-v1\0' + orig.key).digest('hex').slice(0, 16),
    scope: scopeOf(first.row), finalScope: scopeOf(last.row),
    submittedAt: submittedAt.toISOString(), outcome, localRecompileRequests: recovery.localRecompileRequests,
    explicitRecoveries: recovery.explicit, automaticRecoveries: recovery.automatic.length,
    completedWithoutTeacherRecovery: direct || repaired || transportOnly || automaticPath,
    ...usage, ...observations,
    timeToFirstPreviewMs: duration(perf.map(r => milestone(r, 'firstPreview'))),
    timeToCompleteMs: completed ? duration(finalTimes) ?? duration([content?.completedAt?.getTime()]) : null,
    technicalDeliveryCompleted: completed, firstPassSealRecorded: Boolean(content?.classroomId && content.firstPassSealRecorded),
    teacherSignatureRecordedAt: content?.classroomId && content.teacherReviewAt && content.teacherReviewAt >= submittedAt
      ? content.teacherReviewAt.toISOString() : null,
  };
}

type Result = ReturnType<typeof summarize>;
function distribution(values: (number | null)[]) {
  const sorted = values.filter((v): v is number => v !== null).sort((a,b) => a - b);
  const quantile = (fraction: number) => sorted.length ? sorted[Math.ceil(sorted.length * fraction) - 1]! : null;
  return { observed: sorted.length, unknown: values.length - sorted.length, p50: quantile(.5), p95: quantile(.95) };
}

function group(rows: Result[]) {
  const outcomes: Record<string, number> = {};
  const counts = () => ({ supported: 0, failed: 0, unknown: 0 });
  const totals = counts(), byStage: Record<string, ReturnType<typeof counts>> = {};
  const replays = { observed: 0, validated: 0, rejected: 0, unknown: 0 };
  for (const r of rows) {
    outcomes[r.outcome] = (outcomes[r.outcome] ?? 0) + 1;
    for (const stage of r.sectionFirstExecutable) {
      const detail = byStage[stage.stage] ??= counts();
      detail[stage.outcome]++;
      totals[stage.outcome]++;
    }
    for (const state of ['observed', 'validated', 'rejected', 'unknown'] as const) replays[state] += r.localBlueprintReplays[state];
  }
  const technicalDeliveryCompleted = rows.filter(r => r.technicalDeliveryCompleted).length;
  const priced = rows.filter(r => r.usage.matchedInvoiceMicroCny !== null);
  const knownStages = totals.supported + totals.failed;
  const firstCompleted = outcomes.firstCompletionSupported ?? 0;
  const withoutTeacher = rows.filter(r => r.completedWithoutTeacherRecovery).length;
  const observedTokens = (name: 'providerReportedTokens' | 'estimatedTokens') => {
    const known = rows.flatMap(r => r.usage[name] ?? []);
    return known.length ? known.reduce((sum, n) => sum + n, 0) : null;
  };
  return { submissions: rows.length, outcomes, technicalDeliveryCompleted,
    firstCompletionSupported: firstCompleted, supportedFirstCompletionsPerSubmission: rows.length ? firstCompleted / rows.length : null,
    completedWithoutTeacherRecovery: withoutTeacher, withoutTeacherRecoveryPerSubmission: rows.length ? withoutTeacher / rows.length : null,
    completedWithAutomaticRepair: outcomes.completedWithAutomaticRepair ?? 0,
    automaticRecoveries: rows.reduce((sum, r) => sum + r.automaticRecoveries, 0),
    usageByStage: aggregateStages(rows.map(r => r.usage.byStage)),
    repairCalls: rows.reduce((sum, r) => sum + r.usage.repairCalls, 0),
    transportRetryCalls: rows.reduce((sum, r) => sum + r.usage.transportRetryCalls, 0),
    knownLedgerSubmissions: rows.filter(r => r.usage.ledgerState === 'reconciled-jobs').length,
    observedProviderCalls: rows.reduce((sum, r) => sum + r.usage.providerReportedCalls, 0),
    observedProviderTokens: observedTokens('providerReportedTokens'), observedEstimatedTokens: observedTokens('estimatedTokens'),
    sectionFirstExecutable: { ...totals, observedStages: knownStages + totals.unknown, knownStages,
      successRateAmongKnownStages: knownStages ? totals.supported / knownStages : null,
      submissionsWithoutStageEvidence: rows.filter(r => !r.sectionFirstExecutable.length).length, byStage }, localBlueprintReplays: replays,
    timeToFirstPreviewMs: distribution(rows.map(r => r.timeToFirstPreviewMs)), timeToCompleteMs: distribution(rows.map(r => r.timeToCompleteMs)),
    explicitRecoveries: rows.reduce((sum, r) => sum + r.explicitRecoveries, 0),
    localRecompileRequests: rows.reduce((sum, r) => sum + r.localRecompileRequests, 0),
    replacementReservations: rows.reduce((sum, r) => sum + r.replacementReservations, 0),
    meteredReplacementCalls: rows.reduce((sum, r) => sum + r.meteredReplacementCalls, 0),
    reservationsWithoutMeteringEvidence: rows.reduce((sum, r) => sum + r.reservationsWithoutMeteringEvidence, 0),
    matchedInvoiceCalls: priced.reduce((sum, r) => sum + r.usage.matchedInvoiceCalls, 0),
    matchedInvoiceMicroCny: priced.length ? priced.reduce((sum, r) => sum + r.usage.matchedInvoiceMicroCny!, 0) : null };
}

/** Count each verifiable original submission, retaining failed and incomplete work in its cohort. */
export function reportGenerationSubmissions(rows: readonly SubmissionJobVersion[], raw: readonly SubmissionReceipt[], since: Date, until: Date,
  invoices: SubmissionCharges = []) {
  if (!Number.isFinite(since.getTime()) || !Number.isFinite(until.getTime()) || since >= until) throw new Error('Invalid report window');
  const charges = new Map<string, number>();
  let invoiceTotal = 0;
  for (const charge of invoices) {
    if (typeof charge?.callId !== 'string' || !charge.callId.trim() || !Number.isSafeInteger(charge.amountMicroCny)
      || charge.amountMicroCny < 0 || !Number.isSafeInteger(invoiceTotal + charge.amountMicroCny) || charges.has(charge.callId)) {
      throw new Error('Invalid or duplicate provider invoice call');
    }
    charges.set(charge.callId, charge.amountMicroCny);
    invoiceTotal += charge.amountMicroCny;
  }
  const { originals, slots } = indexSubmissions(rows);
  const selected = new Set<Original>();
  let undatedCandidateSubmissions = 0, unknownTeacherWithinWindow = 0, conflictingOriginalsWithinWindow = 0;
  for (const orig of originals.values()) {
    const first = orig.design[0]!;
    if (!first.time) { undatedCandidateSubmissions++; continue; }
    if (!inWindow(first.time, since, until)) continue;
    if (orig.conflicted) { conflictingOriginalsWithinWindow++; continue; }
    if (first.row.teacher === null) { unknownTeacherWithinWindow++; continue; }
    if (first.row.teacher) selected.add(orig);
  }
  let unattributedReceipts = 0, unattributedSectionObservations = 0;
  for (const r of raw) {
    const slot = slots.get(r.jobId) ?? [];
    const designEvidence = sectionStep.test(r.step) || replayStep.test(r.step);
    const located = attribute(r, designEvidence ? slot.filter(v => v.row.kind === 'COURSE_DESIGN') : slot);
    if (located) {
      if (selected.has(located.owner)) located.owner.receipts.push(located.receipt);
      continue;
    }
    const affected = slot.filter(v => v.owner && selected.has(v.owner));
    if (!affected.length && !slot.some(v => v.row.kind === 'COURSE_DESIGN' && v.row.teacher !== false
      && inWindow(v.time, since, until) && (!v.owner || v.owner.conflicted))) continue;
    unattributedReceipts++;
    if (sectionStep.test(r.step)) unattributedSectionObservations++;
    if (modelUsage(r) || r.step.startsWith(recoveryPrefix)) for (const v of affected) v.owner!.attributionIncomplete = true;
    if (designEvidence && (r.sectionFirstExecutable === false || replayStep.test(r.step))) {
      for (const v of affected) {
        if (v.row.kind !== 'COURSE_DESIGN' || r.handoff && v.handoff !== r.handoff
          || r.authoringRequestId && v.owner!.authorId !== r.authoringRequestId) continue;
        if (sectionStep.test(r.step) && r.jobVersion != null && r.jobVersion !== v.row.version) continue;
        v.owner!.ambiguousFirstPath = true;
      }
    }
  }
  const claims = receiptClaims(raw, slots);
  const results = [...selected].map(orig => summarize(orig, claims, charges))
    .sort((a,b) => a.submittedAt.localeCompare(b.submittedAt) || a.submissionId.localeCompare(b.submissionId));
  const anonymousVersions = [...slots.values()].flat().filter(v => v.row.kind === 'COURSE_DESIGN' && !v.row.request.authoringRequestId);
  const matchedInvoices = results.reduce((sum, row) => sum + row.usage.matchedInvoiceCalls, 0);
  return { schemaVersion: 1, since: since.toISOString(), until: until.toISOString(),
    windowBasis: 'original-teacher-submission-time',
    invoices: { suppliedRows: charges.size, matchedInCohort: matchedInvoices, unmatchedInCohort: charges.size - matchedInvoices },
    groups: { fullCourse: group(results.filter(r => r.scope === 'full-course')), testLesson: group(results.filter(r => r.scope === 'test-lesson')),
      unknown: group(results.filter(r => r.scope === 'unknown')) },
    undatedCandidateSubmissions, unknownTeacherWithinWindow, conflictingOriginalsWithinWindow,
    unidentifiedDesignVersionsWithinWindow: anonymousVersions.filter(v => inWindow(v.time, since, until)).length,
    undatedUnidentifiedDesignVersions: anonymousVersions.filter(v => !v.time).length,
    unattributedReceipts, unattributedSectionObservations, results };
}
