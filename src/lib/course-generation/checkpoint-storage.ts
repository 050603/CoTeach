import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { runMutationTransaction } from "@/lib/db/transaction-retry";
import { CLASSROOM_MEDIA_ORIGIN_PREFIX, saveFinalizationMediaOrigins } from './classroom-media-origin';
import { SECTION_CAPACITY_CHECKPOINT_PREFIX } from './section-capacity-checkpoints';
import { SOURCE_CONTENT_CHECKPOINT_PREFIX, SOURCE_NARRATION_BASELINE_STEP } from './source-content-acceptance';
import { readDesignResponseEvidence, readRecoveryCheckpointRows, type CheckpointRow } from './recovery-checkpoint-read';

export const PREPARED_OUTLINES_STEP = "prepared-outlines";
export const TEACHING_BLUEPRINT_STEP = "teaching-blueprint";
export const TEACHING_BLUEPRINT_ATTEMPT_STEP = "course-design-attempt:teaching-blueprint";
export const KNOWLEDGE_STRUCTURE_STEP = "course-design:knowledge-structure";
export const KNOWLEDGE_STRUCTURE_ATTEMPT_STEP = "course-design-attempt:knowledge-structure";
export const AI_DURATION_STEP = "course-design:ai-duration";
export const AI_DURATION_ATTEMPT_STEP = "course-design-attempt:ai-duration";
export const COURSE_FINALIZATION_STEP = "course-finalization";
export const COURSE_MIND_MAP_STEP = "course-design:mind-map";
const designCheckpointSteps = {
  seed: ['design-authoring:courseSeed', 'course-design-attempt:course-seed'],
  knowledge: [KNOWLEDGE_STRUCTURE_STEP, KNOWLEDGE_STRUCTURE_ATTEMPT_STEP],
  duration: [AI_DURATION_STEP, AI_DURATION_ATTEMPT_STEP],
  classic: ['design-authoring:classicOutline', 'course-design-attempt:classic-outline'],
  blueprint: [TEACHING_BLUEPRINT_STEP, TEACHING_BLUEPRINT_ATTEMPT_STEP],
  replay: [TEACHING_BLUEPRINT_STEP, TEACHING_BLUEPRINT_ATTEMPT_STEP, KNOWLEDGE_STRUCTURE_STEP, AI_DURATION_STEP],
};
type CheckpointRead = { responseMode?: 'full' | 'metadata'; designStage?: never }
  | { designStage: keyof typeof designCheckpointSteps; responseMode?: never };

const designResponseSteps = [
  [KNOWLEDGE_STRUCTURE_STEP, KNOWLEDGE_STRUCTURE_ATTEMPT_STEP, 'design-authoring:knowledgePoints'],
  [AI_DURATION_STEP, AI_DURATION_ATTEMPT_STEP, 'design-authoring:aiDurationPlanning'],
  [TEACHING_BLUEPRINT_STEP, TEACHING_BLUEPRINT_ATTEMPT_STEP, 'design-authoring:teachingBlueprint'],
] as const;

function checkpointObject(value: Prisma.JsonValue | undefined) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

/** Recover only the two gaps between authoring and validation. An interrupted
 * write can leave the response without a stage row. Older rejected projections
 * can retain the body but lose its completion flag. Never replace a candidate. */
