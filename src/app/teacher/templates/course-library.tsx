"use client";

import { useWorkspacePageTiming } from "@/hooks/use-workspace-page-timing";
import { recordWorkspaceRequest } from "@/lib/observability/workspace-page-timing";
import { readWorkspaceIdentity } from "@/lib/platform/workspace-identity";
import Link from "next/link";
import { ResilientImage } from "@/components/resilient-image";
import { LearningArt } from "@/components/platform/learning-art";
import { PlatformLoading } from "@/components/platform/platform-feedback";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Archive, ArrowRight, BookOpen, Clock3, FileText, Globe2, ListChecks, LoaderCircle, Lock, MoreHorizontal, History, Plus, RotateCcw, Search, Trash2, X } from "lucide-react";
import { AlertDialog as AlertDialogPrimitive } from "radix-ui";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { readTemplateContent, templateContentSchema, type TemplateContent } from "@/lib/platform/template-content";
import { decodePblTemplate, getTemplateStages, type PblTemplateDesign } from "@/lib/platform/pbl-template";
import { courseCardContent } from "@/lib/platform/course-card";
import { teacherPlatformFetch } from "@/lib/platform/client";
import { TeacherLibraryHeading, teacherLibraryThemeClassName } from "@/components/teacher/library-heading";
import { CourseLibraryVisibility } from "@/components/teacher/course-library-visibility";
import { TeacherPlatformHeader, TeacherPlatformPage } from "@/components/platform/teacher-shell";
import { courseEditorHref, courseDetailHref, sharedCourseHref } from "@/lib/courses/preparation-navigation";
import { courseLibraryStatus, coursePreparationHref, type CourseLibraryStatus } from "@/lib/courses/preparation-navigation";
import type { CourseLibraryScope, SharedCourseSummary } from "@/lib/platform/course-library-types";
import { courseReferenceCode, formatCourseTimestamp } from "@/lib/platform/course-identity";
import { cn } from "@/lib/utils";

type Template = { owner?: { id: string; displayName: string | null; username: string } | null; id: string; title: string; description: string | null; status: string; createdAt?: string; updatedAt?: string; generationStatus?: string | null; opened: boolean; versionCount?: number; card?: ReturnType<typeof courseCardContent>; versions: Array<{ id: string; version: number; status: string; createdAt?: string; snapshot?: unknown }> };
type CourseManagementAction = "archive" | "delete";
type CourseManagementTarget = { action: CourseManagementAction } & ({ template: Template } | { templates: Template[] });
const COURSE_LIBRARY_STATUS: Record<CourseLibraryStatus, { label: string; action: string }> = {
  published: { label: "已发布", action: "查看课程" },
  "completed-unpublished": { label: "待发布", action: "查看课程" },
  incomplete: { label: "备课中", action: "继续备课" },
  generating: { label: "生成中", action: "查看生成进度" },
  archived: { label: "已归档", action: "查看课程" },
};
type CourseLibraryFilter = "all" | CourseLibraryStatus;
const COURSE_LIBRARY_FILTERS: Array<{ value: CourseLibraryFilter; label: string }> = [
  { value: "all", label: "全部课程" },
  { value: "incomplete", label: "备课中" },
  { value: "generating", label: "生成中" },
  { value: "completed-unpublished", label: "待发布" },
  { value: "published", label: "已发布" },
  { value: "archived", label: "已归档" },
];
const field = "min-h-11 w-full rounded-[6px] border border-[var(--pbl-border)] bg-[var(--pbl-surface)] px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--pbl-teacher)]";
const primary = "pbl-action-button inline-flex min-h-11 items-center justify-center gap-2 rounded-[6px] bg-[var(--pbl-teacher)] px-5 text-sm font-medium text-white disabled:opacity-50";
const secondary = "pbl-action-button inline-flex min-h-11 items-center justify-center gap-2 rounded-[6px] border border-[var(--pbl-border)] bg-[var(--pbl-surface)] px-4 text-sm hover:bg-[var(--pbl-surface-soft)] disabled:opacity-50";
const emptyContent = (): TemplateContent => ({ schemaVersion: 1, title: "", subject: "", grade: "", durationMinutes: 45, summary: "", learningObjectives: [""], outline: [{ title: "", durationMinutes: 45, description: "" }], resources: [] });

const scopes: Array<{ scope: CourseLibraryScope; label: string; href: string }> = [
  { scope: "mine", label: "我的课程库", href: "/teacher/templates" },
  { scope: "site", label: "全站课程库", href: "/teacher/templates?scope=site" },
  { scope: "manage", label: "管理课程", href: "/teacher/templates?scope=manage" },
];
const EMPTY_LIBRARY: { templates: Template[]; sharedCourses: SharedCourseSummary[] } = { templates: [], sharedCourses: [] };

function CourseStageBadge({ count }: { count: number }) {
  return count > 0 ? <span className="pbl-template-stage-badge">{count} 阶段</span> : null;
}

function CourseVisibilityBadge({ id, opened }: { id: string; opened: boolean }) {
  const Icon = opened ? Globe2 : Lock;
  const label = opened ? "已开放全站浏览" : "未开放全站浏览";
  return <span id={id} className="pbl-template-visibility-badge" data-opened={opened} role="img" aria-label={label} title={label}>
    <Icon size={16} aria-hidden />
  </span>;
}

