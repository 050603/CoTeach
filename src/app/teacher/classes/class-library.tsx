"use client";

import { useWorkspacePageTiming } from "@/hooks/use-workspace-page-timing";
import { recordWorkspaceRequest } from "@/lib/observability/workspace-page-timing";
import { readWorkspaceIdentity } from "@/lib/platform/workspace-identity";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ResilientImage } from "@/components/resilient-image";
import { LearningArt } from "@/components/platform/learning-art";
import { PlatformLoading, PlatformEmpty, PlatformError } from "@/components/platform/platform-feedback";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight, BookOpen, CalendarDays, Plus, Search } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { offeringStatusLabel } from "@/lib/platform/labels";
import { teacherPlatformFetch } from "@/lib/platform/client";
import { TeacherPlatformHeader, TeacherPlatformPage } from "@/components/platform/teacher-shell";
import { TeacherLibraryHeading, teacherLibraryThemeClassName } from "@/components/teacher/library-heading";

type Offering = { owner?: { id: string; displayName: string | null; username: string } | null; id: string; name: string; description: string | null; term: string | null; startsAt?: string | null; coverImageUrl?: string | null; status: string; chapterCount: number; activityCount: number };
const input = "min-h-11 w-full rounded-[6px] border border-[var(--pbl-border)] bg-[var(--pbl-surface)] px-3 text-sm";

