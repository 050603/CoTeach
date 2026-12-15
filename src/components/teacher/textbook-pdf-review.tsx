"use client";

import { createElement, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, LoaderCircle, RotateCcw, X, Minus, Plus } from "lucide-react";
import type { TextbookDetailPayload, TextbookSourceBlock } from "@/app/teacher/textbooks/textbook-view-types";
import { textbookBlockBbox, textbookBlockPage } from "@/app/teacher/textbooks/textbook-view-types";
import { teacherPlatformFetch } from "@/lib/platform/client";
import { browserAppUrl } from "@/lib/browser/campus-path";
import { loadPdfRuntime } from "@/lib/browser/pdf-runtime";
import "katex/dist/katex.min.css";
import styles from "./textbook-pdf-review.module.css";

type PdfViewport = { width: number; height: number };
type PdfPage = { getViewport: (input: { scale: number }) => PdfViewport; render: (input: { canvas: HTMLCanvasElement; canvasContext: CanvasRenderingContext2D; viewport: PdfViewport }) => { promise: Promise<void>; cancel: () => void } };
type PdfDocument = { numPages: number; getPage: (page: number) => Promise<PdfPage>; destroy: () => Promise<void> };
type PdfTask = { promise: Promise<PdfDocument>; destroy: () => Promise<void> };
type PdfRuntime = { getDocument: (input: { url: string; withCredentials: boolean; rangeChunkSize: number; disableAutoFetch: boolean; disableStream: boolean }) => PdfTask };

/** Build table nodes from an allowlist; source attributes and executable markup never reach React. */
export function textbookTableContent(html: string): ReactNode {
  if (typeof DOMParser === "undefined") return null;
  const document = new DOMParser().parseFromString(html, "text/html");
  const allowed = new Set(["TABLE", "THEAD", "TBODY", "TFOOT", "TR", "TD", "TH", "CAPTION", "P", "BR", "STRONG", "EM", "SUB", "SUP"]);
  function node(value: Node, key: number): ReactNode {
    if (value.nodeType === 3) return value.textContent;
    if (!(value instanceof Element)) return null;
    if (["SCRIPT", "STYLE", "IFRAME", "OBJECT", "SVG", "MATH", "TEMPLATE"].includes(value.tagName)) return null;
    const children = Array.from(value.childNodes).map(node);
    if (!allowed.has(value.tagName)) return children;
    const props: Record<string, unknown> = { key };
    if (["TD", "TH"].includes(value.tagName)) {
      for (const name of ["colspan", "rowspan"]) {
        const span = Number(value.getAttribute(name));
        if (Number.isSafeInteger(span) && span > 0 && span <= 100) props[name === "colspan" ? "colSpan" : "rowSpan"] = span;
      }
    }
    return createElement(value.tagName.toLowerCase(), props, ...children);
  }
  return Array.from(document.body.childNodes).map(node);
}

export function TextbookSourceContent({ block }: { block: TextbookSourceBlock }) {
  const type = (block.blockType || "PARAGRAPH").toUpperCase();
  const html = block.metadata?.tableHtml;
  const latex = typeof block.metadata?.latex === "string" ? block.metadata.latex : block.content;
  const [formula, setFormula] = useState<{ latex: string; html: string } | null>(null);
  useEffect(() => {
    if (type !== "FORMULA" && type !== "EQUATION") return;
    let active = true;
    void import("katex").then(({ default: katex }) => {
      const html = katex.renderToString(latex, { displayMode: true, throwOnError: false, trust: false, strict: "ignore", maxExpand: 1000 });
      if (active) setFormula({ latex, html });
    }).catch(() => undefined);
    return () => { active = false; };
  }, [latex, type]);
  if (type === "HEADING" || type === "TITLE") return <h3>{block.content}</h3>;
  if (block.metadata?.markdownType === "code") return <pre aria-label="教材代码"><code>{block.content}</code></pre>;
  if (type === "TABLE") return typeof html === "string" && html ? <div className={styles.table} aria-label="教材表格">{textbookTableContent(html)}</div> : <pre aria-label="教材表格文本">{block.content}</pre>;
  if (type === "FORMULA" || type === "EQUATION") return formula?.latex === latex ? <div aria-label={`教材公式 ${latex}`} className={styles.formula} dangerouslySetInnerHTML={{ __html: formula.html }} /> : <pre aria-label="教材公式">{latex}</pre>;
  if (type === "LIST_ITEM") return <p>{block.metadata?.sourceType === "MARKDOWN" ? block.content : `• ${block.content}`}</p>;
  if (type === "CAPTION") return <small>{block.content}</small>;
  return <p>{block.content}</p>;
}