function SharedCourseCard({ course, inMyLibrary }: { course: SharedCourseSummary; inMyLibrary: boolean }) {
  const href = sharedCourseHref(course.templateId, inMyLibrary ? "mine" : "site");
  const visibilityId = `shared-course-visibility-${course.templateId}`;
  return <article className="pbl-library-card pbl-template-card">
    <Link className="pbl-template-card-main" href={href} prefetch={false} aria-label={`浏览课程 ${course.title}`} aria-describedby={visibilityId}>
      <div className={`pbl-library-art${course.coverImageUrl ? " pbl-library-art-cover" : ""}`}>
        {course.coverImageUrl
          ? <ResilientImage fallback={<LearningArt />} src={course.coverImageUrl} alt="" fill unoptimized sizes="(min-width: 1280px) 33vw, 50vw" className="object-cover"/>
          : <LearningArt />}
        <CourseStageBadge count={course.stageCount} />
        <CourseVisibilityBadge id={visibilityId} opened={course.opened} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="flex items-center gap-2 font-medium text-[var(--pbl-teacher)]"><BookOpen size={16} aria-hidden/>{course.subject || "课堂教学"}</span>
        <span className="text-[var(--pbl-text-muted)]">第 {course.version.number} 版</span>
      </div>
      <h2 className="pbl-template-card-title" title={course.title}>{course.title}</h2>
      <p className="text-sm text-[var(--pbl-text-muted)]">{course.author}</p>
      {course.summary ? <p className="pbl-template-card-description">{course.summary}</p> : null}
      <div className="pbl-template-card-meta">
        {course.minutes > 0 ? <span><Clock3 size={14} aria-hidden/>{course.minutes} 分钟</span> : null}
        {course.grade ? <span>{course.grade}</span> : null}
      </div>
    </Link>
    <div className="pbl-template-card-footer">
      <Link className="flex min-h-11 items-center gap-2 text-sm font-medium text-[var(--pbl-teacher)]" href={href} prefetch={false}>浏览课程<ArrowRight size={16} aria-hidden/></Link>
      {course.added || course.mine ? <span className="text-xs text-[var(--pbl-text-muted)]">{course.mine ? "我创建的" : "已加入"}</span> : null}
    </div>
  </article>;
}

function ArchivedPblPreview({ course }: { course: PblTemplateDesign }) {
  const sections = course.content.teachingOutline ?? [];
  const plannedStages = course.content.stagePlan ? getTemplateStages(course, null) : [];
  const pages = (course.content._openmaicSceneOutlines ?? []).filter((page) => page.audience !== "teacher");
  return <div className="max-h-[65vh] space-y-6 overflow-y-auto pr-2 text-sm leading-7">
    {course.summary && <p className="whitespace-pre-wrap text-[var(--pbl-text-muted)]">{course.summary}</p>}
    {course.drivingQuestion && <section><h3 className="font-semibold">驱动性问题</h3><p className="mt-2 whitespace-pre-wrap text-[var(--pbl-text-muted)]">{course.drivingQuestion}</p></section>}
    {!!course.learningObjectives?.length && <section><h3 className="font-semibold">学习目标</h3><ul className="mt-2 list-disc pl-5 text-[var(--pbl-text-muted)]">{course.learningObjectives.map((goal, index) => <li key={index}>{goal}</li>)}</ul></section>}
    {course.expectedOutcome && <section><h3 className="font-semibold">预期成果</h3><p className="mt-2 whitespace-pre-wrap text-[var(--pbl-text-muted)]">{course.expectedOutcome}</p></section>}
    {sections.length > 0 ? <section><h3 className="font-semibold">教学安排</h3><ol className="mt-2 divide-y divide-[var(--pbl-border)] border-y border-[var(--pbl-border)]">{sections.map((section, index) => <li className="py-3" key={section.id}><div className="flex justify-between gap-3"><h4 className="font-medium">{index + 1}. {section.title}</h4><span className="shrink-0 text-xs text-[var(--pbl-text-muted)]">{section.durationMin} 分钟</span></div>{section.teachingGoal && <p className="mt-1 text-[var(--pbl-text-muted)]">{section.teachingGoal}</p>}{section.studentActivity && <p className="mt-1 text-[var(--pbl-text-muted)]">学生活动：{section.studentActivity}</p>}</li>)}</ol></section>
      : plannedStages.length > 0 && <section><h3 className="font-semibold">{plannedStages.length} 阶段课堂安排</h3><ol className="mt-2 divide-y divide-[var(--pbl-border)] border-y border-[var(--pbl-border)]">{plannedStages.map((stage, index) => <li className="flex justify-between gap-3 py-2" key={index}><span>{index + 1}. {stage.title}</span>{stage.minutes != null && <span className="shrink-0 text-xs text-[var(--pbl-text-muted)]">{stage.minutes} 分钟</span>}</li>)}</ol></section>}
    {!sections.length && !plannedStages.length && course.content.pblOutline && <section><h3 className="font-semibold">课程大纲</h3><p className="mt-2 whitespace-pre-wrap text-[var(--pbl-text-muted)]">{course.content.pblOutline}</p></section>}
    {pages.length > 0 && <section><h3 className="font-semibold">学生课堂页面（{pages.length}）</h3><ol className="mt-2 list-decimal pl-5 text-[var(--pbl-text-muted)]">{pages.map((page) => <li key={page.id}>{page.title}</li>)}</ol></section>}
    {!!course.resources?.length && <section><h3 className="font-semibold">课程资料</h3><ul className="mt-2 list-disc pl-5 text-[var(--pbl-text-muted)]">{course.resources.map((resource) => <li key={resource.id}>{resource.title}</li>)}</ul></section>}
    {!course.summary && !course.drivingQuestion && !course.learningObjectives?.length && !sections.length && !plannedStages.length && !course.content.pblOutline && !pages.length && <p className="py-4 text-[var(--pbl-text-muted)]">这门课程尚未填写或生成详细内容。</p>}
  </div>;
}

type Library = { scope: CourseLibraryScope; templates: Template[]; sharedCourses: SharedCourseSummary[] };
type LibraryProps = { initialLibrary?: Library; admin?: boolean };

export default function TeacherTemplatesPage({ serverScope, ...props }: LibraryProps & { serverScope?: CourseLibraryScope }) {
  if (serverScope) return <TeacherTemplatesWorkspace {...props} scope={serverScope} />;
  return <Suspense fallback={<PlatformLoading label="正在加载课程库…" />}><LibraryFromUrl {...props} /></Suspense>;
}

function LibraryFromUrl(props: LibraryProps) {
  const requested = useSearchParams().get("scope");
  const scope = requested === "site" || requested === "manage" ? requested : "mine";
  return <TeacherTemplatesWorkspace {...props} scope={scope} />;
}

