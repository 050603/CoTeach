import { Prisma } from "@prisma/client";
import type { PlatformDb } from "@/lib/platform/access";
import type { PblProcessFact, PblProcessReport } from "./pbl-contract";

type ParticipantReport = { participationId: string; report: PblProcessReport | null };

/** Attach facts to this read or publication only. A classroom event never rewrites an AI judgment. */
export async function attachLaterProcessFacts(db: PlatformDb, participants: ParticipantReport[]) {
  const scopes = participants.flatMap(({ participationId, report }) => {
    const through = report?.pendingJudgment ? report.judgmentThrough ?? report.snapshotAt : report?.snapshotAt;
    return report?.schemaVersion === 2 && through && Number.isFinite(Date.parse(through))
      ? [{ participationId, report, through: new Date(through) }] : [];
  });
  if (!scopes.length) return;
  const rows = await db.$queryRaw<Array<Omit<PblProcessFact, "occurredAt"> & { occurredAt: Date; participationId: string }>>`
    WITH scopes(id, cutoff) AS (VALUES ${Prisma.join(scopes.map(s => Prisma.sql`(${s.participationId}::text, ${s.through}::timestamp)`))})
    SELECT s.id AS "participationId", f.* FROM scopes s
      JOIN "ClassroomParticipation" p ON p.id = s.id JOIN "Enrollment" en ON en.id = p."enrollmentId"
      CROSS JOIN LATERAL (
        SELECT 'artifact:' || v.id AS id,
          CASE WHEN a.type IN ('PDF_ARCHIVE','FILE_ARCHIVE') THEN COALESCE((
            SELECT ev.payload->>'stageKey' FROM "DomainEvent" ev
            WHERE ev."participationId"=s.id AND ev."actorId"=en."userId" AND ev."eventType"='file_artifact_submitted'
              AND ev.payload->>'versionId'=v.id LIMIT 1
          ),'') ELSE 'make' END AS "stageKey", COALESCE(v."submittedAt", v."createdAt") AS "occurredAt",
          a.title AS label, '正式提交作品版本 ' || v.sequence AS detail,
          COALESCE(length(trim(v."sourceHtml")) > 0 AND NOT EXISTS (
            SELECT 1 FROM "ArtifactVersion" prev WHERE prev."artifactId"=a.id AND prev.sequence<v.sequence
              AND prev.status='SUBMITTED' AND prev."sourceHtml"=v."sourceHtml"
          ),false) AS "canInformJudgment"
        FROM "ArtifactVersion" v JOIN "Artifact" a ON a.id=v."artifactId"
        WHERE a."participationId"=s.id AND v.status='SUBMITTED' AND COALESCE(v."submittedAt", v."createdAt")>s.cutoff
        UNION ALL
        SELECT 'showcase:' || sh.id, 'showcase', sh."presentedAt", '成果汇报', '已登记本次汇报，现场表达由教师观察。', false
        FROM "ShowcasePresentation" sh WHERE sh."participationId"=s.id AND sh."presentedAt">s.cutoff
        UNION ALL
        SELECT 'record:' || ev.id, item->>'stageKey', ev."createdAt",
          CASE item->>'kind' WHEN 'test-result' THEN '学生记录的测试结果' WHEN 'defense-response' THEN '学生答辩回应'
            WHEN 'presentation-claim' THEN '学生汇报主张' ELSE '迁移任务作答' END,
          left(CASE item->>'kind' WHEN 'test-result' THEN concat_ws(' · ',item#>>'{payload,method}',item#>>'{payload,result}')
            WHEN 'defense-response' THEN item#>>'{payload,response}' WHEN 'presentation-claim' THEN item#>>'{payload,claim}'
            ELSE item#>>'{payload,response}' END,320), true
        FROM "DomainEvent" ev CROSS JOIN LATERAL (SELECT ev.payload#>'{action,payload,evidence}' AS item) data
        WHERE ev."participationId"=s.id AND ev."classroomInstanceId"=p."instanceId" AND ev."actorId"=en."userId"
          AND ev."createdAt">s.cutoff AND ev."eventType"='COURSE_ACTION' AND ev.payload#>>'{action,type}'='UPSERT_LEARNING_EVIDENCE'
          AND item->>'studentId'=en."userId" AND item->>'courseId'=p."instanceId" AND item->>'source'='student'
          AND item->>'status'='submitted' AND item->>'kind' IN ('test-result','defense-response','presentation-claim','transfer-response')
        UNION ALL
        SELECT 'reflection:' || r.id, 'reflection', r."updatedAt", '学生反思', left(r.content,320), true
        FROM "Reflection" r WHERE r."participationId"=s.id AND r."authorId"=en."userId" AND r."updatedAt">s.cutoff AND length(trim(r.content))>0
        UNION ALL
        SELECT 'self:' || e.id, 'reflection', (e.result->>'submittedAt')::timestamptz AT TIME ZONE 'UTC',
          '学生自评', left(concat_ws(' · ',nullif(e.result#>>'{answers,learning}',''),nullif(e.result#>>'{answers,plan}','')),320), true
        FROM "Evaluation" e WHERE e."participationId"=s.id AND e.type='PBL_SELF' AND e."evaluatorId"=en."userId"
          AND e.result->>'status'='submitted' AND e.result->>'submittedAt'>to_char(s.cutoff,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
          AND e.result->>'submittedAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}'
      ) f WHERE f.detail IS NOT NULL AND length(trim(f.detail))>0 ORDER BY s.id, f."occurredAt", f.id`;
  const reports = new Map(scopes.map(s => [s.participationId, s.report]));
  for (const { participationId, occurredAt, ...fact } of rows) {
    const report = reports.get(participationId)!;
    (report.laterFacts ??= []).push({ ...fact, occurredAt: occurredAt.toISOString() });
  }
}