async function restoreDesignEvidence(rows: CheckpointRow[], jobId: string,
  reader?: Pick<Prisma.TransactionClient, '$queryRaw'>, metadataOnly = false) {
  for (const [stageStep, attemptStep, responseStep] of designResponseSteps) {
    const attempt = checkpointObject(rows.find(row => row.step === attemptStep)?.state);
    if (attempt?.schemaVersion !== 1 || typeof attempt.attemptsStarted !== 'number'
      || !Number.isInteger(attempt.attemptsStarted) || attempt.attemptsStarted < 1
      || typeof attempt.inputFingerprint !== 'string' || !attempt.inputFingerprint
      || typeof attempt.modelFingerprint !== 'string' || !attempt.modelFingerprint) continue;
    const sameRequest = (row: Prisma.JsonObject) => row.schemaVersion === 1
      && row.inputFingerprint === attempt.inputFingerprint && row.modelFingerprint === attempt.modelFingerprint
      && row.authoringRequestId === attempt.authoringRequestId;
    const stageRow = rows.find(row => row.step === stageStep);
    const stage = checkpointObject(stageRow?.state);
    if (stageRow && (!stage || !sameRequest(stage) || stage.complete !== undefined
      || (stage.status !== 'invalid-output' && stage.status !== 'rejected')
      || (typeof stage.rawResponse !== 'string' && stage.recoveryHasRawResponse !== true))) continue;
    const original = checkpointObject(reader
      ? await readDesignResponseEvidence(reader, jobId, responseStep, stageStep, !!stage, metadataOnly || !!stage)
      : rows.find(row => row.step === responseStep)?.state);
    if (!original || !sameRequest(original) || original.status !== 'response-complete'
      || typeof original.complete !== 'boolean') continue;
    if (!reader && (typeof original.rawResponse !== 'string' || !original.rawResponse
      || stage && stage.rawResponse !== original.rawResponse)) continue;
    if (stageRow && stage) stageRow.state = { ...stage, complete: original.complete };
    else rows.push({ step: stageStep, state: original });
  }
}

function authoringHistory(rows: Array<{ step: string; state: Prisma.JsonValue }>) {
  const summaries: Array<{ version: string; request: Prisma.JsonValue | undefined }> = [];
  const stages = new Map<string, Prisma.JsonValue[]>();
  for (const { step, state } of rows) {
    const match = /^authoring-history:(v[0-9]+):(usage-summary$|stage:)/u.exec(step);
    if (!match) continue;
    const version = match[1];
    if (match[2] === 'usage-summary') {
      summaries.push({ version, request: state && typeof state === 'object' && !Array.isArray(state) ? state.request : undefined });
    } else {
      const bucket = stages.get(version);
      if (bucket) bucket.push(state);
      else stages.set(version, [state]);
    }
  }
  return summaries.map(({ version, request }) => ({ request, stages: stages.get(version) ?? [] }));
}

export async function loadGenerationCheckpoints(jobId: string, options: CheckpointRead = {}) {
  // Project in PostgreSQL: deleting fields after findMany would still transfer
  // and materialize every large model document in all twenty resident jobs.
  const rows = options.responseMode === 'metadata'
    ? await prisma.$queryRaw<Array<{ step: string; state: Prisma.JsonValue }>>`
      SELECT step, CASE
        WHEN step LIKE 'authoring-response:%' THEN
          (state - 'text' - 'system' - 'prompt') || jsonb_build_object(
            'deferredResponseStep', step,
            'deferredPublishedPrompt', jsonb_typeof(state->'system') = 'string' AND jsonb_typeof(state->'prompt') = 'string')
        WHEN step LIKE 'aux-authoring:%' THEN
          (state - 'rawResponse') || jsonb_build_object('deferredResponseStep', step)
        ELSE state END AS state
      FROM "GenerationCheckpoint" WHERE "jobId" = ${jobId}
        AND step NOT LIKE 'model-usage:%' AND step NOT LIKE 'performance:v1:%' AND step NOT LIKE 'provider-quota:%'
        AND step NOT LIKE 'classroom-media-origin:%'
        AND (step NOT LIKE 'authoring-history:%' OR step ~ '^authoring-history:v[0-9]+:(usage-summary$|stage:)')`
    : await prisma.generationCheckpoint.findMany({
      where: { jobId, ...(options.designStage ? { OR: [
        { step: { in: designCheckpointSteps[options.designStage] } },
        ...(['blueprint', 'replay'].includes(options.designStage)
          ? ['design-authoring:', 'course-design-attempt:', 'course-design:'].map(prefix => ({
            step: { startsWith: prefix + 'spoken-section:' },
          })) : []),
      ] } : {}) },
      select: { step: true, state: true },
    });
  if (options.responseMode !== 'metadata') {
    await restoreDesignEvidence(rows, jobId, options.designStage ? prisma : undefined);
  }
  return collectGenerationCheckpoints(rows);
}

