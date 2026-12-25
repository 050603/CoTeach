import { describe, expect, it } from 'vitest';
import { designHandoffFingerprint } from '@/lib/course-design/handoff-identity';
import { reportGenerationSubmissions, type SubmissionJobVersion, type SubmissionReceipt } from './submission-report';

const start = new Date('2026-11-01T00:00:00Z'), end = new Date('2026-12-01T00:00:00Z');
const at = (ms: number) => new Date(start.getTime() + ms);
const report = (rows: SubmissionJobVersion[], receipts: SubmissionReceipt[] = [],
  charges: { callId: string; amountMicroCny: number }[] = []) => reportGenerationSubmissions(rows, receipts, start, end, charges);

function design(author = 'secret-request-1', overrides: Partial<SubmissionJobVersion> = {}): SubmissionJobVersion {
  return { jobId: 'private-slot', courseId: 'private-template', kind: 'COURSE_DESIGN', version: 5, status: 'COMPLETED', attempt: 1,
    classroomId: null, createdAt: at(0), ticketTime: at(0), completedAt: at(20), teacherReviewAt: null,
    firstPassSealRecorded: false, teacher: true, requestedBy: 'private-teacher', ledgerComplete: true,
    request: { authoringRequestId: author, generationScope: 'full-course', resourcePackage: { id: 'private-source', revision: 1 } }, ...overrides };
}
function handoff(d: SubmissionJobVersion) { return designHandoffFingerprint(d.jobId, d.request, d.request.generationScope!); }
function content(d: SubmissionJobVersion, overrides: Partial<SubmissionJobVersion> = {}): SubmissionJobVersion {
  return { ...d, jobId: d.jobId + '-content', kind: 'COURSE_CONTENT', classroomId: 'private-classroom', completedAt: at(120),
    request: { designHandoffId: handoff(d), generationScope: d.request.generationScope }, ...overrides };
}
function receipt(jobId: string, step: string, fields: Partial<SubmissionReceipt> = {}): SubmissionReceipt {
  return { jobId, step, handoff: null, executionId: null, callId: null, recoveryId: null, tokens: null, source: null,
    firstPreview: null, allComplete: null, providerOutcome: null, ...fields };
}
function call(jobId: string, id: string, fields: Partial<SubmissionReceipt> = {}) {
  return receipt(jobId, 'model-usage:' + id, { executionId: 'run', callId: id, tokens: 100, source: 'provider', providerOutcome: 'response', ...fields });
}
function section(row: SubmissionJobVersion, n: number, verdict: boolean | null, overrides: Partial<SubmissionReceipt> = {}) {
  return receipt(row.jobId, 'section-evidence:spoken-section:' + n,
    { jobVersion: row.version, authoringRequestId: row.request.authoringRequestId, sectionFirstExecutable: verdict, ...overrides });
}

