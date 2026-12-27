"use client";

import { browserAppUrl } from "@/lib/browser/campus-path";
import dynamic from "next/dynamic";
import { ChevronLeft, ChevronRight, Minus, Plus, RotateCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ShowcaseViewStatePatch } from "@/components/showcase/showcase-artifact-viewer";
import { assignmentFileUrl, type AssignmentFileInfo } from "@/lib/assignments/contract";
import styles from "./viewer.module.css";

const PdfViewer = dynamic(() => import("@/components/showcase/showcase-artifact-viewer").then(m => m.PdfArtifactViewer), {
  loading: () => <div className={styles.message}>正在打开文档…</div>,
});
const loaded = () => {};
type Role = "teacher" | "student";
type Position = ShowcaseViewStatePatch & { scale?: number; scrollTop?: number; time?: number };
export type ViewerPositions = Map<string, Position>;

export function previewKind(file: AssignmentFileInfo) {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (["pdf","ppt","pptx","doc","docx"].includes(ext)) return "pdf";
  if (["png","jpg","jpeg","webp","gif"].includes(ext)) return "image";
  if (["mp4","webm","mov"].includes(ext)) return "video";
  if (["mp3","wav","m4a","ogg"].includes(ext)) return "audio";
  return "text";
}

// Bounded to the adjacent presentations in this open browser view. No persistent student-file cache.
export class AdjacentPreviews {
  private pending = new Map<string, { cancel: AbortController; bytes: Promise<ArrayBuffer | null> }>();
  prepare(files: AssignmentFileInfo[]) {
    const urls = files.filter(file => file.status === "ready" && previewKind(file) === "pdf")
      .map(file => assignmentFileUrl(file.id, "teacher"));
    for (const [url, item] of this.pending) {
      if (!urls.includes(url)) { item.cancel.abort(); this.pending.delete(url); }
    }
    for (const url of urls) {
      if (this.pending.has(url)) continue;
      const cancel = new AbortController();
      const bytes = fetch(browserAppUrl(url), { cache: "no-store", signal: cancel.signal }).then(async response => {
        const size = Number(response.headers.get("content-length"));
        if (!response.ok || !size || size > 12 * 1024 * 1024) { await response.body?.cancel(); return null; }
        return response.arrayBuffer();
      }).catch(() => null);
      this.pending.set(url, {cancel, bytes});
    }
  }
  read = async (url: string, signal: AbortSignal) => {
    const prepared = this.pending.get(url);
    this.pending.delete(url);
    // A cache miss lets PDF.js request just the visible pages, especially
    // for image-only decks larger than the prefetch budget.
    const bytes = await prepared?.bytes;
    signal.throwIfAborted();
    return bytes ?? null;
  };
}

type ViewerProps = {
  file: AssignmentFileInfo; role: Role; positions?: ViewerPositions;
  adjacent?: AdjacentPreviews; presenting?: boolean; canRegenerate?: boolean;
};
export function AssignmentFileViewer(props: ViewerProps) {
  return <FilePreview key={props.file.id} {...props}/>;
}

