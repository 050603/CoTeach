import { Prisma } from "@prisma/client";
import { parseCodeArtifact } from "@/lib/ai-collaboration/code-artifact";
import type { PlatformDb } from "@/lib/platform/access";
import { PROJECT_GRADE_TYPE, type ProjectGradeArtifact } from "./project-grade-contract";

type ArtifactScope = { instance: { id: string; offeringId: string }; participationId: string };
type Row = Omit<ProjectGradeArtifact, "fileUrl" | "submittedAt"> & { submittedAt: Date };

// Both roster counts and detail use the same definition of a submitted work. Modern
// archives have immutable version IDs. Older classroom submissions can be edited in
// place, so their version key also binds the stored snapshot that the teacher read.
function artifactQuery(instanceId: string, offeringId: string, participationId?: string, details = false) {
  return Prisma.sql`
    WITH participants AS (
      SELECT p.id, e."userId" FROM "ClassroomParticipation" p JOIN "Enrollment" e ON e.id=p."enrollmentId"
      WHERE p."instanceId"=${instanceId} AND e."offeringId"=${offeringId}
        AND upper(e.status) IN ('ACTIVE','COMPLETED') ${participationId ? Prisma.sql`AND p.id=${participationId}` : Prisma.empty}
    ), archive AS (
      SELECT p.id AS pid, a.id AS "artifactId", v.id AS "versionId", v.sequence,
        ${details ? Prisma.sql`COALESCE(NULLIF(ev.payload->>'title',''),a.title)` : Prisma.sql`a.title`} AS title, a.type,
        ${details ? Prisma.sql`COALESCE(ev.payload->>'stageKey',CASE WHEN a.type NOT IN ('FILE_ARCHIVE','PDF_ARCHIVE') THEN 'make' END)` : Prisma.sql`NULL::text`} AS "stageKey",
        COALESCE(v."submittedAt",v."createdAt") AS "submittedAt", f.id AS "uploadId", f."originalName" AS "fileName",
        COALESCE(f."mimeType",v."mimeType") AS "mimeType", ${details ? Prisma.sql`v."sourceHtml"` : Prisma.sql`NULL::text`} AS "sourceHtml"
      FROM participants p JOIN "Artifact" a ON a."participationId"=p.id
      JOIN "ArtifactVersion" v ON v."artifactId"=a.id AND upper(v.status)='SUBMITTED'
      LEFT JOIN "FileAsset" f ON f.id=v."fileAssetId" AND f."deletedAt" IS NULL AND f."offeringId"=${offeringId} AND f."uploadedById"=p."userId"
      ${details ? Prisma.sql`LEFT JOIN LATERAL (SELECT payload FROM "DomainEvent" ev WHERE ev."classroomInstanceId"=${instanceId}
        AND ev."eventType" IN ('file_artifact_submitted','document_version_submitted','code_version_submitted') AND ev.payload->>'versionId'=v.id
        AND (ev."participationId" IS NULL OR ev."participationId"=p.id)
        ORDER BY ev."createdAt" DESC,ev.id DESC LIMIT 1) ev ON true` : Prisma.empty}
    ), legacy AS (
      SELECT p.id AS pid,p."userId",s.id,s."stageKey",s."submittedAt",COALESCE(s.payload->'view',s.payload) AS data
      FROM participants p JOIN "ClassroomSubmission" s ON s."participationId"=p.id
      WHERE upper(s.status)='SUBMITTED' AND s."submittedAt" IS NOT NULL
        AND (s."stageKey" IN ('make:document','make:artifact-brief','make:code','showcase:showcase','showcase:document') OR s."stageKey" LIKE 'evidence:uploads:%')
    ), owned AS (
      SELECT * FROM legacy WHERE (data->>'courseId' IS NULL OR data->>'courseId'=${instanceId})
        AND (data->>'studentId' IS NULL OR data->>'studentId'="userId") AND coalesce(lower(data->>'status'),'submitted')='submitted'
    ), old_works AS (
      SELECT o.pid, 'submission:' || o.id || ':' || md5(o.data::text) AS "versionId",
        CASE WHEN o.data->>'version' ~ '^[1-9][0-9]{0,7}$' THEN (o.data->>'version')::int ELSE 1 END AS sequence,
        COALESCE(NULLIF(o.data->>'title',''),'课堂成果') AS title,
        CASE split_part(o."stageKey",':',2) WHEN 'code' THEN 'LEGACY_CODE' ELSE 'LEGACY_DOCUMENT' END AS type,
        split_part(o."stageKey",':',1) AS "stageKey", o."submittedAt", NULL::text AS "uploadId", NULL::text AS "fileName", 'text/html' AS "mimeType",
        ${details ? Prisma.sql`o.data->>'content'` : Prisma.sql`NULL::text`} AS "sourceHtml"
      FROM owned o WHERE o."stageKey" NOT LIKE 'evidence:%' AND length(trim(o.data->>'content'))>0
        AND NOT EXISTS (SELECT 1 FROM archive a WHERE a.pid=o.pid AND a."artifactId" IN
          ('document:'||o.id,'document:'||(o.data->>'id'),'code:'||o.id,'code:'||(o.data->>'id')))
    ), file_refs AS (
      SELECT o.pid,o."userId",o."submittedAt",o.data->>'stageKey' AS stage, split_part(o."stageKey",':',3) AS fid
      FROM owned o WHERE o."stageKey" LIKE 'evidence:uploads:%' AND o.data->>'stageKey' IN ('make','showcase')
        AND o.data->>'category' IN ('artifact','presentation','evidence')
      UNION ALL
      SELECT o.pid,o."userId",o."submittedAt",split_part(o."stageKey",':',1),
        substring(file->>'url' from '^/api/uploads/([a-zA-Z0-9_-]+)$')
      FROM owned o CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(o.data->'files')='array'
        THEN o.data->'files' ELSE '[]'::jsonb END) file WHERE o."stageKey" NOT LIKE 'evidence:%'
    ), old_files AS (
      SELECT DISTINCT ON (r.pid,f.id) r.pid,'upload:'||f.id AS "versionId",1 AS sequence,f."originalName" AS title,'FILE_ARCHIVE' AS type,
        r.stage AS "stageKey",r."submittedAt",f.id AS "uploadId",f."originalName" AS "fileName",f."mimeType",NULL::text AS "sourceHtml"
      FROM file_refs r JOIN "FileAsset" f ON f.id=r.fid AND f."deletedAt" IS NULL AND f."offeringId"=${offeringId} AND f."uploadedById"=r."userId"
      WHERE NOT EXISTS (SELECT 1 FROM archive a WHERE a.pid=r.pid AND a."uploadId"=f.id)
      ORDER BY r.pid,f.id,r."submittedAt" DESC
    ), current_materials AS (
      SELECT pid,"versionId",sequence,title,type,"stageKey","submittedAt","uploadId","fileName","mimeType","sourceHtml" FROM archive
      UNION ALL SELECT * FROM old_works UNION ALL SELECT * FROM old_files
    ), materials AS (
      SELECT * FROM current_materials
      UNION ALL
      SELECT p.id,s->>'versionId',(s->>'sequence')::int,s->>'title',s->>'type',s->>'stageKey',
        (s->>'submittedAt')::timestamptz AT TIME ZONE 'UTC',NULL::text,NULL::text,s->>'mimeType',
        ${details ? Prisma.sql`s->>'sourceHtml'` : Prisma.sql`NULL::text`}
      FROM participants p JOIN "Evaluation" e ON e."participationId"=p.id AND e.type=${PROJECT_GRADE_TYPE}
      CROSS JOIN LATERAL (SELECT e.metadata->'reviewedSubmission' AS s) snapshot
      WHERE s->>'versionId'=e.result->>'artifactVersionId' AND s->>'type' IN ('LEGACY_DOCUMENT','LEGACY_CODE')
        AND NOT EXISTS (SELECT 1 FROM current_materials c WHERE c.pid=p.id AND c."versionId"=s->>'versionId')
    )`;
}

