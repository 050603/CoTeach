"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ClipboardCheck, RefreshCw } from "lucide-react";
import { TeacherOperationDrawer, teacherOperationStyles } from "@/components/classroom/teacher-operation-details";
import { DocumentContentMonitorSetting } from "@/components/teacher/document-content-monitor-setting";
import { boundedFetch } from "@/lib/browser/bounded-fetch";
import type { ContentMonitorEvent, ContentMonitorSource } from "@/lib/project-practice/content-monitor-contract";
import type { Course } from "@/lib/session/types";

const SOURCE_LABEL: Record<ContentMonitorSource, string> = {
  "own-draft": "自己的已有草稿", template: "模板结构", quotation: "资料引用", "ai-assisted": "AI 辅助", other: "其他来源",
};
const STATUS_LABEL: Record<ContentMonitorEvent["status"], string> = { pending: "待核实", reviewed: "已核实", dismissed: "已排除" };
const CONTENT_LABEL: Record<ContentMonitorEvent["contentState"], string> = { unknown: "尚未核对保存稿", unchanged: "内容仍保留", modified: "之后已修改", removed: "之后已移除" };

export function TeacherContentMonitor({ course }: { course: Course }) {
  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<{ courseId: string; events: ContentMonitorEvent[]; pendingCount: number; nextCursor?: string }>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [studentFilter, setStudentFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | ContentMonitorEvent["status"]>("pending");
  const request = useRef<{ controller?: AbortController; revision: number }>({ revision: 0 });
  const pages = useRef(1);
  const lastVersion = useRef(course.version);
  const events = snapshot && snapshot.courseId === course.id ? snapshot.events : undefined;
  const refresh = useCallback(async () => {
    if (!course.id) return;
    request.current.controller?.abort();
    const controller = new AbortController();
    request.current.controller = controller;
    const revision = ++request.current.revision;
    setLoading(true);
    try {
      const loaded: ContentMonitorEvent[] = [];
      let nextCursor: string | undefined;
      let pendingCount = 0;
      for (let page = 0; page < pages.current; page++) {
        const query = new URLSearchParams({ courseId: course.id, ...(nextCursor ? { cursor: nextCursor } : {}) });
        const response = await boundedFetch(`/api/project-practice/content-monitor/events?${query}`, {
          cache: "no-store", signal: controller.signal, headers: { "X-OpenPBL-Role": "teacher" },
        });
        const body = await response.json();
        if (!response.ok) throw new Error(body?.message ?? body?.error?.message ?? "提醒记录读取失败，请重试。");
        if (!Array.isArray(body.events)) throw new Error("提醒记录响应不完整，请重试。");
        loaded.push(...body.events);
        if (page === 0) pendingCount = typeof body.pendingCount === "number" ? body.pendingCount : body.events.filter((event: ContentMonitorEvent) => event.status === "pending").length;
        nextCursor = typeof body.nextCursor === "string" && body.nextCursor ? body.nextCursor : undefined;
        if (!nextCursor) break;
      }
      if (revision !== request.current.revision || controller.signal.aborted) return;
      setSnapshot({ courseId: course.id, events: Array.from(new Map(loaded.map(event => [event.id, event])).values()), pendingCount, nextCursor }); setError("");
    } catch (reason) {
      if (revision === request.current.revision && !controller.signal.aborted) setError(reason instanceof Error ? reason.message : "提醒记录读取失败，请重试。");
    } finally {
      if (revision === request.current.revision) {
        request.current.controller = undefined;
        if (!controller.signal.aborted) setLoading(false);
      }
    }
  }, [course.id]);

  useEffect(() => {
    const state = request.current;
    const first = window.setTimeout(() => void refresh(), 0);
    const timer = window.setInterval(() => { if (!document.hidden && !state.controller) void refresh(); }, 8_000);
    const onVisible = () => { if (!document.hidden) void refresh(); };
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      state.controller?.abort(); state.revision++;
      window.clearTimeout(first); window.clearInterval(timer);
      window.removeEventListener("focus", onVisible); document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  // A committed classroom event refreshes Course; polling also recovers missed notifications.
  useEffect(() => {
    if (lastVersion.current === course.version) return;
    lastVersion.current = course.version;
    const timer = window.setTimeout(() => void refresh(), 500);
    return () => window.clearTimeout(timer);
  }, [course.version, refresh]);

  const pending = snapshot && snapshot.courseId === course.id ? snapshot.pendingCount : undefined;
  const visible = events?.filter(event => (!studentFilter || event.studentId === studentFilter)
    && (statusFilter === "all" || event.status === statusFilter));
  const students = Array.from(new Map((events ?? []).map(event => [event.studentId, event.studentName])).entries());
  return <>
    <button className={`${teacherOperationStyles.button} min-h-11`} type="button" onClick={() => { setOpen(true); void refresh(); }}>
      <ClipboardCheck size={18} />外部内容提醒{pending ? `（${pending} 待核实）` : ""}{error ? " · 同步失败" : ""}
    </button>
    <TeacherOperationDrawer open={open} onOpenChange={setOpen} title="外部核心内容使用提醒"
      description="记录供教师结合学生说明核实，不能据此认定 AI 来源，不自动扣分。">
      <div className="space-y-5">
        <DocumentContentMonitorSetting course={course} scope="classroom" />
        <div className="flex flex-wrap items-end gap-3">
          <label className="min-w-36 flex-1 text-xs font-semibold">学生
            <select className="mt-1 min-h-11 w-full rounded-lg border bg-white px-3 text-sm" value={studentFilter} onChange={event => setStudentFilter(event.target.value)}>
              <option value="">全部学生</option>{students.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <label className="min-w-32 flex-1 text-xs font-semibold">核实状态
            <select className="mt-1 min-h-11 w-full rounded-lg border bg-white px-3 text-sm" value={statusFilter} onChange={event => setStatusFilter(event.target.value as typeof statusFilter)}>
              <option value="pending">待核实</option><option value="all">全部记录</option><option value="reviewed">已核实</option><option value="dismissed">已排除</option>
            </select>
          </label>
          <button className={`${teacherOperationStyles.button} min-h-11`} type="button" onClick={() => void refresh()}><RefreshCw size={16} />刷新记录</button>
        </div>
        {error ? <p role="alert" className="text-sm text-red-700">{error}{events ? " 已保留上次读取的记录。" : ""}</p> : null}
        {!events && !error ? <p role="status" className="text-sm text-stone-500">正在读取提醒记录…</p> : null}
        {visible?.length === 0 ? <p className="text-sm text-stone-500">当前筛选下暂无提醒记录。</p> : null}
        {visible?.map(event => <ContentMonitorRecord key={`${course.id}:${event.id}`} event={event} courseId={course.id} refresh={refresh} />)}
        {snapshot && snapshot.courseId === course.id && snapshot.nextCursor ? <button className={`${teacherOperationStyles.button} min-h-11`} type="button" disabled={loading}
          onClick={() => { pages.current++; void refresh(); }}>{loading ? "正在读取…" : "加载更多记录"}</button> : null}
      </div>
    </TeacherOperationDrawer>
  </>;
}

function ContentMonitorRecord({ event, courseId, refresh }: { event: ContentMonitorEvent; courseId: string; refresh: () => Promise<void> }) {
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function review(status: "reviewed" | "dismissed") {
    setSaving(true); setError("");
    try {
      const response = await boundedFetch(`/api/project-practice/content-monitor/events/${encodeURIComponent(event.id)}`, {
        method: "PATCH", headers: { "Content-Type": "application/json", "X-OpenPBL-Role": "teacher" },
        body: JSON.stringify({ courseId, action: "review", status, note: note.trim() || undefined }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.message ?? body?.error?.message ?? "核实结果保存失败，请重试。");
      if (body?.event?.id !== event.id || body.event.status !== status) throw new Error("核实结果回执不完整，请刷新记录后重试。");
      await refresh(); setNote("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "核实结果保存失败，请重试。"); }
    finally { setSaving(false); }
  }
  const history = event.history.filter(item => item.actor === "teacher" && item.note);
  return <article className="space-y-3 border-t border-stone-200 pt-4 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-bold">{event.studentName} · {STATUS_LABEL[event.status]}</h3>
      <time className="text-xs text-stone-500" dateTime={event.createdAt}>{new Date(event.createdAt).toLocaleString("zh-CN")}</time>
    </div>
    <p className="text-stone-600">疑似核心内容直接粘贴，来源待核实</p>
    <p className="text-xs text-stone-500">粘贴 {event.pastedCharacters} 字符 · {CONTENT_LABEL[event.contentState]} · {event.acknowledgedAt ? "学生已阅读提醒" : "学生尚未确认阅读"}</p>
    <details>
      <summary className="min-h-11 cursor-pointer py-3 font-semibold">查看核实片段与提醒依据</summary>
      <div className="space-y-3 pb-2">
        <blockquote className="max-h-64 overflow-auto whitespace-pre-wrap break-words border-l-2 border-stone-300 pl-3">{event.excerpt}</blockquote>
        {event.requirementQuote ? <p><strong>对应任务要求：</strong>{event.requirementQuote}</p> : null}
        <p><strong>提醒依据：</strong>{event.reason}</p>
      </div>
    </details>
    <p><strong>学生说明：</strong>{event.studentSource ? `${SOURCE_LABEL[event.studentSource]}；${event.studentExplanation || "尚未补充说明"}` : "尚未提供"}</p>
    {history.map((item, index) => <p key={`${item.at}:${index}`} className="text-stone-600"><strong>教师核实备注：</strong>{item.note}</p>)}
    <label className="block text-xs font-semibold">核实备注（可选）
      <textarea className="mt-1 min-h-20 w-full rounded-lg border border-stone-300 p-3 text-sm font-normal" maxLength={1000} value={note} onChange={change => setNote(change.target.value)} placeholder="结合原文、学生解释与现场交流记录判断" />
    </label>
    <div className="flex flex-wrap gap-2">
      <button className={`${teacherOperationStyles.button} min-h-11`} type="button" disabled={saving} onClick={() => void review("reviewed")}>标记已核实</button>
      <button className={`${teacherOperationStyles.button} min-h-11`} type="button" disabled={saving} onClick={() => void review("dismissed")}>排除这条提醒</button>
    </div>
    {saving ? <p role="status">正在保存核实结果…</p> : null}{error ? <p role="alert" className="text-red-700">{error}</p> : null}
  </article>;
}