function collectGenerationCheckpoints(rows: CheckpointRow[]) {
  return {
    preparedOutlines: rows.find((row) => row.step === PREPARED_OUTLINES_STEP)?.state ?? [],
    teachingBlueprint: rows.find((row) => row.step === TEACHING_BLUEPRINT_STEP)?.state ?? null,
    teachingBlueprintAttempt: rows.find((row) => row.step === TEACHING_BLUEPRINT_ATTEMPT_STEP)?.state ?? null,
    knowledgeStructure: rows.find((row) => row.step === KNOWLEDGE_STRUCTURE_STEP)?.state ?? null,
    knowledgeStructureAttempt: rows.find((row) => row.step === KNOWLEDGE_STRUCTURE_ATTEMPT_STEP)?.state ?? null,
    aiDuration: rows.find((row) => row.step === AI_DURATION_STEP)?.state ?? null,
    aiDurationAttempt: rows.find((row) => row.step === AI_DURATION_ATTEMPT_STEP)?.state ?? null,
    courseSeed: rows.find((row) => row.step === 'design-authoring:courseSeed')?.state ?? null,
    courseSeedAttempt: rows.find((row) => row.step === 'course-design-attempt:course-seed')?.state ?? null,
    classicOutline: rows.find((row) => row.step === 'design-authoring:classicOutline')?.state ?? null,
    classicOutlineAttempt: rows.find((row) => row.step === 'course-design-attempt:classic-outline')?.state ?? null,
    spokenSections: rows.filter((row) => /^(?:design-authoring|course-design-attempt|course-design):spoken-section:\d+$/u.test(row.step))
      .map((row) => ({ step: row.step, state: row.state })),
    courseFinalization: rows.find((row) => row.step === COURSE_FINALIZATION_STEP)?.state ?? null,
    courseMindMap: rows.find((row) => row.step === COURSE_MIND_MAP_STEP)?.state ?? null,
    sourceNarrationBaseline: rows.find((row) => row.step === SOURCE_NARRATION_BASELINE_STEP)?.state ?? null,
    authoringHistory: authoringHistory(rows),
    pages: rows.filter((row) => row.step.startsWith("page:")).map((row) => row.state),
    stages: rows.filter((row) => row.step.startsWith("stage:")).map((row) => row.state),
    stageAttempts: rows.filter((row) => row.step.startsWith("stage-attempt:")).map((row) => row.state),
    authoringResponses: rows.filter((row) => row.step.startsWith("authoring-response:")).map((row) => row.state),
    authoringAcceptances: rows.filter((row) => row.step.startsWith("authoring-acceptance:")).map((row) => row.state),
    auxiliaryAuthoringStates: rows.filter((row) => row.step.startsWith('aux-authoring:')).map((row) => row.state),
    recoveryCalls: rows.filter((row) => row.step.startsWith('recovery-call:v1:')).map((row) => row.state),
    failureMetadata: rows.find((row) => row.step === 'failure:current')?.state ?? null,
    teachingSections: rows.filter((row) => row.step.startsWith("teaching-section:")).map((row) => row.state),
    sectionCapacities: rows.filter((row) => row.step.startsWith(SECTION_CAPACITY_CHECKPOINT_PREFIX)).map((row) => row.state),
    sourceContents: rows.filter((row) => row.step.startsWith(SOURCE_CONTENT_CHECKPOINT_PREFIX)).map((row) => row.state),
  };
}