describe('read-only original teacher submission cohort', () => {
  it('accounts for stage usage and matched charges once, with coverage for provider subsets and estimates', () => {
    const d = design(), c = content(d), other = design('other', { jobId: 'other' });
    const paid = call(c.jobId, 'paid', { stage: 'scene-content', inputTokens: 75, outputTokens: 25,
      cacheReadTokens: 40, cacheWriteTokens: 0, reasoningTokens: 12 });
    const r = report([d, c, other, content(other)], [paid, paid,
      call(other.jobId, 'second', { stage: 'scene-content', tokens: 35, inputTokens: 30, outputTokens: 5 }),
      call(c.jobId, 'estimate', { stage: 'scene-content', tokens: 18, inputTokens: 8, outputTokens: 10, source: 'estimated' }),
      call(d.jobId, 'private', { stage: 'private-model-id', purpose: 'private-evidence', tokens: 17 })],
    [{ callId: 'paid', amountMicroCny: 14 }, { callId: 'second', amountMicroCny: 2 }]);
    expect(r.groups.fullCourse.usageByStage['scene-content']).toMatchObject({
      provider: { calls: 2, totalTokens: 135, inputTokens: 105, outputTokens: 30, cacheReadTokens: 40,
        cacheWriteTokens: 0, reasoningTokens: 12, observed: { inputTokens: 2, cacheReadTokens: 1, cacheWriteTokens: 1, reasoningTokens: 1 } },
      estimated: { calls: 1, totalTokens: 18, cacheReadTokens: null, observed: { cacheReadTokens: 0 } },
      matchedInvoiceCalls: 2, matchedInvoiceMicroCny: 16,
    });
    expect(r.groups.fullCourse.usageByStage.unknown.provider.totalTokens).toBe(17);
    expect(JSON.stringify(r)).not.toContain('private-');
    const conflict = report([d, c], [paid, { ...paid, cacheReadTokens: 4 }]);
    expect(conflict.results[0]!.usage).toMatchObject({ conflictingCalls: 1, byStage: {}, observedCalls: 0 });
  });

  it('separates one-pass delivery, an in-flight repair, a transport retry and automatic versus explicit recovery', () => {
    const d = design(), c = content(d);
    const initial = call(c.jobId, 'initial', { stage: 'generate-classroom-interactive', purpose: 'initial' });
    const repair = call(c.jobId, 'patched', { stage: initial.stage, purpose: 'interactive-runtime-patch' });
    const recovered = (automatic: boolean) => {
      const request = { requestId: 'recover', strategy: 'targeted-repair' as const, automatic, originalJobVersion: 1, at: at(5).toISOString() };
      return content(d, { attempt: 2, request: { ...c.request, generationRecovery: { schemaVersion: 1, cycles: {
        cycle: { artifactId: 'page', stage: 'content', category: 'invalid-output', attempts: [request] },
      } } } });
    };
    expect(report([d, c], [initial]).groups.fullCourse).toMatchObject({
      firstCompletionSupported: 1, completedWithoutTeacherRecovery: 1, completedWithAutomaticRepair: 0,
    });
    expect(report([d, c], [initial, repair, repair]).groups.fullCourse).toMatchObject({
      firstCompletionSupported: 0, completedWithoutTeacherRecovery: 1, completedWithAutomaticRepair: 1, repairCalls: 1,
    });
    expect(report([d, c], [{ ...initial, providerOutcome: 'failed' },
      call(c.jobId, 'transport', { stage: initial.stage, transportRetry: true, attempt: 2 })]).groups.fullCourse).toMatchObject({
      firstCompletionSupported: 0, outcomes: { completedAfterTransportRetry: 1 }, transportRetryCalls: 1,
      usageByStage: { 'generate-classroom-interactive': { transportRetryCalls: 1, failedCalls: 1 } },
    });
    const repaired = [initial, { ...repair, recoveryId: 'recover' }];
    expect(report([d, recovered(true)], repaired).groups.fullCourse).toMatchObject({
      firstCompletionSupported: 0, completedWithoutTeacherRecovery: 1, completedWithAutomaticRepair: 1, automaticRecoveries: 1,
    });
    expect(report([d, recovered(false)], repaired).groups.fullCourse).toMatchObject({
      firstCompletionSupported: 0, completedWithoutTeacherRecovery: 0, outcomes: { completedAfterExplicitRecovery: 1 },
    });
    expect(report([d, recovered(true)], [initial, { ...repair, recoveryId: 'unrelated' }]).results[0]).toMatchObject({
      completedWithoutTeacherRecovery: false, outcome: 'completedPathUncertain',
    });
  });

  it('joins both workers by confirmed handoff, separates delivery/teacher/section, and omits private identifiers', () => {
    const d = design(), c = content(d, { firstPassSealRecorded: true });
    const r = report([d, c, { ...d }], [call(c.jobId, 'provider'), call(d.jobId, 'estimate', { source: 'estimated', tokens: 13 }),
      receipt(c.jobId, 'performance:v1:r', { executionId: 'r', firstPreview: at(40).getTime(), allComplete: at(110).getTime() }),
      receipt(d.jobId, 'performance:v1:design', { executionId: 'design', firstPreview: at(8).getTime() }),
      section(d, 1, true), section(d, 1, true), section(d, 2, null)], [{ callId: 'provider', amountMicroCny: 19 }]);
    expect(r.results).toHaveLength(1);
    expect(r.results[0]).toMatchObject({ outcome: 'firstCompletionSupported', technicalDeliveryCompleted: true,
      timeToFirstPreviewMs: 40, timeToCompleteMs: 110, firstPassSealRecorded: true, teacherSignatureRecordedAt: null,
      usage: { observedCalls: 2, providerReportedTokens: 100, estimatedTokens: 13, matchedInvoiceCalls: 1, matchedInvoiceMicroCny: 19 } });
    expect(r.groups.fullCourse).toMatchObject({ submissions: 1, sectionFirstExecutable: { supported: 1, failed: 0, unknown: 1,
      knownStages: 1, observedStages: 2, byStage: { 'spoken-section:2': { unknown: 1 } } } });
    expect(r.results[0]!.submissionId).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(r)).not.toMatch(/private-|secret-request/);
    expect(report([c, d]).results[0]!.submissionId).toBe(r.results[0]!.submissionId);
  });

  it('keeps each original once across trial promotion, excludes replacements by other teachers and scopes the input window at submission', () => {
    const a = design();
    const trial = { ...a, request: { ...a.request, generationScope: 'test-lesson' as const, testSectionId: 'first' } };
    const promoted = { ...a, version: 8, ticketTime: at(70) };
    const b = design('b', { version: 11, requestedBy: 'other-teacher', ticketTime: at(200), status: 'FAILED' });
    const old = design('old', { jobId: 'old-slot', ticketTime: at(-1) });
    const atEnd = design('after', { jobId: 'new-slot', ticketTime: end });
    const r = report([b, trial, promoted, content(trial), content(promoted), old, atEnd], [
      section(trial, 1, true), section(promoted, 1, true), section(b, 1, false),
      section(b, 2, true, { authoringRequestId: a.request.authoringRequestId }),
      section(b, 3, true, { authoringRequestId: null }),
      receipt(a.jobId, 'section-evidence:spoken-section:2', { sectionFirstExecutable: true }),
      call(a.jobId, 'unattributed'), call(a.jobId, 'only-b', { handoff: handoff(b) }),
    ]);
    expect(r.groups.testLesson).toMatchObject({ submissions: 1, sectionFirstExecutable: { supported: 1, observedStages: 1 } });
    expect(r.groups.fullCourse).toMatchObject({ submissions: 1, outcomes: { failed: 1 }, sectionFirstExecutable: { failed: 1 } });
    expect(r.unattributedSectionObservations).toBe(3);
    expect(r.results[0]).toMatchObject({ finalScope: 'full-course', outcome: 'completedPathUncertain', usage: { observedCalls: 0 } });
    expect(r.results[1]).toMatchObject({ usage: { observedCalls: 1, ledgerState: 'unknown-or-incomplete' } });
    expect(r.results[0]!.submissionId).not.toBe(r.results[1]!.submissionId);
  });

  it('surfaces unknown original identities, contradictory actors and source changes without claiming a first draft', () => {
    const missing = design('', { jobId: 'legacy' });
    const unknownTeacher = design('unknown', { jobId: 'unknown', teacher: null, requestedBy: null });
    const a = design(), conflict = { ...a, version: 6, requestedBy: 'other-person' };
    const b = design('b', { jobId: 'changed-source' }), changed = { ...b, version: 6,
      request: { ...b.request, resourcePackage: { id: 'unrelated-material', revision: 2 } } };
    const later = design('undated', { jobId: 'legacy', version: 9, ticketTime: null });
    const r = report([missing, unknownTeacher, a, conflict, b, changed, later], [section(missing, 1, true)]);
    expect(r.results).toEqual([]);
    expect(r).toMatchObject({ unidentifiedDesignVersionsWithinWindow: 1, conflictingOriginalsWithinWindow: 2,
      undatedCandidateSubmissions: 1, unknownTeacherWithinWindow: 1, unattributedSectionObservations: 1 });
  });

  it('isolates content on mismatched course/author, stale job versions and update targets', () => {
    const d = design();
    const wrongCourse = content(d, { jobId: 'wrong', courseId: 'other' });
    const update = content(d, { jobId: 'update', request: { designHandoffId: handoff(d), updateTarget: true } });
    const wrongActor = content(d, { jobId: 'wrong-actor', requestedBy: 'another-person' });
    const wrongSource = content(d, { jobId: 'wrong-source', request: { designHandoffId: handoff(d), resourcePackage: { id: 'wrong', revision: 2 } } });
    const r = report([d, wrongCourse, update, wrongActor, wrongSource], [call(wrongCourse.jobId, 'x'), call(update.jobId, 'y'), call(wrongActor.jobId, 'z'),
      call(wrongSource.jobId, 'another-source'),
      section(d, 1, true, { jobVersion: 4 }), section(d, 1, true, { handoff: 'wrong-handoff' }),
      call(d.jobId, 'bad-pin', { handoff: 'not-my-source' })]);
    expect(r.results[0]).toMatchObject({ outcome: 'unmatchedHandoff', technicalDeliveryCompleted: false,
      sectionFirstExecutable: [], usage: { observedCalls: 0, providerReportedTokens: null } });
    expect(r.unattributedSectionObservations).toBe(2);
  });

  it('keeps unverifiable stage evidence out of the numerator and does not certify a plausible first failure as a clean course', () => {
    const d = design(), next = design('next', { version: 9, ticketTime: at(10) });
    const rows = [d, next, content(d), content(next, { jobId: 'next-content' })];
    const failedWithoutAuthor = section(d, 1, false, { authoringRequestId: null });
    const passedWithoutVersion = section(next, 2, true, { jobVersion: undefined });
    const r = report(rows, [failedWithoutAuthor, passedWithoutVersion]);
    expect(r.unattributedSectionObservations).toBe(2);
    expect(r.results[0]).toMatchObject({ outcome: 'completedPathUncertain', sectionFirstExecutable: [], usage: { ledgerState: 'reconciled-jobs' } });
    expect(r.results[1]).toMatchObject({ outcome: 'firstCompletionSupported', sectionFirstExecutable: [] });
    expect(report([d, content(d)], [failedWithoutAuthor]).results[0]).toMatchObject({
      outcome: 'completedPathUncertain', sectionFirstExecutable: [],
    });
  });

  it('resolves local attempts by original version interval and UUID, independent of the requested recovery action', () => {
    const d = design('old', { version: 5 }), next = design('next', { version: 11, ticketTime: at(100) });
    const prefix = 'local-blueprint-replay:4b801413-c767-4ebb-bdf6-30647e7d14d';
    const replay = (suffix: string, version: number, author: string, verdict?: 'validated' | 'rejected') =>
      receipt(d.jobId, prefix + suffix, { jobVersion: version, authoringRequestId: author, localReplayOutcome: verdict });
    const r = report([d, next], [replay('1', 3, 'old', 'validated'), replay('1', 5, 'old', 'validated'),
      replay('2', 7, 'next', 'validated'), replay('2', 7, 'next', 'rejected'), replay('3', 9, 'next', 'rejected'),
      replay('4', 3, 'next', 'validated'), replay('5', 13, 'next', 'validated'), replay('6', 10, 'next')]);
    expect(r.results[0]).toMatchObject({ localRecompileRequests: 0, localBlueprintReplays: { validated: 1, unknown: 0, observed: 1 } });
    expect(r.results[1]).toMatchObject({ localBlueprintReplays: { validated: 0, rejected: 1, unknown: 2, observed: 3 } });
    expect(r.groups.fullCourse.localBlueprintReplays).toEqual({ validated: 1, rejected: 1, unknown: 2, observed: 4 });
  });

  it('does not infer provider billing from a reservation or estimates, and keeps incomplete totals and unmatched invoices unknown', () => {
    const d = design(), c = content(d);
    const reserve = (id: string, requestId: string, name = id) => receipt(c.jobId, 'recovery-call:v1:cycle:' + name, { callId: id, recoveryId: requestId });
    const r = report([d, c], [reserve('metered', 'recovery-1'), reserve('metered', 'recovery-1'),
      reserve('estimate', 'recovery-2'), reserve('absent', 'recovery-3'), reserve('wrong-request', 'recovery-4'),
      call(c.jobId, 'metered', { recoveryId: 'recovery-1', tokens: 0 }), call(c.jobId, 'estimate', { recoveryId: 'recovery-2', source: 'estimated' }),
      call(c.jobId, 'wrong-request', { recoveryId: 'another' }), call(d.jobId, 'estimated-direct', { source: 'estimated' })],
    [{ callId: 'metered', amountMicroCny: 0 }, { callId: 'not-in-ledger', amountMicroCny: 999 }]);
    expect(r.results[0]).toMatchObject({ replacementReservations: 4, meteredReplacementCalls: 1, reservationsWithoutMeteringEvidence: 3,
      usage: { providerReportedCalls: 2, estimatedCalls: 2, matchedInvoiceCalls: 1, matchedInvoiceMicroCny: 0 } });
    expect(r.invoices).toEqual({ suppliedRows: 2, matchedInCohort: 1, unmatchedInCohort: 1 });
    const unknown = report([d, { ...c, ledgerComplete: null }]);
    expect(unknown.results[0]).toMatchObject({ outcome: 'completedPathUncertain', usage: { ledgerState: 'unknown-or-incomplete',
      providerReportedTokens: null, estimatedTokens: null, matchedInvoiceMicroCny: null } });
    expect(report([d]).results[0]!.usage.ledgerState).toBe('unknown-or-incomplete');
    expect(report([d, c], [call(c.jobId, 'orphan-recovery', { recoveryId: 'only-metering-survived' })]).results[0]!.outcome)
      .toBe('completedPathUncertain');
  });

  it('shows real recovery requests separately from unrecorded recompile outcomes and retains unfinished jobs in duration denominators', () => {
    const d = design(), c = content(d);
    const r = { requestId: 'retry', strategy: 'recompile' as const, automatic: false, originalJobVersion: 3, at: at(30).toISOString() };
    c.request.generationRecovery = { schemaVersion: 1, cycles: { cycle: { artifactId: 'blueprint', stage: 'compile', category: 'invalid-output',
      attempts: [r, r] } }, current: { ...r, cycleId: 'cycle', artifactId: 'blueprint', stage: 'compile', failureDetail: '' } };
    const second = design('b', { jobId: 'second' }), third = design('c', { jobId: 'third', status: 'FAILED' });
    const x = report([d, c, second, content(second, { completedAt: at(20) }), third]);
    expect(x.groups.fullCourse).toMatchObject({ submissions: 3, technicalDeliveryCompleted: 2,
      outcomes: { failed: 1, completedAfterExplicitRecovery: 1, firstCompletionSupported: 1 },
      timeToCompleteMs: { observed: 2, unknown: 1, p50: 20, p95: 120 },
      localBlueprintReplays: { observed: 0, validated: 0, rejected: 0, unknown: 0 }, localRecompileRequests: 1, explicitRecoveries: 1 });
  });

  it('quarantines conflicting and cross-slot call IDs and contradictory claims about a section', () => {
    const d = design(), c = content(d), other = design('b', { jobId: 'unrelated', courseId: 'different' });
    const r = report([d, c, other], [call(c.jobId, 'shared'), call(other.jobId, 'shared'), call(d.jobId, 'changed'),
      call(d.jobId, 'changed', { source: 'estimated' }), call(c.jobId, 'bad', { tokens: null }), call(d.jobId, 'unique'),
      call(d.jobId, 'unique'), section(d, 1, true), section(d, 1, false)],
    [{ callId: 'shared', amountMicroCny: 3 }, { callId: 'changed', amountMicroCny: 4 }, { callId: 'unique', amountMicroCny: 5 }]);
    const row = r.results.find(row => row.technicalDeliveryCompleted)!;
    expect(row).toMatchObject({ sectionFirstExecutable: [{ stage: 'spoken-section:1', outcome: 'unknown' }],
      usage: { observedCalls: 1, conflictingCalls: 2, invalidUsageReceipts: 1, ledgerState: 'unknown-or-incomplete', matchedInvoiceMicroCny: 5 } });
    expect(r.groups.fullCourse.matchedInvoiceMicroCny).toBe(5);
    expect(r.groups.fullCourse.sectionFirstExecutable.submissionsWithoutStageEvidence).toBe(1);
    expect(report([], []).groups.fullCourse.timeToCompleteMs).toEqual({ observed: 0, unknown: 0, p50: null, p95: null });
    expect(() => report([d], [], [{ callId: 'x', amountMicroCny: 1 }, { callId: 'x', amountMicroCny: 1 }])).toThrow('invoice');
  });

  it('uses write-once performance milestones from one execution and omits contradictory timing from percentiles', () => {
    const d = design(), c = content(d);
    const first = receipt(c.jobId, 'performance:v1:run', { executionId: 'run', firstPreview: at(50).getTime() });
    const complete = { ...first, allComplete: at(115).getTime() };
    expect(report([d, c], [first, complete]).results[0]).toMatchObject({ timeToFirstPreviewMs: 50, timeToCompleteMs: 115 });
    const changedPreview = { ...first, firstPreview: at(80).getTime() };
    const conflicting = report([d, c], [first, complete, changedPreview]);
    expect(conflicting.groups.fullCourse).toMatchObject({
      timeToFirstPreviewMs: { observed: 0, unknown: 1, p50: null, p95: null },
      timeToCompleteMs: { observed: 1, p50: 115, p95: 115 },
    });
    const other = design('other', { jobId: 'another-course' });
    const collision = report([d, c, other, content(other)], [complete, { ...first, jobId: content(other).jobId }]);
    expect(collision.groups.fullCourse.timeToFirstPreviewMs.unknown).toBe(2);
    expect(collision.results.map(r => r.timeToCompleteMs)).toEqual([120, 120]);
  });

  it('counts each provider-metered transport call under one reservation and refuses a shared or mismatched retry identity', () => {
    const d = design(), c = content(d);
    const initial = receipt(c.jobId, 'recovery-call:v1:cycle:input', { callId: 'first', recoveryId: 'repair' });
    const retained = { ...initial, reservedCallIds: ['first', 'retry', 'retry', 'wrong-recovery', 'wrong-slot'] };
    const first = call(c.jobId, 'first', { recoveryId: 'repair', source: 'estimated', tokens: 0, providerOutcome: 'failed' });
    const retry = call(c.jobId, 'retry', { recoveryId: 'repair' });
    const observations = [initial, retained, retry, call(c.jobId, 'wrong-recovery', { recoveryId: 'different' }),
      call(d.jobId, 'wrong-slot', { recoveryId: 'repair' })];
    expect(report([d, c], [...observations, first]).results[0]).toMatchObject({
      replacementReservations: 1, meteredReplacementCalls: 1, reservationsWithoutMeteringEvidence: 0,
    });
    const meteredFirst = { ...first, source: 'provider', tokens: 4 };
    expect(report([d, c], [...observations, meteredFirst]).results[0]).toMatchObject({
      replacementReservations: 1, meteredReplacementCalls: 2, reservationsWithoutMeteringEvidence: 0,
    });
    const sharedRetry = { ...initial, step: 'recovery-call:v1:cycle:another-input', callId: 'third', reservedCallIds: ['retry'] };
    expect(report([d, c], [...observations, first, sharedRetry]).results[0]).toMatchObject({
      replacementReservations: 2, meteredReplacementCalls: 0, reservationsWithoutMeteringEvidence: 2,
    });
  });
});
