"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ArrowUp, Upload } from "lucide-react";
import type { AssignmentFileInfo } from "@/lib/assignments/contract";
import styles from "./fields.module.css";

type Scope = { role: "teacher"; offeringId: string } | { role: "student"; activityId: string; fieldId: string };

export function formatFileSize(size: number) {
  if (size < 1024) return `${size} B`;
  if (size < 1048576) return `${Math.ceil(size / 1024)} KiB`;
  return `${(size / 1048576).toFixed(1)} MiB`;
}

export function validateFiles(files: File[], count: number, maxMiB: number, extensions: string[]) {
  if (files.length > count) return `本次最多可上传 ${count} 个文件。`;
  for (const file of files) {
    const extension = file.name.split(".").pop()?.toLowerCase();
    if (!file.name.includes(".") || !extension || !extensions.includes(extension)) return `“${file.name}”的格式不符合要求。`;
    if (!file.size) return `“${file.name}”是空文件，请重新选择。`;
    if (file.size > maxMiB * 1048576) return `“${file.name}”超过单个文件 ${maxMiB} MiB 的限制。`;
  }
  return "";
}

function postFile(request: XMLHttpRequest, scope: Scope, file: File, progress: (percent: number) => void) {
  return new Promise<AssignmentFileInfo>((resolve, reject) => {
    request.open("POST", `/api/platform/assignment-files?${new URLSearchParams({ ...scope, name: file.name })}`);
    request.responseType = "json";
    request.upload.onprogress = event => {
      if (event.lengthComputable) progress(Math.round(event.loaded * 100 / event.total));
    };
    request.onload = () => {
      if (request.status >= 200 && request.status < 300 && request.response?.file?.id) resolve(request.response.file);
      else reject(new Error(request.response?.message ?? (request.status === 413 ? "文件过大，请换用较小的文件。" : "文件上传失败，请重试。")));
    };
    request.onerror = () => reject(new Error("网络异常，文件上传失败。"));
    request.onabort = () => reject(new Error("上传已取消。"));
    request.send(file);
  });
}

export function AssignmentUpload({ label, scope, extensions, count, maxMiB, disabled, onFiles, onPending, dropHint }: {
  label: string; scope: Scope; extensions: string[]; count: number; maxMiB: number; disabled?: boolean;
  dropHint?: string;
  onFiles: (files: AssignmentFileInfo[]) => void; onPending: (pending: boolean) => void;
}) {
  const request = useRef<XMLHttpRequest | null>(null);
  const [progress, setProgress] = useState("");
  const [percent, setPercent] = useState(0);
  const [dragging, setDragging] = useState(false);
  const hintId = useId();
  const [failure, setFailure] = useState<{ message: string; remaining: File[] } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => () => {
    const xhr = request.current;
    request.current = null;
    xhr?.abort();
  }, []);

  async function upload(files: File[]) {
    if (!files.length || request.current || disabled) return;
    if (count < 1) return;
    const message = validateFiles(files, count, maxMiB, extensions);
    if (message) {
      setFailure({ message, remaining: [] });
      return;
    }
    setFailure(null);
    onPending(true);
    const complete: AssignmentFileInfo[] = [];
    for (const file of files) {
      const xhr = new XMLHttpRequest();
      request.current = xhr;
      const report = (value: number) => {
        setPercent(value);
        setProgress(`${file.name} · ${value === 100 ? "正在确认上传…" : `上传中 ${value}%`}`);
      };
      report(0);
      try {
        complete.push(await postFile(xhr, scope, file, report));
      } catch (error) {
        if (request.current !== xhr) return;
        if (error instanceof Error && error.message === "上传已取消。") {
          setFailure(null);
        } else {
          setFailure({ message: error instanceof Error ? error.message : "上传失败，请重试。", remaining: files.slice(complete.length) });
        }
        break;
      }
      if (request.current !== xhr) return;
    }
    if (complete.length) onFiles(complete);
    request.current = null;
    setProgress("");
    onPending(false);
  }

  return <div className="min-w-0">
    <input ref={input} hidden type="file" multiple={count > 1} aria-label={label} disabled={disabled || Boolean(progress) || count < 1}
      accept={extensions.map(extension => `.${extension}`).join(",")} onChange={event => {
        const files = Array.from(event.target.files ?? []);
        event.target.value = "";
        void upload(files);
      }} />
    <div onDragOver={event => {
        if (!dropHint || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        const allowed = !disabled && !progress && count > 0;
        event.dataTransfer.dropEffect = allowed ? "copy" : "none";
        setDragging(allowed);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={event => {
        if (!dropHint) return;
        event.preventDefault();
        setDragging(false);
        void upload(Array.from(event.dataTransfer.files));
      }}>
      {progress ? <div className={styles.progress}>
        <span role="status">{progress}</span>
        <button type="button" onClick={() => request.current?.abort()}>取消上传</button>
        <progress aria-label="文件上传进度" value={percent} max={100} />
      </div> : dropHint ? <button type="button" className={styles.drop} data-dragging={dragging}
        aria-label={label} aria-describedby={hintId} disabled={disabled || count < 1} onClick={() => input.current?.click()}>
        <span className={styles.sheets} aria-hidden="true"><span><ArrowUp size={20} strokeWidth={2.4} /></span></span>
        <span className={styles.dropAction}>{dragging ? "松开以上传文件" : <><strong>点击选择文件</strong><span>，或拖放到这里</span></>}</span>
        <span id={hintId} className={styles.limits}>{dropHint}</span>
      </button> : <button type="button" disabled={disabled || count < 1} onClick={() => input.current?.click()}
        className={styles.add}>
        <Upload size={16} aria-hidden="true" />{label}
      </button>}
    </div>
    {failure && <div role="alert" className="mt-1 flex flex-wrap items-center gap-x-3 text-sm text-[var(--pbl-danger)] [overflow-wrap:anywhere]">
      <span>{failure.message}</span>
      {failure.remaining.length > 0 && <button type="button" disabled={disabled} className="min-h-11 underline" onClick={() => void upload(failure.remaining)}>重试上传</button>}
      <button className="min-h-11 underline" type="button" onClick={() => setFailure(null)}>关闭</button>
    </div>}
  </div>;
}
