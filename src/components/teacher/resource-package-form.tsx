"use client";

import { uploadMultipartWithReceipt } from "@/lib/browser/upload-request";
import { uploadProgressLabel } from "@/lib/browser/upload-transport";
import { useVisibilityPolling } from "@/hooks/use-visibility-polling";
import { browserRandomUUID } from "@/lib/browser/random-uuid";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, CheckCircle2, CircleAlert, Clock3, FileArchive, FileCheck2, LoaderCircle, Plus, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { readJsonResponse } from "@/lib/http/read-json-response";
import { GENERATION_SUPPORT_MESSAGE, teacherCourseRequestError } from "@/lib/course-generation/teacher-generation-feedback";
import {
  RESOURCE_PACKAGE_STAGE_LABELS,
  inferResourcePackageShowcasePlan,
  getEnabledResourcePackageStages,
  resourcePackageDraftIssues,
  type CourseResourcePackage,
  type ResourcePackageDraft,
  type ResourcePackageDraftIssueSection,
  type ResourcePackageJobSnapshot,
  type ResourcePackageRole,
  type ResourcePackageSource,
} from "@/lib/resource-package/types";

const ROLES: Record<ResourcePackageRole, string> = {
  knowledge: "知识点文档", lessonPlan: "完整教案", launchPresentation: "教师课件",
};
const CONTROL = "min-h-11 w-full rounded-[10px] border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-500 disabled:bg-stone-50";
const BUTTON_BASE = "inline-flex min-h-11 items-center justify-center gap-2 rounded-[10px] border px-3 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-500";
const BUTTON = `${BUTTON_BASE} border-[var(--pbl-border)] bg-[var(--pbl-surface)] text-[var(--pbl-text)] hover:bg-[var(--pbl-surface-soft)]`;
const PRIMARY_BUTTON = `${BUTTON_BASE} border-[var(--pbl-teacher)] bg-[var(--pbl-teacher)] text-white hover:bg-[var(--pbl-teacher-hover)]`;
type PackageResponse = { job: ResourcePackageJobSnapshot | null; error?: string; message?: string; detail?: string };

function Field({ label, value, onChange, multiline = false, numeric = false, min, max, hint, invalid = false }: {
  label: string; value: string | number | null; onChange: (value: string) => void; multiline?: boolean; numeric?: boolean;
  min?: number; max?: number; hint?: string; invalid?: boolean;
}) {
  return <label className="block min-w-0 space-y-1.5 text-sm font-medium text-stone-700">
    <span>{label}</span>
    {multiline
      ? <textarea aria-invalid={invalid || undefined} className={`${CONTROL} min-h-24 resize-y font-normal leading-6 ${invalid ? "border-red-500" : ""}`} onChange={(event) => onChange(event.target.value)} value={value ?? ""} />
      : <input aria-invalid={invalid || undefined} className={`${CONTROL} font-normal ${invalid ? "border-red-500" : ""}`} max={numeric ? max : undefined} min={numeric ? (min ?? 1) : undefined} onChange={(event) => onChange(event.target.value)} step={numeric ? 1 : undefined} type={numeric ? "number" : "text"} value={value ?? ""} />}
    {hint ? <span className="block text-xs font-normal leading-5 text-stone-500">{hint}</span> : null}
  </label>;
}

const REVIEW_SECTIONS: { key: ResourcePackageDraftIssueSection; label: string; description: string }[] = [
  { key: "overview", label: "课程概况", description: "核对对象、目标与成果" },
  { key: "schedule", label: "课时计划", description: "核对总时长与课次" },
  { key: "stages", label: "教学阶段", description: "核对任务、角色与产出" },
  { key: "knowledge", label: "知识与证据", description: "核对知识范围与来源" },
  { key: "assessment", label: "交付与评价", description: "核对交付物、量规与反思" },
];

const EVIDENCE_STATUS = { SUPPORTED: "已有来源支持", PARTIAL: "部分内容待核对", UNSUPPORTED: "缺少来源支持" } as const;

function SourceEvidence({ sources }: { sources?: ResourcePackageSource[] }) {
  if (!sources?.length) return null;
  return <details className="mt-2 text-xs text-stone-600">
    <summary className="min-h-11 cursor-pointer py-2 font-medium text-stone-600 underline decoration-stone-300 underline-offset-4">查看解析来源 · {sources.length} 条</summary>
    <ul className="space-y-2 pb-2">{sources.map((source, index) => <li className="border-l-2 border-stone-200 pl-3 leading-5" key={`${source.documentRole}-${source.locator}-${index}`}>
      <p className="font-medium text-stone-700">{ROLES[source.documentRole]} · {source.locator}</p>
      <p className="whitespace-pre-wrap break-words text-stone-600">{source.quote}</p>
    </li>)}</ul>
  </details>;
}

function optionalNumber(value: string): number | undefined {
  return value === "" ? undefined : Number(value);
}

function ReviewSection({ section, summary, issues, children }: { section: ResourcePackageDraftIssueSection; summary: string; issues: number; children: ReactNode }) {
  const label = REVIEW_SECTIONS.find((item) => item.key === section)!.label;
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => { if (issues > 0 && details.current) details.current.open = true; }, [issues]);
  return <details ref={details} className="scroll-mt-24 border-b border-slate-200 py-2" id={`resource-package-${section}`}>
    <summary className="min-h-14 cursor-pointer list-none py-3 focus-visible:outline-2 focus-visible:outline-[var(--pbl-teacher)]">
      <span className="flex items-start justify-between gap-4"><span className="min-w-0"><strong className="block text-sm text-slate-900">{label}</strong><span className="mt-1 block break-words whitespace-pre-line text-sm leading-6 text-slate-600">{summary}</span></span><span className="shrink-0 text-xs font-medium text-[var(--pbl-teacher)]">{issues ? `${issues} 项待处理` : "查看与编辑"}</span></span>
    </summary>
    <div className="space-y-4 border-t border-slate-100 py-4">{children}</div>
  </details>;
}

function openReviewSection(section: ResourcePackageDraftIssueSection) {
  const target = document.getElementById(`resource-package-${section}`);
  if (target instanceof HTMLDetailsElement) target.open = true;
}

