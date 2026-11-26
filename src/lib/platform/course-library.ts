import { Prisma } from "@prisma/client";
import { isAdminRole } from "@/lib/auth/roles";
import type { AuthClaims } from "@/lib/auth/session";
import { prisma } from "@/lib/db/client";
import { runMutationTransaction } from "@/lib/db/transaction-retry";
import { hasFirstPassCourseDelivery } from "@/lib/course-quality-review/teacher-review";
import { assertCourseTeacherReview, CourseReviewError, requiresCourseTeacherReview } from "@/lib/course-quality-review/review-service";
import { isValidClassroomId, readClassroom } from "@/lib/openmaic/server/classroom-storage";
import { templateAssetOwnershipFilter } from "@/lib/uploads/scope";
import { requireTeacherUser, type PlatformDb, type PlatformUser } from "./access";
import { courseCardContent } from "./course-card";
import { generatedMediaOwners, storedClassroomMediaPath } from "./classroom-media-access";
import { LIBRARY_ACTIVE_STATUSES, LIBRARY_PUBLISHED_STATUSES, openedCourseLibraryVersion, type CourseLibraryAssets } from "./course-library-access";
import type { CourseLibraryScope, CourseLibraryVisibility, SharedCourseDetail, SharedCourseSummary } from "./course-library-types";
import { createPblTemplateCourse, decodePblTemplate, getTemplateStages } from "./pbl-template";
import { PlatformError } from "./platform-error";
import { readTemplateContent } from "./template-content";

const summaryVersionSelect = {
  id: true, templateId: true, version: true, snapshot: true, librarySharedAt: true,
  template: { select: { ownerId: true, status: true, createdAt: true, owner: { select: { displayName: true } } } },
} satisfies Prisma.ClassroomTemplateVersionSelect;

const versionSelect = { ...summaryVersionSelect, libraryAssets: true } satisfies Prisma.ClassroomTemplateVersionSelect;
type SummaryVersion = Prisma.ClassroomTemplateVersionGetPayload<{ select: typeof summaryVersionSelect }>;

function versionIdentity(version: { id: string; version: number }) {
  return { id: version.id, number: version.version };
}

type CardVersion = Omit<SummaryVersion, "template"> & { template: Omit<SummaryVersion["template"], "createdAt"> };

function sharedSummary(version: CardVersion, teacherId: string, added: boolean): SharedCourseSummary {
  const card = courseCardContent(version.snapshot);
  return {
    templateId: version.templateId,
    version: versionIdentity(version),
    title: card.title,
    summary: card.summary,
    subject: card.subject,
    grade: card.grade,
    minutes: card.minutes ?? 0,
    stageCount: card.stageCount,
    author: version.template.owner.displayName,
    coverImageUrl: card.coverImageUrl,
    mine: version.template.ownerId === teacherId,
    added,
    opened: Boolean(version.librarySharedAt && LIBRARY_ACTIVE_STATUSES.includes(version.template.status)),
  };
}

// Extract each JSON object once. Repeated path operators on v.snapshot each
// decompress the entire TOAST value, including large authored lesson bodies.
const cardSnapshot = Prisma.sql`(
  SELECT CASE WHEN root."schemaVersion" = '2'::jsonb AND root.kind = '"pbl-course"'::jsonb AND jsonb_typeof(design.content) = 'object'
    THEN jsonb_build_object('schemaVersion', 2, 'kind', 'pbl-course', 'design', jsonb_build_object(
      'name', design.name, 'subject', design.subject, 'grade', design.grade, 'hours', design.hours,
      'summary', design.summary, 'coverImageUrl', design."coverImageUrl", 'stages', design.stages, 'content', jsonb_build_object(
        'stagePlan', content."stagePlan", 'classroomGenerationRun', CASE WHEN jsonb_typeof(content."classroomGenerationRun") = 'object'
          THEN jsonb_build_object('scope', content."classroomGenerationRun" -> 'scope', 'status', content."classroomGenerationRun" -> 'status') END)))
    ELSE v.snapshot END
  FROM jsonb_to_record(CASE WHEN jsonb_typeof(v.snapshot) = 'object' THEN v.snapshot END)
    AS root("schemaVersion" jsonb, kind jsonb, design jsonb)
  CROSS JOIN LATERAL jsonb_to_record(CASE WHEN jsonb_typeof(root.design) = 'object' THEN root.design END)
    AS design(name jsonb, subject jsonb, grade jsonb, hours jsonb, summary jsonb, "coverImageUrl" jsonb, stages jsonb, content jsonb)
  CROSS JOIN LATERAL jsonb_to_record(CASE WHEN jsonb_typeof(design.content) = 'object' THEN design.content END)
    AS content("stagePlan" jsonb, "classroomGenerationRun" jsonb)
)`;