export async function loadGenerationRecoveryCheckpoints(jobId: string, kind: 'design' | 'content',
  spokenResponseStep?: (saved: ReturnType<typeof collectGenerationCheckpoints>) => string | undefined) {
  if (kind === 'content') return collectGenerationCheckpoints(await readRecoveryCheckpointRows(prisma, jobId, kind));
  // Any legacy shape check must inspect the exact raw response from the same
  // snapshot as its attempt and identity. Concurrent teacher commands can retire it.
  return prisma.$transaction(async tx => {
    const rows = await readRecoveryCheckpointRows(tx, jobId, kind);
    await restoreDesignEvidence(rows, jobId, tx, true);
    const saved = collectGenerationCheckpoints(rows);
    const step = spokenResponseStep?.(saved);
    const section = step && saved.spokenSections.find(row => row.step === step);
    if (section && section.state && typeof section.state === 'object' && !Array.isArray(section.state)) {
      const [draft] = await tx.$queryRaw<Array<{ raw: Prisma.JsonValue }>>`
        SELECT state->'rawResponse' AS raw FROM "GenerationCheckpoint"
        WHERE "jobId" = ${jobId} AND step = ${section.step}`;
      if (typeof draft?.raw === 'string') section.state = { ...section.state, rawResponse: draft.raw };
    }
    return saved;
  }, { isolationLevel: 'RepeatableRead' });
}

export async function countGenerationRecoveryCalls(jobId: string, cycleId: string) {
  return prisma.generationCheckpoint.count({ where: { jobId, step: { startsWith: 'recovery-call:v1:' },
    state: { path: ['cycleId'], equals: cycleId } } });
}

/** Exact-row reads never reinterpret a missing response as a fresh allowance.
 * Request-only projection supports bounded compatibility checks without moving
 * the corresponding large response out of the database. */
