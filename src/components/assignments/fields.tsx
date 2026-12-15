"use client";

import { useId, useState } from "react";
import { ArrowUpRight, Download, Eye, File, FileImage, FileText, Link2, Paperclip, Presentation, X } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { assignmentFileUrl, type AssignmentAnswers, type AssignmentField, type AssignmentFileInfo, type AssignmentMaterial } from "@/lib/assignments/contract";
import { AssignmentUpload, formatFileSize } from "./upload";
import { AssignmentFileViewer } from "./viewer";
import styles from "./fields.module.css";

const textButton = "inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm font-medium hover:underline disabled:opacity-50";
const input = "min-h-11 w-full min-w-0 rounded-lg border border-[var(--pbl-border)] bg-[var(--pbl-surface)] px-3 py-2 text-base";
type Role = "student" | "teacher";

export function AssignmentAttachment({ file, role, title, onRemove, disabled, canRegenerate = true }: {
  file: AssignmentFileInfo; role: Role; title?: string; onRemove?: () => void; disabled?: boolean; canRegenerate?: boolean;
}) {
  const [preview, setPreview] = useState(false);
  const download = assignmentFileUrl(file.id, role, true);
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  const Icon = /^pptx?$/.test(ext) ? Presentation : /^docx?$|^pdf$/.test(ext) ? FileText
    : /^(png|jpg|jpeg|gif|webp)$/.test(ext) ? FileImage : File;
  return <div className={styles.attachment}>
    <div className={styles.fileInfo}>
      <span className={styles.fileIcon} data-type={ext}><Icon size={20} aria-hidden="true" /></span>
      <div>
        <p>{title || file.name}</p>
        <small>{title && title !== file.name ? `${file.name} · ` : ""}{formatFileSize(file.size)}{file.status === "download" ? " · 仅下载" : ""}</small>
      </div>
    </div>
    <div className={styles.tools}>
      {file.status !== "download" && <button type="button" title="预览" aria-label={`预览 ${file.name}`} onClick={() => setPreview(true)}><Eye size={17} /><span>预览</span></button>}
      <a href={download} title="下载" download={file.name} aria-label={`下载 ${file.name}`}><Download size={17} /><span>下载</span></a>
      {onRemove && <button type="button" title="移除" disabled={disabled} aria-label={`移除 ${file.name}`} className={styles.remove} onClick={onRemove}><X size={17} /></button>}
    </div>
    {preview && <Dialog open onOpenChange={setPreview}>
      <DialogContent className="pbl-platform-theme min-w-0 gap-2 p-3 sm:max-w-[min(70rem,94vw)]">
        <DialogTitle className="truncate pr-10 text-base" title={file.name}>{file.name}</DialogTitle>
        <DialogDescription className="sr-only">文件预览</DialogDescription>
        <div className="h-[min(68dvh,640px)] min-h-[260px] min-w-0 overflow-hidden">
          <AssignmentFileViewer role={role} file={file} canRegenerate={canRegenerate} />
        </div>
        <a href={download} download={file.name} className={textButton}><Download size={15} />下载原件</a>
      </DialogContent>
    </Dialog>}
  </div>;
}

export function AssignmentMaterials({ materials, files, role }: { materials: AssignmentMaterial[]; files: AssignmentFileInfo[]; role: Role }) {
  if (!materials.length) return null;
  return <section className={styles.materials}>
    <h3><Paperclip size={17} aria-hidden="true" />任务材料</h3>
    {materials.map((item, index) => {
      const file = files.find(entry => entry.id === item.fileId);
      if (file) return <AssignmentAttachment file={file} title={item.title} role={role} canRegenerate={role === "teacher"} key={file.id} />;
      return item.url && /^https?:\/\//i.test(item.url) ? <a key={index} className={styles.link} href={item.url} target="_blank" rel="noopener noreferrer"><Link2 size={17} />{item.title || item.url}<ArrowUpRight size={16} /></a>
        : <p key={index} className="py-2 text-[var(--pbl-text-muted)]">{item.title} · 材料暂不可用</p>;
    })}
  </section>;
}

type FieldProps = {
  fields: AssignmentField[]; answers: AssignmentAnswers; files: AssignmentFileInfo[]; activityId: string;
  preview?: boolean; readOnly?: boolean; uploading?: string;
  onChange?: (id: string, value: string | string[], files?: AssignmentFileInfo[]) => void;
  onPending?: (fieldId: string) => void;
};