export function TextbookPdfPreview({ url, pageNumber, block, zoom = 1 }: { url: string; pageNumber: number; block?: TextbookSourceBlock | null; zoom?: number }) {
  const [pdf, setPdf] = useState<PdfDocument | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [rendered, setRendered] = useState("");
  const canvas = useRef<HTMLCanvasElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const bbox = useMemo(() => textbookBlockBbox(block), [block]);
  useEffect(() => {
    let active = true;
    let task: PdfTask | undefined;
    let document: PdfDocument | undefined;
    void (async () => {
      try {
        const runtime = await loadPdfRuntime() as PdfRuntime;
        if (!active) return;
        // Disable eager streaming so large books load only the ranges needed for this page.
        task = runtime.getDocument({ url: browserAppUrl(url), withCredentials: true, rangeChunkSize: 65536, disableAutoFetch: true, disableStream: true });
        document = await task.promise;
        if (active) setPdf(document);
      } catch (reason) { if (active) setError(reason instanceof Error ? reason.message : "原页加载失败"); }
    })();
    return () => { active = false; if (task) void task.destroy().catch(() => undefined); else if (document) void document.destroy().catch(() => undefined); };
  }, [url, attempt]);
  useEffect(() => {
    if (!pdf) return;
    let active = true;
    let renderTask: ReturnType<PdfPage["render"]> | undefined;
    let resize: ResizeObserver | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let renderSequence = 0;
    async function renderPage() {
      const sequence = ++renderSequence;
      try {
        renderTask?.cancel();
        const page = await pdf!.getPage(pageNumber);
        if (!active || sequence !== renderSequence || !canvas.current || !container.current) return;
        const size = page.getViewport({ scale: 1 });
        const width = Math.max(1, container.current.clientWidth || 500) * zoom;
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = page.getViewport({ scale: width / size.width * ratio });
        const context = canvas.current.getContext("2d");
        if (!context) throw new Error("浏览器无法显示 PDF 原页");
        canvas.current.width = viewport.width;
        canvas.current.height = viewport.height;
        canvas.current.style.aspectRatio = `${size.width} / ${size.height}`;
        renderTask = page.render({ canvas: canvas.current, canvasContext: context, viewport });
        await renderTask.promise;
        if (active && sequence === renderSequence) {
          setRendered(`${url}:${pageNumber}:${attempt}`);
          if (bbox) {
            const host = container.current;
            const surface = canvas.current;
            if (host && surface) {
              const width = surface.getBoundingClientRect().width || (host.clientWidth || 500) * zoom;
              const height = surface.getBoundingClientRect().height || width * surface.height / Math.max(1, surface.width);
              host.scrollTo?.({ left: Math.max(0, (bbox.x + bbox.width / 2) * width - host.clientWidth / 2), top: Math.max(0, (bbox.y + bbox.height / 2) * height - host.clientHeight / 2), behavior: "instant" });
            }
          }
        }
      } catch (reason) {
        if (active && sequence === renderSequence && !(reason instanceof Error && reason.name === "RenderingCancelledException")) setError("原页显示失败，请重试");
      }
    }
    void renderPage();
    if (typeof ResizeObserver !== "undefined" && container.current) {
      resize = new ResizeObserver(() => { clearTimeout(timer); timer = setTimeout(() => void renderPage(), 120); });
      resize.observe(container.current);
    }
    return () => { active = false; clearTimeout(timer); resize?.disconnect(); renderTask?.cancel(); };
  }, [pdf, url, pageNumber, attempt, zoom, bbox]);
  return <div className={styles.preview} ref={container} aria-label={`PDF 原页 第 ${pageNumber} 页`}>
    {error ? <div role="alert" className={styles.previewMessage}><p>{error}</p><button type="button" onClick={() => { setError(""); setPdf(null); setAttempt(value => value + 1); }}>重试原页</button></div> : <>
      {rendered !== `${url}:${pageNumber}:${attempt}` && <p role="status" className={styles.previewMessage}><LoaderCircle className="animate-spin" size={16} />正在读取第 {pageNumber} 页</p>}
      <div className={styles.pageCanvas} style={{ width: `${zoom * 100}%`, visibility: rendered === `${url}:${pageNumber}:${attempt}` ? "visible" : "hidden" }}><canvas ref={canvas} />{bbox && textbookBlockPage(block!) === pageNumber && <div className={styles.bbox} aria-label="原文对应区域" style={{ left: `${bbox.x * 100}%`, top: `${bbox.y * 100}%`, width: `${bbox.width * 100}%`, height: `${bbox.height * 100}%` }} />}</div>
    </>}
  </div>;
}