export async function projectGradeArtifactCounts(db: PlatformDb, instanceId: string, offeringId: string) {
  const rows = await db.$queryRaw<Array<{ pid: string; count: number; latestSubmittedAt: Date }>>`
    ${artifactQuery(instanceId, offeringId)}
    SELECT pid,count(*)::int AS count,max("submittedAt") AS "latestSubmittedAt" FROM materials GROUP BY pid`;
  return new Map(rows.map(row => [row.pid, row]));
}

function escapeText(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function readProjectGradeArtifactRows(db: PlatformDb, scope: ArtifactScope, versionId?: string) {
  return db.$queryRaw<Row[]>`
    ${artifactQuery(scope.instance.id, scope.instance.offeringId, scope.participationId, true)}
    SELECT "versionId",sequence,title,type,"stageKey","submittedAt","uploadId","fileName","mimeType","sourceHtml"
    FROM materials ${versionId === undefined ? Prisma.empty : Prisma.sql`WHERE "versionId"=${versionId}`}
    ORDER BY "submittedAt" DESC,sequence DESC,"versionId"`;
}

export async function getProjectGradeArtifacts(db: PlatformDb, scope: ArtifactScope, versionId?: string): Promise<ProjectGradeArtifact[]> {
  const rows = await readProjectGradeArtifactRows(db, scope, versionId);
  return rows.map(row => {
    let sourceHtml = row.sourceHtml;
    if (sourceHtml && row.type === "LEGACY_CODE") {
      const files = parseCodeArtifact(sourceHtml)?.files;
      sourceHtml = files ? files.map(file => `<h3>${escapeText(file.path)}</h3><pre>${escapeText(file.content)}</pre>`).join("") : `<pre>${escapeText(sourceHtml)}</pre>`;
    }
    return { ...row, sourceHtml, submittedAt: row.submittedAt.toISOString(), fileUrl: row.uploadId ? `/api/uploads/${encodeURIComponent(row.uploadId)}` : null };
  });
}

export async function hasProjectGradeArtifact(db: PlatformDb, scope: ArtifactScope, versionId: string) {
  const [row] = await db.$queryRaw<{ found: boolean }[]>`
    ${artifactQuery(scope.instance.id, scope.instance.offeringId, scope.participationId)}
    SELECT EXISTS(SELECT 1 FROM materials WHERE "versionId"=${versionId}) AS found`;
  return row.found;
}
