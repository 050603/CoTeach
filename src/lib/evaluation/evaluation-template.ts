import type { Prisma } from "@prisma/client";
import type { PlatformDb } from "@/lib/platform/access";

/** The evaluation and evidence readers need the pinned plan, rubric and course identity. */
export async function readEvaluationTemplate(db: PlatformDb, versionId: string) {
  const [row] = await db.$queryRaw<{ snapshot: Prisma.JsonValue }[]>`
    WITH source AS MATERIALIZED (
      SELECT snapshot->'schemaVersion' AS schema, snapshot->'kind' AS kind, snapshot->'design' AS design
      FROM "ClassroomTemplateVersion" WHERE id = ${versionId}
    ), parts AS MATERIALIZED (
      SELECT schema, kind, design, design->'content' AS content FROM source
    )
    SELECT jsonb_build_object('schemaVersion', schema, 'kind', kind, 'design',
      coalesce((
        SELECT jsonb_object_agg(key, design->key)
        FROM unnest(ARRAY['name', 'drivingQuestion', 'learningObjectives', 'aiLearningClassroomId']) fields(key)
        WHERE jsonb_typeof(design) = 'object' AND design ? key
      ), '{}'::jsonb) || jsonb_build_object(
        'stages', CASE WHEN jsonb_typeof(design->'stages') = 'array' THEN '[]'::jsonb END,
        'content', CASE WHEN jsonb_typeof(content) IN ('object','array') THEN jsonb_build_object(
          '_openmaicClassroomId', content->'_openmaicClassroomId',
          'stagePlan', jsonb_build_object('stageMode', content#>'{stagePlan,stageMode}', 'stages', content#>'{stagePlan,stages}',
            'evaluationRubric', jsonb_build_object('dimensions', content#>'{stagePlan,evaluationRubric,dimensions}')),
          'evaluationPlan', jsonb_build_object('dimensions', content#>'{evaluationPlan,dimensions}')) END
      )) AS snapshot FROM parts
  `;
  return row?.snapshot ?? null;
}
