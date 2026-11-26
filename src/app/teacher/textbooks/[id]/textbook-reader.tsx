"use client";

import { useWorkspacePageTiming } from "@/hooks/use-workspace-page-timing";
import { recordWorkspaceRequest } from "@/lib/observability/workspace-page-timing";
import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useParams, useSearchParams } from "next/navigation";
import { BookOpen, ChevronLeft, List, LoaderCircle, Network, RefreshCw, FileText, ScanText } from "lucide-react";
import { Dialog } from "radix-ui";
import Link from "next/link";
import { PlatformError, PlatformLoading } from "@/components/platform/platform-feedback";
import { TeacherPlatformHeader, TeacherPlatformPage } from "@/components/platform/teacher-shell";
import { TextbookKnowledgeNavigator } from "@/components/teacher/textbook-knowledge-navigator";
import { TextbookPdfReview } from "@/components/teacher/textbook-pdf-review";
import { TextbookReadingPane } from "@/components/teacher/textbook-reading-pane";
import { TextbookConceptDetail } from "@/components/teacher/textbook-concept-detail";
import { TextbookSearch, type TextbookSearchResult } from "@/components/teacher/textbook-search";
import { useTextbookReaderContent } from "@/components/teacher/use-textbook-reader-content";
import { useTextbookBrowseState } from "@/components/teacher/textbook-browse-state";
import { teacherPlatformFetch } from "@/lib/platform/client";
import type { BrowseState } from "@/lib/textbook/browse-model";
import { textbookBlockPage, textbookPageFacts, type TextbookDetailPayload, type TextbookBlockLocation } from "../textbook-view-types";
import { resolveTeacherReturnHref } from "@/lib/navigation/teacher-return";
import styles from "@/components/teacher/textbook-reader.module.css";

const TextbookGraphExplorer = dynamic(() => import("@/components/teacher/textbook-graph-explorer").then(m => m.TextbookGraphExplorer), { ssr: false, loading: () => <PlatformLoading label="正在打开知识图谱…" /> });
type ResponsePayload = TextbookDetailPayload & { data?: TextbookDetailPayload; message?: string; error?: string };

