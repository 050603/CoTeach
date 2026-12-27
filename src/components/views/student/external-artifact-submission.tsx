"use client";

import { useMemo, useState } from "react";
import { uploadMultipartWithReceipt } from '@/lib/browser/upload-request';
import { UploadProgress } from "@/components/upload-progress";
import { uploadProgressLabel } from '@/lib/browser/upload-transport';
import { CheckCircle2, Download, FileArchive, FileAudio2, FileImage, FileText, FileUp, FileVideo2, LoaderCircle, UploadCloud } from "lucide-react";
import { Pill } from "@/components/ui";
import type { Course, ProjectPdfVersion } from "@/lib/session/types";
import { CollaborationDialog } from "./collaboration-dialog";

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
const ACCEPT = [
  ".pdf", ".doc", ".docx", ".pptx", ".xlsx", ".zip", ".rar", ".7z",
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".mp4", ".mov", ".webm",
  ".mp3", ".wav", ".m4a", ".ogg", ".txt", ".md", ".csv", ".json", ".xml",
  ".yaml", ".yml", ".sql", ".py", ".js", ".jsx", ".ts", ".tsx", ".html",
  ".css", ".java", ".c", ".cpp", ".h",
].join(",");

type UploadMessage = { tone: "ok" | "error"; text: string };

