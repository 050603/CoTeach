"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, LoaderCircle, RefreshCw } from "lucide-react";
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui";
import { useSession } from "@/lib/session/store";
import type { Course } from "@/lib/session/types";
import { getStudentStageIndex } from "@/lib/classroom/early-project-access";
import styles from "./teacher-presentation.module.css";

type Summary = {
  access: NonNullable<Course["earlyProjectAccess"]>;
  eligibleCount: number;
  enteredCount: number;
  students: Array<{ id: string; name: string; eligible: boolean; entered: boolean; progress: number }>;
};

/** One bottom-bar entry shared by the ordinary and fullscreen classroom. */
export function TeacherEarlyProjectControl({ course, disabled = false }: { course: Course; disabled?: boolean }) {
  const { refresh } = useSession();
  const [open, setOpen] = useState(false);
  const [summary, setSummary] = useState<Summary>();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const sequence = useRef(0);
  const endpoint = `/api/courses/${encodeURIComponent(course.id)}/early-project-access`;
  const available = course.status === "teaching"
    && course.stages[course.currentStageIndex]?.key === "ai-learning"
    && course.stages[course.currentStageIndex + 1]?.key === "make";
  // Scene progress and heartbeats also change the aggregate version. Only
  // entry/config changes need a new roster read while this dialog is open.
  const entryRevision = (course.students ?? []).map(student =>
    `${student.id}:${student.earlyProjectEntry?.windowId ?? ""}:${student.earlyProjectEntry?.enteredAt ?? ""}`).join("|");
  const accessRevision = `${course.earlyProjectAccess?.enabled}:${course.earlyProjectAccess?.windowId}:${course.earlyProjectAccess?.lockedAt}`;

  const load = useCallback(async () => {
    const current = ++sequence.current;
    setLoading(true);
    try {
      const response = await fetch(endpoint, { cache: "no-store", headers: { "X-OpenPBL-Role": "teacher" } });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "无法读取提前项目状态，请重试。");
      if (sequence.current !== current) return;
      setSummary(data);
      setError("");
    } catch (reason) {
      if (sequence.current === current) setError(reason instanceof Error ? reason.message : "无法读取提前项目状态，请重试。");
    } finally {
      if (sequence.current === current) setLoading(false);
    }
  }, [endpoint]);

  useEffect(() => {
    const current = ++sequence.current;
    if (open && available) queueMicrotask(() => { if (sequence.current === current) void load(); });
    return () => { sequence.current += 1; };
  }, [open, available, entryRevision, accessRevision, load]);

  async function toggle() {
    if (saving || !summary) return;
    setSaving(true);
    setError("");
    ++sequence.current;
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-OpenPBL-Role": "teacher" },
        body: JSON.stringify({ enabled: !summary.access.enabled }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "无法调整提前项目设置，请重试。");
      setSummary(previous => previous ? { ...previous, access: data.access } : previous);
      await refresh("teacher");
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法调整提前项目设置，请重试。");
    } finally { setSaving(false); }
  }

  if (!available) return null;
  const enteredCount = open && summary ? summary.enteredCount : (course.students ?? []).filter(student =>
    getStudentStageIndex(course, student.id) !== course.currentStageIndex).length;
  const enabled = open && summary ? summary.access.enabled : course.earlyProjectAccess?.enabled === true;
  const locked = Boolean(summary?.access.lockedAt);
  const entered = summary?.students.filter(student => student.entered) ?? [];
  const projectStatus = (studentId: string) => {
    if ((course.projectDocumentVersions ?? []).some(version => version.studentId === studentId && version.status === "submitted")
      || (course.projectPdfVersions ?? []).some(version => version.studentId === studentId && version.status === "submitted")) return "成果已提交";
    if ((course.submissions ?? []).some(submission => submission.studentId === studentId && submission.stageKey === "make"
      && ["document", "code"].includes(submission.type) && submission.content.trim())) return "草稿已保存";
    return "已进入实践";
  };

  return <>
    <button disabled={disabled} onClick={() => setOpen(true)} type="button">
      <ArrowRight size={20} />提前项目<span className="text-xs">{enabled ? "已开启" : "未开启"} · {enteredCount} 人</span>
    </button>
    <Dialog open={open && available} onOpenChange={setOpen}>
      <DialogContent className={styles.dialog}>
        <DialogTitle>提前项目</DialogTitle>
        <DialogDescription>完成知识讲授和各节小测的学生，可自主提前开始项目实践。</DialogDescription>
        <div className="flex items-center justify-between gap-4 rounded-xl bg-[var(--pbl-bg)] p-4">
          <div>
            <p className="font-semibold">{enabled ? "已开启" : "未开启"}</p>
            <p className="mt-1 text-sm text-[var(--pbl-text-muted)]">提前实践属于额外时间，正式计时从全班进入项目实践时开始。</p>
          </div>
          <Button disabled={!summary || loading || saving || disabled || locked} onClick={() => void toggle()} variant="outline">
            {saving ? <LoaderCircle className="animate-spin" size={16} /> : null}{enabled ? "关闭" : "开启"}
          </Button>
        </div>
        {locked ? <p className="text-sm text-[var(--pbl-text-muted)]">已有学生提前进入，本场课堂保持开启。</p> : null}
        {error ? <p className="text-sm text-[var(--pbl-danger)]" role="alert">{error}</p> : null}
        <div className="flex items-center justify-between gap-3">
          <p className="font-semibold">已进入 {enteredCount} 人{summary ? <span className="ml-3 text-sm font-normal text-[var(--pbl-text-muted)]">已完成学习 {summary.eligibleCount} 人</span> : null}</p>
          <Button aria-label="刷新提前项目名单" disabled={loading || saving} onClick={() => void load()} size="sm" variant="ghost"><RefreshCw className={loading ? "animate-spin" : ""} size={16} /></Button>
        </div>
        <div className="max-h-72 overflow-y-auto">
          {entered.length ? <ul className="divide-y divide-[var(--pbl-border)]" aria-label="提前进入学生">
            {entered.map(student => <li className="flex items-center justify-between gap-4 py-3" key={student.id}>
              <span className="font-medium">{student.name}</span><span className="text-sm text-[var(--pbl-text-muted)]">{projectStatus(student.id)}</span>
            </li>)}
          </ul> : <p className="py-5 text-center text-sm text-[var(--pbl-text-muted)]">{loading && !summary ? "正在读取名单…" : "暂无学生提前进入"}</p>}
        </div>
      </DialogContent>
    </Dialog>
  </>;
}
