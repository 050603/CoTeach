"use client";

import dynamic from "next/dynamic";
import { browserAppUrl } from "@/lib/browser/campus-path";
import { useEffect, useState } from "react";
import { RichDocumentPreview } from "@/components/teacher/rich-document-preview";
import type { ProjectGradeArtifact } from "@/lib/evaluation/project-grade-contract";
import { useGradingRead } from "./grading-api";
import styles from "./grading.module.css";

const PdfViewer = dynamic(() => import("@/components/classroom/simple-stage-resources").then(module => module.StudentPdfResourceViewer), {
  loading: () => <p role="status">正在打开 PDF…</p>,
});
const DocxViewer = dynamic(() => import("./word-preview").then(module => module.WordPreview), {
  loading: () => <p role="status">正在打开 Word 文档…</p>,
});
const ready = () => {};

function TextPreview({ url }: { url: string }) {
  const [content, setContent] = useState<string | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void fetch(url, { headers: { "X-OpenPBL-Role": "teacher", Range: "bytes=0-262144" }, signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error("无法读取文件，请重试或下载原件。");
        const text = await response.text();
        const total = Number(response.headers.get("content-range")?.split("/")[1]);
        if (!controller.signal.aborted) setContent(total > 262145 ? text + "\n…（仅显示前 256 KiB，下载可查看全文）" : text);
      }).catch(reason => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [url]);
  if (error) return <p role="alert" className={styles.error}>{error}</p>;
  return content === null ? <p role="status">正在读取文件…</p> : <pre className={styles.source}>{content}</pre>;
}

function PresentationPreview({ url, title }: { url: string; title: string }) {
  const { data, error, retry } = useGradingRead<{ previewUrl?: string; text?: string | null; message?: string }>(url);
  if (error) return <p role="alert">{error} <button type="button" className={styles.action} onClick={retry}>重试</button></p>;
  if (!data) return <p role="status">正在打开演示文稿…</p>;
  if (data.previewUrl) return <div className={styles.pdf}><PdfViewer url={browserAppUrl(data.previewUrl)} title={title} progressKey={url} onReady={ready}/></div>;
  return <><h3>幻灯片文字</h3>{data.text ? <pre className={styles.source}>{data.text}</pre> : <p>{data.message}</p>}</>;
}

export function SubmissionPreview({ artifact, previewEndpoint }: { artifact: ProjectGradeArtifact; previewEndpoint: string }) {
  const url = artifact.fileUrl && browserAppUrl(artifact.fileUrl);
  const title = artifact.fileName || artifact.title;
  const mime = artifact.mimeType?.toLowerCase() || "";
  const extension = title.toLowerCase().split(".").at(-1) || "";
  if (artifact.sourceHtml) {
    if (["DOCUMENT_ARCHIVE", "CODE_ARCHIVE", "LEGACY_DOCUMENT", "LEGACY_CODE"].includes(artifact.type)) return <RichDocumentPreview html={artifact.sourceHtml}/>;
    return <pre className={styles.source}>{artifact.sourceHtml}</pre>;
  }
  if (!url) return <p className={styles.muted}>这个版本没有可预览的正文或附件。</p>;
  if (mime === "application/pdf" || extension === "pdf") return <div className={styles.pdf}><PdfViewer url={url} title={title} progressKey={artifact.versionId} onReady={ready}/></div>;
  if (extension === "pptx") return <PresentationPreview title={title} url={`${previewEndpoint}?${new URLSearchParams({ artifactVersionId: artifact.versionId })}`}/>;
  if (extension === "docx" || mime.endsWith(".wordprocessingml.document")) return <DocxViewer url={url}/>;
  if (["jpg", "jpeg", "png", "gif", "webp"].includes(extension) || /^image\/(?:jpeg|png|gif|webp)$/.test(mime)) {
    // Signed-in uploads are served directly by the same-origin media handler.
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={url} alt={title}/>;
  }
  if (mime.startsWith("audio/") || ["mp3", "wav", "m4a", "ogg"].includes(extension)) return <audio controls preload="metadata" src={url} aria-label={title}/>;
  if (mime.startsWith("video/") || ["mp4", "mov", "webm"].includes(extension)) return <video controls preload="metadata" src={url} aria-label={title}/>;
  if (mime.startsWith("text/") || ["txt", "md", "csv", "json", "xml", "yaml", "yml", "sql", "py", "js", "jsx", "ts", "tsx", "html", "css", "java", "c", "cpp", "h"].includes(extension)) return <TextPreview url={url}/>;
  return <p className={styles.muted}>此格式请下载原件查看。</p>;
}