export function ResourcePackageForm({ courseId, teacherId, disabled, onConfirmed, onPackagePresent, onSnapshot, displayStep }: {
  courseId: string;
  teacherId?: string;
  disabled: boolean;
  onConfirmed: (value: CourseResourcePackage | null) => void;
  onPackagePresent?: (value: boolean) => void;
  onSnapshot?: (value: ResourcePackageJobSnapshot | null) => void;
  displayStep?: "upload" | "review";
}) {
  const [snapshot, setSnapshot] = useState<ResourcePackageJobSnapshot | null>(null);
  const [draft, setDraft] = useState<ResourcePackageDraft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number>();
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string>();
  const [selections, setSelections] = useState<Partial<Record<ResourcePackageRole, string>>>({});
  const [planningAcknowledged, setPlanningAcknowledged] = useState(false);
  const restoredKey = useRef("");
  const dirtyRef = useRef(false);
  const endpoint = `/api/courses/${encodeURIComponent(courseId)}/resource-package`;
  const storageKey = teacherId ? `openpbl:resource-package-draft:${encodeURIComponent(teacherId)}:${encodeURIComponent(courseId)}` : "";
  const processing = snapshot?.status === "running" || snapshot?.status === "queued";
  const locked = disabled || busy || processing || !loaded;
  const validationIssues = useMemo(() => draft ? resourcePackageDraftIssues(draft) : [], [draft]);
  const validation = validationIssues.map((issue) => issue.message);
  const lectureSections = draft?.lectureSections;
  const stageTotal = draft ? getEnabledResourcePackageStages(draft).reduce((sum, stage) => sum + (stage.durationMin || 0), 0) : 0;
  const configurableStages = draft?.stageMode === "configurable";
  const flexibleStages = draft?.stageMode === "explicit" || configurableStages;
  const requiredPlanningIssues = snapshot?.package?.planningIssues?.filter((issue) => issue.requiresAcknowledgement) ?? [];
  const handoff = snapshot?.package?.handoff;
  const sectionIssueCounts = Object.fromEntries(REVIEW_SECTIONS.map((section) => [section.key, validationIssues.filter((issue) => issue.section === section.key).length])) as Record<ResourcePackageDraftIssueSection, number>;
  const sourceEvidenceCount = draft ? Object.values(draft.sourceEvidence ?? {}).reduce((total, sources) => total + sources.length, 0)
    + draft.knowledgePoints.reduce((total, point) => total + (point.source ? 1 : 0) + (point.children?.filter((child) => child.source).length ?? 0), 0) : 0;
  const knowledgeItemCount = draft?.knowledgePoints.reduce((total, point) => total + (point.children?.length || point.subPoints.length), 0) ?? 0;
  const teachingScheduleSummary = draft?.teachingSchedule?.map((period) => period.startMinute !== null && period.endMinute !== null ? `${period.startMinute}–${period.endMinute}` : period.title).join(" · ");
  const workflowStep = !snapshot ? 0 : processing || snapshot.status === "needs_selection" ? 0 : draft && !snapshot.package?.confirmedAt ? 1 : dirty ? 1 : 2;

  const applySnapshot = useCallback((next: ResourcePackageJobSnapshot | null, discardLocal = false) => {
    setSnapshot(next);
    onSnapshot?.(next);
    onPackagePresent?.(Boolean(next));
    setLoaded(true);
    const pack = next?.package;
    const key = pack ? `${storageKey}:${pack.id}:${pack.revision}` : "";
    if (discardLocal || key !== restoredKey.current) {
      restoredKey.current = key;
      let restored: ResourcePackageDraft | null = null;
      if (pack && storageKey && !discardLocal) {
        try {
          const saved = JSON.parse(window.sessionStorage.getItem(storageKey) ?? "null") as { key?: string; draft?: ResourcePackageDraft } | null;
          if (saved?.key === key && saved.draft) restored = saved.draft;
        } catch { /* Storage may be unavailable; the server copy remains authoritative. */ }
      }
      setDraft(restored ?? pack?.draft ?? null);
      setDirty(Boolean(restored));
      dirtyRef.current = Boolean(restored);
      const requiredIssueIds = (pack?.planningIssues ?? []).filter((issue) => issue.requiresAcknowledgement).map((issue) => issue.id).sort();
      const savedIssueIds = [...(pack?.planningAcknowledgement?.issueIds ?? [])].sort();
      setPlanningAcknowledged(!restored && Boolean(requiredIssueIds.length && pack?.planningIssueVersion === pack?.planningAcknowledgement?.issueVersion
        && requiredIssueIds.join("\n") === savedIssueIds.join("\n")));
      onConfirmed(next?.status === "ready" && pack?.confirmedAt && !restored ? pack : null);
    } else {
      onConfirmed(next?.status === "ready" && pack?.confirmedAt && !dirtyRef.current ? pack : null);
    }
    if (next?.candidates) setSelections((current) => {
      const selected: Partial<Record<ResourcePackageRole, string>> = {};
      for (const role of Object.keys(ROLES) as ResourcePackageRole[]) {
        const candidates = next.candidates?.[role] ?? [];
        const retained = current[role];
        if (retained && candidates.includes(retained)) selected[role] = retained;
        else if (next.package?.documents[role]) selected[role] = candidates.find((name) => name.split("/").pop() === next.package?.documents[role]?.fileName) ?? "";
        else if (candidates.length === 1) selected[role] = candidates[0];
      }
      return selected;
    });
  }, [onConfirmed, onPackagePresent, onSnapshot, storageKey]);

  const sync = useVisibilityPolling({
    scopeKey: endpoint, paused: busy, intervalMs: processing ? 2_000 : false,
    request: async (signal) => {
      const response = await fetch(endpoint, { cache: "no-store", signal });
      const payload = await readJsonResponse<PackageResponse>(response, "无法读取资源包，请重试。");
      if (!response.ok) throw new Error(teacherCourseRequestError(response.status, payload.detail || payload.message, "暂时无法读取资源包"));
      return payload;
    },
    onData: (payload) => applySnapshot(payload.job),
  });

  function change(next: ResourcePackageDraft) {
    setDraft(next);
    setDirty(true);
    dirtyRef.current = true;
    setPlanningAcknowledged(false);
    onConfirmed(null);
    if (storageKey) try { window.sessionStorage.setItem(storageKey, JSON.stringify({ key: restoredKey.current, draft: next })); } catch { /* Optional draft recovery. */ }
  }

  function restoreParsedDraft() {
    const pack = snapshot?.package;
    if (!pack) return;
    setDraft(pack.draft);
    setDirty(false);
    dirtyRef.current = false;
    const expected = (pack.planningIssues ?? []).filter((issue) => issue.requiresAcknowledgement).map((issue) => issue.id).sort();
    const saved = [...(pack.planningAcknowledgement?.issueIds ?? [])].sort();
    setPlanningAcknowledged(Boolean(expected.length && pack.planningIssueVersion === pack.planningAcknowledgement?.issueVersion && expected.join("\n") === saved.join("\n")));
    try { window.sessionStorage.removeItem(storageKey); } catch { /* Optional draft recovery. */ }
    onConfirmed(snapshot?.status === "ready" && pack.confirmedAt ? pack : null);
  }

  function updateStage(index: number, patch: Partial<ResourcePackageDraft["stages"][number]>, refreshShowcasePlan = false) {
    if (!draft) return;
    const stages = draft.stages.map((stage, current) => current === index ? { ...stage, ...patch } : stage);
    const updated = stages[index];
    change({ ...draft, stages, ...(refreshShowcasePlan && updated?.key === "showcase" ? { showcasePlan: { ...draft.showcasePlan, ...inferResourcePackageShowcasePlan(updated) } } : {}) });
  }

  async function update(body: Record<string, unknown>) {
    sync.invalidate();
    setBusy(true);
    setError(undefined);
    onConfirmed(null);
    setDirty(true);
    dirtyRef.current = true;
    setPlanningAcknowledged(false);
    try {
      const response = await fetch(endpoint, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const payload = await readJsonResponse<PackageResponse>(response, "资源包保存失败，请重试。");
      if (!response.ok) throw new Error(teacherCourseRequestError(response.status, payload.detail || payload.message, "暂时无法保存资源包"));
      try { window.sessionStorage.removeItem(storageKey); } catch { /* Optional storage. */ }
      sync.invalidate();
      applySnapshot(payload.job, true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "资源包保存失败");
    } finally { setBusy(false); }
  }

  async function upload(file: File) {
    if (locked) return;
    if (!/\.zip$/i.test(file.name)) { setError("请上传 ZIP 格式的完整资源包。"); return; }
    if (file.size > 50 * 1024 * 1024) { setError("资源包不能超过 50 MiB。"); return; }
    onPackagePresent?.(true);
    sync.invalidate();
    setBusy(true);
    setError(undefined);
    onConfirmed(null);
    setDirty(true);
    dirtyRef.current = true;
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("courseId", courseId);
      form.append("purpose", "course-resource-package");
      const uploadResponse = await uploadMultipartWithReceipt(`course-resource-package:${teacherId}:${courseId}`, file, form, {
        receiptShape: "attachment", onProgress: setUploadProgress,
      });
      const uploaded = await readJsonResponse<{ id?: string; error?: string; message?: string }>(uploadResponse, "资源包上传失败，请重试。");
      if (!uploadResponse.ok || !uploaded.id) throw new Error(teacherCourseRequestError(uploadResponse.status, uploaded.message, "暂时无法上传资源包"));
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ uploadId: uploaded.id }) });
      const payload = await readJsonResponse<PackageResponse>(response, "资源包解析未启动，请重试。");
      if (!response.ok) throw new Error(teacherCourseRequestError(response.status, payload.detail || payload.message, "暂时无法处理资源包"));
      try { window.sessionStorage.removeItem(storageKey); } catch { /* Optional storage. */ }
      sync.invalidate();
      applySnapshot(payload.job, true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "资源包上传失败");
    } finally { setBusy(false); setUploadProgress(undefined); }
  }

  return <section aria-label="课堂资源包" className="mb-6 space-y-5 rounded-[14px] border border-stone-300 bg-white p-4 sm:p-6">
    <header className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-stone-500">课程资料导入</p>
          <h2 className="text-xl font-semibold text-stone-950">{displayStep === "review" ? "核对课程资料" : "上传课程资源包"}</h2>
          <p className="max-w-2xl text-sm leading-6 text-stone-600">{displayStep === "review" ? "先看课程摘要，需要调整时展开对应分区。确认后的资料将作为生成依据。" : "上传已有的知识点、教案和启动课件，系统会自动整理课程要求。"}</p>
        </div>
        <label className={`${snapshot ? BUTTON : PRIMARY_BUTTON} ${locked ? "cursor-not-allowed opacity-45" : "cursor-pointer"}`}>
          {busy ? <LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> : <FileArchive aria-hidden className="size-4" />}
          {uploadProgress !== undefined ? uploadProgressLabel(uploadProgress) : snapshot ? "更换资源包" : "上传资源包（必填）"}
          <input accept=".zip,application/zip,application/x-zip-compressed" aria-label="上传课堂资源包" className="sr-only" disabled={locked} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void upload(file); }} type="file" />
        </label>
      </div>
      {!displayStep ? <ol aria-label="资源包处理步骤" className="grid grid-cols-3 gap-2 border-y border-stone-200 py-3">
        {["导入资料", "核对解析", "确认使用"].map((label, index) => <li className={`flex min-w-0 items-center gap-2 text-xs sm:text-sm ${index <= workflowStep ? "font-medium text-stone-900" : "text-stone-400"}`} key={label}>
          <span aria-hidden className={`grid size-7 shrink-0 place-items-center rounded-full border ${index < workflowStep ? "border-emerald-700 bg-emerald-700 text-white" : index === workflowStep ? "border-stone-900 bg-stone-900 text-white" : "border-stone-300"}`}>{index < workflowStep ? <Check className="size-4" /> : index + 1}</span>
          <span className="truncate">{label}</span>
        </li>)}
      </ol> : null}
      <p className="text-xs leading-5 text-stone-500">ZIP 最大 50 MiB，需包含 SKILL.md 教案、references/知识点.md 和 assets/教师PPT.pdf，可统一放在一个文件夹内，保留上述相对路径。</p>
    </header>
    {!loaded && !error ? <p aria-live="polite" className="text-sm text-stone-500">正在读取已保存的资源包…</p> : null}
    {snapshot ? <div aria-live="polite" className="space-y-3 border-l-2 border-stone-300 pl-4 text-sm text-stone-600">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="break-all font-medium text-stone-900">{snapshot.package?.source.fileName ?? "资源包已上传"}</p>
        <span className="text-xs text-stone-500">{processing ? `解析 ${snapshot.progress}%` : snapshot.status === "ready" ? "解析完成" : snapshot.status === "blocked" ? "等待处理冲突" : snapshot.status === "failed" ? "处理未完成" : "等待核对"}</span>
      </div>
      {snapshot.status !== "failed" ? <p>{snapshot.message || (processing ? "正在解析资源包…" : "请确认识别结果")}</p> : null}
      {processing ? <progress aria-label="资源包解析进度" className="h-2 w-full accent-stone-700" max={100} value={snapshot.progress} /> : null}
      {processing ? <p className="text-xs text-stone-500">当前步骤：{snapshot.step === "convert" ? "转换启动课件" : "识别资料并提取字段"}。刷新页面不会中断处理。</p> : null}
    </div> : null}
    {sync.error ? <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-stone-600" role="status">
      <p>暂时无法同步资源包状态。如果仍无法同步，{GENERATION_SUPPORT_MESSAGE}</p>
      <button className={BUTTON} disabled={sync.syncing || busy} onClick={() => void sync.refresh()} type="button">重新同步状态</button>
    </div> : null}
    {error || snapshot?.status === "failed" ? <div className="space-y-2 rounded-[10px] bg-red-50 p-3 text-sm text-red-800" role="alert">
      <p>{error || `资源包暂未处理完成。${GENERATION_SUPPORT_MESSAGE}`}</p>
      <button className={BUTTON} disabled={disabled || busy || processing} onClick={() => void (snapshot?.status === "failed" ? update({ action: "retry", selections }) : sync.refresh())} type="button"><RefreshCw aria-hidden className="size-4" />{snapshot?.status === "failed" ? "重试解析与课件转换" : "重新读取状态"}</button>
    </div> : null}
    <div hidden={displayStep === "upload"} className="space-y-5">
    {snapshot?.package?.conflicts?.length && !snapshot.package.adaptation ? <section aria-label="资源包兼容性冲突" className="space-y-3 rounded-[10px] border border-amber-300 bg-amber-50 p-4">
      <h2 className="font-semibold text-amber-950">先处理课堂流程冲突</h2>
      <p className="text-sm leading-6 text-amber-900">以下内容与本课堂流程不同，尚未改写。可以下载反馈让上游系统修正，也可以在补齐教学要求后明确授权统一适配。</p>
      {snapshot.package.conflicts.map((issue) => <details key={issue.id} className="border-t border-amber-200 pt-3"><summary className="cursor-pointer font-medium">{issue.summary}</summary><div className="space-y-2 pt-2 text-sm leading-6"><p>{issue.reason}</p><p>建议：{issue.suggestion}</p><ul className="space-y-2">{issue.evidence.map((source, index) => <li key={index} className="rounded bg-white/70 p-2"><strong>{ROLES[source.documentRole]} · {source.locator}</strong><p className="whitespace-pre-wrap">{source.quote}</p></li>)}</ul></div></details>)}
      <a className={BUTTON} download href={`${endpoint}?download=feedback`}>下载上游修改反馈</a>
    </section> : null}
    {snapshot?.package?.adaptation ? <details className="rounded-[10px] border border-emerald-200 bg-emerald-50 p-4"><summary className="cursor-pointer font-medium text-emerald-950">已按教师授权统一适配 · 查看变更</summary><ul className="mt-3 space-y-2 text-sm text-emerald-900">{snapshot.package.adaptation.changes.map((item) => <li key={item}>{item}</li>)}</ul>{snapshot.package.classroomPresentation ? <a className={`${BUTTON} mt-3`} href={snapshot.package.classroomPresentation.url}>下载适配授课版 PPT</a> : null}</details> : null}
    {handoff ? <details aria-label="交接包来源" className="rounded-[10px] border border-stone-200 bg-stone-50 p-4 text-sm leading-6 text-stone-700">
      <summary className="cursor-pointer font-semibold text-stone-900">{handoff.handoffFormatVersion === 2 ? "教案与来源" : "资料版本与来源"}</summary>
      {handoff.handoffFormatVersion === 2 ? <>
        <p>教案交接包{handoff.name ? ` · ${handoff.name}` : ""}</p>
        {handoff.description ? <p>{handoff.description}</p> : null}
        <p>目录：{handoff.rootPath || "ZIP 根目录"}</p>
      </> : <>
        <p>格式 v{handoff.handoffFormatVersion} · 项目 {handoff.projectId ?? "未提供或不一致"} · 交接包 {handoff.packageId ?? "未提供或不一致"} · 演示版本 {handoff.presentationVersion ?? "未提供或不一致"}</p>
        <p>知识点资源 {handoff.documents.knowledge.resourceVersion === undefined ? "版本未提供" : `v${handoff.documents.knowledge.resourceVersion}`} · 教案资源 {handoff.documents.lessonPlan.resourceVersion === undefined ? "版本未提供" : `v${handoff.documents.lessonPlan.resourceVersion}`}</p>
      </>}
    </details> : null}
    {draft && snapshot && ["ready", "blocked"].includes(snapshot.status) ? <section aria-label="解析概览" className="space-y-4 border-y border-stone-200 py-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><h2 className="font-semibold text-stone-950">解析概览</h2><p className="mt-1 text-sm text-stone-600">按分区核对；带有待处理标记的内容会阻止确认。</p></div>
        <span className={`inline-flex min-h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium ${validation.length ? "bg-amber-100 text-amber-900" : "bg-emerald-100 text-emerald-900"}`}>{validation.length ? <CircleAlert className="size-4" /> : <CheckCircle2 className="size-4" />}{validation.length ? `${validation.length} 项待处理` : "必填项已完整"}</span>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        <div><dt className="text-xs text-stone-500">已识别资料</dt><dd className="mt-1 text-lg font-semibold text-stone-900">{Object.keys(snapshot.package?.documents ?? {}).length} 份</dd></div>
        <div><dt className="text-xs text-stone-500">知识条目</dt><dd className="mt-1 text-lg font-semibold text-stone-900">{knowledgeItemCount} 项</dd></div>
        <div><dt className="text-xs text-stone-500">{configurableStages ? "已识别阶段参考时长" : "阶段时长"}</dt><dd className="mt-1 text-lg font-semibold text-stone-900">{stageTotal} 分钟</dd></div>
        <div><dt className="text-xs text-stone-500">来源定位</dt><dd className="mt-1 text-lg font-semibold text-stone-900">{sourceEvidenceCount} 条</dd></div>
      </dl>
      <nav aria-label="解析结果分区" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">{REVIEW_SECTIONS.map((section, index) => <a className="min-h-16 rounded-[10px] border border-stone-200 px-3 py-2 text-sm hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-500" href={`#resource-package-${section.key}`} onClick={() => openReviewSection(section.key)} key={section.key}>
        <span className="flex items-center justify-between gap-2 font-medium text-stone-900"><span>{index + 1}. {section.label}</span>{sectionIssueCounts[section.key] ? <span className="text-xs text-amber-800">待处理 {sectionIssueCounts[section.key]}</span> : <CheckCircle2 aria-label="已完整" className="size-4 text-emerald-700" />}</span>
        <span className="mt-1 block text-xs leading-5 text-stone-500">{section.description}</span>
      </a>)}</nav>
    </section> : null}
    {snapshot?.package?.planningIssues?.length ? <section aria-label="上游规划核对" className="space-y-3 rounded-[10px] border border-amber-300 bg-amber-50 p-4">
      <h2 className="font-semibold text-amber-950">上游规划核对</h2>
      {snapshot.package.planningIssues.map((issue) => <details key={issue.id} className="border-t border-amber-200 pt-3" open={issue.requiresAcknowledgement}>
        <summary className="cursor-pointer font-medium text-amber-950">{issue.requiresAcknowledgement ? "待确认" : "证据提示"} · {issue.summary}</summary>
        <div className="space-y-2 pt-2 text-sm leading-6 text-amber-900"><p>{issue.detail}</p><p>处理建议：{issue.suggestion}</p>{issue.evidence.length ? <ul className="space-y-2">{issue.evidence.map((source, index) => <li className="rounded bg-white/70 p-2" key={index}><strong>{ROLES[source.documentRole]} · {source.locator}</strong><p className="whitespace-pre-wrap">{source.quote}</p></li>)}</ul> : null}</div>
      </details>)}
      {requiredPlanningIssues.length ? <label className="flex items-start gap-2 text-sm font-medium text-amber-950">
        <input checked={planningAcknowledged} className="mt-1 size-4" disabled={locked} onChange={(event) => setPlanningAcknowledged(event.target.checked)} type="checkbox" />
        <span>我已核对上述规划问题；未修改的冲突按当前阶段安排和已确认的活动方式继续。</span>
      </label> : null}
    </section> : null}
    {validation.length ? <section aria-label="待补充或修正的信息" className="rounded-[10px] border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
      <h2 className="flex items-center gap-2 font-semibold"><CircleAlert className="size-4" />确认前还需处理 {validation.length} 项</h2>
      <ul className="mt-2 space-y-1.5">{validationIssues.map((issue) => <li key={issue.id}><a className="underline decoration-amber-400 underline-offset-4" href={`#resource-package-${issue.section}`} onClick={() => openReviewSection(issue.section)}>{issue.message}</a></li>)}</ul>
    </section> : null}
    </div>
    {snapshot?.candidates && !processing ? <details open={snapshot.status === "needs_selection"} className="border-b border-stone-200 pb-3"><summary className="min-h-11 cursor-pointer py-2 font-medium">资料对应关系与教师原件</summary><fieldset className="space-y-3 pt-2" disabled={locked}>
      <legend className="mb-2 text-sm font-semibold">请选择各类资料对应的文件</legend>
      {(Object.keys(ROLES) as ResourcePackageRole[]).map((role) => <label className="block space-y-1 text-sm" key={role}><span>{ROLES[role]}</span><select className={CONTROL} onChange={(event) => setSelections((current) => ({ ...current, [role]: event.target.value }))} value={selections[role] ?? ""}><option value="">请选择文件</option>{snapshot.candidates?.[role]?.map((path) => <option key={path} value={path}>{path}</option>)}</select></label>)}
      <button className={BUTTON} disabled={!Object.keys(ROLES).every((role) => selections[role as ResourcePackageRole])} onClick={() => void update({ action: "retry", selections })} type="button">使用所选文件继续解析</button>
      {Object.entries(snapshot.package?.documents ?? {}).map(([role, file]) => <a className="block text-sm underline" href={file.url} key={role}>{ROLES[role as ResourcePackageRole]}原件：{file.fileName}</a>)}
    </fieldset></details> : null}
    {draft && snapshot && ["ready", "blocked"].includes(snapshot.status) ? <fieldset hidden={displayStep === "upload"} className="min-w-0 space-y-3 border-t border-stone-200 pt-2" disabled={locked}>
      <legend className="sr-only">确认教学要求</legend>
      <ReviewSection section="overview" issues={sectionIssueCounts.overview} summary={`${draft.courseName || "课程名称待补充"} · ${draft.grade || "授课对象待补充"}\n${draft.drivingQuestion || (flexibleStages ? draft.learningObjectives[0] || "" : "驱动问题待补充")}`}>
        <div className="flex items-center justify-between gap-3"><div><h2 className="font-semibold text-stone-950">1. 课程概况</h2><p className="mt-1 text-sm text-stone-600">决定生成内容的对象、目标与最终方向。</p></div>{sectionIssueCounts.overview ? <span className="text-xs font-medium text-amber-800">待处理 {sectionIssueCounts.overview}</span> : <CheckCircle2 className="size-5 text-emerald-700" />}</div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div><Field invalid={!draft.courseName.trim()} label="课程名称（必填）" onChange={(value) => change({ ...draft, courseName: value })} value={draft.courseName} /><SourceEvidence sources={draft.sourceEvidence?.courseName} /></div>
          <div><Field invalid={!draft.grade.trim()} label="授课对象（专业、年级或学段，必填）" onChange={(value) => change({ ...draft, grade: value })} value={draft.grade} /><SourceEvidence sources={draft.sourceEvidence?.grade} /></div>
          <Field label="学科 / 课程领域" onChange={(value) => change({ ...draft, subject: value })} value={draft.subject} />
          {draft.learnerContext.trim() || draft.sourceEvidence?.learnerContext?.length ? <div><Field label="学情参考" multiline onChange={(value) => change({ ...draft, learnerContext: value })} value={draft.learnerContext} /><SourceEvidence sources={draft.sourceEvidence?.learnerContext} /></div> : null}
        </div>
        <div><Field invalid={validationIssues.some((issue) => issue.id === "driving-question")} label={flexibleStages ? "驱动问题（可选）" : "项目学习驱动问题（必填）"} multiline onChange={(value) => change({ ...draft, drivingQuestion: value })} value={draft.drivingQuestion} /><SourceEvidence sources={draft.sourceEvidence?.drivingQuestion} /></div>
        {draft.projectTask || draft.sourceEvidence?.projectTask?.length ? <div><Field label="项目任务" multiline onChange={(value) => change({ ...draft, projectTask: value })} value={draft.projectTask ?? ""} /><SourceEvidence sources={draft.sourceEvidence?.projectTask} /></div> : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <div><Field invalid={!draft.learningObjectives.some((item) => item.trim())} label="课程学习目标（必填，每行一项）" multiline onChange={(value) => change({ ...draft, learningObjectives: value.split("\n") })} value={draft.learningObjectives.join("\n")} /><SourceEvidence sources={draft.sourceEvidence?.learningObjectives} /></div>
          <div><Field invalid={validationIssues.some((issue) => issue.id === "expected-outcome")} label={flexibleStages ? "预期成果（可选）" : "预期成果（总体要求，必填）"} multiline onChange={(value) => change({ ...draft, expectedOutcome: value })} value={draft.expectedOutcome} /><SourceEvidence sources={draft.sourceEvidence?.expectedOutcome} /></div>
        </div>
        {draft.teachingHighlights?.length || draft.teachingDifficulties?.length || draft.sourceEvidence?.teachingHighlights?.length || draft.sourceEvidence?.teachingDifficulties?.length ? <div className="grid gap-4 rounded-[10px] border border-stone-200 bg-stone-50 p-4 sm:grid-cols-2">
          {draft.teachingHighlights?.length || draft.sourceEvidence?.teachingHighlights?.length ? <div><Field label="AI知识教学重点（每行一项）" multiline onChange={(value) => change({ ...draft, teachingHighlights: value.split("\n").filter(Boolean) })} value={draft.teachingHighlights?.join("\n") ?? ""} /><SourceEvidence sources={draft.sourceEvidence?.teachingHighlights} /></div> : null}
          {draft.teachingDifficulties?.length || draft.sourceEvidence?.teachingDifficulties?.length ? <div><Field label="AI知识理解难点（每行一项）" multiline onChange={(value) => change({ ...draft, teachingDifficulties: value.split("\n").filter(Boolean) })} value={draft.teachingDifficulties?.join("\n") ?? ""} /><SourceEvidence sources={draft.sourceEvidence?.teachingDifficulties} /></div> : null}
        </div> : null}
      </ReviewSection>
      <ReviewSection section="schedule" issues={sectionIssueCounts.schedule} summary={`${draft.totalMinutes ?? "待填写"} 分钟${draft.lessonCount ? ` · ${draft.lessonCount} 课次` : ""} · ${configurableStages ? "已识别参考时长" : "阶段合计"} ${stageTotal} 分钟${teachingScheduleSummary ? `\n原教案时段：${teachingScheduleSummary} 分钟` : ""}`}>
        <div className="flex items-center justify-between gap-3"><div><h2 className="font-semibold text-stone-950">2. 课时计划</h2><p className="mt-1 text-sm text-stone-600">{configurableStages ? "保留教案总时长和原文时间表；各阶段安排可在课程详情中调整。" : "总时长需与课次计算值和实际阶段合计一致。"}</p></div>{sectionIssueCounts.schedule || sectionIssueCounts.stages ? <Clock3 className="size-5 text-amber-700" /> : <CheckCircle2 className="size-5 text-emerald-700" />}</div>
        <div className="grid gap-3 sm:grid-cols-3">
          {([['lessonCount', '课次'], ['minutesPerLesson', '每课次分钟数'], ['totalMinutes', '课程总分钟数（必填）']] as const).map(([key, label]) => <Field invalid={validationIssues.some((issue) => issue.id === ({ lessonCount: "lesson-count", minutesPerLesson: "minutes-per-lesson", totalMinutes: "total-minutes" } as const)[key])} key={key} label={label} numeric onChange={(value) => change({ ...draft, [key]: value === "" ? null : Number(value) })} value={draft[key]} />)}
        </div>
        {draft.teachingSchedule?.length ? <section aria-label="教案原文时间表" className="space-y-2 rounded-[10px] border border-stone-200 p-3">
          <h3 className="text-sm font-semibold text-stone-900">教案原文时间表</h3>
          {draft.teachingSchedule.map((period, index) => <details className="border-t border-stone-200" key={`${index}-${period.title}`}>
            <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium leading-6 text-stone-800">{period.startMinute !== null && period.endMinute !== null ? `${period.startMinute}–${period.endMinute} 分钟 · ` : ""}{period.title}</summary>
            <dl className="grid gap-3 py-2 text-sm leading-6 sm:grid-cols-2">
              {([['teacherActions', '教师活动'], ['studentActions', '学生活动'], ['aiActions', 'AI活动'], ['resources', '资源支持'], ['designIntent', '设计意图']] as const).filter(([key]) => period[key].trim()).map(([key, label]) => <div className="min-w-0" key={key}><dt className="font-medium text-stone-700">{label}</dt><dd className="mt-1 whitespace-pre-wrap break-words text-stone-600">{period[key]}</dd></div>)}
            </dl>
            <SourceEvidence sources={period.source ? [period.source] : undefined} />
          </details>)}
        </section> : null}
        {!configurableStages ? <div className={`flex flex-wrap items-center justify-between gap-3 rounded-[10px] px-3 py-2 text-sm ${stageTotal === draft.totalMinutes ? "bg-emerald-50 text-emerald-900" : "bg-amber-50 text-amber-900"}`}>
          <span>阶段合计 <strong>{stageTotal}</strong> 分钟；当前课程总时长 <strong>{draft.totalMinutes ?? "未填写"}</strong> 分钟。</span>
          {!flexibleStages && stageTotal > 0 && stageTotal !== draft.totalMinutes ? <button className={BUTTON} onClick={() => change({ ...draft, totalMinutes: stageTotal })} type="button">采用阶段合计</button> : null}
        </div> : null}
      </ReviewSection>
      {draft.preClassPreparation?.length || draft.organizationRequirements?.length || draft.aiUsagePolicy || draft.facilitatorReference?.length || snapshot.package?.draft.preClassPreparation?.length || snapshot.package?.draft.organizationRequirements?.length || snapshot.package?.draft.aiUsagePolicy || snapshot.package?.draft.facilitatorReference?.length ? <details className="border-b border-stone-200 pb-3">
        <summary className="min-h-11 cursor-pointer py-2 font-medium text-stone-800">上游备课约束与主持参考</summary>
        <div className="space-y-3 pt-2">
          {draft.preClassPreparation?.length || snapshot.package?.draft.preClassPreparation?.length ? <div><Field label="课前准备（每行一项）" multiline onChange={(value) => change({ ...draft, preClassPreparation: value.split("\n").filter(Boolean) })} value={draft.preClassPreparation?.join("\n") ?? ""} /><SourceEvidence sources={draft.sourceEvidence?.preClassPreparation} /></div> : null}
          {draft.organizationRequirements?.length || snapshot.package?.draft.organizationRequirements?.length ? <div><Field label="组织与完成方式（每行一项）" multiline onChange={(value) => change({ ...draft, organizationRequirements: value.split("\n").filter(Boolean) })} value={draft.organizationRequirements?.join("\n") ?? ""} /><SourceEvidence sources={draft.sourceEvidence?.organizationRequirements} /></div> : null}
          {draft.aiUsagePolicy || snapshot.package?.draft.aiUsagePolicy ? <Field label="学生使用 AI 的边界" multiline onChange={(value) => change({ ...draft, aiUsagePolicy: value })} value={draft.aiUsagePolicy ?? ""} /> : null}
          {draft.facilitatorReference?.length || snapshot.package?.draft.facilitatorReference?.length ? <div><Field label="教师主持要点（每行一项）" multiline onChange={(value) => change({ ...draft, facilitatorReference: value.split("\n").filter(Boolean) })} value={draft.facilitatorReference?.join("\n") ?? ""} /><SourceEvidence sources={draft.sourceEvidence?.facilitatorReference} /></div> : null}
        </div>
      </details> : null}
      <ReviewSection section="stages" issues={sectionIssueCounts.stages} summary={draft.stages.map((stage) => configurableStages ? `${RESOURCE_PACKAGE_STAGE_LABELS[stage.key]} · ${stage.key === "ai-learning" ? "始终开启" : stage.enabled === true ? "默认开启" : "默认关闭"}` : `${flexibleStages && stage.title ? stage.title : RESOURCE_PACKAGE_STAGE_LABELS[stage.key]} ${stage.durationMin ?? "待填写"} 分钟`).join(" · ")}>
        <div className="flex flex-wrap items-start justify-between gap-2"><div><h2 className="font-semibold text-stone-950">3. 教学阶段</h2><p className="mt-1 text-sm text-stone-600">{configurableStages ? "先生成知识讲授，其余阶段可在课程详情中开关和补充资料。" : "阶段任务、产出和角色会直接进入课堂生成。"}</p></div>{!configurableStages ? <span className="text-sm text-stone-500">阶段合计 {stageTotal} / {draft.totalMinutes ?? "待填写"} 分钟</span> : null}</div>
        {!flexibleStages ? <p className="text-sm text-stone-600">按一个学生与 AI 虚拟伙伴协作安排活动，每位学生提交自己的作品。</p> : null}
        {draft.stages.map((stage, index) => <details className="border-b border-stone-200 pb-3" key={stage.key}>
          <summary className="min-h-11 cursor-pointer py-2 font-medium text-stone-800"><span className="inline-flex items-center gap-2"><span className="grid size-7 place-items-center rounded-full bg-stone-100 text-xs">{index + 1}</span>{configurableStages ? RESOURCE_PACKAGE_STAGE_LABELS[stage.key] : flexibleStages && stage.title ? stage.title : RESOURCE_PACKAGE_STAGE_LABELS[stage.key]} · {configurableStages ? stage.key === "ai-learning" ? "始终开启" : stage.enabled === true ? "默认开启" : "默认关闭" : `${stage.durationMin ?? "待填写"} 分钟`}</span></summary>
          <div className="space-y-3 pt-2">
            <div className="grid gap-3 sm:grid-cols-2"><Field label={`${RESOURCE_PACKAGE_STAGE_LABELS[stage.key]}标题`} onChange={(value) => updateStage(index, { title: value })} value={stage.title} /><Field invalid={configurableStages ? stage.key === "ai-learning" && validationIssues.some((issue) => issue.id === "ai-stage-duration") : !Number.isInteger(stage.durationMin) || (stage.durationMin ?? 0) <= 0} label={`${RESOURCE_PACKAGE_STAGE_LABELS[stage.key]}分钟数`} min={configurableStages ? 0 : undefined} numeric onChange={(value) => updateStage(index, { durationMin: value === "" ? null : Number(value) })} value={stage.durationMin} /></div>
            {stage.key === "ai-learning" && lectureSections?.length ? <fieldset className="min-w-0 space-y-2">
              <legend className="text-sm font-semibold text-stone-900">讲授分段时长</legend>
              <p className="text-xs leading-5 text-stone-500">留空的分段由系统分配剩余时间。</p>
              <div className="grid gap-3 break-words sm:grid-cols-2">
                {lectureSections.map((section, sectionIndex) => <Field key={section.title} label={`${section.title}（分钟）`} numeric value={section.durationMin} onChange={(value) => change({
                  ...draft, lectureSections: lectureSections.map((item, i) => i === sectionIndex ? { ...item, durationMin: optionalNumber(value) ?? null } : item),
                })} />)}
              </div>
            </fieldset> : null}
            {([['requirements', '学生行动'], ['outputs', '阶段产出'], ['teacherActions', '教师行动'], ['aiActions', 'AI职责']] as const).filter(([key]) => stage[key].trim() || snapshot.package?.draft.stages[index]?.[key]?.trim()).map(([key, label]) => <Field key={key} label={`${RESOURCE_PACKAGE_STAGE_LABELS[stage.key]}：${label}`} multiline onChange={(value) => updateStage(index, { [key]: value }, true)} value={stage[key]} />)}
            {([['checkpoints', '课次检查点'], ['observationPoints', '观察与介入']] as const).filter(([key]) => stage[key]?.length || snapshot.package?.draft.stages[index]?.[key]?.length).map(([key, label]) => <Field key={key} label={`${RESOURCE_PACKAGE_STAGE_LABELS[stage.key]}：${label}（每行一项）`} multiline onChange={(value) => updateStage(index, { [key]: value.split("\n").filter(Boolean) })} value={stage[key]?.join("\n") ?? ""} />)}
            {stage.key === "showcase" && (draft.showcasePlan && Object.values(draft.showcasePlan).some((value) => value !== undefined) || snapshot.package?.draft.showcasePlan && Object.values(snapshot.package.draft.showcasePlan).some((value) => value !== undefined)) ? <div className="space-y-3 border-l-2 border-stone-200 pl-4"><div><h3 className="text-sm font-semibold text-stone-900">现场展示安排</h3><p className="mt-1 text-xs leading-5 text-stone-500">从成果展示文本自动识别，教师可以明确修正。</p></div><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {draft.showcasePlan?.presenterCount !== undefined || snapshot.package?.draft.showcasePlan?.presenterCount !== undefined ? <Field label="现场汇报人数" numeric onChange={(value) => change({ ...draft, showcasePlan: { ...(draft.showcasePlan ?? {}), presenterCount: optionalNumber(value) } })} value={draft.showcasePlan?.presenterCount ?? null} /> : null}
              {draft.showcasePlan?.presentationSec !== undefined || snapshot.package?.draft.showcasePlan?.presentationSec !== undefined ? <Field label="每人展示（秒）" min={0} numeric onChange={(value) => change({ ...draft, showcasePlan: { ...(draft.showcasePlan ?? {}), presentationSec: optionalNumber(value) } })} value={draft.showcasePlan?.presentationSec ?? null} /> : null}
              {draft.showcasePlan?.discussionSec !== undefined || snapshot.package?.draft.showcasePlan?.discussionSec !== undefined ? <Field label="交流讨论（秒）" min={0} numeric onChange={(value) => change({ ...draft, showcasePlan: { ...(draft.showcasePlan ?? {}), discussionSec: optionalNumber(value) } })} value={draft.showcasePlan?.discussionSec ?? null} /> : null}
              {draft.showcasePlan?.transitionSec !== undefined || snapshot.package?.draft.showcasePlan?.transitionSec !== undefined ? <Field label="换场衔接（秒）" min={0} numeric onChange={(value) => change({ ...draft, showcasePlan: { ...(draft.showcasePlan ?? {}), transitionSec: optionalNumber(value) } })} value={draft.showcasePlan?.transitionSec ?? null} /> : null}
            </div><SourceEvidence sources={draft.sourceEvidence?.showcasePlan} /></div> : null}
            <SourceEvidence sources={draft.sourceEvidence?.[`stages.${stage.key}`]} />
          </div>
        </details>)}
      </ReviewSection>
      <ReviewSection section="knowledge" issues={sectionIssueCounts.knowledge} summary={`${draft.knowledgePoints.length} 个主题 · ${knowledgeItemCount} 个条目\n${draft.knowledgePoints.map((point) => point.name).join("、")}`}>
        <div className="space-y-5 pt-2">
          {draft.knowledgeEvidenceSummary ? <p className="rounded-[10px] bg-stone-100 p-3 text-sm leading-6 text-stone-700">总体证据：{EVIDENCE_STATUS[draft.knowledgeEvidenceSummary.overallStatus]}{draft.knowledgeEvidenceSummary.gaps.length ? `；${draft.knowledgeEvidenceSummary.gaps.join("；")}` : ""}</p> : null}
          {draft.knowledgePoints.map((point, index) => <div className="space-y-3 border-b border-stone-100 pb-4" key={point.id ?? index}>
            <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-xs font-semibold uppercase tracking-wide text-stone-500">知识主题 {index + 1}</span>{point.evidenceStatus ? <span className={`rounded-full px-2 py-1 text-xs ${point.evidenceStatus === "SUPPORTED" ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-800"}`}>{EVIDENCE_STATUS[point.evidenceStatus]}</span> : null}</div>
            <Field label={`知识点 ${index + 1} 名称`} onChange={(value) => change({ ...draft, knowledgePoints: draft.knowledgePoints.map((item, i) => i === index ? { ...item, name: value } : item) })} value={point.name} />
            <Field label={`知识点 ${index + 1} 内容说明`} multiline onChange={(value) => change({ ...draft, knowledgePoints: draft.knowledgePoints.map((item, i) => i === index ? { ...item, description: value } : item) })} value={point.description} />
            <Field hint="修改名称与说明时，系统会保留已解析的任务关联、来源标识和原文定位。" label={`知识点 ${index + 1} 子知识点（每行一项，名称：说明）`} multiline onChange={(value) => change({ ...draft, knowledgePoints: draft.knowledgePoints.map((item, i) => i === index ? { ...item, subPoints: value.split("\n"), children: value.split("\n").filter(Boolean).map((text, childIndex) => { const separator = text.indexOf("："); const name = separator < 0 ? text : text.slice(0, separator); const existing = item.children?.find((child) => child.name === name) ?? item.children?.[childIndex]; return { ...existing, id: existing?.id ?? browserRandomUUID(), name, description: separator < 0 ? "" : text.slice(separator + 1) }; }) } : item) })} value={point.subPoints.join("\n")} />
            <details className="border-l-2 border-stone-200 pl-3"><summary className="min-h-11 cursor-pointer py-2 text-sm font-medium text-stone-700">证据状态与任务关联</summary><div className="space-y-3 pb-2">
              <label className="block space-y-1.5 text-sm font-medium text-stone-700"><span>证据状态</span><select className={CONTROL} onChange={(event) => change({ ...draft, knowledgePoints: draft.knowledgePoints.map((item, i) => i === index ? { ...item, evidenceStatus: event.target.value as "SUPPORTED" | "PARTIAL" | "UNSUPPORTED" } : item) })} value={point.evidenceStatus ?? "SUPPORTED"}>{Object.entries(EVIDENCE_STATUS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
              <Field label="证据缺口" multiline onChange={(value) => change({ ...draft, knowledgePoints: draft.knowledgePoints.map((item, i) => i === index ? { ...item, evidenceGap: value } : item) })} value={point.evidenceGap ?? ""} />
              {point.taskAssociation ? <Field label="任务关联" multiline onChange={(value) => change({ ...draft, knowledgePoints: draft.knowledgePoints.map((item, i) => i === index ? { ...item, taskAssociation: value } : item) })} value={point.taskAssociation} /> : null}
              <Field label="来源标识（每行一项）" multiline onChange={(value) => change({ ...draft, knowledgePoints: draft.knowledgePoints.map((item, i) => i === index ? { ...item, sources: value.split("\n").filter(Boolean) } : item) })} value={point.sources?.join("\n") ?? ""} />
              <SourceEvidence sources={point.source ? [point.source] : undefined} />
            </div></details>
            <button aria-label={`移除知识点 ${index + 1}`} className={BUTTON} onClick={() => change({ ...draft, knowledgePoints: draft.knowledgePoints.filter((_, i) => i !== index) })} type="button"><Trash2 aria-hidden className="size-4" />移除知识点</button>
          </div>)}
          <button className={BUTTON} onClick={() => change({ ...draft, knowledgePoints: [...draft.knowledgePoints, { name: "", description: "", subPoints: [] }] })} type="button"><Plus aria-hidden className="size-4" />添加知识点</button>
        </div>
      </ReviewSection>
      <ReviewSection section="assessment" issues={sectionIssueCounts.assessment} summary={`${draft.expectedOutcome ? `${draft.expectedOutcome} · ` : flexibleStages ? "" : "成果要求待补充 · "}${draft.finalDeliverables?.length ?? 0} 项交付物 · ${draft.evaluationRubric?.dimensions.length ?? 0} 项评价维度`}>
      <div className="flex items-center justify-between gap-3"><div><h2 className="font-semibold text-stone-950">5. 交付与评价</h2><p className="mt-1 text-sm text-stone-600">结构化交付物、量规和反思题会进入正式课堂。</p></div>{sectionIssueCounts.assessment ? <span className="text-xs font-medium text-amber-800">待处理 {sectionIssueCounts.assessment}</span> : <CheckCircle2 className="size-5 text-emerald-700" />}</div>
      <details className="border-b border-stone-200 pb-3"><summary className="min-h-11 cursor-pointer py-2 font-medium">最终交付物 · {draft.finalDeliverables?.length ?? 0} 项</summary><div className="space-y-4 pt-2">{draft.finalDeliverables?.map((item, index) => <div className="space-y-2 border-l-2 border-stone-200 pl-3" key={item.id}><Field label={`交付物 ${index + 1} 名称`} onChange={(value) => change({ ...draft, finalDeliverables: draft.finalDeliverables?.map((entry, i) => i === index ? { ...entry, name: value } : entry) })} value={item.name} /><Field label={`交付物 ${index + 1} 格式`} onChange={(value) => change({ ...draft, finalDeliverables: draft.finalDeliverables?.map((entry, i) => i === index ? { ...entry, format: value } : entry) })} value={item.format} /><Field label={`交付物 ${index + 1} 要求`} multiline onChange={(value) => change({ ...draft, finalDeliverables: draft.finalDeliverables?.map((entry, i) => i === index ? { ...entry, requirements: value } : entry) })} value={item.requirements} /><label className="flex min-h-11 items-center gap-2 text-sm text-stone-700"><input checked={item.required} className="size-4" onChange={(event) => change({ ...draft, finalDeliverables: draft.finalDeliverables?.map((entry, i) => i === index ? { ...entry, required: event.target.checked } : entry) })} type="checkbox" /><span>必须提交</span></label><button className={BUTTON} onClick={() => change({ ...draft, finalDeliverables: draft.finalDeliverables?.filter((_, i) => i !== index) })} type="button">移除此交付物</button></div>)}<button className={BUTTON} onClick={() => change({ ...draft, finalDeliverables: [...(draft.finalDeliverables ?? []), { id: browserRandomUUID(), name: "", format: "document", requirements: "", required: true }] })} type="button">添加最终交付物</button></div></details>
      <details className="border-b border-stone-200 pb-3">
        <summary className="min-h-11 cursor-pointer py-2 font-medium text-stone-800">评价标准与反思要点</summary>
        <div className="space-y-3 pt-2"><Field label="课程评价标准 / 量规" multiline onChange={(value) => change({ ...draft, evaluationCriteria: value })} value={draft.evaluationCriteria} />
        {draft.originalEvaluationSources ? <p className="rounded bg-amber-50 p-3 text-sm leading-6">包内原评分安排：{draft.originalEvaluationSources}</p> : null}
        <p className="text-sm text-stone-600">教师依据课程量规确定最终成绩；个人自评、可选同伴互评与 AI 过程建议分别呈现，不自动加权。缺少证据时标记无法判断。</p>
        {draft.evaluationRubric ? <p className="text-xs text-stone-500">评价维度合计 {draft.evaluationRubric.dimensions.reduce((sum, item) => sum + item.weight, 0)}%。原始资料的评价来源说明保留供参考。</p> : null}
        {draft.evaluationRubric?.dimensions.map((item, index) => <div className="space-y-2 border-t border-stone-200 pt-3" key={item.id}><div className="grid gap-3 sm:grid-cols-2"><Field label={`评价维度 ${index + 1} 名称`} value={item.name} onChange={(value) => change({ ...draft, evaluationRubric: { ...draft.evaluationRubric!, dimensions: draft.evaluationRubric!.dimensions.map((entry, i) => i === index ? { ...entry, name: value } : entry) } })} /><Field max={100} min={0} numeric label={`评价维度 ${index + 1} 权重（%）`} value={item.weight} onChange={(value) => change({ ...draft, evaluationRubric: { ...draft.evaluationRubric!, dimensions: draft.evaluationRubric!.dimensions.map((entry, i) => i === index ? { ...entry, weight: Number(value) } : entry) } })} /></div><Field multiline label={`评价维度 ${index + 1} 判据`} value={item.description} onChange={(value) => change({ ...draft, evaluationRubric: { ...draft.evaluationRubric!, dimensions: draft.evaluationRubric!.dimensions.map((entry, i) => i === index ? { ...entry, description: value } : entry) } })} /><button className={BUTTON} onClick={() => change({ ...draft, evaluationRubric: { ...draft.evaluationRubric!, dimensions: draft.evaluationRubric!.dimensions.filter((_, i) => i !== index) } })} type="button">移除此评价维度</button></div>)}
        <button className={BUTTON} onClick={() => change({ ...draft, evaluationRubric: { ...(draft.evaluationRubric ?? { id: browserRandomUUID(), version: 1, scoringMode: "teacher-final", sourceWeights: { teacher: 100, ai: 0 }, dimensions: [] }), dimensions: [...(draft.evaluationRubric?.dimensions ?? []), { id: browserRandomUUID(), name: "", description: "", weight: 0 }] } })} type="button">添加评价维度</button>
        <Field label="学生反思问题（每行一题）" multiline onChange={(value) => { const prompts = value.split("\n").filter(Boolean); change({ ...draft, reflectionQuestions: value.split("\n"), reflectionQuestionSet: { id: draft.reflectionQuestionSet?.id ?? browserRandomUUID(), version: draft.reflectionQuestionSet?.version ?? 1, questions: prompts.map((prompt) => { const existing = draft.reflectionQuestionSet?.questions.find((question) => question.prompt === prompt); return { id: existing?.id ?? browserRandomUUID(), prompt, required: existing?.required ?? true }; }) } }); }} value={draft.reflectionQuestions.join("\n")} /></div>
      </details>
      </ReviewSection>
      <div className="sticky bottom-3 z-10 flex flex-col gap-3 rounded-[14px] border border-stone-300 bg-white/95 p-3 shadow-lg backdrop-blur sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0"><p aria-live="polite" className="text-sm font-medium text-stone-800">{!dirty && snapshot.package?.confirmedAt ? "教学要求已确认，可开始生成课堂" : dirty ? "有修改待确认" : "请核对自动识别的教学要求"}</p>{validation.length ? <p className="mt-1 text-xs text-amber-800">还有 {validation.length} 项需要处理</p> : requiredPlanningIssues.length && !planningAcknowledged ? <p className="mt-1 text-xs text-amber-800">请先确认上游规划问题</p> : null}</div>
        <div className="flex flex-wrap gap-2">
        {dirty ? <button className={BUTTON} onClick={restoreParsedDraft} type="button"><RotateCcw aria-hidden className="size-4" />恢复本次解析结果</button> : null}
        <button className={PRIMARY_BUTTON} disabled={validation.length > 0 || (requiredPlanningIssues.length > 0 && !planningAcknowledged) || (!dirty && Boolean(snapshot.package?.confirmedAt))} onClick={() => void update({ action: "confirm", revision: snapshot.package?.revision, draft,
          ...(snapshot.package?.planningIssueVersion && planningAcknowledged ? { acknowledgement: { issueVersion: snapshot.package.planningIssueVersion, issueIds: requiredPlanningIssues.map((issue) => issue.id) } } : {}) })} type="button">{busy ? <><LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />正在保存…</> : <><FileCheck2 aria-hidden className="size-4" />确认并保存教学要求</>}</button>
        {snapshot.status === "blocked" && snapshot.package?.conflictVersion ? <button className={`${BUTTON_BASE} border-amber-600 bg-amber-100 text-amber-950 hover:bg-amber-200`} disabled={validation.length > 0} onClick={() => void update({ action: "adapt", revision: snapshot.package?.revision, conflictVersion: snapshot.package?.conflictVersion, draft })} type="button">按系统流程适配后继续</button> : null}
        </div>
      </div>
    </fieldset> : null}
  </section>;
}
