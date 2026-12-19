"use client";

import { useEffect, useState, useSyncExternalStore, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Eye, Link2, Trash2 } from "lucide-react";
import { TeacherPlatformHeader, TeacherPlatformPage } from "@/components/platform/teacher-shell";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useWorkspacePageTiming } from "@/hooks/use-workspace-page-timing";
import { recordWorkspaceRequest } from "@/lib/observability/workspace-page-timing";
import { readAssignmentPage } from "@/lib/assignments/page-read";
import { newAssignmentTarget, type AssignmentEditorTarget as Target } from "@/lib/assignments/editor-target";
import { readAssignmentSettings, saveAssignment } from "@/lib/assignments/client";
import { assignmentConfigSchema } from "@/lib/assignments/config";
import { assignmentExtensions, type AssignmentEdit, type AssignmentFileInfo, type AssignmentMaterial } from "@/lib/assignments/contract";
import { browserAppUrl } from "@/lib/browser/campus-path";
import { teacherPlatformFetch } from "@/lib/platform/client";
import { formatCourseTimestamp } from "@/lib/platform/course-identity";
import { AssignmentFieldEditor, editButton, editControl, validateFields } from "./editor-fields";
import { AssignmentFields, AssignmentMaterials } from "./fields";
import { exportNameError } from "@/lib/assignments/export-name";
import { ExportNameEditor } from "./export-name-editor";
import { AssignmentUpload } from "./upload";

type Location = { activityId?: string; offeringId?: string; chapterId?: string };
const primary = "pbl-action-button min-h-11 rounded-lg bg-[var(--pbl-teacher)] px-5 text-sm font-semibold text-white disabled:opacity-50";

async function loadTarget({ activityId, offeringId, chapterId }: Location, signal: AbortSignal): Promise<Target> {
  if (activityId) return readAssignmentSettings(activityId, signal);
  if (!offeringId || !chapterId) throw new Error("请从教学班目录选择要添加作业的章节。");
  const response = await teacherPlatformFetch(`/api/platform/offerings/${encodeURIComponent(offeringId)}`, { cache: "no-store", signal });
  const data = await response.json();
  if (!response.ok || !data.offering) throw new Error(data.message ?? "无法读取教学班。");
  const chapter = data.offering.chapters.find((item: { id: string }) => item.id === chapterId);
  if (!chapter) throw new Error("章节不存在或已移除，请返回教学班选择其他章节。");
  return newAssignmentTarget(offeringId, chapterId, data.offering.name, chapter.title, data.offering.status);
}

export function AssignmentEditor({ activityId, offeringId, chapterId, initial }: Location & { initial?: Target }) {
  const [target, setTarget] = useState<Target | undefined>(initial);
  const [failed, setFailed] = useState("");
  const [retry, setRetry] = useState(0);
  const page = activityId ? "teacher.assignmentEdit" : "teacher.assignmentNew";
  useWorkspacePageTiming(page, target ? "content" : failed ? "error" : null, Boolean(initial));
  useEffect(() => {
    if (initial) return;
    const controller = new AbortController();
    let active = true;
    recordWorkspaceRequest(page);
    readAssignmentPage(controller, signal => loadTarget({ activityId, offeringId, chapterId }, signal)).then(value => {
      if (active) setTarget(value);
    }).catch(error => {
      if (active) setFailed(error instanceof Error ? error.message : "作业配置加载失败。");
    });
    return () => { active = false; controller.abort(); };
  }, [activityId, offeringId, chapterId, retry, initial, page]);

  const classId = target?.offeringId ?? offeringId;
  const back = activityId ? `/teacher/assignments/${encodeURIComponent(activityId)}` : classId ? `/teacher/classes/${encodeURIComponent(classId)}` : "/teacher/classes";
  return <TeacherPlatformPage>
    <TeacherPlatformHeader active="classes" backHref={back} backLabel={activityId ? "返回作业看板" : "返回教学班"} />
    <div className="pbl-workspace-content">
      {target ? <AssignmentForm target={target} /> : failed ? <div role="alert">{failed}
        <button type="button" className={`${editButton} ml-3`} onClick={() => { setFailed(""); setRetry(value => value + 1); }}>重试</button>
      </div> : <p role="status">正在加载作业设置…</p>}
    </div>
  </TeacherPlatformPage>;
}

