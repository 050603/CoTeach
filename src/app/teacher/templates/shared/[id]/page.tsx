import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { BookOpen, Clock3 } from "lucide-react";
import { StudentStageHost } from "@/components/openmaic-bridge/student-stage-host";
import { PreparationShell } from "@/components/teacher/preparation-shell";
import { authenticateRequest } from "@/lib/auth/request-guards";
import { courseDetailHref, sharedCourseHref } from "@/lib/courses/preparation-navigation";
import { readSharedCourse } from "@/lib/platform/course-library";
import { SharedCourseActions } from "./shared-course-actions";

export default async function SharedCoursePage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ scope?: string }>;
}) {
  const auth = await authenticateRequest(new Request("http://localhost/teacher/templates", { headers: await headers() }), "teacher");
  if ("response" in auth) notFound();
  const { id } = await params;
  const scope = (await searchParams).scope === "mine" ? "mine" : "site";
  const course = await readSharedCourse(auth.claims.sub!, id, scope);
  if (!course) notFound();
  const libraryHref = scope === "mine" ? "/teacher/templates" : "/teacher/templates?scope=site";
  const meta = [course.subject, course.grade, course.minutes ? `${course.minutes} 分钟` : null].filter(Boolean);
  const ownerHref = course.mine ? (course.kind === "pbl" ? courseDetailHref(id) : "/teacher/templates") : undefined;
  return <PreparationShell role="teacher" wide backHref={libraryHref} backLabel={scope === "mine" ? "返回我的课程库" : "返回全站课程库"}>
    <main className="mx-auto max-w-6xl space-y-6 pb-10">
      <header className="pbl-page-heading">
        <div className="min-w-0">
          <p className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[var(--pbl-text-muted)]">
            <span className="font-medium text-[var(--pbl-teacher)]">{course.author}</span><span>第 {course.version.number} 版</span>
            {scope === "mine" ? <span>已加入{course.opened ? "" : " · 保留版本"}</span> : null}
          </p>
          <h1 className="break-words font-semibold">{course.title}</h1>
          {meta.length ? <p className="mt-2 flex items-center gap-2 text-sm text-[var(--pbl-text-muted)]"><BookOpen size={16} aria-hidden/>{meta.join(" · ")}</p> : null}
        </div>
        <SharedCourseActions templateId={id} versionId={course.version.id} scope={scope} added={course.added} ownerHref={ownerHref}/>
      </header>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <section className="pbl-content-card space-y-5 p-5 sm:p-7">
          <h2 className="text-lg font-semibold">课程总览</h2>
          {course.summary ? <p className="whitespace-pre-wrap text-sm leading-7 text-[var(--pbl-text-muted)]">{course.summary}</p> : null}
          {course.objectives.length > 0 ? <div>
            <h3 className="mb-2 text-sm font-semibold">学习目标</h3>
            <ul className="list-disc space-y-1.5 pl-5 text-sm leading-6">{course.objectives.map((objective, index) => <li key={index}>{objective}</li>)}</ul>
          </div> : null}
          {course.drivingQuestion ? <div><h3 className="mb-2 text-sm font-semibold">驱动性问题</h3><p className="whitespace-pre-wrap text-sm leading-6">{course.drivingQuestion}</p></div> : null}
          {course.expectedOutcome ? <div><h3 className="mb-2 text-sm font-semibold">预期成果</h3><p className="whitespace-pre-wrap text-sm leading-6">{course.expectedOutcome}</p></div> : null}
          {course.resources.length ? <div>
            <h3 className="mb-2 text-sm font-semibold">课程资料</h3>
            <ul className="space-y-2 text-sm">{course.resources.map(({ title, href }, index) => <li key={index}>{href
              ? <a className="text-[var(--pbl-teacher)] underline underline-offset-4" href={href} rel="noreferrer" target="_blank">{title}</a> : title}</li>)}</ul>
          </div> : null}
        </section>
        {course.stages.length ? <section className="pbl-content-card p-5 sm:p-7">
          <h2 className="text-lg font-semibold">教学流程</h2>
          <ol className="mt-3 divide-y divide-[var(--pbl-border)]">
            {course.stages.map(({ title, minutes, description }, index) => <li key={index} className="py-3">
              <div className="flex items-baseline justify-between gap-3">
                <h3 className="text-sm font-semibold">{title}</h3>
                {minutes ? <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-[var(--pbl-text-muted)]"><Clock3 size={13} aria-hidden/>{minutes} 分钟</span> : null}
              </div>
              {description ? <p className="mt-1.5 whitespace-pre-wrap text-sm leading-6 text-[var(--pbl-text-muted)]">{description}</p> : null}
            </li>)}
          </ol>
        </section> : null}
      </div>
      {course.classroomId ? <section className="space-y-3" aria-labelledby="shared-course-player">
        <h2 id="shared-course-player" className="text-lg font-semibold">课堂课件</h2>
        <div className="overflow-hidden rounded-xl border border-[var(--pbl-border)]">
          <StudentStageHost backHref={sharedCourseHref(id, scope)} classroomId={course.classroomId} className="h-[clamp(420px,72dvh,760px)]" mode="teacher-preview" variant="embedded" readOnly/>
        </div>
      </section> : null}
    </main>
  </PreparationShell>;
}