type SharedCardRow = Pick<SummaryVersion, "id" | "templateId" | "version" | "snapshot" | "librarySharedAt"> & {
  ownerId: string; author: string; templateStatus: string; added: boolean;
};

function asSharedCard(version: SharedCardRow, teacherId: string) {
  return sharedSummary({ ...version, template: {
    ownerId: version.ownerId, status: version.templateStatus, owner: { displayName: version.author },
  } }, teacherId, version.added);
}

export async function listAddedCourses(teacherId: string) {
  const versions = await prisma.$queryRaw<SharedCardRow[]>`
    SELECT v.id, v."templateId", v.version, v."librarySharedAt", t."ownerId", t.status AS "templateStatus",
      author."displayName" AS author, true AS added, ${cardSnapshot} AS snapshot
    FROM "TeacherCourseLibraryEntry" e
    JOIN "ClassroomTemplateVersion" v ON v."templateId" = e."templateId" AND v.version = e."versionNumber"
    JOIN "ClassroomTemplate" t ON t.id = v."templateId"
    JOIN "User" author ON author.id = t."ownerId"
    WHERE e."teacherId" = ${teacherId} AND v.status = ANY(${LIBRARY_PUBLISHED_STATUSES}::text[])
    ORDER BY e."addedAt" DESC`;
  return versions.map(version => asSharedCard(version, teacherId));
}

export async function listAddedTeachingTemplates(teacherId: string) {
  // Saved entries keep the pinned version and its original title, even after the owner renames the course.
  const versions = await prisma.$queryRaw<Array<{ id: string; templateId: string; version: number; createdAt: Date; snapshot: Prisma.JsonValue }>>`
    SELECT v.id, v."templateId", v.version, t."createdAt", ${cardSnapshot} AS snapshot
    FROM "TeacherCourseLibraryEntry" e
    JOIN "ClassroomTemplateVersion" v ON v."templateId" = e."templateId" AND v.version = e."versionNumber"
    JOIN "ClassroomTemplate" t ON t.id = v."templateId"
    WHERE e."teacherId" = ${teacherId} AND v.status = ANY(${LIBRARY_PUBLISHED_STATUSES}::text[])
    ORDER BY e."addedAt" DESC`;
  return versions.map(v => ({
    id: v.templateId, title: courseCardContent(v.snapshot).title, status: "ACTIVE", createdAt: v.createdAt,
    versions: [{ id: v.id, version: v.version, status: "PUBLISHED" }],
  }));
}

export async function listTeachingTemplatePicker(claims: AuthClaims) {
  const teacher = await requireTeacherUser(claims);
  const published = { status: { in: LIBRARY_PUBLISHED_STATUSES } };
  const [owned, added] = await Promise.all([
    prisma.classroomTemplate.findMany({
      where: {
        ...(isAdminRole(teacher.role) ? {} : { ownerId: teacher.id }),
        status: { in: LIBRARY_ACTIVE_STATUSES }, versions: { some: published },
      },
      select: { id: true, title: true, status: true, createdAt: true,
        versions: { where: published, select: { id: true, version: true, status: true }, orderBy: { version: "desc" } } },
      orderBy: { updatedAt: "desc" },
    }),
    listAddedTeachingTemplates(teacher.id),
  ]);
  const pinned = new Set(added.map(t => t.id));
  return [...owned.filter(t => !pinned.has(t.id)), ...added];
}

