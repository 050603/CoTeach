import { lazy, Suspense, useState } from "react";
import { AlignLeft, ArrowUpRight, Check, Copy, Download, Eye, FileText, Globe, Link2, PencilLine, Upload } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { copyTextToClipboard } from "@/lib/browser/copy-text";
import { browserAppUrl } from "@/lib/browser/campus-path";
import styles from "./resource-panel.module.css";

const PdfReader = lazy(() => import("@/components/classroom/simple-stage-resources")
  .then(({ StudentPdfResourceViewer }) => ({ default: StudentPdfResourceViewer })));

export type ResourceDraft = {
  resourceKind: "link" | "file" | "text";
  title: string;
  content: string;
  url: string;
  file: File | null;
  fileId: string;
  fileName: string;
  fileSize: string;
};

export type Preview = {
  title: string;
  url?: string;
  content?: string;
  file?: File | null;
  fileName?: string;
  fileSize?: string;
  mimeType?: string;
  edit?: () => void;
};

export function uploadId(url?: string) {
  return url?.match(/^\/api\/uploads\/([a-f0-9-]+)$/i)?.[1];
}

export function webLink(url?: string) {
  if (!url || !/^https?:\/\//i.test(url.trim())) return null;
  try {
    const link = new URL(url);
    return link.username || link.password ? null : link;
  } catch {
    return null;
  }
}

export function pdfError(file: File) {
  if (file.type !== "application/pdf" || !/\.pdf$/i.test(file.name)) return "请选择 PDF 文档。";
  if (file.size > 50 * 1024 * 1024) return "单个 PDF 文件不能超过 50 MiB。";
  if (!file.size) return "文件为空，请重新选择。";
}

export function displaySize(file: File) {
  return file.size < 1024 * 1024 ? `${Math.max(1, Math.round(file.size / 1024))} KB` : `${(file.size / (1024 * 1024)).toFixed(1)} MB`;
}

export function resourceSummary(resource: Preview) {
  if (resource.file || uploadId(resource.url)) {
    const label = resource.mimeType && resource.mimeType !== "application/pdf" ? "文件" : "PDF";
    return [label, resource.fileSize].filter(Boolean).join(" · ");
  }
  if (resource.url) return webLink(resource.url)?.host || "链接不可用";
  return "文字资料";
}

export function draftPreview(draft: ResourceDraft): Preview | null {
  const { title, content, file, fileId, fileName, fileSize, resourceKind, url } = draft;
  if (resourceKind === "text") return content.trim() ? { title, content } : null;
  if (resourceKind === "link") return webLink(url) ? { title, content, url } : null;
  const path = `/api/uploads/${fileId}`;
  return file || uploadId(path) ? { title, content, file, fileName, fileSize, url: file ? undefined : path } : null;
}

const choices = [
  ["file", "PDF 文件", FileText], ["link", "链接", Link2], ["text", "文字", AlignLeft],
] as const;

export function ResourceFields({ draft, update }: {
  draft: ResourceDraft;
  update: (patch: Partial<ResourceDraft>) => void;
}) {
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const { resourceKind, fileName, fileSize } = draft;
  const text = resourceKind === "text";
  function selectFile(files: FileList) {
    if (!files.length) return;
    const file = files[0];
    const issue = files.length > 1 ? "一次只能添加一个 PDF 文件。" : pdfError(file);
    setError(issue ?? "");
    if (issue) return;
    const title = !draft.title.trim() || draft.title === fileName.replace(/\.pdf$/i, "")
      ? file.name.replace(/\.pdf$/i, "").slice(0, 160) : draft.title;
    update({ title, file, fileId: "", fileName: file.name, fileSize: displaySize(file) });
  }
  return <div className={styles.fields}>
    <div role="group" aria-label="资料来源" className={styles.choices}>
      {choices.map(([kind, label, Icon]) => <button type="button" key={kind} aria-pressed={resourceKind === kind}
        className="pbl-choice" onClick={() => { setError(""); update({ resourceKind: kind }); }}>
        <Icon size={17} aria-hidden/>{label}
      </button>)}
    </div>
    {resourceKind === "file" && <div>
      <label className={styles.upload} data-pbl-focus-surface="" data-dragging={dragging}
        onDragOver={event => { event.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={event => { event.preventDefault(); setDragging(false); selectFile(event.dataTransfer.files); }}>
        {fileName ? <FileText size={24}/> : <Upload size={22}/>}
        <span><strong>{fileName || "选择或拖入 PDF 文件"}</strong>
          <small>{fileName ? fileSize : "单个文件不超过 50 MiB"}</small></span>
        {fileName && <span>更换文件</span>}
        <input className="sr-only" type="file" accept="application/pdf,.pdf" aria-label="上传 PDF 文档"
          onChange={event => { if (event.target.files) selectFile(event.target.files); event.target.value = ""; }}/>
      </label>
      {error && <p className={styles.error} role="alert">{error}</p>}
    </div>}
    {resourceKind === "link" && <label>资料链接
      <input required type="url" placeholder="https://" value={draft.url} onChange={event => update({ url: event.target.value })}/>
    </label>}
    <label>资料标题
      <input required aria-label="标题" value={draft.title} maxLength={160} onChange={event => update({ title: event.target.value })}
        placeholder="例如：校园植物观察指南"/>
    </label>
    <label>{text ? "资料正文" : <>阅读说明 <small>选填</small></>}
      <textarea required={text} rows={text ? 6 : 3} value={draft.content} maxLength={20000}
        placeholder={text ? "输入或粘贴要分享的文字" : "例如：课前阅读第 2 页，标出需要记录的观察指标。"}
        onChange={event => update({ content: event.target.value })}/>
    </label>
  </div>;
}

function LinkDetails({ link }: { link: URL }) {
  const [feedback, setFeedback] = useState("");
  return <div className={styles.link}>
    <strong><Globe size={18}/>{link.host}</strong>
    <p>{link.href}</p>
    <div>
      <button type="button" className="pbl-dialog-secondary" onClick={async () => {
        try { await copyTextToClipboard(link.href); setFeedback("已复制"); }
        catch { setFeedback("复制失败，请手动复制上方链接。"); }
      }}>{feedback === "已复制" ? <Check size={16}/> : <Copy size={16}/>}{feedback === "已复制" ? feedback : "复制链接"}</button>
      <a className="pbl-dialog-primary" href={link.href} target="_blank" rel="noopener noreferrer">打开链接<ArrowUpRight size={16}/></a>
    </div>
    <span role="status" className={feedback === "已复制" ? "sr-only" : styles.error}>{feedback}</span>
  </div>;
}

export function ResourcePreview({ resource, close }: { resource: Preview; close: () => void }) {
  const { title, file, url, content, fileName, edit } = resource;
  const source = uploadId(url) ? url : undefined;
  const pdf = (file || source) && (!resource.mimeType || resource.mimeType === "application/pdf");
  const link = webLink(url);
  const name = title.trim() || fileName || link?.host || "文字资料";
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className={`pbl-platform-theme pbl-platform-dialog ${styles.preview}`} data-pdf={Boolean(pdf)}>
      <DialogHeader className={styles.heading}>
        <DialogDescription><Eye size={15}/>资料预览 · {link ? "外部链接" : resourceSummary(resource)}</DialogDescription>
        <DialogTitle>{name}</DialogTitle>
      </DialogHeader>
      <div className={styles.reading}>
        {content?.trim() && <p className={styles.content}>{content}</p>}
        {link && <LinkDetails link={link}/>}
        {pdf && <div className={styles.reader} role="region" aria-label="PDF 阅读区域">
          <Suspense fallback={<p role="status">正在打开 PDF…</p>}>
            <PdfReader url={source ?? ""} localFile={file ?? undefined} title={fileName || name}/>
          </Suspense>
        </div>}
        {source && !pdf && <p>该文件暂不支持在线预览，可下载后查看。</p>}
        {!file && !source && !link && (url || !content?.trim()) && <p role="status">{url ? "资料地址无效，请检查链接。" : "这份资料还没有内容。"}</p>}
      </div>
      {(edit || (source && !file)) && <div className={styles.actions}>
        {edit && <button type="button" className="pbl-dialog-secondary" onClick={() => { close(); edit(); }}><PencilLine size={16}/>编辑资料</button>}
        {source && !file && <a className="pbl-dialog-primary" href={browserAppUrl(`${source}?download=1`)} download={fileName || true}><Download size={16}/>下载文件</a>}
      </div>}
    </DialogContent>
  </Dialog>;
}
