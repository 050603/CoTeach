import type { Prisma } from '@prisma/client';

type Reader = Pick<Prisma.TransactionClient, '$queryRaw'>;
export type CheckpointRow = { step: string; state: Prisma.JsonValue };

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
      WHEN step = 'course-finalization' THEN jsonb_build_object('recoveryHasScenes', jsonb_typeof(state#>'{generated,scenes}') = 'array')
      WHEN starts_with(step, 'recovery-call:v1:') THEN jsonb_build_object('cycleId', state->'cycleId')
      ELSE COALESCE((SELECT jsonb_object_agg(field, state->field)
        FROM unnest(ARRAY['schemaVersion','key','pageKey','stage','outlineFingerprint','modelFingerprint',
          'inputFingerprint','requestIdentity','requestScoped','attemptsStarted','status','complete',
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
        OR step ~ '^(design-authoring|course-design-attempt|course-design):spoken-section:[0-9]+$'))`;
}