export async function listOpenedCourses(teacherId: string) {
  const versions = await prisma.$queryRaw<SharedCardRow[]>`
    SELECT v.id, v."templateId", v.version, v."librarySharedAt", t."ownerId", t.status AS "templateStatus",
      author."displayName" AS author, entry."teacherId" IS NOT NULL AS added, ${cardSnapshot} AS snapshot
    FROM "ClassroomTemplateVersion" v
    JOIN "ClassroomTemplate" t ON t.id = v."templateId"
    JOIN "User" author ON author.id = t."ownerId"
    LEFT JOIN "TeacherCourseLibraryEntry" entry ON entry."templateId" = t.id AND entry."teacherId" = ${teacherId}
    WHERE v.status = ANY(${LIBRARY_PUBLISHED_STATUSES}::text[]) AND v."librarySharedAt" IS NOT NULL
      AND t.status = ANY(${LIBRARY_ACTIVE_STATUSES}::text[])
    ORDER BY v."librarySharedAt" DESC, v.id ASC`;
  return versions.map(version => asSharedCard(version, teacherId));
}

export async function listPrivateCourseCards(claims: AuthClaims, scope: "mine" | "manage") {
  const teacher = await requireTeacherUser(claims);
  type CardRow = { id: string; title: string; status: string; description: string | null; createdAt: Date; updatedAt: Date;
    owner: { id: string; displayName: string | null; username: string }; generationStatus: string | null;
    versionCount: number; opened: boolean; versionId: string | null; version: number | null; versionStatus: string | null; snapshot: Prisma.JsonValue };
  const cards = await prisma.$queryRaw<CardRow[]>`
    SELECT t.id, t.title, t.description, t.status, t."createdAt", t."updatedAt",
      jsonb_build_object('id', author.id, 'username', author.username, 'displayName', author."displayName") AS owner,
      COALESCE(latest.count, 0) AS "versionCount", COALESCE(latest.shared AND t.status = ANY(${LIBRARY_ACTIVE_STATUSES}::text[]), false) AS opened,
      v.id AS "versionId", v.status AS "versionStatus", v.version, ${cardSnapshot} AS snapshot, (
        SELECT lower(j.status) FROM "GenerationJob" j
        WHERE j."targetType" = 'CLASSROOM_TEMPLATE' AND j."targetId" = t.id
          AND j."jobType" IN ('COURSE_DESIGN', 'COURSE_CONTENT')
          AND j.status IN ('QUEUED', 'RUNNING', 'REVIEW_AVAILABLE', 'PAUSED', 'CANCELLING')
        ORDER BY j."updatedAt" DESC LIMIT 1
      ) AS "generationStatus"
    FROM "ClassroomTemplate" t
    JOIN "User" author ON author.id = t."ownerId"
    LEFT JOIN LATERAL (
      SELECT h.id, (count(*) OVER ())::int AS count,
        bool_or(h."librarySharedAt" IS NOT NULL AND h.status = ANY(${LIBRARY_PUBLISHED_STATUSES}::text[])) OVER () AS shared
      FROM "ClassroomTemplateVersion" h WHERE h."templateId" = t.id ORDER BY h.version DESC LIMIT 1
    ) latest ON true
    LEFT JOIN "ClassroomTemplateVersion" v ON v.id = latest.id
    WHERE t.status NOT IN ('DELETED','deleted')
      ${scope === "manage" && isAdminRole(teacher.role) ? Prisma.empty : Prisma.sql`AND t."ownerId" = ${teacher.id}`}
    ORDER BY t."updatedAt" DESC`;
  return cards.map(({ versionId, version, versionStatus, snapshot, ...template }) => ({
    ...template, createdAt: template.createdAt.toISOString(), updatedAt: template.updatedAt.toISOString(),
    versions: versionId && version != null && versionStatus != null ? [{ id: versionId, version, status: versionStatus }] : [],
    card: courseCardContent(snapshot),
  }));
}

export async function readCourseLibraryCards(claims: AuthClaims, scope: CourseLibraryScope) {
  if (scope === "manage" && !isAdminRole(claims.role)) throw new PlatformError("FORBIDDEN", "只有管理员可以管理全站课程。", 403);
  if (scope === "site") return { scope, templates: [], sharedCourses: await listOpenedCourses(claims.sub!) };
  const [templates, sharedCourses] = await Promise.all([
    listPrivateCourseCards(claims, scope),
    scope === "mine" ? listAddedCourses(claims.sub!) : [],
  ]);
  return { scope, templates, sharedCourses };
}