export function AssignmentFields({ fields, answers, files, activityId, preview, readOnly, uploading, onChange, onPending }: FieldProps) {
  const formId = useId();
  return <div className={styles.fields}>
    {fields.map((field, index) => {
      const value = answers[field.id];
      const list = Array.isArray(value) ? value : [];
      const text = typeof value === "string" ? value : "";
      const maxFiles = field.maxFiles ?? 1;
      const replace = maxFiles === 1 && list.length === 1;
      const editing = !readOnly && !preview;
      const hintId = `${formId}-hint-${field.id}`;
      const limits = `${field.extensions?.join("、").toUpperCase() ?? ""} · 最多 ${maxFiles} 个，每个不超过 ${field.maxMiB} MiB`;
      return <fieldset className={styles.field} key={field.id}>
        <legend>
          {fields.length > 1 && <span className={styles.ordinal}>{String(index + 1).padStart(2, "0")}</span>}
          {field.label || "未命名字段"}
          {!readOnly && <span className={styles.required} data-required={field.required}>{field.required ? "必填" : "选填"}</span>}
        </legend>
        <div className="clear-both space-y-2">
          {field.hint && <p className="whitespace-pre-wrap text-[var(--pbl-text-muted)] [overflow-wrap:anywhere]" id={hintId}>{field.hint}</p>}
          {field.type === "file" ? <>
            {!readOnly && list.length > 0 && <p className={styles.limits}>{limits}</p>}
            {list.map(id => {
              const file = files.find(item => item.id === id);
              return file ? <AssignmentAttachment key={id} file={file} role="student" disabled={Boolean(uploading)}
                onRemove={editing ? () => onChange?.(field.id, list.filter(item => item !== id)) : undefined} />
                : <p key={id}>文件暂不可用</p>;
            })}
            {readOnly && !list.length && <p>未上传</p>}
            {!readOnly && (replace || list.length < maxFiles) && <div className="text-[var(--pbl-student)]">
              <AssignmentUpload dropHint={list.length ? undefined : limits} label={replace ? "替换文件" : list.length ? "继续添加文件" : "选择文件"} scope={{ role: "student", activityId, fieldId: field.id }}
                count={replace ? 1 : maxFiles - list.length} maxMiB={field.maxMiB ?? 100} extensions={field.extensions ?? []}
                disabled={preview || Boolean(uploading && uploading !== field.id)}
                onPending={pending => onPending?.(pending ? field.id : "")}
                onFiles={added => onChange?.(field.id, [...(replace ? [] : list), ...added.map(file => file.id)], added)} />
            </div>}
          </> : readOnly ? (
            field.type === "link" && /^https?:\/\//i.test(text)
              ? <a href={text} className="inline-block min-h-11 underline [overflow-wrap:anywhere]" target="_blank" rel="noopener noreferrer">{text}</a>
              : <p className="whitespace-pre-wrap leading-7 [overflow-wrap:anywhere]">{text || list.join("、") || "未填写"}</p>
          ) : field.type === "single" || field.type === "multiple" ? <div>
            {field.options?.map((option, optionIndex) => <label className="flex min-h-11 items-center gap-2 [overflow-wrap:anywhere]" key={optionIndex}>
              <input className="size-4 shrink-0" disabled={preview} name={field.id} type={field.type === "single" ? "radio" : "checkbox"}
                checked={field.type === "single" ? text === option : list.includes(option)}
                onChange={event => onChange?.(field.id, field.type === "single" ? option : event.target.checked ? [...list, option] : list.filter(item => item !== option))} />
              {option}
            </label>)}
            {field.type === "single" && !field.required && text && <button className={textButton} type="button" onClick={() => onChange?.(field.id, "")}>清除选择</button>}
          </div> : <>
            {field.type === "long"
              ? <textarea aria-label={field.label} aria-required={field.required} aria-describedby={field.hint ? hintId : undefined} className={input} rows={5} placeholder="在这里填写内容" disabled={preview}
                  maxLength={field.maxLength ?? 30000} value={text} onChange={event => onChange?.(field.id, event.target.value)} />
              : <input aria-label={field.label} aria-required={field.required} aria-describedby={field.hint ? hintId : undefined} className={input} type={field.type === "link" ? "url" : "text"}
                  placeholder={field.type === "link" ? "https://" : "请输入" + field.label} disabled={preview} maxLength={field.type === "link" ? 2000 : field.maxLength ?? 30000}
                  value={text} onChange={event => onChange?.(field.id, event.target.value)} />}
            {field.maxLength && (field.type === "long" || text.length > field.maxLength * .8) && <p className="text-right text-xs tabular-nums text-[var(--pbl-text-muted)]">{text.length} / {field.maxLength}</p>}
          </>}
        </div>
      </fieldset>;
    })}
  </div>;
}
