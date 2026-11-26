"use client";

import { useWorkspacePageTiming } from "@/hooks/use-workspace-page-timing";
import { recordWorkspaceRequest } from "@/lib/observability/workspace-page-timing";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { resolveTeacherReturnHref } from "@/lib/navigation/teacher-return";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Archive, ArrowRight, BookOpen, CheckCircle2, FileUp, LayoutGrid, List, LoaderCircle, MoreHorizontal, RotateCcw, Search } from "lucide-react";
import { PlatformEmpty, PlatformError, PlatformLoading } from "@/components/platform/platform-feedback";
import { TeacherPlatformHeader, TeacherPlatformPage } from "@/components/platform/teacher-shell";
import { TeacherLibraryHeading, teacherLibraryThemeClassName } from "@/components/teacher/library-heading";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { readWorkspaceIdentity } from "@/lib/platform/workspace-identity";
import { teacherPlatformFetch } from "@/lib/platform/client";
import { textbookPageFacts, type TextbookListItem } from "./textbook-view-types";
import styles from "./library.module.css";

type OwnedTextbookListItem = TextbookListItem & { owner?: { id: string; displayName: string | null; username: string } | null };

type TextbookListResponse = { items?: OwnedTextbookListItem[]; textbooks?: OwnedTextbookListItem[]; total?: number; message?: string; error?: string };

type StatusView = {
  label: string;
  tone: "ready" | "working" | "waiting" | "failed" | "neutral";
  group: "ready" | "working" | "waiting" | "failed" | "archived";
};

function statusView(item: TextbookListItem): StatusView {
  if (item.archivedAt) return { label: "已归档", tone: "neutral", group: "archived" };
  const status = (item.currentRevision?.status || item.status || "PENDING").toUpperCase();
  if (["READY", "COMPLETED", "SUCCEEDED", "ACTIVE"].includes(status)) return { label: "可用于课程", tone: "ready", group: "ready" };
  if (status === "WAITING_EMBEDDING") return { label: item.currentRevision?.metadata?.waitingForOcr === true ? "部分内容可用于课程" : "可用于课程", tone: "ready", group: "ready" };
  if (status === "NEEDS_REVIEW") return { label: "等待校对", tone: "waiting", group: "waiting" };
  if (status.includes("OCR") && (status.includes("WAITING") || status.includes("CONFIG"))) return { label: "等待识别服务配置", tone: "waiting", group: "waiting" };
  if (status.includes("WAITING") || status.includes("CONFIG")) return { label: "等待检索服务", tone: "waiting", group: "waiting" };
  if (["FAILED", "ERROR", "CANCELLED"].some(value => status.includes(value))) return { label: "解析失败", tone: "failed", group: "failed" };
  if (["PENDING", "QUEUED", "UPLOADED", "VALIDATING"].some(value => status.includes(value))) return { label: "等待解析", tone: "waiting", group: "waiting" };
  return { label: "正在解析", tone: "working", group: "working" };
}

function textbookAvailability(item: TextbookListItem, status: StatusView) {
  if (status.group === "archived") return "已有课程仍可读取固定版本";
  if (status.group !== "ready") return "页面会自动更新识别与整理状态";
  const revision = item.currentRevision;
  if (revision?.status !== "WAITING_EMBEDDING") return "章节、图谱和检索索引已就绪";
  const waitingForOcr = revision.metadata?.waitingForOcr === true;
  if (revision.error) return waitingForOcr
    ? "语义索引构建失败，扫描页等待识别配置"
    : "关键词检索已可用，语义索引构建失败";
  return waitingForOcr
    ? "已识别正文可检索与选课；扫描页等待识别配置"
    : "关键词检索已可用，语义索引尚未就绪";
}

type UploadResult = { deduplicated?: boolean; message?: string; error?: string };