const diagnosticLabels: Record<string, string> = {
  PDF_TEXT_LAYER_CONFLICT: "PDF 原有文字与识别结果不一致，请对照原页核对。",
  PDF_TABLE_REFERENCE_CODE_MISMATCH: "此区域有编号未被识别，请核对表格及相邻图示。",
  EMPTY_RECOGNITION: "识别服务没有返回此区域的可用文字。", MISSING_IMAGE_ASSET: "未取得此区域对应的独立图片，仍可查看原页。",
  BLANK_PAGE: "此页为空白页", FORMULA_CONTENT: "此页包含公式，需要核对识别结果", GARBLED_TEXT: "文字层可能存在乱码", IMAGE_CONTENT: "此页含有图片文字", MISSING_BBOX: "缺少可靠区域定位，请对照整页核对", MISSING_RECOGNIZED_PAGE: "此页尚未取得完整识别内容", MULTICOLUMN_OR_TABLE: "此页有多栏或表格，需要核对阅读顺序", ROTATED_CONTENT: "此页包含旋转内容", SCANNED_OR_OUTLINED_TEXT: "此页需要进行图片文字识别", VECTOR_DIAGRAM_OR_TABLE: "此页有图示或表格，需要核对结构",
};
function diagnosticLabel(value: string) { return diagnosticLabels[value] || (/^[A-Z_]+$/.test(value) ? "此页有识别问题，请对照原页核对" : value); }

type ReviewProps = { textbookId: string; payload: TextbookDetailPayload; pageNumber: number; block: TextbookSourceBlock | null; onPageChange: (page: number) => void; onSelectBlock: (block: TextbookSourceBlock) => void; onClose: () => void; onQueued: (revisionId: string | null) => void };

