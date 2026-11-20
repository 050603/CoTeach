import { isAdminRole } from "@/lib/auth/roles";
import Link from "next/link";
import { PreparationShell } from "@/components/teacher/preparation-shell";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { authenticateRequest } from "@/lib/auth/request-guards";
import { canAccessLegacyCourse } from "@/lib/platform/access";
import { readSharedCourse } from "@/lib/platform/course-library";
import { courseDetailHref, sharedCourseHref } from "@/lib/courses/preparation-navigation";
import CompatibleWorkspace from "./compatible-workspace";
import TeachSetupWorkspace from "./setup-workspace";
import { decodePblTemplate } from "@/lib/platform/pbl-template";
import { readTemplateContent } from "@/lib/platform/template-content";
import { prisma } from "@/lib/db/client";

/** Keep bookmarked V1 setup URLs on the V2 offering / published-template workflow. */
export default async function TeachingSetupPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ enter?: string; library?: string }> }) {
  const { id } = await params;
  const search = await searchParams;
  const auth = await authenticateRequest(new Request("http://localhost/teacher/setup", { headers: await headers() }), "teacher");
  if ("response" in auth) notFound();
  if (search.library === "1") {
    const course = await readSharedCourse(auth.claims.sub!, id, "mine");
    if (!course) notFound();
    return <ArrangeClass claims={auth.claims} title={course.title} versionId={course.version.id} backHref={sharedCourseHref(id, "mine")} />;
  }
  if (!await canAccessLegacyCourse(auth.claims, id)) notFound();
  const instance = await prisma.classroomInstance.findUnique({
    where: { id },
    select: {
      status: true, activityId: true, templateVersionId: true, libraryReuse: true,
      templateVersion: { select: { templateId: true, snapshot: true } },
      activity: { select: { title: true, chapter: { select: {
        offeringId: true, offering: { select: { invitations: { where: { status: "ACTIVE" }, take: 1, select: { code: true } } } },
      } } } },
    },
  });
  if (instance) {
    const snapshot = instance.templateVersion.snapshot;
    if (!decodePblTemplate(snapshot)) return <CompatibleWorkspace id={id} title={instance.activity.title}
      userName={auth.claims.role === "teacher" || auth.claims.role === "admin" ? auth.claims.displayName : "教师"}
      offeringId={instance.activity.chapter.offeringId} activityId={instance.activityId}
      templateVersionId={instance.templateVersionId} status={instance.status}
      snapshot={instance.libraryReuse ? readTemplateContent(snapshot) : snapshot}
      inviteCode={instance.activity.chapter.offering.invitations[0]?.code} />;
    if (search.enter === "1" && instance.status.toUpperCase() === "TEACHING") redirect(`/teacher/teach/${id}/classroom`);
    return <TeachSetupWorkspace activityId={instance.activityId} offeringId={instance.activity.chapter.offeringId} templateVersionId={instance.templateVersionId} templateId={instance.templateVersion.templateId} />;
  }
  const template = await prisma.classroomTemplate.findUnique({ where: { id }, select: { title: true, versions: { where: { status: "PUBLISHED" }, select: { id: true }, orderBy: { version: "desc" }, take: 1 } } });
  if (!template) notFound();
  return <ArrangeClass claims={auth.claims} title={template.title} versionId={template.versions[0]?.id} backHref={courseDetailHref(id)} />;
}

async function ArrangeClass({ claims, title, versionId, backHref }: {
  claims: { role: string; sub?: string }; title: string; versionId?: string; backHref: string;
}) {
  const offerings = versionId ? await prisma.courseOffering.findMany({ where: { ...(isAdminRole(claims.role) ? {} : { teachers: { some: { userId: claims.sub } } }), status: "OPEN" }, select: { id: true, name: true }, orderBy: { updatedAt: "desc" } }) : [];
  return <PreparationShell role="teacher" backHref={backHref} backLabel="返回课程详情"><div className="mx-auto max-w-4xl space-y-6">
    <header className="pbl-page-heading"><div><h1 className="font-semibold">为《{title}》安排课堂</h1></div></header><section className="pbl-content-card space-y-6 p-5 text-sm leading-7 sm:p-8">
    {versionId ? <>
      <p>选择教学班，在课堂活动中选用这份教案的已发布版本。学生沿用教学班邀请码加入，再次授课会创建新的场次并保留历史记录。</p>
      {offerings.length ? <div className="grid gap-3">{offerings.map(offering => <Link className="flex min-h-14 items-center rounded-xl border border-[var(--pbl-border)] bg-[var(--pbl-surface-soft)] px-5 py-3 font-medium text-[var(--pbl-teacher)]" href={`/teacher/classes/${offering.id}?templateVersionId=${encodeURIComponent(versionId)}`} key={offering.id}>{offering.name}</Link>)}</div>
        : <p className="text-[var(--pbl-text-muted)]">暂无可安排课堂的教学班。请先开设教学班。</p>}
      <Link className="inline-block underline" href="/teacher/classes">管理或创建教学班</Link>
    </> : <>
      <p>请先完成备课并发布教案，再到教学班安排课堂。</p>
      <Link className="inline-block underline" href={backHref}>继续备课</Link>
    </>}
  </section></div></PreparationShell>;
}