/** XHR exposes transferred bytes, unlike the background parser's stage estimates. */
function uploadTextbook(file: File, onProgress: (percent: number | null) => void): Promise<UploadResult> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", "/api/textbooks");
    request.withCredentials = true;
    request.upload.onprogress = event => onProgress(event.lengthComputable ? Math.min(100, Math.round(event.loaded / event.total * 100)) : null);
    request.onerror = () => reject(new Error("网络连接中断，教材上传失败，请重试"));
    request.onabort = () => reject(new Error("教材上传已取消"));
    request.onload = () => {
      let data: UploadResult = {};
      try { data = JSON.parse(request.responseText) as UploadResult; } catch { /* The status still supplies a useful failure. */ }
      if (request.status === 401) {
        location.replace(`/teacher/login?reason=session-expired&redirect=${encodeURIComponent(location.pathname + location.search)}`);
      }
      if (request.status < 200 || request.status >= 300) reject(new Error(data.message || data.error || "教材上传失败，请重试"));
      else resolve(data);
    };
    const body = new FormData();
    body.append("file", file);
    request.send(body);
  });
}

function displayDate(value: string | undefined) {
  if (!value) return "时间待记录";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "时间待记录" : date.toLocaleDateString("zh-CN", { year: "numeric", month: "short", day: "numeric", timeZone: "Asia/Shanghai" });
}