function timeInput(instant: string | null) {
  return instant ? formatCourseTimestamp(instant).slice(0, 16).replaceAll("/", "-").replace(" ", "T") : "";
}

function localInstant(value: string) {
  return value ? new Date(`${value}+08:00`).toISOString() : null;
}

const wideQuery = "(min-width: 1280px)";
function watchWidth(notify: () => void) {
  const media = window.matchMedia(wideQuery);
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
}

function AssignmentForm({ target }: { target: Target }) {
  const router = useRouter();
  const wide = useSyncExternalStore(watchWidth, () => window.matchMedia(wideQuery).matches, () => false);
  const [draft, setDraft] = useState<AssignmentEdit>(() => ({
    title: target.title, description: target.description, config: target.config, isOpen: target.isOpen, opensAt: target.opensAt,
  }));
  const [files, setFiles] = useState<AssignmentFileInfo[]>(target.files);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState<"draft" | "publish" | null>(null);
  const [savedDraft, setSavedDraft] = useState<{ id: string; version: number; snapshot: AssignmentEdit }>();
  const draftId = savedDraft?.id;
  useEffect(() => {
    // Keep the live form and scroll position. Reloading must open this draft, not a new assignment.
    if (draftId) window.history.replaceState(null, "", browserAppUrl(`/teacher/assignments/${encodeURIComponent(draftId)}/edit`));
  }, [draftId]);
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState("");
  const config = draft.config;
  const fileField = config.fields.find(field => field.type === "file");
  const locked = target.readOnly || target.locked;
  function update(patch: Partial<AssignmentEdit>) {
    setDraft(current => ({ ...current, ...patch }));
    setError("");
  }
  function changeMaterials(transform: (materials: AssignmentMaterial[]) => AssignmentMaterial[]) {
    setDraft(current => ({ ...current, config: { ...current.config, materials: transform(current.config.materials) } }));
    setError("");
  }
  function editMaterial(index: number, patch: Partial<AssignmentMaterial>) {
    changeMaterials(items => items.map((item, idx) => idx === index ? { ...item, ...patch } : item));
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || uploading || target.readOnly) return;
    const saveDraft = !target.id && (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") !== "publish";
    const title = draft.title.trim();
    if (!title) return setError("请填写作业标题。");
    if (draft.opensAt && config.dueAt && Date.parse(config.dueAt) <= Date.parse(draft.opensAt)) return setError("截止时间应晚于开放时间。");
    const fieldError = validateFields(config.fields);
    if (fieldError) return setError(fieldError);
    const exportNameTemplate = fileField ? config.exportNameTemplate : undefined;
    const nameError = exportNameTemplate === undefined ? "" : exportNameError(exportNameTemplate);
    if (nameError) return setError(nameError);
    const parsed = assignmentConfigSchema.safeParse({
      ...config, exportNameTemplate, fields: config.fields.map(field => !field.options ? field : { ...field, options: field.options.map(option => option.trim()).filter(Boolean) }),
    });
    if (!parsed.success) return setError(parsed.error.issues[0]?.path[0] === "materials"
      ? "请检查任务材料的名称和链接，网址须以 http:// 或 https:// 开头。" : "请检查字段、满分和文件限制。");
    setError("");
    setSaving(saveDraft ? "draft" : "publish");
    try {
      const saved = await saveAssignment({
        offeringId: target.offeringId, chapterId: target.chapterId,
        id: savedDraft?.id ?? target.id, version: savedDraft?.version ?? target.version,
      }, { ...draft, title, config: parsed.data, isOpen: target.id ? draft.isOpen : !saveDraft });
      if (saveDraft) {
        setSavedDraft({ ...saved, snapshot: draft });
        setSaving(null);
        return;
      }
      router.replace(`/teacher/assignments/${encodeURIComponent(saved.id)}`);
    } catch (reason) {
      setSaving(null);
      setError(reason instanceof Error ? reason.message : "保存作业失败，请重试。");
    }
  }
  const studentView = <div className="min-w-0">
    <h3 className="text-xl font-semibold [overflow-wrap:anywhere]">{draft.title || "未命名作业"}</h3>
    <p className="mt-2 text-sm text-[var(--pbl-text-muted)]">
      {config.dueAt ? `${formatCourseTimestamp(config.dueAt).slice(0, 16)} 截止` : "无截止时间"} · 满分 {config.maxScore} 分
    </p>
    <p className="mt-3 whitespace-pre-wrap text-sm leading-7 [overflow-wrap:anywhere]">{draft.description}</p>
    <AssignmentMaterials materials={config.materials} files={files} role="teacher" />
    <AssignmentFields fields={config.fields} answers={{}} files={[]} activityId="" preview />
  </div>;
  return <div className={`mx-auto text-sm ${wide ? "max-w-[1440px]" : "max-w-[900px]"}`}>
    <header className="mb-5 flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <h1 className="text-2xl font-semibold">{target.id ? "作业设置" : "添加作业"}</h1>
        <p className="mt-1 text-[var(--pbl-text-muted)]">{target.offeringName} · {target.chapterTitle}</p>
      </div>
      {!wide && <button type="button" className={editButton} onClick={() => setPreview(true)}><Eye size={16} />学生视角预览</button>}
    </header>
    {locked && <p className="mb-4 border-l-2 border-[var(--pbl-warning)] pl-3 leading-6 text-[var(--pbl-warning)]">
      {target.readOnly ? "教学班已归档，仅可查看。" : "已有学生提交，提交项结构、任务材料和满分已锁定。仍可调整标题、作业要求、时间和导出文件名。"}
      {target.locked && !target.readOnly && fileField && <span className="block">可增加文件数量上限、勾选新格式。保存后不能调低上限或取消已选格式，原提交继续有效。</span>}
    </p>}
    <div className={wide ? "grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] items-start gap-6" : "min-w-0"}>
    <form onSubmit={save} className="min-w-0">
    <fieldset disabled={saving !== null || target.readOnly} className="min-w-0 space-y-5">
      <div className="min-w-0 space-y-5 rounded-xl border border-[var(--pbl-border)] bg-[var(--pbl-surface)] p-4 sm:p-6">
        <label className="block font-medium">作业标题<input className={editControl} maxLength={160} required value={draft.title} placeholder="例如，社区观察报告" onChange={event => update({ title: event.target.value })} /></label>
        <label className="block font-medium">作业要求<textarea className={editControl} maxLength={20000} rows={4} value={draft.description} placeholder="说明任务目标、完成步骤和评分要求" onChange={event => update({ description: event.target.value })} /></label>
        <fieldset disabled={locked} className="min-w-0">
          <legend className="mb-2 font-medium">任务材料（可选）</legend>
          {config.materials.map((item, index) => <div key={item.fileId ?? index} className="mb-3 flex min-w-0 items-center gap-1">
            <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-2">
              <input aria-label={`材料 ${index + 1} 名称`} required maxLength={200} className={editControl} placeholder="材料名称" value={item.title} onChange={event => editMaterial(index, { title: event.target.value })} />
              {item.fileId ? <p className="self-center text-[var(--pbl-text-muted)] [overflow-wrap:anywhere]">{files.find(file => file.id === item.fileId)?.name ?? "附件"}</p>
                : <input aria-label={`材料 ${index + 1} 链接`} required maxLength={2000} type="url" className={editControl} placeholder="https://" value={item.url ?? ""} onChange={event => editMaterial(index, { url: event.target.value })} />}
            </div>
            {!locked && <button className="flex size-11 shrink-0 items-center justify-center text-[var(--pbl-danger)]" type="button"
              aria-label={`移除材料 ${index + 1}`} disabled={uploading} onClick={() => changeMaterials(items => items.filter((_, idx) => idx !== index))}><Trash2 size={16} /></button>}
          </div>)}
          {!locked && <div className="flex flex-wrap items-center gap-2 text-[var(--pbl-teacher)]">
            <AssignmentUpload label="上传材料" scope={{ role: "teacher", offeringId: target.offeringId }} extensions={assignmentExtensions} count={20 - config.materials.length} maxMiB={100}
              onPending={setUploading} onFiles={newFiles => {
                setFiles(current => [...current, ...newFiles]);
                changeMaterials(items => [...items, ...newFiles.map(file => ({ title: file.name.slice(0, 200), fileId: file.id }))]);
              }} />
            <button type="button" className={editButton} disabled={uploading || config.materials.length >= 20} onClick={() => changeMaterials(items => [...items, { title: "", url: "" }])}><Link2 size={16} />添加链接</button>
            <span className="text-xs text-[var(--pbl-text-muted)]">最多 20 份，单个文件不超过 100 MiB</span>
          </div>}
        </fieldset>
        <AssignmentFieldEditor fields={config.fields} lockedFields={locked ? target.config.fields : undefined} onChange={fields => update({ config: { ...config, fields } })} />
      </div>
      <section className="min-w-0 space-y-4 rounded-xl border border-[var(--pbl-border)] bg-[var(--pbl-surface)] p-4 sm:p-6">
        <h2 className="text-lg font-semibold">收交与评分</h2>
        {target.id && <label className="flex min-h-11 items-center gap-2 font-medium"><input type="checkbox" checked={draft.isOpen} onChange={event => update({ isOpen: event.target.checked })} />向学生开放作业</label>}
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <label className="block min-w-0 font-medium">开放时间<input type="datetime-local" className={editControl} value={timeInput(draft.opensAt)} onChange={event => update({ opensAt: localInstant(event.target.value) })} /></label>
        <label className="block min-w-0 font-medium">截止时间<input type="datetime-local" className={editControl} value={timeInput(config.dueAt)} onChange={event => update({ config: { ...config, dueAt: localInstant(event.target.value) } })} /></label>
        </div>
        <p className="text-xs leading-5 text-[var(--pbl-text-muted)]">按北京时间。未设置时，发布后立即开放，且不设截止时间。截止前可多次更新提交。</p>
        {target.courseClosed && <p className="text-[var(--pbl-warning)]">教学班开放后，学生才能提交作业。</p>}
        <label className="block border-t border-[var(--pbl-border)] pt-4 font-medium">作业满分<input type="number" disabled={locked} min={1} max={1000} required className={editControl} value={config.maxScore || ""} onChange={event => update({ config: { ...config, maxScore: Number(event.target.value) } })} /></label>
        <p className="text-xs leading-5 text-[var(--pbl-text-muted)]">成绩和评语由教师在批阅后手动发布。</p>
        {fileField && <ExportNameEditor field={fileField} title={draft.title} value={config.exportNameTemplate}
          onChange={exportNameTemplate => update({ config: { ...config, exportNameTemplate } })} />}
      </section>
    </fieldset>
    {!target.readOnly && <div className="sticky bottom-0 z-10 mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-[var(--pbl-border)] bg-[var(--pbl-surface)] px-3 py-3">
      {error && <p className="mr-auto text-[var(--pbl-danger)]" role="alert">{error}</p>}
      {uploading && <p className="mr-auto" role="status">正在上传材料…</p>}
      {!error && !uploading && !saving && savedDraft?.snapshot === draft && <p className="mr-auto basis-full text-[var(--pbl-text-muted)] sm:basis-auto" role="status">草稿已保存，未向学生开放</p>}
      {!target.id && <button className={editButton} type="submit" value="draft" disabled={saving !== null || uploading}>{saving === "draft" ? "保存中…" : "保存草稿"}</button>}
      <button className={primary} type="submit" value="publish" disabled={saving !== null || uploading}>
        {saving === "publish" ? "保存中…" : target.id ? "保存设置" : draft.opensAt ? "按设置时间发布" : "发布作业"}
      </button>
    </div>}
    </form>
    {wide && <aside className="sticky top-[5.5rem] min-w-0 max-h-[calc(100dvh-7rem)] overflow-y-auto rounded-xl border border-[var(--pbl-border)] bg-[var(--pbl-surface)] p-6"
      aria-label="学生视角预览" tabIndex={0}>
      <h2 className="mb-5 flex items-center gap-2 border-b border-[var(--pbl-border)] pb-3 text-base font-semibold text-[var(--pbl-student)]"><Eye size={17} />学生视角预览</h2>
      {studentView}
    </aside>}
    </div>
    {!wide && preview && <Dialog open onOpenChange={setPreview}>
      <DialogContent className="pbl-platform-theme min-w-0 gap-3 sm:max-w-3xl">
        <DialogTitle className="pr-8">学生视角预览</DialogTitle>
        <DialogDescription className="sr-only">根据当前作业设置显示学生会看到的材料和提交项。</DialogDescription>
        {studentView}
      </DialogContent>
    </Dialog>}
  </div>;
}
