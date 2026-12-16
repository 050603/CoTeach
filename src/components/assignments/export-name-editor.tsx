"use client";

import { useRef } from "react";
import type { AssignmentField } from "@/lib/assignments/contract";
import { defaultExportName, exportFields, exportFileName, exportNameError } from "@/lib/assignments/export-name";
import { editControl } from "./editor-fields";

export function ExportNameEditor({ value = defaultExportName, title, field, onChange }: {
  value?: string; title: string; field: AssignmentField; onChange: (value: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const error = exportNameError(value);
  const example = error ? "" : exportFileName(value.trim(), {
    学号: "20260001", 姓名: "张同学", 作业名称: title.trim() || "观察报告",
    提交项: field.label.trim() || "作品文件", 原文件名: "作品." + (field.extensions?.[0] ?? "pdf"),
  });
  function insert(token: string) {
    const el = input.current;
    if (!el) return;
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? start;
    const next = value.slice(0, start) + token + value.slice(end);
    if (next.length > el.maxLength) return;
    onChange(next);
    el.focus();
    requestAnimationFrame(() => el.setSelectionRange(start + token.length, start + token.length));
  }
  const button = "min-h-11 rounded-lg px-2 text-sm text-[var(--pbl-teacher)] enabled:hover:bg-[var(--pbl-teacher-soft)]";
  return <div className="min-w-0 border-t border-[var(--pbl-border)] pt-4">
    <div className="flex min-h-11 items-center justify-between gap-2">
      <label htmlFor="export-name" className="font-medium">导出文件名</label>
      {value !== defaultExportName && <button type="button" className={button} onClick={() => onChange(defaultExportName)}>恢复默认</button>}
    </div>
    <input id="export-name" ref={input} className={editControl} value={value} maxLength={160}
      aria-invalid={Boolean(error)} aria-describedby="export-help export-preview" onChange={e => onChange(e.target.value)} />
    <div className="-mx-2 flex flex-wrap items-center gap-x-1">
      {exportFields.map(key => <button type="button" key={key} className={button} aria-label={"插入" + key}
        onClick={() => insert("{" + key + "}")}>{key}</button>)}
    </div>
    <p id="export-preview" aria-live="polite" className={error ? "text-[var(--pbl-danger)]" : "font-medium [overflow-wrap:anywhere]"}>
      {error || "示例　" + example}
    </p>
    <p id="export-help" className="mt-1 text-xs leading-5 text-[var(--pbl-text-muted)]">
      点击插入字段，可直接修改顺序和分隔符。学号取自用户名。导出时保留扩展名，重名自动加序号。
    </p>
  </div>;
}