export default function TeacherTextbookDetailPage({ initial, viewerId }: { initial?: TextbookDetailPayload; viewerId?: string } = {}) {
  const { id } = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const returnTo = resolveTeacherReturnHref(searchParams.get("returnTo"));
  const libraryHref = returnTo ? `/teacher/textbooks?returnTo=${encodeURIComponent(returnTo)}` : "/teacher/textbooks";
  const [overview, setPayload] = useState<TextbookDetailPayload | null>(initial ?? null);
  const [loading, setLoading] = useState(!initial);
  const [error, setError] = useState("");
  const [retrying, setRetrying] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const [pdfOpen, setPdfOpen] = useState(false);
  const [pdfPage, setPdfPage] = useState(1);
  const [pdfBlockId, setPdfBlockId] = useState<string | null>(null);
  const [pdfBlockKey, setPdfBlockKey] = useState<string | null>(null);
  const [mobilePdf, setMobilePdf] = useState(true);
  const [pendingRevisionId, setPendingRevisionId] = useState<string | null>(null);
  const [viewRevision, setViewRevision] = useState<{ textbookId: string; revisionId: string } | null>(null);
  const viewRevisionId = viewRevision?.textbookId === id ? viewRevision.revisionId : null;
  const requestRef = useRef<AbortController | null>(null);
  const { state, navigate, rememberBlock } = useTextbookBrowseState(overview, viewerId);
  const reader = useTextbookReaderContent(overview, state, pdfOpen);
  const payload = reader.payload;
  const load = useCallback(async (quiet = false) => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    if (!quiet) setLoading(true);
    setError("");
    try {
      recordWorkspaceRequest("teacher.textbook");
      const response = await teacherPlatformFetch(`/api/textbooks/${encodeURIComponent(id)}?view=overview${viewRevisionId ? `&revisionId=${encodeURIComponent(viewRevisionId)}` : ""}`, { cache: "no-store", signal: controller.signal });
      const raw = await response.json() as ResponsePayload;
      if (!response.ok) throw new Error(raw.message || raw.error || "教材暂时无法加载");
      if (!controller.signal.aborted) {
        const next = raw.data || raw;
        setPayload(next);
        setPendingRevisionId(pending => pending === next.revision?.id || ["COMPLETED", "FAILED", "CANCELLED"].includes((next.job?.status || "").toUpperCase()) ? null : pending);
      }
    } catch (e) { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "教材暂时无法加载"); }
    finally { if (!controller.signal.aborted) setLoading(false); }
  }, [id, viewRevisionId]);
  const initialRead = useRef(initial?.textbook.id);
  useEffect(() => {
    if (initialRead.current === id && !viewRevisionId) {
      return () => { requestRef.current?.abort(); };
    }
    const timer = setTimeout(() => { initialRead.current = undefined; void load(); }, 0);
    return () => { clearTimeout(timer); requestRef.current?.abort(); };
  }, [id, load, viewRevisionId]);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 1199px)");
    const update = () => setNarrow(media.matches); update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const revision = payload?.revision || payload?.textbook.currentRevision;
  const hasPendingJob = Boolean(payload?.job?.revisionId && payload.job.revisionId !== revision?.id);
  const candidate = payload?.textbook.revisions?.find(item => item.id === (pendingRevisionId || payload.job?.revisionId));
  const jobStatus = payload?.job?.status?.toUpperCase();
  const completedCandidate = hasPendingJob && ["COMPLETED", "SUCCEEDED"].includes(jobStatus || "") && candidate;
  const status = (completedCandidate ? completedCandidate.status || "NEEDS_REVIEW" : (hasPendingJob || pendingRevisionId ? payload?.job?.status : revision?.status) || payload?.job?.status || "PENDING").toUpperCase();
  const embeddingJob = payload?.job?.step === "embedding";
  const indexing = embeddingJob && (jobStatus === "QUEUED" || jobStatus === "RUNNING");
  const embeddingFailed = embeddingJob && jobStatus === "FAILED"
    && (hasPendingJob ? candidate : revision)?.status === "WAITING_EMBEDDING";
  const failed = ["FAILED", "ERROR", "CANCELLED"].includes(status);
  const waitingForReview = status === "NEEDS_REVIEW";
  const working = indexing || (!embeddingFailed && !failed && !waitingForReview && (!['READY', 'COMPLETED', 'SUCCEEDED'].includes(status) || Boolean(pendingRevisionId)));
  const waitingForService = working && !indexing && status.includes("WAITING");
  const facts = textbookPageFacts(revision);
  const displayedProgress = !hasPendingJob && working ? payload?.job : null;
  const processedPages = displayedProgress?.processedPages ?? facts.processedPages;
  const isPdf = (payload?.source?.format || revision?.format || "").toUpperCase() === "PDF";
  const parseWarnings = Array.isArray(revision?.metadata?.warnings) ? revision.metadata.warnings.filter((warning): warning is string => typeof warning === "string" && Boolean(warning.trim())) : [];
  const reviewBlocks = payload?.sourceBlocks?.filter(block => block.metadata?.reviewStatus === "needs_review") || [];
  const reviewCountKnown = Boolean(payload?.sourceBlocks && ["READY", "WAITING_EMBEDDING", "WAITING_OCR", "NEEDS_REVIEW"].includes(revision?.status || ""));
  const needsReview = facts.needsReviewCount ?? payload?.reader?.reviewCount ?? (reviewCountKnown ? reviewBlocks.length : null);
  const pdfBlock = payload?.sourceBlocks?.find(block => block.id === pdfBlockId) || (pdfBlockKey ? payload?.sourceBlocks?.find(block => block.blockKey === pdfBlockKey) : null) || null;
  const retryLabel = embeddingFailed ? "重试语义索引" : "重新解析";
  let statusMessage = "可用内容已入库。";
  if (embeddingFailed) {
    statusMessage = hasPendingJob ? "新版本的语义索引构建失败，当前版本仍可阅读。" : "语义索引构建失败，正文与关键词检索仍可用。";
  } else if (failed) {
    statusMessage = payload?.job?.error || "解析未完成，可重新尝试。";
  } else if (waitingForReview) {
    statusMessage = hasPendingJob ? "新版本等待校对，当前可用版本仍可阅读。可通过版本选择查看待核对内容。" : "等待校对。当前识别内容均待核对，确认后才能用于自动生成。";
  } else if (working) {
    if (indexing) statusMessage = "正在构建语义索引，已解析的正文可继续使用。";
    else if (payload?.job?.message) statusMessage = payload.job.message;
    else if (waitingForService && (status.includes("OCR") || payload?.job?.step === "ocr")) {
      statusMessage = facts.usableBlockCount ? "可用正文已可检索和用于课程；扫描页等待识别服务配置。" : "等待识别服务配置，已提取的内容仍可浏览。";
    } else if (embeddingJob && jobStatus === "WAITING_CONFIGURATION") {
      statusMessage = "等待教材语义检索配置，正文与关键词检索已可用。";
    } else if (waitingForService) {
      statusMessage = "语义索引尚未就绪，已解析的正文可继续使用。";
    } else {
      statusMessage = pendingRevisionId ? "正在整理新版本，当前可用版本仍可阅读。" : "正在识别与整理教材，页面会自动更新。";
    }
  }
  useEffect(() => {
    if (!overview || (!working && !embeddingFailed)) return;
    const controller = new AbortController();
    let timer: number;
    async function poll() {
      try {
        if (document.visibilityState !== "hidden") {
          const response = await teacherPlatformFetch(`/api/textbooks/${encodeURIComponent(id)}/job`, { cache: "no-store", signal: controller.signal });
          if (response.ok) {
            const { job } = await response.json();
            if (controller.signal.aborted) return;
            if (job?.revisionId !== overview?.job?.revisionId || job?.status !== overview?.job?.status || job?.step !== overview?.job?.step) {
              await load(true);
            } else if (job?.progress !== overview?.job?.progress || job?.processedPages !== overview?.job?.processedPages) {
              setPayload(current => current === overview && current ? { ...current, job } : current);
            }
          }
        }
      } catch { /* Transient failures retry while the current version stays readable. */ }
      if (!controller.signal.aborted) timer = window.setTimeout(poll, 5000);
    }
    timer = window.setTimeout(poll, 5000);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [load, id, overview, working, embeddingFailed]);
  function openPage(block?: TextbookBlockLocation) {
    if (block) { setPdfPage(textbookBlockPage(block) || 1); setPdfBlockId(block.id); setPdfBlockKey(block.blockKey || null); }
    setPdfOpen(true); setMobilePdf(true);
    if (window.matchMedia("(max-width: 900px)").matches) requestAnimationFrame(() => document.getElementById("textbook-pdf-review")?.scrollIntoView?.({ block: "start", behavior: "instant" }));
  }
  function go(patch: Partial<BrowseState>) { navigate(patch); setNavOpen(false); }
  function selectSearch(result: TextbookSearchResult) {
    go({ view: result.kind === "原文" || result.kind === "章节" ? "read" : state.view, sectionId: result.sectionId, conceptId: result.conceptId || null, blockId: result.blockId || null });
  }
  async function retry() {
    setRetrying(true);
    try {
      const response = await teacherPlatformFetch(`/api/textbooks/${encodeURIComponent(id)}/retry`, { method: "POST" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || `${retryLabel}失败`);
      await load(true);
    } catch (e) { setError(e instanceof Error ? e.message : `${retryLabel}失败`); }
    finally { setRetrying(false); }
  }
  const selected = payload?.concepts?.find(c => c.id === state.conceptId);
  useWorkspacePageTiming("teacher.textbook", loading ? null : !payload ? (error ? "error" : null) : reader.error ? "error" : reader.pending ? null : "content", initial !== undefined);
  const detail = payload && selected && !reader.pending ? <TextbookConceptDetail payload={payload} concept={selected} navigate={go} /> : undefined;
  const nav = payload ? <TextbookKnowledgeNavigator sections={payload.sections || []} concepts={payload.concepts || []} selectedSectionId={state.sectionId} onSelectSection={sectionId => go({ sectionId, conceptId: null, blockId: null })} /> : null;
  return <TeacherPlatformPage>
    <TeacherPlatformHeader compact active="textbooks" backHref={returnTo || libraryHref} backLabel={returnTo ? "返回备课" : "返回教材库"} />
    <div className={styles.page}>
      {loading ? <PlatformLoading label="正在打开教材…" /> : !payload ? <PlatformError message={error || "教材不存在"} onRetry={() => void load()} /> : <>
        <header className={styles.bookHeader}>
          <div className={styles.bookIdentity}><Link prefetch href={libraryHref} className={styles.backLink}><ChevronLeft size={14} />教材库</Link><h1>{payload.textbook.title}</h1><p>{payload.textbook.author || payload.textbook.authors || "作者信息待补充"}<span>版本 {payload.revision?.version || payload.textbook.currentRevision?.version || 1}</span><span>{payload.concepts?.length || 0} 个知识点</span>{isPdf && facts.pageCount != null && <span>PDF · {facts.pageCount} 页</span>}{payload.textbook.archivedAt && <span>已归档</span>}</p></div>
          <div className={styles.headerTools}>{Boolean(payload.textbook.revisions && payload.textbook.revisions.length > 1) && <label className={styles.revisionPicker}>版本<select aria-label="教材版本" value={revision?.id || ""} onChange={event => { setViewRevision(event.target.value === payload.textbook.currentRevision?.id ? null : { textbookId: id, revisionId: event.target.value }); setPdfBlockId(null); setPdfBlockKey(null); }}>{payload.textbook.revisions?.map(item => <option value={item.id} key={item.id}>版本 {item.version || ""}{item.id === payload.textbook.currentRevision?.id ? ["READY", "WAITING_EMBEDDING"].includes(item.status || "") ? " · 当前可用" : " · 当前版本" : item.status === "NEEDS_REVIEW" ? " · 等待校对" : item.status === "FAILED" ? " · 处理失败" : ""}</option>)}</select></label>}<TextbookSearch payload={payload} onSelect={selectSearch} /></div>
        </header>
        <div className={styles.viewBar}>
          <div className={styles.tabs} role="tablist" aria-label="教材浏览方式"><button role="tab" aria-selected={state.view === "read"} type="button" onClick={() => go({ view: "read", blockId: null })}><BookOpen size={17} />章节阅读</button><button role="tab" aria-selected={state.view === "graph"} type="button" onClick={() => go({ view: "graph", blockId: null })}><Network size={17} />知识图谱</button></div>
          <button type="button" className={styles.mobileNavButton} onClick={() => setNavOpen(true)}><List size={17} />目录</button>
          {isPdf ? <div className={styles.pdfActions}><button type="button" aria-pressed={pdfOpen} onClick={() => { if (pdfOpen) setPdfOpen(false); else openPage(); }}><FileText size={16} />查看原页</button><button type="button" onClick={() => openPage(reviewBlocks[0] ?? payload.reader?.firstReviewBlock ?? undefined)}><ScanText size={16} />待核对{needsReview != null ? ` ${needsReview} 处` : ""}</button>{pdfOpen && <button className={styles.pdfReadingSwitch} type="button" onClick={() => setMobilePdf(value => !value)}>{mobilePdf ? "阅读章节" : "返回原页"}</button>}</div> : <span className={styles.viewHint}>{state.view === "read" ? "阅读教材，连接每一条知识" : "从整书到章节，探索知识之间的联系"}</span>}
        </div>
        {error && <PlatformError message={error} onRetry={() => void load(true)} />}
        {parseWarnings.length > 0 && <details className={styles.parseWarnings}><summary>解析提示（{parseWarnings.length}）</summary><ul>{parseWarnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></details>}
        {(working || failed || embeddingFailed || waitingForReview || (needsReview != null && needsReview > 0)) && <div className={styles.parseStatus} role="status">
          {working && !waitingForService ? <LoaderCircle size={17} className="animate-spin" /> : <RefreshCw size={17} />}
          <span>
            {statusMessage}
            {processedPages != null && ` 已处理 ${processedPages}${facts.pageCount != null ? ` / ${facts.pageCount}` : ""} 页。`}
            {needsReview != null && needsReview > 0 && ` ${needsReview} 处待核对。`}
          </span>
          {(failed || embeddingFailed) && payload.canMaintain !== false && <button type="button" disabled={retrying} onClick={() => void retry()}>{retrying ? "正在重试…" : retryLabel}</button>}
        </div>}
        <div className={styles.workbench} data-testid="textbook-workbench" data-view={state.view} data-detail-open={state.view === "read" && selected && !narrow && !pdfOpen ? "true" : undefined} data-pdf-open={isPdf && pdfOpen && state.view === "read" || undefined} data-mobile-pdf={mobilePdf}>
          <div className={styles.desktopNav}>{nav}</div>
          {reader.error ? <PlatformError message={reader.error} onRetry={reader.retry} /> : reader.pending ? <PlatformLoading label="正在读取教材内容…" /> : state.view === "read" ? <><TextbookReadingPane payload={payload} state={state} navigate={go} onVisibleBlock={rememberBlock} onViewPage={isPdf ? openPage : undefined} />{isPdf && pdfOpen ? <TextbookPdfReview textbookId={id} payload={payload} pageNumber={pdfPage} block={pdfBlock} onClose={() => setPdfOpen(false)} onPageChange={page => { setPdfPage(page); setPdfBlockId(null); setPdfBlockKey(null); }} onSelectBlock={block => { openPage(block); go({ view: "read", sectionId: block.sectionId || "unassigned", blockId: block.id, conceptId: null }); }} onQueued={revisionId => { setPendingRevisionId(revisionId); void load(true); }} /> : !narrow && detail}</> : <TextbookGraphExplorer concepts={payload.concepts || []} relations={payload.relations || []} sections={payload.sections || []} focusedSectionId={state.sectionId} selectedId={state.conceptId} onSelectSection={sectionId => go({ sectionId, conceptId: null, blockId: null })} onSelect={conceptId => go({ conceptId, blockId: null })} detail={detail} />}
        </div>
        <Dialog.Root open={navOpen} onOpenChange={setNavOpen}><Dialog.Portal><Dialog.Overlay className={styles.drawerOverlay} /><Dialog.Content className={`${styles.mobileDrawer} ${styles.leftDrawer}`} aria-describedby={undefined}><Dialog.Title className="sr-only">教材章节目录</Dialog.Title><Dialog.Close className={styles.drawerClose}>关闭目录</Dialog.Close>{nav}</Dialog.Content></Dialog.Portal></Dialog.Root>
        <Dialog.Root open={narrow && state.view === "read" && Boolean(selected)} onOpenChange={open => { if (!open) go({ conceptId: null }); }}><Dialog.Portal><Dialog.Overlay className={styles.drawerOverlay} /><Dialog.Content className={styles.mobileDrawer} aria-describedby={undefined}><Dialog.Title className="sr-only">知识点详情</Dialog.Title>{detail}</Dialog.Content></Dialog.Portal></Dialog.Root>
      </>}
    </div>
  </TeacherPlatformPage>;
}
