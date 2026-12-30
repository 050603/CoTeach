import type { Prisma } from '@prisma/client';

type Reader = Pick<Prisma.TransactionClient, '$queryRaw'>;
export type CheckpointRow = { step: string; state: Prisma.JsonValue };

/** The immutable response is saved before the design stage is projected.
 * Check an existing projection against the original body inside PostgreSQL.
 * Only a worker missing that projection needs the original document. */
export async function readDesignResponseEvidence(reader: Reader, jobId: string, responseStep: string,
  stageStep: string, hasStage: boolean, metadataOnly: boolean) {
  const [row] = await reader.$queryRaw<Array<{ state: Prisma.JsonValue }>>`
    SELECT CASE WHEN ${metadataOnly} THEN jsonb_strip_nulls(jsonb_build_object(
      'schemaVersion', draft.state->'schemaVersion', 'status', draft.state->'status',
      'inputFingerprint', draft.state->'inputFingerprint', 'modelFingerprint', draft.state->'modelFingerprint',
      'authoringRequestId', draft.state->'authoringRequestId', 'complete', draft.state->'complete',
      'recoveryHasRawResponse', true))
    ELSE draft.state END AS state
    FROM "GenerationCheckpoint" draft
    LEFT JOIN "GenerationCheckpoint" stage ON stage."jobId" = draft."jobId" AND stage.step = ${stageStep}
    WHERE draft."jobId" = ${jobId} AND draft.step = ${responseStep}
      AND jsonb_typeof(draft.state->'rawResponse') = 'string' AND draft.state->'rawResponse' <> '""'::jsonb
      AND CASE WHEN ${hasStage} THEN stage.state->'rawResponse' = draft.state->'rawResponse' ELSE stage.id IS NULL END`;
  return row?.state;
}

/** This projection is exclusively for deciding recovery. Raw provider output,
 * compiled scenes and published prompts remain in their original rows. */
export function readRecoveryCheckpointRows(reader: Reader, jobId: string, kind: 'design' | 'content') {
  return reader.$queryRaw<CheckpointRow[]>`
    WITH interrupted AS (
      SELECT DISTINCT state->>'pageKey' AS page FROM "GenerationCheckpoint"
      WHERE "jobId" = ${jobId} AND ${kind} = 'content' AND starts_with(step, 'authoring-response:')
        AND state->'complete' = 'false'::jsonb AND state->'text' = '""'::jsonb
    )
    SELECT step, CASE
      WHEN step = 'failure:current' THEN state
      WHEN step = 'prepared-outlines' THEN (
        SELECT COALESCE(jsonb_agg(CASE WHEN outline->>'id' IN (SELECT page FROM interrupted)
          THEN outline ELSE jsonb_build_object('id', outline->'id', 'type', outline->'type') END ORDER BY ordinal), '[]'::jsonb)
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(state) = 'array' THEN state ELSE '[]'::jsonb END)
          WITH ORDINALITY AS outlines(outline, ordinal)
      )
      WHEN step = 'course-finalization' THEN jsonb_build_object('recoveryHasScenes',
        jsonb_typeof(state#>'{generated,scenes}') = 'array' AND state#>'{generated,scenes,0}' IS NOT NULL)
      WHEN starts_with(step, 'recovery-call:v1:') THEN jsonb_build_object('cycleId', state->'cycleId')
      ELSE COALESCE((SELECT jsonb_object_agg(field, state->field)
        FROM unnest(ARRAY['schemaVersion','key','pageKey','stage','outlineFingerprint','modelFingerprint',
          'inputFingerprint','authoringRequestId','requestIdentity','requestScoped','attemptsStarted','status','complete',
          'accepted','headersTimedOut']) AS fields(field) WHERE state ? field), '{}'::jsonb)
        || jsonb_build_object(
          'recoveryText', CASE WHEN jsonb_typeof(state->'text') = 'string'
            THEN CASE WHEN state->'text' = '""'::jsonb THEN 'empty' ELSE 'present' END END,
          'recoveryHasRawResponse', jsonb_typeof(state->'rawResponse') = 'string',
          'recoveryHasBestCandidate', state ? 'bestCandidate',
          'recoveryHasScene', jsonb_typeof(state->'scene') = 'object',
          'recoveryFirstDraft', state#>>'{payload,teachingAnimationGeneration,stage}' = 'first-draft',
          'recoveryQuizWithoutPhaseNarration', jsonb_typeof(state#>'{payload,content,questions}') = 'array'
            AND jsonb_typeof(state#>'{payload,content,phaseNarration}') IS DISTINCT FROM 'array')
      END AS state
    FROM "GenerationCheckpoint"
    WHERE "jobId" = ${jobId} AND (step = 'failure:current' OR starts_with(step, 'recovery-call:v1:')
      OR ${kind} = 'content' AND (step IN ('prepared-outlines', 'course-finalization')
        OR step ~ '^(page|stage|stage-attempt|authoring-response|authoring-acceptance|aux-authoring):')
      OR ${kind} = 'design' AND (step = ANY(ARRAY['design-authoring:courseSeed','course-design-attempt:course-seed',
        'course-design:knowledge-structure','course-design-attempt:knowledge-structure','course-design:ai-duration',
        'course-design-attempt:ai-duration','teaching-blueprint','course-design-attempt:teaching-blueprint',
        'design-authoring:classicOutline','course-design-attempt:classic-outline'])
        OR step ~ '^(design-authoring|course-design-attempt|course-design):spoken-section:[0-9]+$'))
    ORDER BY "createdAt", step`;
}