function FilePreview({ file, role, positions, adjacent, presenting, canRegenerate = true }: ViewerProps) {
  const url = assignmentFileUrl(file.id, role);
  const [localPositions] = useState<ViewerPositions>(() => new Map());
  const memory = positions ?? localPositions;
  const [saved] = useState(() => memory.get(file.id) ?? {});
  const [scale, setScale] = useState(saved.scale ?? 1);
  const [displayMode, setMode] = useState(saved.displayMode ?? (/\.pptx?$/i.test(file.name) ? "slides" : "continuous"));
  const [page, setPage] = useState(saved.page ?? 1);
  const [count, setCount] = useState(0);
  const [info, setInfo] = useState<AssignmentFileInfo>();
  const [retry, setRetry] = useState(0);
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const status = file.status === "ready" ? file : info ?? file;
  const kind = previewKind(file);
  const slides = kind === "pdf" && displayMode === "slides";
  const remember = useCallback((patch: Position) => {
    memory.set(file.id, {...memory.get(file.id), ...patch});
  }, [file.id, memory]);
  const go = useCallback((target: number) => {
    if (count && Number.isInteger(target)) {
      const next = Math.max(1, Math.min(count, target));
      setPage(next);
      remember({page: next, pageOffset: 0, scrollRatio: undefined});
    }
  }, [count, remember]);

  useEffect(() => {
    if (status.status !== "pending") return;
    const controller = new AbortController();
    let timer: number;
    async function check() {
      try {
        const response = await fetch(url + "&info=1", {signal: controller.signal, cache: "no-store"});
        if (!response.ok) throw new Error();
        const result = await response.json() as { file: AssignmentFileInfo };
        if (controller.signal.aborted) return;
        setInfo(result.file);
        if (result.file.status !== "pending") return;
      } catch { if (controller.signal.aborted) return; }
      timer = window.setTimeout(check, 3000);
    }
    timer = window.setTimeout(check, 1600);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [status.status, url]);
  useEffect(() => {
    if (!slides || !count) return;
    function keyboard(event: KeyboardEvent) {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
        || (event.target instanceof Element && event.target.closest("input,select,textarea,[contenteditable=true],video,audio"))
        || document.querySelector('[role="dialog"]') && !(event.target instanceof Element && event.target.closest('[role="dialog"]'))) return;
      const next = ["ArrowRight","ArrowDown","PageDown"].includes(event.key);
      if (next || ["ArrowLeft","ArrowUp","PageUp"].includes(event.key)) {
        event.preventDefault(); go(page + (next ? 1 : -1));
      }
    }
    window.addEventListener("keydown", keyboard);
    return () => window.removeEventListener("keydown", keyboard);
  }, [slides, count, go, page]);

  function reload() { setFailure(""); setRetry(n => n + 1); }
  async function reconvert() {
    setBusy(true); setFailure("");
    try {
      const response = await fetch(url, {method:"POST"});
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "重试失败，请稍后再试。");
      setInfo(data.file ?? {...file, status:"pending"});
    } catch (error) { setFailure(error instanceof Error ? error.message : "重试失败"); }
    finally { setBusy(false); }
  }
  if (status.status === "download") return <div className={styles.message}>此文件暂不支持在线预览。</div>;
  if (status.status === "pending") return <div className={styles.message} role="status">正在准备预览…</div>;
  if (status.status === "failed") return <div className={styles.message} role="alert">
    {failure || "预览生成失败，原文件已保存。"}
    {!presenting && canRegenerate && <button type="button" onClick={reconvert} disabled={busy}><RotateCw size={16}/>重新生成预览</button>}
  </div>;
  const mediaError = () => setFailure("浏览器无法打开这个文件。");
  function zoom(next: number) { setScale(next); remember({scale:next}); }
  function toggleMode() {
    const next = slides ? "continuous" : "slides";
    const position = memory.get(file.id);
    setPage(position?.page ?? page); setMode(next);
    remember({displayMode:next});
  }
  return <div className={styles.viewer} data-presenting={presenting} data-slides={slides} style={{"--zoom": scale * 100 + "%"} as React.CSSProperties}>
    <div className={styles.content} key={retry}>
      {failure ? <div role="alert" className={styles.message}>{failure}<button type="button" onClick={reload}>重新打开</button></div> :
        kind === "pdf" ? <PdfViewer contentUrl={url} mode="self" canScroll follow={false} displayMode={displayMode}
          scale={scale} onLoadStateChange={loaded} onRetry={reload} initialViewState={memory.get(file.id) ?? saved}
          onViewStateChange={remember} localControls={{ page, onPageCount:setCount, readBytes:adjacent?.read }}/> :
        kind === "image" ? <div className={styles.image}>
          {/* Authenticated original images are streamed from the assignment endpoint. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={browserAppUrl(url)} alt={presenting ? "作品图片" : file.name} onError={mediaError} style={{width:scale * 100 + "%", height:scale * 100 + "%"}}/>
        </div> :
        kind === "video" || kind === "audio" ? <MediaViewer kind={kind} url={url} title={presenting ? "作品媒体" : file.name} time={saved.time} remember={remember} onError={mediaError}/> :
        <TextFile url={url} remember={remember} top={saved.scrollTop} scale={scale} onRetry={reload}/>}
      {presenting && slides && count > 1 && <>
        <button type="button" className={styles.pageTurn} data-page-turn="left" aria-label="左侧上一页"
          disabled={page <= 1} onClick={()=>go(page - 1)}><ChevronLeft size={24} strokeWidth={1.5}/></button>
        <button type="button" className={styles.pageTurn} data-page-turn="right" aria-label="右侧下一页"
          disabled={page >= count} onClick={()=>go(page + 1)}><ChevronRight size={24} strokeWidth={1.5}/></button>
      </>}
    </div>
    {kind !== "video" && kind !== "audio" && <div className={styles.controls} data-viewer-tools="">
      {slides && <div className={styles.group}>
        <button type="button" aria-label="上一页" disabled={page <= 1} onClick={() => go(page - 1)}><ChevronLeft size={18}/></button>
        <input aria-label="跳转页码" inputMode="numeric" key={page} defaultValue={page}
          onFocus={event => event.currentTarget.select()} onKeyDown={event => {if (event.key === "Enter") event.currentTarget.blur();}}
          onBlur={event => {go(Number(event.target.value)); event.target.value = String(page);}}/>
        <span> / {count || "…"}</span>
        <button type="button" aria-label="下一页" disabled={!count || page >= count} onClick={() => go(page + 1)}><ChevronRight size={18}/></button>
      </div>}
      {kind === "pdf" && <button type="button" onClick={toggleMode}>{slides ? "连续阅读" : "逐页放映"}</button>}
      <div className={styles.group}>
        <button type="button" disabled={scale <= .5} aria-label="缩小" onClick={() => zoom(scale - .25)}><Minus size={16}/></button>
        <button type="button" aria-label="重置缩放" onClick={() => zoom(1)}>{Math.round(scale * 100)}%</button>
        <button type="button" disabled={scale >= 2} aria-label="放大" onClick={() => zoom(scale + .25)}><Plus size={16}/></button>
      </div>
    </div>}
  </div>;
}

function MediaViewer({kind: Media, url, title, time, remember, onError}: {
  kind: "video" | "audio"; url: string; title: string; time?: number; remember: (patch: Position) => void; onError: () => void;
}) {
  return <Media controls preload="metadata" src={browserAppUrl(url)} aria-label={title} onError={onError}
    onLoadedMetadata={e => {if (time) e.currentTarget.currentTime = time;}}
    onTimeUpdate={e => remember({time:e.currentTarget.currentTime})}/>;
}

function TextFile({url, remember, top, scale, onRetry}: {
  url:string; remember:(patch: Position) => void; top?:number; scale:number; onRetry:()=>void;
}) {
  const [text, setText] = useState<string>();
  const [failed, setFailed] = useState(false);
  const container = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(url, { signal:controller.signal, headers:{Range:"bytes=0-1048575"} }).then(async response => {
      if (!response.ok) throw new Error();
      const value = await response.text();
      if (!controller.signal.aborted) setText(value + (Number(response.headers.get("content-range")?.split("/")[1]) > 1048576 ? "\n…仅预览前 1 MiB" : ""));
    }).catch(() => {if (!controller.signal.aborted) setFailed(true);});
    return () => controller.abort();
  }, [url]);
  useEffect(() => {if (container.current && top) container.current.scrollTop = top;}, [text, top]);
  if (failed) return <div className={styles.message}>读取失败<button type="button" onClick={onRetry}>重试</button></div>;
  if (text === undefined) return <div className={styles.message}>正在读取文本…</div>;
  return <pre ref={container} style={{fontSize:scale + "em"}} onScroll={event => remember({scrollTop:event.currentTarget.scrollTop})}>{text}</pre>;
}