export default function ClassLibrary({ initialOfferings, admin }: { initialOfferings?: Offering[]; admin?: boolean } = {}) {
  const router = useRouter();
  const [offerings, setOfferings] = useState<Offering[]>(initialOfferings ?? []);
  const [isAdmin, setIsAdmin] = useState(admin ?? false);
  const [scope, setScope] = useState<"all" | "mine">("all");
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
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [term, setTerm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(initialOfferings === undefined);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const requestId = ++loadSequence.current;
    setError(null); setLoading(true);
    try {
      recordWorkspaceRequest("teacher.classes");
      const response = await teacherPlatformFetch(`/api/platform/offerings?view=cards${scope === "mine" ? "&scope=mine" : ""}`, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message ?? "无法加载教学班");
      if (requestId === loadSequence.current) setOfferings(data.offerings ?? []);
    } catch (reason) { if (requestId === loadSequence.current) setError(reason instanceof Error ? reason.message : "加载失败"); }
    finally { if (requestId === loadSequence.current) setLoading(false); }
  }, [scope]);
  const loadedScope = useRef(initialOfferings === undefined ? null : scope);
  useEffect(() => {
    if (loadedScope.current === scope) return;
    loadedScope.current = scope;
    void load();
  }, [load, scope]);
  async function create(event: FormEvent) {
    event.preventDefault(); if (busy || !name.trim()) return;
    setBusy(true); setError(null);
    try {
      const response = await teacherPlatformFetch("/api/platform/offerings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: name.trim(), term: term.trim() }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.message ?? "创建失败");
      setOpen(false); setName(""); setTerm("");
      if (typeof data.offering?.id === "string" && data.offering.id) {
        router.push(`/teacher/classes/${encodeURIComponent(data.offering.id)}`);
      } else {
        await load();
      }
    } catch (reason) { setError(reason instanceof Error ? reason.message : "创建失败"); }
    finally { setBusy(false); }
  }
  const visible = offerings.filter((item) => (!filter || item.status.toLowerCase() === filter) && `${item.name} ${item.term ?? ""}`.toLowerCase().includes(query.toLowerCase()));
  useWorkspacePageTiming("teacher.classes", loading ? null : error ? "error" : visible.length ? "content" : "empty", initialOfferings !== undefined);
  const summary = [
    ["教学班", offerings.length],
    ["开放中", offerings.filter((item) => item.status.toLowerCase() === "open").length],
    ["学习内容", offerings.reduce((sum, item) => sum + item.activityCount, 0)],
  ] as const;
  return <TeacherPlatformPage className={teacherLibraryThemeClassName}>
    <TeacherPlatformHeader active="classes" themeClassName={teacherLibraryThemeClassName} />
    <div className="pbl-workspace-content pbl-teacher-dashboard pbl-teacher-classes-page">
      <TeacherLibraryHeading eyebrow="课程管理" title="教学班" summaryLabel="课程概况"
        metrics={summary.map(([label, value]) => ({ label, value: loading ? "—" : value }))}
        action={<button onClick={() => setOpen(true)} className="pbl-teacher-create-button"><Plus size={17} />新建教学班</button>}/>
      <div className="pbl-list-toolbar pbl-teacher-list-toolbar"><label className="pbl-teacher-search" data-pbl-focus-surface><Search size={18} /><input aria-label="搜索教学班" placeholder="搜索课程名称或学期" value={query} onChange={(event) => setQuery(event.target.value)} /></label><div className="pbl-teacher-toolbar-actions">{isAdmin && <div className="pbl-teacher-segmented" role="group" aria-label="教学班范围"><button type="button" aria-pressed={scope === "all"} disabled={loading || busy} onClick={() => setScope("all")}>全站</button><button type="button" aria-pressed={scope === "mine"} disabled={loading || busy} onClick={() => setScope("mine")}>我的</button></div>}<span>{visible.length} 个教学班</span><select aria-label="课程状态" className="pbl-teacher-filter-select" value={filter} onChange={(event) => setFilter(event.target.value)}><option value="">全部状态</option><option value="draft">草稿</option><option value="open">开放中</option><option value="finished">已结课</option><option value="archived">已归档</option></select></div></div>
      {error && !open ? <PlatformError message={error} onRetry={() => void load()} /> : null}
      {loading ? <PlatformLoading label="正在加载教学班…" /> : <div className="pbl-teacher-card-grid">{visible.map((item, index) => <Link key={item.id} href={`/teacher/classes/${item.id}`} className="pbl-course-card pbl-teacher-class-card group"><div className="pbl-course-art pbl-teacher-class-cover">{item.coverImageUrl ? <ResilientImage fill unoptimized fallback={<LearningArt variant={index} />} src={item.coverImageUrl} alt={`${item.name}教学班封面`} className="absolute inset-0 h-full w-full object-cover" /> : <><LearningArt variant={index} /><span className="pbl-cover-index">教学班 / {String(index + 1).padStart(2, "0")}</span><BookOpen size={25} strokeWidth={1.5} className="pbl-teacher-cover-icon" /></>}<span className="pbl-teacher-status-badge" data-status={item.status.toLowerCase()}>{offeringStatusLabel(item.status)}</span></div><div className="pbl-teacher-class-body"><p className="pbl-teacher-card-eyebrow">{item.term || "学期待设置"}</p><h2 title={item.name}>{item.name}</h2>{isAdmin && <p className="text-xs text-[var(--pbl-text-muted)]">所属教师：{item.owner?.displayName || item.owner?.username || "未标注"}</p>}<p className="pbl-teacher-card-description">{item.description || "暂无课程介绍"}</p><p className="pbl-teacher-card-date"><CalendarDays size={14} />{item.startsAt ? `${new Date(item.startsAt).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" })} 开课` : "开课时间待设置"}</p><div className="pbl-teacher-card-footer"><span>{item.chapterCount} 章 · {item.activityCount} 项学习内容</span><strong>管理教学班<ArrowRight size={14} /></strong></div></div></Link>)}</div>}
      {!loading && !error && visible.length === 0 ? <PlatformEmpty title={offerings.length ? "没有找到相关教学班" : "创建第一个教学班"} description={offerings.length ? "试试其他关键词或筛选条件。" : "创建教学班后，按章节添加课堂、问卷、作业与参考资料。"} /> : null}
    </div><Dialog open={open} onOpenChange={(value) => { if (!busy) setOpen(value); }}><DialogContent className={`pbl-platform-theme pbl-platform-dialog pbl-platform-form-dialog pbl-course-series-dialog bg-[var(--pbl-surface)] sm:max-w-xl ${teacherLibraryThemeClassName}`}><DialogHeader><span className="pbl-dialog-header-icon"><BookOpen size={20} /></span><div><p className="pbl-dialog-eyebrow">建立教学空间</p><DialogTitle className="font-serif text-2xl">新建教学班</DialogTitle><DialogDescription>创建基础信息后，即可进入教学班编排章节、课堂和学习任务。</DialogDescription></div></DialogHeader><form onSubmit={create}><div className="pbl-platform-dialog-body"><div className="pbl-dialog-section-heading"><div><h3>课程基本信息</h3><p>课程名称将直接展示给学生，学期可稍后在课程设置中修改。</p></div><span>01</span></div><div className="pbl-dialog-field-stack"><label className="pbl-dialog-field"><span>课程名称 <small>必填</small></span><input autoFocus required maxLength={160} className={input} placeholder="例如：设计思维与社区创新" value={name} onChange={(event) => setName(event.target.value)} /></label><label className="pbl-dialog-field"><span>开课学期</span><input className={input} placeholder="例如：2026 秋季" value={term} onChange={(event) => setTerm(event.target.value)} /></label></div>{error ? <p role="alert" className="pbl-dialog-error">{error}</p> : null}</div><DialogFooter className="pbl-platform-dialog-footer"><p>创建后进入教学班详情继续完善，不会立即向学生开放。</p><div><button type="button" disabled={busy} className="pbl-dialog-secondary" onClick={() => setOpen(false)}>取消</button><button disabled={busy} className="pbl-dialog-primary">{busy ? "正在创建…" : "创建并继续"}</button></div></DialogFooter></form></DialogContent></Dialog>
  </TeacherPlatformPage>;
}