export async function loadGenerationCheckpoint(jobId: string, step: string,
  options: { requestOnly?: boolean; signal?: AbortSignal } = {}): Promise<Prisma.JsonValue | null> {
  options.signal?.throwIfAborted();
  if (options.requestOnly) {
    const rows = await prisma.$queryRaw<Array<{ state: Prisma.JsonValue }>>`
      SELECT state - 'text' - 'rawResponse' AS state FROM "GenerationCheckpoint"
      WHERE "jobId" = ${jobId} AND step = ${step}`;
    options.signal?.throwIfAborted();
    return rows[0]?.state ?? null;
  }
  const row = await prisma.generationCheckpoint.findUnique({
    where: { jobId_step: { jobId, step } }, select: { state: true },
  });
  options.signal?.throwIfAborted();
  return row?.state ?? null;
}
export async function saveGenerationCheckpoint(
  jobId: string,
  step: string,
  state: unknown,
  options: { executionId?: string } = {},
) {
  if (step === SOURCE_NARRATION_BASELINE_STEP) {
    await saveSourceNarrationBaselineCheckpoint(jobId, state, options);
    return;
  }
  const serialized = JSON.stringify(state);
  if (options.executionId && step !== COURSE_FINALIZATION_STEP) {
    // Hold a shared row lock until the insert commits. Replacements and lease
    // changes wait, while independent page checkpoints may commit together.
    const count = await prisma.$executeRaw`
      WITH owner AS MATERIALIZED (
        SELECT id FROM "GenerationJob" WHERE id = ${jobId} AND status = 'RUNNING'
          AND trace#>>'{state,executionId}' = ${options.executionId} FOR SHARE
      )
      INSERT INTO "GenerationCheckpoint" (id, "jobId", step, state)
        SELECT gen_random_uuid()::text, id, ${step}::text, ${serialized}::jsonb FROM owner
        ON CONFLICT ("jobId", step) DO UPDATE SET state = EXCLUDED.state`;
    if (count !== 1) throw new Error('GENERATION_JOB_EXECUTION_LOST');
    return;
  }
  const value = JSON.parse(serialized) as Prisma.InputJsonValue;
  if (!options.executionId && step !== COURSE_FINALIZATION_STEP) {
    await prisma.generationCheckpoint.upsert({ where: { jobId_step: { jobId, step } }, create: { jobId, step, state: value }, update: { state: value } });
    return;
  }
  await runMutationTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "GenerationJob" WHERE id = ${jobId} FOR UPDATE`;
    if (options.executionId) {
      const row = await tx.generationJob.findUnique({ where: { id: jobId }, select: { status: true, trace: true } });
      const trace = row?.trace && typeof row.trace === "object" && !Array.isArray(row.trace)
        ? row.trace as Record<string, unknown>
        : {};
      const stateEnvelope = trace.state && typeof trace.state === "object" && !Array.isArray(trace.state)
        ? trace.state as Record<string, unknown>
        : {};
      if (row?.status !== "RUNNING" || stateEnvelope.executionId !== options.executionId) {
        throw new Error("GENERATION_JOB_EXECUTION_LOST");
      }
    }
    if (step === COURSE_FINALIZATION_STEP) {
      await saveFinalizationMediaOrigins(tx, jobId, value);
    }
    await tx.generationCheckpoint.upsert({
      where: { jobId_step: { jobId, step } },
      create: { jobId, step, state: value },
      update: { state: value },
    });
  });
}

/** Preserve the first identity-checked failed finalization and its original
 * stages. A later attempt cannot overwrite this evidence, including through
 * the generic checkpoint writer. Return the actual stored value on races. */
export async function saveSourceNarrationBaselineCheckpoint(
  jobId: string,
  state: unknown,
  options: { executionId?: string } = {},
): Promise<Prisma.JsonValue> {
  const value = JSON.parse(JSON.stringify(state)) as Prisma.InputJsonValue;
  const args = {
    where: { jobId_step: { jobId, step: SOURCE_NARRATION_BASELINE_STEP } },
    create: { jobId, step: SOURCE_NARRATION_BASELINE_STEP, state: value },
    update: {},
  };
  if (!options.executionId) {
    return (await prisma.generationCheckpoint.upsert(args)).state;
  }
  return runMutationTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "GenerationJob" WHERE id = ${jobId} FOR UPDATE`;
    const row = await tx.generationJob.findUnique({ where: { id: jobId }, select: { status: true, trace: true } });
    const trace = row?.trace && typeof row.trace === 'object' && !Array.isArray(row.trace)
      ? row.trace as Record<string, unknown> : {};
    const envelope = trace.state && typeof trace.state === 'object' && !Array.isArray(trace.state)
      ? trace.state as Record<string, unknown> : {};
    if (row?.status !== 'RUNNING' || envelope.executionId !== options.executionId) {
      throw new Error('GENERATION_JOB_EXECUTION_LOST');
    }
    return (await tx.generationCheckpoint.upsert(args)).state;
  });
}
export async function resetGenerationCheckpoints(jobId: string) {
  // A projection reset cannot erase a paid request or its draft. Explicit
  // authoring replacement uses job-storage's transactional history archive.
  await prisma.generationCheckpoint.deleteMany({ where: { jobId, NOT: [
    CLASSROOM_MEDIA_ORIGIN_PREFIX, 'model-usage:', 'performance:v1:', 'provider-quota:', 'authoring-history:', 'recovery-call:', 'source-diagram-repair:', 'source-widget-repair:', 'animation-resource-repair:', 'adaptive-resource:',
    'authoring-response:', 'aux-authoring:', 'stage-attempt:', 'native-render-repair:', 'course-design:', 'course-design-attempt:', 'design-authoring:',
  ].map((prefix) => ({ step: { startsWith: prefix } })).concat([{ step: { startsWith: TEACHING_BLUEPRINT_STEP } }]) } });
}
/**
 * A test lesson and its later full-course promotion share page checkpoints.
 * Only discard the prepared outline envelope so the next request adopts the
 * newly confirmed full outline; every retained page is still guarded by its
 * exact outline, model, and production-input fingerprints.
 */
export async function resetPreparedOutlinesCheckpoint(jobId: string) {
  await prisma.generationCheckpoint.deleteMany({ where: { jobId, step: PREPARED_OUTLINES_STEP } });
}
export async function countGenerationPageCheckpoints(jobId: string) {
  return prisma.generationCheckpoint.count({ where: { jobId, step: { startsWith: "page:" } } });
}