export async function readPrivateTemplateVersion(claims: AuthClaims, templateId: string, versionId: string) {
  const teacher = await requireTeacherUser(claims);
  return prisma.classroomTemplateVersion.findFirst({
    where: { id: versionId, templateId,
      template: { status: { notIn: ["DELETED", "deleted"] }, ...(isAdminRole(teacher.role) ? {} : { ownerId: teacher.id }) } },
    select: { id: true, snapshot: true },
  });
}

export async function readSharedCourse(teacherId: string, templateId: string, scope: "mine" | "site"): Promise<SharedCourseDetail | null> {
  const version = await prisma.classroomTemplateVersion.findFirst({
    where: scope === "mine"
      ? { templateId, status: { in: LIBRARY_PUBLISHED_STATUSES }, libraryEntries: { some: { teacherId } } }
      : { ...openedCourseLibraryVersion, templateId },
    select: versionSelect,
  });
  if (!version) return null;
  const added = scope === "mine" || Boolean(await prisma.teacherCourseLibraryEntry.findUnique({
    where: { teacherId_templateId: { teacherId, templateId } }, select: { teacherId: true },
  }));
  const summary = sharedSummary(version, teacherId, added);
  const pbl = decodePblTemplate(version.snapshot);
  const plan = readTemplateContent(version.snapshot);
  const assets = version.libraryAssets as CourseLibraryAssets | null;
  const classroomId = pbl?.aiLearningClassroomId || pbl?.content._openmaicClassroomId;
  return {
    ...summary,
    kind: pbl ? "pbl" : "plan",
    objectives: pbl?.learningObjectives ?? plan?.learningObjectives ?? [],
    drivingQuestion: pbl?.drivingQuestion,
    expectedOutcome: pbl?.expectedOutcome,
    stages: getTemplateStages(pbl, plan),
    resources: (pbl?.resources ?? plan?.resources ?? []).map(({ title, url }) => ({
      title, href: url && (/^https?:\/\//i.test(url) || assets?.uploads.includes(uploadId(url) ?? "")) ? url : undefined,
    })),
    ...(classroomId && assets?.classrooms.includes(classroomId) ? { classroomId } : {}),
  };
}

async function readVisibility(templateId: string, actor: PlatformUser, db: PlatformDb = prisma): Promise<CourseLibraryVisibility> {
  const template = await db.classroomTemplate.findUnique({
    where: { id: templateId }, select: { ownerId: true, status: true },
  });
  if (!template || template.status.toUpperCase() === "DELETED") throw new PlatformError("NOT_FOUND", "课程不存在。", 404);
  const allowed = LIBRARY_ACTIVE_STATUSES.includes(template.status) && (template.ownerId === actor.id || isAdminRole(actor.role));
  if (!allowed) return { allowed, published: null, shared: null };
  const versions = await db.classroomTemplateVersion.findMany({
    where: { templateId, status: { in: LIBRARY_PUBLISHED_STATUSES } },
    orderBy: { version: "desc" },
    select: { id: true, version: true, librarySharedAt: true },
  });
  const shared = versions.find((version) => version.librarySharedAt);
  return { allowed, published: versions[0] ? versionIdentity(versions[0]) : null, shared: shared ? versionIdentity(shared) : null };
}

export async function getCourseLibraryVisibility(claims: AuthClaims, templateId: string) {
  return readVisibility(templateId, await requireTeacherUser(claims));
}

async function lockLibraryCourse(tx: Prisma.TransactionClient, templateId: string) {
  await tx.$queryRaw`SELECT "id" FROM "ClassroomTemplate" WHERE "id" = ${templateId} FOR UPDATE`;
}

export async function setCourseLibraryVisibility(claims: AuthClaims, templateId: string, input: { open: boolean; versionId: string }) {
  const verifyVisibility = (visibility: CourseLibraryVisibility) => {
    if (!visibility.allowed) throw new PlatformError("FORBIDDEN", "当前无法更改这门课程的开放状态。", 403);
    if (input.open && visibility.published?.id !== input.versionId) {
      throw new PlatformError("VERSION_CHANGED", "可开放的发布版本已变更，请刷新开放设置后重试。", 409);
    }
    if (!input.open && visibility.shared && visibility.shared.id !== input.versionId) {
      throw new PlatformError("VERSION_CHANGED", "当前开放版本已变更，请刷新开放设置后重试。", 409);
    }
  };
  let assets: CourseLibraryAssets | undefined;
  if (input.open) {
    const actor = await requireTeacherUser(claims);
    const visibility = await readVisibility(templateId, actor);
    verifyVisibility(visibility);
    const version = await prisma.classroomTemplateVersion.findUniqueOrThrow({ where: { id: input.versionId }, select: versionSelect });
    assets = (version.libraryAssets as CourseLibraryAssets | null) ?? await prepareSharedAssets(version);
  }
  return runMutationTransaction(async (tx) => {
    await lockLibraryCourse(tx, templateId);
    const actor = await requireTeacherUser(claims, tx);
    const current = await readVisibility(templateId, actor, tx);
    verifyVisibility(current);
    if (input.open && current.shared?.id === input.versionId) return current;
    if (current.shared) await tx.classroomTemplateVersion.update({ where: { id: current.shared.id }, data: { librarySharedAt: null } });
    if (input.open) {
      if (assets?.uploads.length) {
        // Upload deletion checks version references under the same file lock.
        const files = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "FileAsset" WHERE id IN (${Prisma.join(assets.uploads)})
            AND "deletedAt" IS NULL AND "offeringId" IS NULL ORDER BY id FOR UPDATE
        `;
        if (files.length !== assets.uploads.length) throw new PlatformError("RESOURCES_NOT_READY", "课程资料已变更，请核对后再开放。", 409);
      }
      await tx.classroomTemplateVersion.update({
        where: { id: input.versionId }, data: { librarySharedAt: new Date(), libraryAssets: assets },
      });
    }
    return { ...current, shared: input.open ? current.published : null };
  });
}

export async function addSharedCourse(claims: AuthClaims, templateId: string, versionId: string) {
  return runMutationTransaction(async (tx) => {
    const teacher = await requireTeacherUser(claims, tx);
    await lockLibraryCourse(tx, templateId);
    const key = { teacherId: teacher.id, templateId };
    const existing = await tx.teacherCourseLibraryEntry.findUnique({
      where: { teacherId_templateId: key }, select: { version: { select: { id: true, version: true } } },
    });
    if (existing) return versionIdentity(existing.version);
    const version = await tx.classroomTemplateVersion.findFirst({
      where: { ...openedCourseLibraryVersion, id: versionId, templateId },
      select: { id: true, version: true, template: { select: { ownerId: true } } },
    });
    if (!version) throw new PlatformError("SHARE_CHANGED", "课程开放状态或版本已变更，请返回全站课程库查看。", 409);
    if (teacher.id === version.template.ownerId) throw new PlatformError("OWN_COURSE", "这门课程已在你的课程库中。", 409);
    await tx.teacherCourseLibraryEntry.create({ data: { ...key, versionNumber: version.version } });
    return versionIdentity(version);
  });
}

export async function removeSharedCourse(claims: AuthClaims, templateId: string, versionId: string) {
  const teacher = await requireTeacherUser(claims);
  await prisma.teacherCourseLibraryEntry.deleteMany({ where: { teacherId: teacher.id, templateId, version: { id: versionId } } });
}

function uploadId(value: string): string | undefined {
  return /^\/api\/uploads\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:[?#]|$)/i.exec(value)?.[1];
}

const assetFields = new Set(["audioUrl", "coverImageUrl", "imageUrl", "mediaUrl", "poster", "previewUrl", "src", "url", "videoUrl"]);

function collectAssetReferences(value: unknown, media: Set<string>, uploads: Set<string>, depth = 0) {
  if (!value || typeof value !== "object" || depth > 32) return;
  for (const [key, item] of Object.entries(value)) {
    if (assetFields.has(key) && typeof item === "string") {
      const path = storedClassroomMediaPath(item);
      const id = uploadId(item);
      if (path) media.add(path);
      if (id) uploads.add(id);
    }
    if (item && typeof item === "object") collectAssetReferences(item, media, uploads, depth + 1);
  }
}

async function prepareSharedAssets(version: SummaryVersion): Promise<CourseLibraryAssets> {
  const { ownerId } = version.template;
  const design = decodePblTemplate(version.snapshot);
  if (!design) {
    if (readTemplateContent(version.snapshot)) return { classrooms: [], media: [], uploads: [] };
    throw new PlatformError("TEMPLATE_NOT_READY", "此课程版本尚无可开放的教学内容。", 409);
  }
  if (design.content.classroomGenerationRun
    && (design.content.classroomGenerationRun.scope !== "full-course" || design.content.classroomGenerationRun.status !== "completed")) {
    throw new PlatformError("TEMPLATE_NOT_READY", "完整课程生成并发布后即可开放。", 409);
  }
  const course = createPblTemplateCourse(version.templateId, design);
  try { await assertCourseTeacherReview(course, ownerId); }
  catch (error) {
    if (error instanceof CourseReviewError) throw new PlatformError(error.code, error.message, error.status);
    throw error;
  }
  const { content } = design;
  const main = design.aiLearningClassroomId || content._openmaicClassroomId;
  const teacherClassroom = design.teacherClassroomId || content.teacherClassroomId;
  const branchIds = (content.adaptiveLearningPlan?.enabled ? content.adaptiveLearningPlan.branches : []).flatMap(({ enabled, preparedResource }) =>
    enabled !== false && preparedResource?.classroomId ? [preparedResource.classroomId] : []);
  const classrooms = [...new Set([main, teacherClassroom, ...branchIds].filter((id): id is string => Boolean(id)))];
  const verifiedMain = (hasFirstPassCourseDelivery(course) && content.classroomGenerationRun?.firstPassDelivery?.courseId === version.templateId)
    || (requiresCourseTeacherReview(course) && content.teacherReview?.courseId === version.templateId);
  const media = new Set<string>();
  const uploads = new Set<string>();
  collectAssetReferences([design.resources, content.teacherResources, { coverImageUrl: design.coverImageUrl }], media, uploads);

  for (const classroomId of classrooms) {
    const classroom = isValidClassroomId(classroomId) ? await readClassroom(classroomId) : null;
    if (!classroom?.scenes.length || classroom.assetGeneration?.status === "running") {
      throw new PlatformError("RESOURCES_NOT_READY", "所选发布版本的课堂资源暂不可用，请修复后再开放。", 409);
    }
    if (!(classroomId === main && verifiedMain) && !(await generatedMediaOwners(classroomId, prisma)).has(ownerId)) {
      throw new PlatformError("RESOURCE_OWNER_MISMATCH", "无法确认所选版本的课堂资源归属，请在课程详情核对资源。", 409);
    }
    collectAssetReferences(classroom.scenes, media, uploads);
  }

  const trustedMediaOrigins = new Set([...classrooms, `template-cover-${version.templateId}`]);
  const mediaOrigins = [...new Set([...media].map((path) => path.split("/")[4]))];
  for (const origin of mediaOrigins) {
    if (!trustedMediaOrigins.has(origin) && (await generatedMediaOwners(origin, prisma)).has(ownerId)) trustedMediaOrigins.add(origin);
  }
  const files = uploads.size ? await prisma.fileAsset.findMany({
    where: {
      id: { in: [...uploads] }, deletedAt: null, offeringId: null, artifactVersions: { none: {} },
      OR: [
        templateAssetOwnershipFilter(version.templateId, ownerId),
        { textbookFigures: { some: { status: "AVAILABLE" } } },
      ],
    }, select: { id: true },
  }) : [];
  const mediaPaths = [...media].filter((path) => trustedMediaOrigins.has(path.split("/")[4]));
  if (files.length !== uploads.size || mediaPaths.length !== media.size) {
    throw new PlatformError("RESOURCE_OWNER_MISMATCH", "课程引用了当前版本无法共享的资料，请在课程详情核对。", 409);
  }
  return { classrooms, media: mediaPaths, uploads: files.map((file) => file.id) };
}