const blockTypeLabels: Record<string, string> = { TITLE: "教材标题", HEADING: "标题", PARAGRAPH: "正文", LIST_ITEM: "列表", TABLE: "表格", FORMULA: "公式", EQUATION: "公式", CAPTION: "图注", IMAGE: "插图" };
function hasRecognizedText(block: TextbookSourceBlock): boolean {
  if (block.content.trim()) return true;
  if (typeof block.metadata?.latex === "string" && block.metadata.latex.trim()) return true;
  if (typeof block.metadata?.tableHtml === "string") {
    return Boolean(block.metadata.tableHtml.replace(/<[^>]*>/g, " ").replace(/&nbsp;|&#160;/g, " ").trim());
  }
  return false;
}
function recoveryMessage(block: TextbookSourceBlock, hasContent: boolean): string | null {
  const value = block.metadata?.recovery;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const recovery = value as Record<string, unknown>;
  const codes = Array.isArray(recovery.reasonCodes) ? recovery.reasonCodes : [];
  if (recovery.status === "succeeded") {
    if (!hasContent) return "内容恢复处理已完成，当前识别结果仍为空。";
    return codes.includes("CROSS_PAGE_MERGE") ? "跨页合并内容已按原页恢复。" : "已恢复此处识别内容。";
  }
  if (recovery.status === "pending") return "此处内容等待恢复处理。";
  if (recovery.status === "running") return "正在恢复此处内容。";
  if (recovery.status === "failed" || recovery.status === "exhausted") return "本次内容恢复未取得可用结果。";
  return null;
}

export function TextbookPdfReview({ textbookId, payload, pageNumber, block: requestedBlock, onPageChange, onSelectBlock, onClose, onQueued }: ReviewProps) {
  const revisionId = payload.revision?.id || payload.textbook.currentRevision?.id;
  const source = payload.source?.url || (revisionId ? `/api/textbooks/${encodeURIComponent(textbookId)}/revisions/${encodeURIComponent(revisionId)}/source` : "");
  const pages = payload.pages || [];
  const pageCount = payload.source?.pageCount || payload.revision?.pageCount || pages.length || undefined;
  const issues = (payload.sourceBlocks || []).filter(item => item.metadata?.reviewStatus === "needs_review");
  const pageBlocks = (payload.sourceBlocks || []).filter(item => textbookBlockPage(item) === pageNumber);
  const block = requestedBlock && (!textbookBlockPage(requestedBlock) || textbookBlockPage(requestedBlock) === pageNumber) ? requestedBlock : pageBlocks.find(item => item.metadata?.reviewStatus === "needs_review") || pageBlocks[0] || null;
  const blockDiagnostics = Array.isArray(block?.metadata?.diagnosticCodes) ? block.metadata.diagnosticCodes.filter((value): value is string => typeof value === "string") : [];
  const needsReview = block?.metadata?.reviewStatus === "needs_review";
  const diagnosticCodes = blockDiagnostics.length ? blockDiagnostics : needsReview || !block ? pages.find(page => page.pageNumber === pageNumber)?.diagnostics || [] : [];
  const diagnostics = [...new Set(diagnosticCodes.map(diagnosticLabel))];
  const hasText = Boolean(block && hasRecognizedText(block));
  const recognizedFigures = block ? (payload.figures || []).filter(figure => figure.sourceBlockId === block.id && (figure.url || figure.fileAssetId || figure.assetId)) : [];
  const hasContent = hasText || recognizedFigures.length > 0;
  const recovery = block ? recoveryMessage(block, hasContent) : null;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [tab, setTab] = useState<{ blockId: string | null; value: "page" | "edit" } | null>(null);
  const activeTab = tab?.blockId === (block?.id || null) ? tab.value : needsReview ? "edit" : "page";
  const showTab = (value: "page" | "edit") => setTab({ blockId: block?.id || null, value });
  const [editingBlockId, setEditingBlockId] = useState<string | null>(null);
  const editing = Boolean(block && editingBlockId === block.id);
  const [zoom, setZoom] = useState(1);
  async function submit(path: "corrections" | "recognize", body: unknown) {
    if (!revisionId) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await teacherPlatformFetch(`/api/textbooks/${encodeURIComponent(textbookId)}/revisions/${encodeURIComponent(revisionId)}/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || data.error || "教材更新失败");
      setMessage(path === "corrections" ? "校对已保存，正在整理新版本；就绪后页面会自动更新。" : "已安排重新识别此页，完成后页面会自动更新。");
      setEditingBlockId(null);
      onQueued(typeof data.revisionId === "string" ? data.revisionId : null);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "教材更新失败"); }
    finally { setBusy(false); }
  }
  return <aside id="textbook-pdf-review" className={styles.review} aria-label="PDF 原页与校对">
    <header className={styles.header}><h2>原页与识别结果</h2><button type="button" aria-label="关闭原页" onClick={onClose}><X size={18} /></button></header>
    <div className={styles.pageControls}><button type="button" aria-label="上一原页" disabled={pageNumber <= 1} onClick={() => onPageChange(pageNumber - 1)}><ChevronLeft size={18} /></button><label>第 <input aria-label="PDF 页码" type="number" min={1} max={pageCount} value={pageNumber} onChange={event => { const value = Number(event.target.value); if (Number.isInteger(value) && value > 0 && (!pageCount || value <= pageCount)) onPageChange(value); }} /> 页{pageCount ? ` / ${pageCount}` : ""}</label><button type="button" aria-label="下一原页" disabled={Boolean(pageCount && pageNumber >= pageCount)} onClick={() => onPageChange(pageNumber + 1)}><ChevronRight size={18} /></button><div className={styles.zoomControls} aria-label="原页缩放"><button type="button" aria-label="缩小原页" disabled={zoom <= .5} onClick={() => setZoom(value => Math.max(.5, value - .25))}><Minus size={15} /></button><button type="button" aria-label="适合宽度" title="适合宽度" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button><button type="button" aria-label="放大原页" disabled={zoom >= 2.5} onClick={() => setZoom(value => Math.min(2.5, value + .25))}><Plus size={15} /></button></div></div>
    <div className={styles.mobileTabs} role="group" aria-label="原页与校对切换"><button type="button" aria-pressed={activeTab === "page"} onClick={() => showTab("page")}>原页</button><button type="button" aria-pressed={activeTab === "edit"} onClick={() => showTab("edit")}>识别结果</button></div>
    <div className={styles.comparison}>
      <section className={styles.reviewContent} aria-label="识别结果" data-mobile-hidden={activeTab !== "edit" || undefined}>
        <header className={styles.resultHeading}><h3>识别结果</h3>{block && <span data-review={needsReview || undefined}>{needsReview ? "待核对" : block.metadata?.reviewStatus === "corrected" ? "已校对" : "已识别"}</span>}</header>
        {issues.length > 0 && <label className={styles.issueSelect}><span className="sr-only">待核对 {issues.length} 处</span><select aria-label="待核对内容" value={issues.some(item => item.id === block?.id) ? block!.id : ""} onChange={event => { const selected = issues.find(item => item.id === event.target.value); if (selected) { setEditingBlockId(null); setTab({ blockId: selected.id, value: "edit" }); onSelectBlock(selected); } }}><option value="" disabled>选择需要核对的原文</option>{issues.map(item => <option key={item.id} value={item.id}>{textbookBlockPage(item) ? `第 ${textbookBlockPage(item)} 页 · ` : ""}{blockTypeLabels[item.blockType || "PARAGRAPH"] || "内容"} · {hasRecognizedText(item) ? item.content.slice(0, 60) || "已识别结构内容" : "识别结果为空"}</option>)}</select></label>}
        {block && !editing && <div className={styles.selectedText}>{hasText ? <TextbookSourceContent block={block} /> : recognizedFigures.length ? <p>此区域识别为插图。{recognizedFigures.map(figure => figure.caption).filter(Boolean).join("；")}</p> : <p className={styles.emptyRecognition}>识别结果为空</p>}</div>}
        {diagnostics.length > 0 && <div className={styles.diagnostics}><strong>{blockDiagnostics.length ? needsReview ? "待核对原因" : "识别提示" : "本页识别提示"}</strong><ul>{diagnostics.map((diagnostic, index) => <li key={index}>{diagnostic}</li>)}</ul></div>}
        {needsReview && !blockDiagnostics.length && <p className={styles.diagnostics}>此处已标记待核对，尚未记录具体原因。</p>}
        {recovery && <p className={styles.recovery}>{recovery}</p>}
        {needsReview && <p className={styles.reviewWarning}>确认前不会作为自动生成的文字依据。</p>}
        {!block && <p className={styles.noSelection}>{pages.find(page => page.pageNumber === pageNumber)?.status === "blank" ? "本页为空白页，没有识别内容。" : "本页尚无可展示的识别结果，可查看原页。"}</p>}
        {block && editing && <TextbookCorrectionForm key={`${revisionId}:${block.id}`} block={block} payload={payload} busy={busy} onCancel={() => setEditingBlockId(null)} onSubmit={body => void submit("corrections", body)} />}
        {payload.canMaintain && Boolean(payload.figures?.length) && <TextbookFigureCorrection key={revisionId} payload={payload} busy={busy} onSubmit={body => void submit("corrections", body)} />}
      </section>
      <section className={styles.pageArea} aria-label="原页对照" data-mobile-hidden={activeTab !== "page" || undefined}><header className={styles.sourceHeading}><h3>原页</h3>{textbookBlockBbox(block) && <small>黄色框：当前内容区域</small>}</header>{source && <TextbookPdfPreview key={source} url={source} pageNumber={pageNumber} block={block} zoom={zoom} />}</section>
    </div>
    <div className={styles.reviewActions}>{block && !editing && payload.canMaintain && <button type="button" disabled={busy} onClick={() => { setEditingBlockId(block.id); showTab("edit"); }}>校对此处内容</button>}{payload.canMaintain && <button type="button" className={styles.recognize} disabled={busy} onClick={() => void submit("recognize", { pages: [pageNumber] })}><RotateCcw size={15} />{busy ? "正在提交" : "重新识别此页"}</button>}{message && <p role="status" className={styles.notice}>{message}</p>}{error && <p role="alert" className={styles.error}>{error}</p>}</div>
  </aside>;
}

function TextbookCorrectionForm({ block, payload, busy, onCancel, onSubmit }: { block: TextbookSourceBlock; payload: TextbookDetailPayload; busy: boolean; onCancel: () => void; onSubmit: (body: unknown) => void }) {
  const [content, setContent] = useState(() => block.blockType === "TABLE" && typeof block.metadata?.tableHtml === "string" ? block.metadata.tableHtml : ["FORMULA", "EQUATION"].includes(block.blockType || "") && typeof block.metadata?.latex === "string" ? block.metadata.latex : block.content);
  const [blockType, setBlockType] = useState(block.blockType === "EQUATION" ? "FORMULA" : block.blockType || "PARAGRAPH");
  const [sectionId, setSectionId] = useState(block.sectionId || "");
  const [headingLevel, setHeadingLevel] = useState(typeof block.metadata?.headingLevel === "number" ? block.metadata.headingLevel : 1);
  const figures = (payload.figures || []).filter(figure => figure.sourceBlockId === block.id);
  const [captions, setCaptions] = useState<Record<string, string>>(() => Object.fromEntries(figures.map(figure => [figure.id, figure.caption || ""])));
  return <form className={styles.form} aria-label="校对教材原文" onSubmit={event => { event.preventDefault(); onSubmit({ changes: [{ blockId: block.id, content, blockType, sectionId: sectionId || null, ...(blockType === "HEADING" || blockType === "TITLE" ? { headingLevel } : {}), reviewStatus: "corrected" }], ...(figures.length ? { figures: figures.map(figure => ({ figureId: figure.id, caption: captions[figure.id] })) } : {}) }); }}>
    <label>内容类型<select value={blockType} onChange={event => setBlockType(event.target.value)}>{[["PARAGRAPH", "正文"], ["IMAGE", "插图说明"], ["HEADING", "标题"], ["TITLE", "教材标题"], ["LIST_ITEM", "列表项"], ["TABLE", "表格"], ["FORMULA", "公式"], ["CAPTION", "图注"]].map(([value, title]) => <option key={value} value={value}>{title}</option>)}</select></label>
    {(blockType === "HEADING" || blockType === "TITLE") && <label>标题层级<select value={headingLevel} onChange={event => setHeadingLevel(Number(event.target.value))}>{[0, 1, 2, 3, 4, 5, 6, 7, 8].map(level => <option key={level} value={level}>{level} 级标题</option>)}</select></label>}
    <label>所属章节<select value={sectionId} onChange={event => setSectionId(event.target.value)}><option value="">未归类</option>{(payload.sections || []).map(section => <option key={section.id} value={section.id}>{section.title}</option>)}</select></label>
    <label>{blockType === "TABLE" ? "表格内容（支持 HTML 表格）" : blockType === "FORMULA" ? "公式（LaTeX）" : "原文内容"}<textarea rows={8} required={blockType !== "IMAGE"} value={content} onChange={event => setContent(event.target.value)} /></label>
    {figures.map(figure => <label key={figure.id}>插图图注<textarea rows={2} value={captions[figure.id]} onChange={event => setCaptions(current => ({ ...current, [figure.id]: event.target.value }))} /></label>)}
    <div className={styles.formActions}><button type="button" disabled={busy} onClick={onCancel}>取消</button><button type="submit" disabled={busy || (!content.trim() && blockType !== "IMAGE")}>{busy ? "正在保存" : "确认校对并保存新版本"}</button></div>
  </form>;
}

function TextbookFigureCorrection({ payload, busy, onSubmit }: { payload: TextbookDetailPayload; busy: boolean; onSubmit: (body: unknown) => void }) {
  const figures = payload.figures || [];
  const [figureId, setFigureId] = useState(figures[0]?.id || "");
  const selected = figures.find(figure => figure.id === figureId);
  const [caption, setCaption] = useState(selected?.caption || "");
  return <details className={styles.figureCorrection}><summary>校对插图图注</summary><form className={styles.form} aria-label="校对插图图注" onSubmit={event => { event.preventDefault(); onSubmit({ changes: [], figures: [{ figureId, caption }] }); }}><label>插图<select value={figureId} onChange={event => { setFigureId(event.target.value); setCaption(figures.find(figure => figure.id === event.target.value)?.caption || ""); }}>{figures.map((figure, index) => <option key={figure.id} value={figure.id}>{figure.caption || `插图 ${index + 1}`}</option>)}</select></label><label>图注内容<textarea rows={3} value={caption} onChange={event => setCaption(event.target.value)} /></label><div className={styles.formActions}><button type="submit" disabled={busy || !selected || caption === (selected.caption || "")}>保存图注新版本</button></div></form></details>;
}