function TeacherTemplatesWorkspace({ initialLibrary, admin, scope }: LibraryProps & { scope: CourseLibraryScope }) {
  const router = useRouter();
  const [library, setLibrary] = useState<Library | null>(initialLibrary ?? null);
  const { templates, sharedCourses } = library?.scope === scope ? library : EMPTY_LIBRARY;
  const [isAdmin, setIsAdmin] = useState(admin ?? false);
  const currentScope = useRef(scope);
  const loadSequence = useRef(0);
  useEffect(() => {
    if (admin !== undefined) return;
    const controller = new AbortController();
    void readWorkspaceIdentity("teacher", controller.signal).then(data => {
      if (data.ok) {
        if (!controller.signal.aborted) setIsAdmin(data.user?.role === "admin");
      }
    }).catch(() => undefined);
    return () => controller.abort();
  }, [admin]);
  const [pending, setPending] = useState(!initialLibrary);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const loading = pending || (!error && library?.scope !== scope);
  const [notice, setNotice] = useState("");
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<Template | null>(null);
  const [content, setContent] = useState<TemplateContent>(emptyContent);
  const [brief, setBrief] = useState("");
  const [busy, setBusy] = useState<"generate" | "save" | "archive" | "restore" | "delete" | null>(null);
  const [editorError, setEditorError] = useState("");
  const [preview, setPreview] = useState<Template | null>(null);
  const [versionLoading, setVersionLoading] = useState(false);
  const [versionError, setVersionError] = useState("");
  const versionRequest = useRef<AbortController | null>(null);
  useEffect(() => () => versionRequest.current?.abort(), [scope]);
  const [managementTarget, setManagementTarget] = useState<CourseManagementTarget | null>(null);
  const [managementError, setManagementError] = useState("");
  const [selection, setSelection] = useState<{ scope: CourseLibraryScope; ids: Set<string> } | null>(null);
  const exitSelection = useRef<HTMLButtonElement>(null);
  const selecting = selection !== null && selection.scope === scope;
  const [filter, setFilter] = useState<CourseLibraryFilter>("all");
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    if (currentScope.current !== scope) return;
    const requestId = ++loadSequence.current;
    setPending(true); setError(null);
    try {
      recordWorkspaceRequest("teacher.templates");
      const response = await teacherPlatformFetch(`/api/platform/templates?view=cards&scope=${scope}`, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message ?? "无法加载课程库");
      if (requestId === loadSequence.current) setLibrary({ scope, templates: data.templates ?? [], sharedCourses: data.sharedCourses ?? [] });
    } catch (reason) { if (requestId === loadSequence.current) setError(reason instanceof Error ? reason.message : "加载失败"); }
    finally { if (requestId === loadSequence.current) setPending(false); }
  }, [scope]);
  useEffect(() => {
    currentScope.current = scope;
    void Promise.resolve().then(() => {
      setSelection((current) => current?.scope === scope ? current : null);
      if (initialLibrary?.scope !== scope) return load();
    });
  }, [initialLibrary, load, scope]);

  async function createCourse() {
    if (creating) return;
    setCreating(true); setError(null); setNotice("");
    try {
      const response = await teacherPlatformFetch("/api/platform/templates/pbl", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const data = await response.json();
      if (!response.ok || !data.templateId) throw new Error(data.message ?? "无法新建课程，请重试");
      router.push(`/teacher/prepare/${data.templateId}/verify`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法新建课程，请重试");
    } finally {
      setCreating(false);
    }
  }

  function closePreview() {
    versionRequest.current?.abort();
    setPreview(null);
    setVersionLoading(false);
    setVersionError("");
  }

  async function openPreview(template: Template) {
    versionRequest.current?.abort();
    setPreview(template);
    setVersionError("");
    const selected = template.versions[0];
    if (!selected || selected.snapshot !== undefined) {
      setVersionLoading(false);
      return;
    }
    const controller = new AbortController();
    versionRequest.current = controller;
    setVersionLoading(true);
    try {
      const params = new URLSearchParams({ versionId: selected.id });
      const response = await teacherPlatformFetch(`/api/platform/templates/${encodeURIComponent(template.id)}/versions?${params}`, { cache: "no-store", signal: controller.signal });
      const data = await response.json();
      if (!response.ok || data.version?.id !== selected.id || !("snapshot" in data.version)) throw new Error(data.message ?? "暂时无法读取课程版本。");
      if (!controller.signal.aborted) setPreview({ ...template, versions: [{ ...selected, snapshot: data.version.snapshot }] });
    } catch (reason) {
      if (!controller.signal.aborted) setVersionError(reason instanceof Error ? reason.message : "暂时无法读取课程版本。");
    } finally {
      if (!controller.signal.aborted) setVersionLoading(false);
    }
  }

  function openEditor(template?: Template) {
    setEditing(template ?? null);
    setContent(template ? readTemplateContent(template.versions[0]?.snapshot) ?? { ...emptyContent(), title: template.title, summary: template.description ?? "" } : emptyContent());
    setBrief(""); setEditorError(""); setEditorOpen(true); closePreview();
  }
  async function generate() {
    if (busy) return;
    setBusy("generate"); setEditorError("");
    try {
      const response = await teacherPlatformFetch("/api/platform/templates/generate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: content.title, subject: content.subject, grade: content.grade, durationMinutes: content.durationMinutes, brief }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message ?? "生成失败，请重试");
      const result = templateContentSchema.safeParse(data.content);
      if (!result.success) throw new Error("生成内容不完整，请重试");
      setContent(result.data);
    } catch (reason) { setEditorError(reason instanceof Error ? reason.message : "生成失败"); }
    finally { setBusy(null); }
  }
  async function save(event: React.FormEvent) {
    event.preventDefault(); if (busy) return;
    const parsed = templateContentSchema.safeParse(content);
    if (!parsed.success) { setEditorError("请补全课程名称、简介、学习目标和教学环节，并检查参考链接格式。"); return; }
    if (content.outline.reduce((sum, item) => sum + item.durationMinutes, 0) !== content.durationMinutes) { setEditorError("教学环节的时长总和需要与课程总时长一致。"); return; }
    setBusy("save"); setEditorError("");
    try {
      const response = await teacherPlatformFetch(editing ? `/api/platform/templates/${editing.id}/versions` : "/api/platform/templates", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: content.title, description: content.summary, snapshot: parsed.data }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message ?? "保存失败");
      setEditorOpen(false); setNotice(editing ? "新版本已保存，已安排的课堂保留原版本。" : "课程已加入课程库，可以在教学班的章节中选用。");
      setFilter("all"); await load();
    } catch (reason) { setEditorError(reason instanceof Error ? reason.message : "保存失败"); }
    finally { setBusy(null); }
  }
  async function manageCourses() {
    if (!managementTarget || busy) return;
    const { action } = managementTarget;
    const label = action === "delete" ? "删除" : "归档";
    const detail = action === "delete" ? "已安排的课堂和学习记录会继续保留。" : "已安排的课堂仍保留原有内容。";
    const batch = "templates" in managementTarget;
    setBusy(action); setManagementError(""); setNotice("");
    try {
      let response: Response;
      let subject: string;
      if (batch) {
        const templateIds = managementTarget.templates.map((template) => template.id);
        response = await teacherPlatformFetch("/api/platform/templates/batch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, templateIds }),
        });
        subject = `${templateIds.length} 门课程`;
      } else {
        const { id, title } = managementTarget.template;
        const suffix = action === "archive" ? "/versions" : "";
        response = await teacherPlatformFetch(`/api/platform/templates/${id}${suffix}`, { method: "DELETE" });
        subject = `“${title}”（编号 ${courseReferenceCode(id)}）`;
      }
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.message ?? `${label}失败，请重试。`);
      }
      if (batch) setSelection((current) => current?.scope === scope ? { scope, ids: new Set() } : current);
      setManagementTarget(null);
      setNotice(`${subject}${action === "delete" ? "已从课程库删除" : "已归档"}。${detail}`);
      await load();
    } catch (reason) {
      setManagementTarget(null);
      setManagementError(reason instanceof Error ? reason.message : `${label}失败，请重试。`);
      if (batch) await load();
    } finally {
      setBusy(null);
    }
  }

  async function restore(template: Template) {
    if (busy) return;
    setBusy("restore"); setError(null); setNotice("");
    try {
      const response = await teacherPlatformFetch(`/api/platform/templates/${template.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "restore" }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message ?? "恢复失败");
      setNotice(`“${template.title}”（编号 ${courseReferenceCode(template.id)}）已恢复，可重新添加到教学班。`); await load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "恢复失败"); }
    finally { setBusy(null); }
  }

  const libraryCourses = useMemo(() => templates.map((template) => {
    const card = template.card ?? courseCardContent(template.versions[0]?.snapshot);
    const libraryStatus = courseLibraryStatus({
      archived: template.status.toLowerCase() === "archived",
      generationStatus: template.generationStatus,
      latestVersionStatus: template.versions[0]?.status,
      generationRun: card.generationRun,
    });
    return { template, card, libraryStatus };
  }), [templates]);
  const statusCounts = libraryCourses.reduce<Record<CourseLibraryFilter, number>>((counts, { libraryStatus }) => {
    counts[libraryStatus] += 1;
    if (libraryStatus !== "archived") counts.all += 1;
    return counts;
  }, { all: sharedCourses.length, incomplete: 0, generating: 0, "completed-unpublished": 0, published: sharedCourses.length, archived: 0 });
  const versionCount = templates.reduce((sum, item) => sum + (item.versionCount ?? item.versions.length), sharedCourses.length);
  const search = query.trim().toLocaleLowerCase();
  const visible = libraryCourses.filter(({ template, libraryStatus }) => (filter === "all" ? libraryStatus !== "archived" : libraryStatus === filter)
    && `${template.title} ${template.description ?? ""}`.toLocaleLowerCase().includes(search));
  const visibleShared = sharedCourses.filter((course) => (scope === "site" || filter === "all" || filter === "published")
    && [course.title, course.author, course.subject, course.grade, course.summary].join(" ").toLocaleLowerCase().includes(search));
  useWorkspacePageTiming("teacher.templates", loading ? null : error ? "error" : visible.length || visibleShared.length ? "content" : "empty", initialLibrary?.scope === scope);
  const selectedTemplates = selecting ? visible.filter(({ template }) => selection.ids.has(template.id)).map(({ template }) => template) : [];
  const allSelected = visible.length > 0 && selectedTemplates.length === visible.length;
  const batchAction = filter === "archived" ? "delete" : "archive";
  const BatchIcon = batchAction === "delete" ? Trash2 : Archive;
  const managingDelete = managementTarget?.action === "delete";
  const managementLabel = managingDelete ? "删除" : "归档";
  const batchTargets = managementTarget && "templates" in managementTarget ? managementTarget.templates : null;
  const singleTarget = managementTarget && "template" in managementTarget ? managementTarget.template : null;
  const previewContent = preview ? readTemplateContent(preview.versions[0]?.snapshot) : null;
  const previewPbl = preview ? decodePblTemplate(preview.versions[0]?.snapshot) : null;

  function selectTemplate(id: string, checked: boolean) {
    if (!selecting) return;
    const ids = new Set(selection.ids);
    if (checked) ids.add(id);
    else ids.delete(id);
    setSelection({ scope, ids });
  }

  function changeFilter(value: CourseLibraryFilter) {
    if (filter === value) return;
    setFilter(value);
    setManagementError("");
    if (selecting) setSelection({ scope, ids: new Set() });
  }

  return <TeacherPlatformPage className={teacherLibraryThemeClassName}>
    <TeacherPlatformHeader active="templates" themeClassName={teacherLibraryThemeClassName} />
    <div className="pbl-workspace-content pbl-teacher-dashboard pbl-teacher-library-page">
      <TeacherLibraryHeading eyebrow="备课资源" title="课程库" summaryLabel="课程库概况"
        metrics={scope === "site" ? [{ label: "开放课程", value: loading ? "—" : statusCounts.all }]
          : [{ label: "全部课程", value: loading ? "—" : statusCounts.all }, { label: "已发布", value: loading ? "—" : statusCounts.published }, { label: "累计版本", value: loading ? "—" : versionCount }]}
        action={<button className="pbl-teacher-create-button" disabled={creating} onClick={() => void createCourse()} type="button">{creating ? <LoaderCircle className="animate-spin" size={17} /> : <Plus size={17} />}{creating ? "正在新建…" : "新建课程"}</button>}/>

      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <nav className="pbl-teacher-segmented max-w-full flex-wrap" aria-label="课程范围">
          {scopes.filter((item) => item.scope !== "manage" || isAdmin).map((item) => <Link key={item.scope} href={item.href} prefetch={false} aria-current={scope === item.scope ? "page" : undefined}
            onClick={() => { setFilter("all"); setNotice(""); setManagementError(""); setSelection(null); }}>{item.label}</Link>)}
        </nav>
        {scope !== "site" && (selecting ? <div className="flex max-w-full flex-wrap items-center gap-2" role="group" aria-label="批量管理课程">
          <button type="button" className={secondary} disabled={loading || !!busy || visible.length === 0} onClick={() => setSelection({ scope, ids: new Set(allSelected ? [] : visible.map(({ template }) => template.id)) })}>{allSelected ? "取消全选" : "全选当前结果"}</button>
          <span className="px-1 text-sm text-[var(--pbl-text-muted)]" aria-live="polite">已选 {selectedTemplates.length} 门</span>
          <button type="button" className={cn(primary, batchAction === "delete" && "bg-[var(--pbl-danger)]")} disabled={loading || !!busy || selectedTemplates.length === 0} onClick={() => setManagementTarget({ action: batchAction, templates: selectedTemplates })}><BatchIcon size={16} aria-hidden/>{batchAction === "delete" ? "批量删除" : "批量归档"}</button>
          <button type="button" className={secondary} ref={exitSelection} onClick={() => setSelection(null)}>退出多选</button>
        </div> : <button type="button" className={secondary} disabled={loading || !!busy || visible.length === 0} onClick={() => setSelection({ scope, ids: new Set() })}><ListChecks size={17} aria-hidden/>批量管理</button>)}
      </div>
      <div className="pbl-list-toolbar pbl-teacher-list-toolbar pbl-template-toolbar">
        <label className="pbl-teacher-search" data-pbl-focus-surface><Search size={17}/><input aria-label="搜索课程" placeholder={scope === "site" ? "搜索课程、教师或学科" : "搜索课程名称或简介"} value={query} onChange={(event) => {
          setQuery(event.target.value);
          setManagementError("");
          if (selecting) setSelection({ scope, ids: new Set() });
        }}/></label>
        {scope !== "site" && <>
          <div className="pbl-teacher-segmented pbl-template-status-filters" role="group" aria-label="课程状态">
            {COURSE_LIBRARY_FILTERS.map(({ value, label }) => <button key={value} type="button" aria-label={label} aria-pressed={filter === value}
              onClick={() => changeFilter(value)}>{label}<span>{loading ? "—" : statusCounts[value]}</span></button>)}
          </div>
          <select className="pbl-template-status-select" aria-label="筛选课程状态" value={filter}
            onChange={(event) => changeFilter(event.target.value as CourseLibraryFilter)}>
            {COURSE_LIBRARY_FILTERS.map(({ value, label }) => <option key={value} value={value}>{label}（{loading ? "—" : statusCounts[value]}）</option>)}
          </select>
        </>}
      </div>
      {error && <div role="alert" className="mt-5 flex items-center justify-between gap-3 rounded-[6px] border border-[var(--pbl-danger)] p-4 text-sm text-[var(--pbl-danger)]">{error}<button className="min-h-11 rounded-[6px] border border-[var(--pbl-border)] px-4 text-sm" onClick={() => void load()}>重试</button></div>}
      {managementError && <div role="alert" className="mb-4 rounded-[6px] border border-[var(--pbl-danger)] p-4 text-sm text-[var(--pbl-danger)]">{managementError}</div>}
      {notice && <p role="status" className="mt-5 flex items-center justify-between gap-3 rounded-[6px] border border-[var(--pbl-border)] p-4 text-sm">{notice}<button className="grid min-h-11 min-w-11 place-items-center" aria-label="关闭提示" onClick={() => setNotice("")}><X size={16}/></button></p>}
      {loading ? <PlatformLoading label="正在加载课程库…" /> : !error && visible.length === 0 && visibleShared.length === 0 ? <div className="pbl-empty"><BookOpen size={36} strokeWidth={1.3} className="mx-auto text-[var(--pbl-teacher)]"/><h2 className="mt-5 font-serif text-2xl">{search ? "没有找到匹配课程" : scope === "site" ? "暂无开放课程" : filter === "archived" ? "暂无归档课程" : filter === "all" ? "课程库为空" : `暂无${COURSE_LIBRARY_STATUS[filter].label}课程`}</h2>
        {!search && scope === "mine" && filter === "all" ? <Link className="mt-3 inline-flex min-h-11 items-center gap-2 text-sm font-medium text-[var(--pbl-teacher)]" href="/teacher/templates?scope=site">浏览全站课程库<ArrowRight size={16} aria-hidden/></Link> : null}
      </div> : <div className="pbl-teacher-card-grid pbl-template-grid">{visible.map(({ template, card, libraryStatus }) => {
        const archived = template.status.toLowerCase() === "archived";
        const statusCopy = COURSE_LIBRARY_STATUS[libraryStatus];
        const courseHref = coursePreparationHref(template.id, libraryStatus);
        const referenceCode = courseReferenceCode(template.id);
        const accessibleCourseName = `${template.title}（课程编号 ${referenceCode}）`;
        const visibilityId = `course-visibility-${template.id}`;
        const checked = selecting && selection.ids.has(template.id);
        const cardBody = <>
          <div className={"pbl-library-art" + (card.coverImageUrl ? " pbl-library-art-cover" : "")}>
            {card.coverImageUrl
              ? <ResilientImage fallback={<LearningArt />} src={card.coverImageUrl} alt={`${template.title}课程封面`} fill unoptimized sizes="(min-width: 1280px) 33vw, 50vw" className="object-cover" />
              : <LearningArt />}
            <CourseStageBadge count={card.stageCount} />
            <span className="pbl-template-status-badge" data-status={libraryStatus}>{statusCopy.label}</span>
            <CourseVisibilityBadge id={visibilityId} opened={template.opened} />
          </div>
          <div className="flex items-center justify-between"><span className="flex items-center gap-2 text-xs font-medium text-[var(--pbl-teacher)]"><BookOpen size={16}/>{card.subject || "课堂教学"}</span><span className="text-xs text-[var(--pbl-text-muted)]">第 {template.versions[0]?.version ?? 1} 版</span></div>
          <h2 className="pbl-template-card-title" title={template.title}>{template.title}</h2>
          <p className="pbl-template-card-description">{card.summary || template.description || "打开课程查看内容与版本信息。"}</p>
          <div className="pbl-template-card-meta">{card.minutes != null && <span><Clock3 size={14}/>{card.minutes} 分钟</span>}{card.grade && <span>{card.grade}</span>}</div>
          <dl className="mt-4 grid gap-1.5 border-t border-[var(--pbl-border)] pt-3 text-xs leading-5 text-[var(--pbl-text-muted)]">
            {isAdmin && <div className="flex items-baseline justify-between gap-3"><dt>所属教师</dt><dd>{template.owner?.displayName || template.owner?.username || "未标注"}</dd></div>}
            <div className="flex items-baseline justify-between gap-3"><dt>课程编号</dt><dd className="font-mono font-medium tracking-[0.08em] text-[var(--pbl-text-strong)]" title={template.id}>{referenceCode}</dd></div>
            <div className="flex items-baseline justify-between gap-3"><dt>创建时间</dt><dd className="tabular-nums"><time dateTime={template.createdAt}>{formatCourseTimestamp(template.createdAt)}</time></dd></div>
            <div className="flex items-baseline justify-between gap-3"><dt>最近修改时间</dt><dd className="tabular-nums"><time dateTime={template.updatedAt}>{formatCourseTimestamp(template.updatedAt)}</time></dd></div>
          </dl>
        </>;
        return <article key={template.id} className={`pbl-library-card pbl-template-card relative${checked ? " outline-2 outline-offset-2 outline-[var(--pbl-teacher)]" : ""}`}>
          {selecting ? (
            <>
              <div className="pbl-template-card-main pb-4">{cardBody}</div>
              <label className="absolute inset-0 z-[4] cursor-pointer">
                <span className="absolute left-3 top-24 grid size-11 place-items-center rounded-lg border border-[var(--pbl-border)] bg-white">
                  <input type="checkbox" className="size-5 cursor-pointer accent-[var(--pbl-teacher)]" aria-label={`选择 ${accessibleCourseName}`} aria-describedby={visibilityId} checked={checked} disabled={!!busy} onChange={(event) => selectTemplate(template.id, event.target.checked)}/>
                </span>
              </label>
            </>
          ) : !archived && card.pbl ? (
            <Link aria-label={`打开课程 ${accessibleCourseName}`} aria-describedby={visibilityId} className="pbl-template-card-main" href={courseHref}>{cardBody}</Link>
          ) : (
            <button aria-label={`打开课程 ${accessibleCourseName}`} aria-describedby={visibilityId} className="pbl-template-card-main text-left" onClick={() => void openPreview(template)} type="button">{cardBody}</button>
          )}
          {!selecting && <div className="pbl-template-card-footer">
            {!archived && card.pbl ? <Link className="flex min-h-11 items-center gap-2 text-sm font-medium text-[var(--pbl-teacher)]" href={courseHref}>{statusCopy.action}<ArrowRight size={16}/></Link> : <button className="flex min-h-11 items-center gap-2 text-sm font-medium text-[var(--pbl-teacher)]" onClick={() => void openPreview(template)}>查看课程<ArrowRight size={16}/></button>}
            <DropdownMenu>
              <DropdownMenuTrigger asChild><button type="button" className="grid min-h-11 min-w-11 place-items-center rounded-lg text-[var(--pbl-text-muted)] hover:bg-[var(--pbl-surface-soft)]" aria-label={`更多操作 ${accessibleCourseName}`}><MoreHorizontal size={18}/></button></DropdownMenuTrigger>
              <DropdownMenuContent align="end" collisionPadding={12} className={`pbl-platform-theme ${teacherLibraryThemeClassName} min-w-44 rounded-xl border-[var(--pbl-border)] bg-white p-2 shadow-lg`}>
                {!archived && card.pbl ? <DropdownMenuItem asChild className="min-h-11 rounded-lg px-3"><Link href={courseEditorHref(template.id, "versions", { returnTo: courseDetailHref(template.id) })}><History size={16}/>版本记录</Link></DropdownMenuItem> : null}
                {archived ? <>
                  <DropdownMenuItem className="min-h-11 rounded-lg px-3 text-[var(--pbl-teacher)]" aria-label={`恢复 ${accessibleCourseName}`} disabled={Boolean(busy)} onSelect={() => void restore(template)}><RotateCcw size={16}/>恢复课程</DropdownMenuItem>
                  <DropdownMenuItem className="min-h-11 rounded-lg px-3 text-[var(--pbl-danger)]" aria-label={`删除 ${accessibleCourseName}`} disabled={Boolean(busy)} onSelect={() => setManagementTarget({ action: "delete", template })}><Trash2 size={16}/>删除课程</DropdownMenuItem>
                </> : <DropdownMenuItem className="min-h-11 rounded-lg px-3 text-[var(--pbl-text-muted)]" aria-label={`归档 ${accessibleCourseName}`} disabled={Boolean(busy)} onSelect={() => setManagementTarget({ action: "archive", template })}><Archive size={16}/>归档课程</DropdownMenuItem>}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>}
        </article>;
      })}{visibleShared.map((course) => <SharedCourseCard course={course} key={course.templateId} inMyLibrary={scope === "mine"}/>)}</div>}
    </div>
    <Dialog open={editorOpen} onOpenChange={(open) => { if (!busy) setEditorOpen(open); }}><DialogContent className={`pbl-platform-theme ${teacherLibraryThemeClassName} pbl-platform-dialog bg-[var(--pbl-surface)] sm:max-w-4xl`}><DialogHeader><DialogTitle className="font-serif text-2xl">{editing ? "编辑课程内容" : "新建课程"}</DialogTitle><DialogDescription>填写教学需求后生成方案，审阅并保存后即可在章节中选用。</DialogDescription></DialogHeader><form onSubmit={save} className="space-y-7"><fieldset disabled={!!busy} className="space-y-5 disabled:opacity-70"><div className="grid gap-4 sm:grid-cols-2"><label className="space-y-2 text-sm">课程名称<input className={field} value={content.title} readOnly={!!editing} required maxLength={160} onChange={(e) => setContent({ ...content, title: e.target.value })} placeholder="例如：为校园设计雨水收集系统"/></label><label className="space-y-2 text-sm">学科<input className={field} value={content.subject} maxLength={100} onChange={(e) => setContent({ ...content, subject: e.target.value })} placeholder="例如：科学 · 跨学科实践"/></label><label className="space-y-2 text-sm">适用年级<input className={field} value={content.grade} maxLength={100} onChange={(e) => setContent({ ...content, grade: e.target.value })} placeholder="例如：初中七年级"/></label><label className="space-y-2 text-sm">课程时长（分钟）<input className={field} type="number" min={5} max={600} required value={content.durationMinutes} onChange={(e) => setContent({ ...content, durationMinutes: Number(e.target.value) })}/></label></div><div className="border-y border-[var(--pbl-border)] py-5"><label className="block space-y-2 text-sm">教学要求<textarea className={field + " min-h-24"} value={brief} maxLength={12000} onChange={(e) => setBrief(e.target.value)} placeholder="描述希望学生学会什么、已有基础、教学情境及期待的学习成果。"/></label><div className="mt-3 flex flex-wrap items-center gap-3"><button type="button" className="min-h-11 rounded-[6px] border border-[var(--pbl-border)] px-4 text-sm" disabled={!content.title.trim() || !brief.trim() || !!busy} onClick={() => void generate()}>{busy === "generate" ? <LoaderCircle size={16} className="animate-spin"/> : <FileText size={16}/>} {busy === "generate" ? "正在生成教学方案…" : "根据要求生成方案"}</button><span className="text-xs leading-6 text-[var(--pbl-text-muted)]">生成会替换下方方案；保存前请确认内容。</span></div></div><label className="block space-y-2 text-sm">课程简介<textarea className={field + " min-h-24"} value={content.summary} maxLength={10000} required onChange={(e) => setContent({ ...content, summary: e.target.value })}/></label><label className="block space-y-2 text-sm">学习目标<span className="ml-2 text-xs text-[var(--pbl-text-muted)]">每行一个目标</span><textarea className={field + " min-h-24"} value={content.learningObjectives.join("\n")} required onChange={(e) => setContent({ ...content, learningObjectives: e.target.value.split("\n") })}/></label><section><div className="mb-3 flex items-center justify-between"><h3 className="font-semibold">教学环节</h3><span className="text-xs text-[var(--pbl-text-muted)]">已分配 {content.outline.reduce((sum, item) => sum + item.durationMinutes, 0)} / {content.durationMinutes} 分钟</span></div><div className="divide-y divide-[var(--pbl-border)]">{content.outline.map((section, index) => <div key={index} className="py-4"><div className="mb-3 flex items-center gap-3"><span className="font-serif text-lg text-[var(--pbl-text-muted)]">{String(index + 1).padStart(2, "0")}</span><input aria-label={`环节 ${index + 1} 名称`} className={field} required value={section.title} onChange={(e) => setContent({ ...content, outline: content.outline.map((item, i) => i === index ? { ...item, title: e.target.value } : item) })}/><input aria-label={`环节 ${index + 1} 分钟`} className={field + " max-w-20"} type="number" min={1} max={600} required value={section.durationMinutes} onChange={(e) => setContent({ ...content, outline: content.outline.map((item, i) => i === index ? { ...item, durationMinutes: Number(e.target.value) } : item) })}/><button className="grid min-h-11 min-w-11 place-items-center" type="button" aria-label={`删除环节 ${index + 1}`} disabled={content.outline.length === 1} onClick={() => setContent({ ...content, outline: content.outline.filter((_, i) => i !== index) })}><X size={16}/></button></div><textarea className={field + " min-h-24"} aria-label={`环节 ${index + 1} 教学内容`} required value={section.description} onChange={(e) => setContent({ ...content, outline: content.outline.map((item, i) => i === index ? { ...item, description: e.target.value } : item) })} placeholder="教学内容、学生任务和成果要求"/></div>)}</div><button className="min-h-11 rounded-[6px] border border-[var(--pbl-border)] px-4 text-sm" type="button" disabled={content.outline.length >= 30} onClick={() => setContent({ ...content, outline: [...content.outline, { title: "", durationMinutes: 5, description: "" }] })}><Plus size={16}/>添加教学环节</button></section><section><h3 className="mb-3 font-semibold">参考资料</h3>{content.resources.map((resource, index) => <div key={index} className="mb-3 flex flex-wrap gap-2"><input className={field + " flex-1 basis-48"} aria-label={`资料 ${index + 1} 名称`} placeholder="资料名称或准备建议" required value={resource.title} onChange={(e) => setContent({ ...content, resources: content.resources.map((item, i) => i === index ? { ...item, title: e.target.value } : item) })}/><input className={field + " flex-1 basis-48"} aria-label={`资料 ${index + 1} 链接`} placeholder="https://（可选）" type="url" value={resource.url} onChange={(e) => setContent({ ...content, resources: content.resources.map((item, i) => i === index ? { ...item, url: e.target.value } : item) })}/><button className="grid min-h-11 min-w-11 place-items-center" type="button" aria-label={`删除资料 ${index + 1}`} onClick={() => setContent({ ...content, resources: content.resources.filter((_, i) => i !== index) })}><X size={16}/></button></div>)}<button className="min-h-11 rounded-[6px] border border-[var(--pbl-border)] px-4 text-sm" type="button" disabled={content.resources.length >= 30} onClick={() => setContent({ ...content, resources: [...content.resources, { title: "", url: "" }] })}><Plus size={16}/>添加参考资料</button></section></fieldset>{editorError && <p role="alert" className="text-sm text-[var(--pbl-danger)]">{editorError}</p>}<div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--pbl-border)] pt-5"><p className="text-xs text-[var(--pbl-text-muted)]">{editing ? "保存为新版本，已安排的课堂不受影响。" : "保存后可在教学班中添加为课堂内容。"}</p><button className={primary} type="submit" disabled={!!busy}>{busy === "save" ? "保存中…" : editing ? "保存新版本" : "保存到课程库"}</button></div></form></DialogContent></Dialog>
    <Dialog open={!!preview} onOpenChange={(open) => { if (!open) closePreview(); }}><DialogContent className={`pbl-platform-theme ${teacherLibraryThemeClassName} pbl-platform-dialog bg-[var(--pbl-surface)] sm:max-w-3xl`}><DialogHeader><DialogTitle className="font-serif text-2xl">{preview?.title}</DialogTitle><DialogDescription>{preview ? `${previewContent ? `${previewContent.grade || "课堂教学"} · ${previewContent.durationMinutes} 分钟 · ` : previewPbl?.grade ? `${previewPbl.grade} · ` : ""}课程编号 ${courseReferenceCode(preview.id)} · 创建于 ${formatCourseTimestamp(preview.createdAt)}` : "课程内容与版本"}</DialogDescription></DialogHeader>{versionLoading ? <PlatformLoading label="正在读取课程内容…" /> : versionError ? <div role="alert">{versionError} <button type="button" className={secondary} onClick={() => preview && void openPreview(preview)}>重试</button></div> : previewContent ? <div className="space-y-6"><p className="text-sm leading-7 text-[var(--pbl-text-muted)]">{previewContent.summary}</p><section><h3 className="mb-3 font-semibold">学习目标</h3><ul className="list-disc space-y-2 pl-5 text-sm leading-7">{previewContent.learningObjectives.map((goal, index) => <li key={index}>{goal}</li>)}</ul></section><section><h3 className="mb-3 font-semibold">教学环节</h3>{previewContent.outline.map((section, index) => <div key={index} className="border-t border-[var(--pbl-border)] py-4"><div className="flex justify-between gap-3"><h4 className="font-medium">{index + 1}. {section.title}</h4><span className="shrink-0 text-xs text-[var(--pbl-text-muted)]">{section.durationMinutes} 分钟</span></div><p className="mt-2 whitespace-pre-wrap text-sm leading-7 text-[var(--pbl-text-muted)]">{section.description}</p></div>)}</section>{previewContent.resources.length > 0 && <section><h3 className="mb-3 font-semibold">参考资料</h3><ul className="space-y-2 text-sm">{previewContent.resources.map((resource, index) => <li key={index}>{resource.url ? <a className="text-[var(--pbl-teacher)] underline" href={resource.url} target="_blank" rel="noreferrer">{resource.title}</a> : resource.title}</li>)}</ul></section>}</div> : previewPbl ? <ArchivedPblPreview course={previewPbl} /> : <p className="py-6 text-sm text-[var(--pbl-text-muted)]">{preview?.description || "此课程尚未填写教学方案，可编辑并补全课程内容。"}</p>}<div className="flex flex-wrap justify-between gap-3 border-t border-[var(--pbl-border)] pt-5">{preview?.status.toLowerCase() === "archived" ? <p className="text-xs text-[var(--pbl-text-muted)]">已归档，仅供查看。恢复后可继续备课或安排到教学班。</p> : <>{preview && previewContent ? <CourseLibraryVisibility templateId={preview.id} onVisibilityChange={load} /> : null}<Link href="/teacher/classes" className="min-h-11 rounded-[6px] border border-[var(--pbl-border)] px-4 text-sm">到教学班中安排<ArrowRight size={16}/></Link>{preview && <button className={primary} disabled={versionLoading || Boolean(versionError)} onClick={() => openEditor(preview)}>编辑课程内容</button>}</>}</div></DialogContent></Dialog>
    <AlertDialog open={!!managementTarget} onOpenChange={(open) => { if (!busy && !open) setManagementTarget(null); }}>
      <AlertDialogContent className={`pbl-platform-theme ${teacherLibraryThemeClassName} pbl-platform-dialog`} onCloseAutoFocus={(event) => {
        if (exitSelection.current) {
          event.preventDefault();
          exitSelection.current.focus();
        }
      }}>
        <AlertDialogHeader>
          <AlertDialogTitle>{batchTargets ? `${managementLabel}所选 ${batchTargets.length} 门课程？` : `${managementLabel}“${singleTarget?.title ?? ""}”？`}</AlertDialogTitle>
          <AlertDialogDescription>
            {managingDelete ? "删除后无法从课程库恢复。已安排的课堂和学习记录会继续保留。" : "归档后不能再添加到新章节，已安排的课堂仍保留原有内容。你仍可在“已归档”中查看课程。"}
            {singleTarget && <span className="mt-2 block">课程编号 {courseReferenceCode(singleTarget.id)} · 创建于 {formatCourseTimestamp(singleTarget.createdAt)}</span>}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {batchTargets && <ul className="max-h-28 divide-y divide-[var(--pbl-border)] overflow-y-auto rounded-md border border-[var(--pbl-border)] text-sm" aria-label="所选课程" tabIndex={0}>
          {batchTargets.map((template) => <li className="flex items-baseline justify-between gap-2 px-3 py-2" key={template.id}>
            <span className="min-w-0 break-words">{template.title}</span>
            <span className="shrink-0 text-xs text-[var(--pbl-text-muted)]">{courseReferenceCode(template.id)}</span>
          </li>)}
        </ul>}
        <AlertDialogFooter>
          <AlertDialogPrimitive.Cancel className={secondary} disabled={!!busy}>取消</AlertDialogPrimitive.Cancel>
          <button type="button" className={cn(primary, managingDelete && "bg-[var(--pbl-danger)]")} disabled={!!busy} onClick={() => void manageCourses()}>{busy ? `${managementLabel}中…` : `确认${managementLabel}`}</button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </TeacherPlatformPage>;
}