function formatBytes(size?: number): string {
  if (!size || size <= 0) return "大小未知";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  return `${(size / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function fileKind(name: string): "pdf" | "word" | "image" | "video" | "audio" | "archive" | "file" {
  const lower = name.toLocaleLowerCase();
  if (lower.endsWith(".pdf")) return "pdf";
  if (lower.endsWith(".doc") || lower.endsWith(".docx")) return "word";
  if (/\.(png|jpe?g|webp|gif)$/.test(lower)) return "image";
  if (/\.(mp4|mov|webm)$/.test(lower)) return "video";
  if (/\.(mp3|wav|m4a|ogg)$/.test(lower)) return "audio";
  if (/\.(zip|rar|7z)$/.test(lower)) return "archive";
  return "file";
}

function FileKindIcon({ name }: { name: string }) {
  const kind = fileKind(name);
  if (kind === "image") return <FileImage size={16} />;
  if (kind === "video") return <FileVideo2 size={16} />;
  if (kind === "audio") return <FileAudio2 size={16} />;
  if (kind === "archive") return <FileArchive size={16} />;
  return <FileText size={16} />;
}

function canOpen(name: string): boolean {
  const kind = fileKind(name);
  return kind === "pdf" || kind === "word";
}

function versionTime(version: ProjectPdfVersion): string {
  const date = new Date(version.submittedAt || version.createdAt);
  return Number.isNaN(date.getTime()) ? "时间未知" : date.toLocaleString("zh-CN");
}

export function ExternalArtifactSubmission({ course, studentId }: { course: Course; studentId: string }) {
  const [uploadName, setUploadName] = useState("");
  const busy = Boolean(uploadName);
  const [uploadProgress, setUploadProgress] = useState<number>();
  const [message, setMessage] = useState<UploadMessage>();
  const [localVersions, setLocalVersions] = useState<ProjectPdfVersion[]>([]);
  const versions = useMemo(() => {
    const byId = new Map<string, ProjectPdfVersion>();
    [...localVersions, ...(course.projectPdfVersions ?? [])]
      .filter((version) => version.stageKey === "make" && version.studentId === studentId)
      .forEach((version) => byId.set(version.id, version));
    return [...byId.values()].sort((left, right) => right.sequence - left.sequence);
  }, [course.projectPdfVersions, localVersions, studentId]);

  async function submit(file: File) {
    const extension = file.name.toLocaleLowerCase().match(/\.[^.]+$/)?.[0] ?? "";
    if (!ACCEPT.split(",").includes(extension)) {
      setMessage({ tone: "error", text: "暂不支持该格式，请选择 PDF、Word、PPTX、表格、图片、音视频、压缩包、代码或文本文件。" });
      return;
    }
    if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
      setMessage({ tone: "error", text: "文件不能为空且不能超过 100 MiB。" });
      return;
    }
    setUploadName(file.name);
    setUploadProgress(undefined);
    setMessage(undefined);
    try {
      const body = new FormData();
      body.set("file", file);
      body.set("title", file.name);
      const response = await uploadMultipartWithReceipt(`local-artifact:${course.id}`, file, body, {
        endpoint: `/api/courses/${encodeURIComponent(course.id)}/showcase/artifacts/pdf`, requestIdField: 'requestId', receiptShape: 'artifact', onProgress: setUploadProgress,
      });
      const payload = await response.json().catch(() => ({})) as {
        message?: string;
        versionId?: string;
        sequence?: number;
        submittedAt?: string;
        uploadId?: string;
        kind?: "pdf" | "file";
        mimeType?: string;
        requestId?: string;
      };
      if (!response.ok || !payload.versionId || !payload.uploadId || !payload.sequence) {
        throw new Error(payload.message ?? `提交失败（${response.status}）`);
      }
      const submittedAt = payload.submittedAt ?? new Date().toISOString();
      setLocalVersions((current) => [...current, {
        id: payload.versionId!,
        courseId: course.id,
        studentId: studentId ?? "",
        stageKey: "make",
        sequence: payload.sequence!,
        title: file.name,
        uploadId: payload.uploadId!,
        kind: payload.kind ?? "file",
        presentationPreview: extension === ".pptx" ? "pending" : undefined,
        mimeType: payload.mimeType,
        size: file.size,
        status: "submitted",
        requestId: payload.requestId,
        submittedAt,
        createdAt: submittedAt,
      }]);
      setMessage({ tone: "ok", text: `本地成果已保存为第 ${payload.sequence} 个版本，教师可以收集和下载。` });
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "成果提交失败，请稍后重试。" });
    } finally {
      setUploadName("");
    }
  }

  return (
    <CollaborationDialog
      light
      title="提交本地成果"
      trigger={
        <button data-pbl-control-feedback="action" className="inline-flex min-h-11 items-center justify-center gap-2 rounded-[var(--radius-sm)] bg-[var(--pbl-teacher)] px-3.5 text-[13px] font-semibold text-white transition hover:bg-[var(--pbl-teacher-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--pbl-student)]" type="button">
          {busy ? <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" size={14} /> : <UploadCloud aria-hidden="true" size={14} />}
          {busy ? uploadProgressLabel(uploadProgress) : "提交本地成果"}
        </button>
      }
    >
      <div className="flex flex-col items-start gap-4">
        <div>
          <p className="text-sm leading-6 text-[var(--pbl-text-muted)]">PPT、视频、代码、设计稿等成果可继续在本机制作，完成一个阶段就上传一个独立版本，已上传的版本会保留。</p>
          <p className="mt-2 text-xs leading-6 text-[var(--pbl-text-muted)]">支持 PDF、Word、PPTX、表格、图片、音视频、压缩包、代码和文本文件；单个文件不超过 100 MiB。</p>
        </div>
        {busy ? <UploadProgress name={uploadName} percent={uploadProgress} /> : <label data-pbl-control-feedback="action" data-pbl-focus-surface className="inline-flex h-11 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-[var(--radius-sm)] bg-[var(--pbl-student)] px-4 text-sm font-semibold text-white transition hover:bg-[var(--pbl-student-hover)] has-[:disabled]:cursor-wait has-[:disabled]:opacity-60">
          <FileUp size={16} />选择文件上传
          <input accept={ACCEPT} className="sr-only" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void submit(file); }} type="file" />
        </label>}
      </div>

      {message ? (
        <div className="mt-3 flex items-center gap-2 text-sm" role={message.tone === "error" ? "alert" : "status"}>
          <Pill tone={message.tone === "ok" ? "green" : "red"}>{message.tone === "ok" ? <CheckCircle2 size={13} /> : <FileUp size={13} />}{message.tone === "ok" ? "已保存" : "提交失败"}</Pill>
          <span className={message.tone === "ok" ? "text-emerald-700" : "text-rose-700"}>{message.text}</span>
        </div>
      ) : null}

      {versions.length ? (
        <div className="mt-4 border-t border-[var(--pbl-student-border)]/60 pt-4">
          <div className="flex items-center justify-between gap-3"><h3 className="text-sm font-bold text-[var(--pbl-text-strong)]">已上传成果版本</h3><span className="text-xs text-[var(--pbl-text-muted)]">共 {versions.length} 个版本</span></div>
          <ul className="mt-2 space-y-2">
            {versions.map((version) => {
              const ready = version.presentationPreview === "ready";
              const openable = ready || canOpen(version.title);
              const previewUrl = `/api/courses/${encodeURIComponent(course.id)}/showcase/artifacts/${encodeURIComponent(version.id)}?preview=1`;
              const fileUrl = `/api/uploads/${encodeURIComponent(version.uploadId)}`;
              return (
                <li className="flex flex-col gap-2 rounded-xl border border-[var(--pbl-border)] bg-white px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between" key={version.id}>
                  <div className="flex min-w-0 items-center gap-2"><span className="grid size-8 shrink-0 place-items-center rounded-lg bg-stone-100 text-stone-600"><FileKindIcon name={version.title} /></span><div className="min-w-0"><p className="truncate text-xs font-semibold text-stone-900">第 {version.sequence} 版 · {version.title}</p><p className="mt-0.5 text-[10px] text-stone-500">{version.mimeType || "成果文件"} · {formatBytes(version.size)} · {versionTime(version)}</p></div></div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2 pl-10 sm:pl-0"><span className="text-[10px] text-stone-500">{openable ? "可打开查看" : version.presentationPreview === "pending" ? "正在生成预览" : "暂不支持在线预览"}</span>{openable ? <a className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-[var(--pbl-student-border)] px-2.5 text-xs font-semibold text-[var(--pbl-student)] hover:bg-[var(--pbl-student-soft)]" href={ready ? previewUrl : fileUrl} rel="noreferrer" target="_blank">打开</a> : null}<a className="inline-flex min-h-11 items-center gap-1 rounded-lg bg-[var(--pbl-student)] px-2.5 text-xs font-semibold text-white hover:bg-[var(--pbl-student-hover)]" download href={`${fileUrl}?download=1`}><Download size={13} />下载</a></div>
                </li>
              );
            })}
          </ul>
        </div>
      ) : (
        <div className="mt-4 rounded-xl border border-dashed border-[var(--pbl-student-border)] bg-white/70 px-4 py-5 text-center text-xs text-[var(--pbl-text-muted)]">完成本机成果的阶段性版本后，在这里上传；协作稿和 AI 对话不会因上传失败而丢失。</div>
      )}
    </CollaborationDialog>
  );
}