export default function TeacherTextbooksPage({ initialItems, admin }: { initialItems?: OwnedTextbookListItem[]; admin?: boolean } = {}) {
  const searchParams = useSearchParams();
  const returnTo = resolveTeacherReturnHref(searchParams.get("returnTo"));
  const returnQuery = returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : "";
  const [items, setItems] = useState<OwnedTextbookListItem[]>(initialItems ?? []);
  const [isAdmin, setIsAdmin] = useState(admin ?? false);
  const [scope, setScope] = useState<"all" | "mine">("all");
  const loadSequence = useRef(0);
  useEffect(() => {
    if (admin !== undefined) return;
    const controller = new AbortController();
    void readWorkspaceIdentity("teacher", controller.signal).then(data => {
      if (data.ok && !controller.signal.aborted) setIsAdmin(data.user?.role === "admin");
    }).catch(() => undefined);
    return () => controller.abort();
  }, [admin]);
  const [loading, setLoading] = useState(initialItems === undefined);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [mutating, setMutating] = useState(false);
  const [layout, setLayout] = useState<"grid" | "list">("grid");
  const [sort, setSort] = useState("updated");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("active");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [archiveTarget, setArchiveTarget] = useState<TextbookListItem | null>(null);

  const load = useCallback(async ({ quiet = false }: { quiet?: boolean } = {}) => {
    const requestId = ++loadSequence.current;
    if (!quiet) setLoading(true);
    setError("");
    try {
      recordWorkspaceRequest("teacher.textbooks");
      const response = await teacherPlatformFetch(`/api/textbooks?includeArchived=true&view=cards${scope === "mine" ? "&scope=mine" : ""}`, { cache: "no-store" });
      const data = await response.json().catch(() => ({})) as TextbookListResponse;
      if (!response.ok) throw new Error(data.message || data.error || "教材库暂时无法加载");
      if (requestId === loadSequence.current) setItems(Array.isArray(data.items) ? data.items : Array.isArray(data.textbooks) ? data.textbooks : []);
    } catch (reason) {
      if (requestId === loadSequence.current) setError(reason instanceof Error ? reason.message : "教材库暂时无法加载");
    } finally {
      if (requestId === loadSequence.current) setLoading(false);
    }
  }, [scope]);

  const lastScope = useRef(initialItems === undefined ? null : scope);
  useEffect(() => {
    if (lastScope.current === scope) return;
    lastScope.current = scope;
    void load();
  }, [load, scope]);

  useEffect(() => {
    if (!items.some(item => item.currentRevision?.status !== "NEEDS_REVIEW" && (["working", "waiting"].includes(statusView(item).group) || item.currentRevision?.status === "WAITING_EMBEDDING"))) return;
    const timer = window.setTimeout(() => void load({ quiet: true }), 5_000);
    return () => window.clearTimeout(timer);
  }, [items, load]);

  const visible = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase("zh-CN");
    return items.filter(item => {
      const status = statusView(item);
      const matchesFilter = filter === "all"
        || filter === "active" && status.group !== "archived"
        || filter === status.group;
      if (!matchesFilter) return false;
      if (!normalizedQuery) return true;
      return `${item.title} ${item.author || item.authors || ""}`.toLocaleLowerCase("zh-CN").includes(normalizedQuery);
    }).sort((a, b) => sort === "title"
      ? a.title.localeCompare(b.title, "zh-CN")
      : (Date.parse(b.updatedAt || b.createdAt || "") || 0) - (Date.parse(a.updatedAt || a.createdAt || "") || 0));
  }, [filter, items, query, sort]);

  const librarySummary = useMemo(() => {
    const active = items.filter(item => !item.archivedAt);
    return {
      active: active.length,
      ready: active.filter(item => statusView(item).group === "ready").length,
    };
  }, [items]);

  async function upload(file: File) {
    const format = /\.pdf$/i.test(file.name) ? "pdf" : /\.docx$/i.test(file.name) ? "docx" : /\.(?:md|markdown)$/i.test(file.name) ? "markdown" : null;
    if (!format) {
      setError("请选择 DOCX、PDF 或 Markdown 教材。");
      return;
    }
    if (file.size > (format === "pdf" ? 200_000_000 : (format === "markdown" ? 20 : 80) * 1024 * 1024)) {
      setError(format === "pdf" ? "PDF 文件不能超过 200 MB，最多支持 600 页。" : format === "markdown" ? "Markdown 文件不能超过 20 MiB。" : "DOCX 文件不能超过 80 MiB。");
      return;
    }
    setUploading(true);
    setUploadProgress(null);
    setError("");
    setNotice("");
    try {
      const data = await uploadTextbook(file, setUploadProgress);
      setNotice(data.deduplicated ? "这本教材已在教材库中，已直接复用现有解析结果。" : "教材已上传，系统正在提取章节、知识和插图。");
      await load({ quiet: true });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "教材上传失败，请重试");
    } finally {
      setUploading(false);
    }
  }

  async function setArchived(item: TextbookListItem) {
    setMutating(true);
    setError("");
    try {
      const response = await teacherPlatformFetch(`/api/textbooks/${encodeURIComponent(item.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archived: !item.archivedAt }),
      });
      const data = await response.json().catch(() => ({})) as { message?: string; error?: string };
      if (!response.ok) throw new Error(data.message || data.error || `${item.archivedAt ? "恢复" : "归档"}教材失败`);
      setNotice(item.archivedAt ? "教材已恢复，可继续用于新课程。" : "教材已归档，已有课程引用不会受到影响。");
      setArchiveTarget(null);
      await load({ quiet: true });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "教材状态更新失败");
    } finally {
      setMutating(false);
    }
  }

  useWorkspacePageTiming("teacher.textbooks", loading ? null : error ? "error" : visible.length ? "content" : "empty", initialItems !== undefined);
  return <TeacherPlatformPage className={teacherLibraryThemeClassName}>
    <TeacherPlatformHeader active="textbooks" themeClassName={teacherLibraryThemeClassName} backHref={returnTo || undefined} backLabel={returnTo ? "返回备课" : undefined} />
    <div className={`pbl-workspace-content pbl-teacher-dashboard ${styles.page}`}>
      <TeacherLibraryHeading
        eyebrow="教学资料"
        title="教材库"
        summaryLabel="教材库概况"
        metrics={[
          { label: "在库教材", value: loading ? "—" : librarySummary.active },
          { label: "已就绪", value: loading ? "—" : librarySummary.ready },
        ]}
        action={
          <div className={styles.uploadArea}>
            <label className={styles.uploadControl}>
              <span className="pbl-teacher-create-button" aria-hidden="true">
                {uploading ? <LoaderCircle className="animate-spin" size={17} /> : <FileUp size={17} />}
                {uploading ? uploadProgress === 100 ? "正在保存教材…" : `正在上传${uploadProgress == null ? "…" : ` ${uploadProgress}%`}` : "导入教材"}
              </span>
              <input
                aria-label="上传 DOCX、PDF 或 Markdown 教材"
                accept=".docx,.pdf,.md,.markdown,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/markdown,text/x-markdown"
                className="sr-only"
                disabled={uploading}
                type="file"
                onChange={event => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void upload(file);
                }}
              />
            </label>
            <small>DOCX ≤ 80 MiB · PDF ≤ 200 MB / 600 页 · MD ≤ 20 MiB</small>
            {uploading && <progress aria-label="教材上传进度" max={100} value={uploadProgress ?? undefined} />}
          </div>
        }
      />

      <div className={`pbl-list-toolbar pbl-teacher-list-toolbar ${styles.toolbar}`}>
        <label className={`pbl-teacher-search ${styles.search}`}>
          <Search size={18} />
          <input aria-label="搜索教材" placeholder="搜索书名或作者" value={query} onChange={event => setQuery(event.target.value)} />
        </label>
        <div className={styles.toolbarAside}>
          {isAdmin && <div className="pbl-teacher-segmented" role="group" aria-label="教材范围"><button type="button" aria-pressed={scope === "all"} disabled={loading || uploading || mutating} onClick={() => setScope("all")}>全站</button><button type="button" aria-pressed={scope === "mine"} disabled={loading || uploading || mutating} onClick={() => setScope("mine")}>我的</button></div>}
          {!loading ? <span className={styles.resultCount}>显示 {visible.length} / {items.length} 本</span> : null}
          <select aria-label="教材状态" className={`pbl-teacher-filter-select ${styles.filter}`} value={filter} onChange={event => setFilter(event.target.value)}>
            <option value="active">可用与处理中</option>
            <option value="ready">可用于课程</option>
            <option value="working">正在解析</option>
            <option value="waiting">等待处理</option>
            <option value="failed">解析失败</option>
            <option value="archived">已归档</option>
            <option value="all">全部教材</option>
          </select>
          <select aria-label="教材排序" className={`pbl-teacher-filter-select ${styles.filter}`} value={sort} onChange={event => setSort(event.target.value)}>
            <option value="updated">最近更新</option><option value="title">书名排序</option>
          </select>
          <div className={styles.viewSwitch} role="group" aria-label="教材展示方式">
            <button type="button" aria-label="封面网格" aria-pressed={layout === "grid"} onClick={() => setLayout("grid")}><LayoutGrid size={18} /></button>
            <button type="button" aria-label="紧凑列表" aria-pressed={layout === "list"} onClick={() => setLayout("list")}><List size={19} /></button>
          </div>
        </div>
      </div>

      {notice ? <p role="status" className={styles.notice}><CheckCircle2 size={16} />{notice}</p> : null}
      {error && !loading ? <PlatformError message={error} onRetry={() => void load()} /> : null}

      {loading ? <PlatformLoading label="正在加载教材库…" /> : visible.length ? <div className={`pbl-teacher-card-grid ${styles.libraryList}`} data-layout={layout}>
        {visible.map(item => {
          const status = statusView(item);
          const facts = textbookPageFacts(item.currentRevision);
          const palette = Array.from(item.id).reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 0) % 5;
          return <article className={styles.bookRow} key={item.id}>
            <Link className={styles.bookCover} data-palette={palette} href={`/teacher/textbooks/${encodeURIComponent(item.id)}${returnQuery}`}>
              <span className={styles.coverTop}><BookOpen size={19} /><span>数字教材 · VOL. {String(item.currentRevision?.version ?? 1).padStart(2, "0")}</span></span>
              <div className={styles.coverTitle}><h2>{item.title}</h2><p>{item.author || item.authors || "作者信息待补充"}</p></div>
              <span className={styles.geometry} aria-hidden="true"><i /><i /><i /></span>
              <span className={styles.coverFooter} aria-hidden="true">CoTeach <span>阅读 · 发现 · 连接</span></span>
            </Link>
            <div className={`${styles.bookIdentity} flex-wrap`}>
              <span>版本 {item.currentRevision?.version ?? 1}</span><small>更新于 {displayDate(item.updatedAt || item.createdAt)}</small>
              {isAdmin && <small className="basis-full break-words">所属教师：{item.owner?.displayName || item.owner?.username || "未标注"}</small>}
            </div>
            <div className={styles.statusCopy}>
              <div className={styles.statusLine}>
                {status.group === "working" ? <LoaderCircle className="animate-spin" size={15} /> : null}
                <span className={styles.statusBadge} data-tone={status.tone}>{status.label}</span>
                {item.currentRevision?.format && <span>{item.currentRevision.format.toUpperCase()}</span>}
              </div>
              {(facts.pageCount != null || facts.processedPages != null || facts.needsReviewCount != null) && <small>{facts.processedPages != null ? `已处理 ${facts.processedPages}${facts.pageCount != null ? ` / ${facts.pageCount}` : ""} 页` : facts.pageCount != null ? `共 ${facts.pageCount} 页` : ""}{facts.needsReviewCount != null ? ` · ${facts.needsReviewCount} 处待核对` : ""}</small>}
              <small>{textbookAvailability(item, status)}</small>
            </div>
            <div className={styles.rowActions}>
              <Link aria-label="查看教材" className={styles.openBookButton} href={`/teacher/textbooks/${encodeURIComponent(item.id)}${returnQuery}`}><span>打开教材</span><ArrowRight size={15} /></Link>
              <details className={styles.moreMenu}>
                <summary aria-label={`更多操作 ${item.title}`}><MoreHorizontal size={20} /></summary>
                <div className={styles.menuPopover}>
                  <button type="button" onClick={event => { event.currentTarget.closest("details")?.removeAttribute("open"); setArchiveTarget(item); }}>
                    {item.archivedAt ? <RotateCcw size={16} /> : <Archive size={16} />}{item.archivedAt ? `恢复 ${item.title}` : `归档 ${item.title}`}
                  </button>
                </div>
              </details>
            </div>
          </article>;
        })}
      </div> : <PlatformEmpty title={query ? "没有找到匹配的教材" : filter === "archived" ? "没有已归档的教材" : "教材库还是空的"} description={query ? "请更换书名或作者关键词后重试。" : "上传 DOCX、PDF 或 Markdown 教材，系统会自动解析内容并建立检索索引。"} />}
    </div>

    <AlertDialog open={Boolean(archiveTarget)} onOpenChange={open => { if (!open && !mutating) setArchiveTarget(null); }}>
      <AlertDialogContent className={`pbl-platform-theme ${teacherLibraryThemeClassName}`}>
        <AlertDialogHeader>
          <AlertDialogTitle>{archiveTarget?.archivedAt ? "恢复这本教材？" : "归档这本教材？"}</AlertDialogTitle>
          <AlertDialogDescription>
            {archiveTarget?.archivedAt
              ? "恢复后，这本教材可以再次用于新课程。"
              : "归档后不再供新课程选择；已有课程引用、教材原文和解析结果会继续保留。"}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <button className={styles.secondaryButton} disabled={mutating} type="button" onClick={() => setArchiveTarget(null)}>取消</button>
          <button className={archiveTarget?.archivedAt ? styles.primaryButton : styles.dangerButton} disabled={mutating} type="button" onClick={() => { if (archiveTarget) void setArchived(archiveTarget); }}>
            {mutating ? "正在更新…" : archiveTarget?.archivedAt ? "恢复教材" : "确认归档"}
          </button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </TeacherPlatformPage>;
}
