"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle } from "@/components/ui/overlays";
import { assignmentExtensions, type AssignmentField } from "@/lib/assignments/contract";
import { defaultFileField, documentExtensions } from "@/lib/assignments/editor-target";
import { clientUUID } from "@/lib/uuid";

export const editControl = "mt-1.5 min-h-11 w-full min-w-0 rounded-lg border border-[var(--pbl-border)] bg-[var(--pbl-surface)] px-3 py-2 text-sm font-normal disabled:bg-[var(--pbl-bg)]";
export const editButton = "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-[var(--pbl-border)] bg-[var(--pbl-surface)] px-3 text-sm font-medium enabled:hover:bg-[var(--pbl-teacher-soft)] disabled:opacity-50";
const iconButton = "inline-flex size-11 shrink-0 items-center justify-center rounded-lg enabled:hover:bg-[var(--pbl-teacher-soft)] disabled:opacity-35";
const kinds = { short: "单行文字", long: "多行文字", link: "链接", single: "单选", multiple: "多选", file: "文件上传" };
const groups = {
  "文档": [...documentExtensions, "xlsx"],
  "图片": ["png", "jpg", "jpeg", "gif", "webp"],
  "视频": ["mp4", "mov", "webm"],
  "音频": ["mp3", "wav", "m4a", "ogg"],
  "压缩包": ["zip", "7z", "rar"],
};
const grouped = Object.values(groups).flat();
const extensionGroups = { ...groups, "文本与代码": assignmentExtensions.filter(value => !grouped.includes(value)) };

function makeField(type: AssignmentField["type"], label = ""): AssignmentField {
  if (type === "file") return defaultFileField(label);
  const common = { id: clientUUID(), type, label, required: true };
  if (type === "short" || type === "long") return { ...common, maxLength: type === "short" ? 200 : 30000 };
  if (type === "single" || type === "multiple") return { ...common, options: ["选项一", "选项二"] };
  return common;
}

const presets = {
  "文字作业": () => [makeField("long", "作业内容")],
  "文件作业": () => [makeField("file", "作品文件")],
  "综合作业": () => [makeField("short", "作品名称"), makeField("file", "作品文件"), { ...makeField("long", "作品说明"), required: false }],
};

export function validateFields(fields: AssignmentField[]) {
  for (const [index, field] of fields.entries()) {
    if (!field.label.trim()) return `请填写第 ${index + 1} 项的名称。`;
    if (field.type === "file" && !field.extensions?.length) return `请为“${field.label}”选择允许上传的格式。`;
    if (field.type === "single" || field.type === "multiple") {
      const options = field.options?.map(value => value.trim()).filter(Boolean) ?? [];
      if (options.length < 2 || options.length > 30 || options.some(option => option.length > 200) || new Set(options).size !== options.length) {
        return `请为“${field.label}”填写 2 至 30 个不同的选项，每项不超过 200 字。`;
      }
    }
  }
  return "";
}

function FileRules({ field, original, change }: { field: AssignmentField; original?: AssignmentField; change: (patch: Partial<AssignmentField>) => void }) {
  const allowed = field.extensions ?? [];
  const fixed = original?.extensions ?? [];
  return <div className="mt-3 space-y-3">
    <div className="grid gap-3 sm:grid-cols-2">
      <label>最多上传（个）<input required type="number" min={original?.maxFiles ?? 1} max={10} value={field.maxFiles || ""} className={editControl}
        onChange={event => change({ maxFiles: Number(event.target.value) })} /></label>
      <label>单个文件上限（MiB）<input disabled={Boolean(original)} required type="number" min={1} max={100} value={field.maxMiB || ""} className={editControl}
        onChange={event => change({ maxMiB: Number(event.target.value) })} /></label>
    </div>
    <details className="min-w-0 rounded-lg bg-[var(--pbl-bg)] px-3">
      <summary className="min-h-11 cursor-pointer py-3 text-sm [overflow-wrap:anywhere]">
        允许的格式 <span className="ml-2 text-[var(--pbl-text-muted)]">{allowed.join("、").toUpperCase() || "请选择格式"}</span>
      </summary>
      {Object.entries(extensionGroups).map(([group, extensions]) => {
        const editable = extensions.filter(ext => !fixed.includes(ext));
        const all = editable.length > 0 && editable.every(ext => allowed.includes(ext));
        return <fieldset className="border-t border-[var(--pbl-border)] pb-2" key={group}>
          <legend className="sr-only">{group}</legend>
          <button type="button" disabled={!editable.length} className="min-h-11 font-semibold text-[var(--pbl-teacher)] disabled:text-[var(--pbl-text-muted)]"
            onClick={() => change({ extensions: all ? allowed.filter(ext => !editable.includes(ext)) : [...new Set([...allowed, ...editable])] })}>
            {!editable.length ? "已全选" : all ? "取消全选" : "全选"}{group}
          </button>
          <div className="flex flex-wrap gap-x-3">
            {extensions.map(ext => <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 has-disabled:cursor-default has-disabled:text-[var(--pbl-text-muted)]" key={ext}>
              <input type="checkbox" disabled={fixed.includes(ext)} checked={allowed.includes(ext)}
                onChange={event => change({ extensions: event.target.checked ? [...allowed, ext] : allowed.filter(value => value !== ext) })} />{ext.toUpperCase()}
            </label>)}
          </div>
        </fieldset>;
      })}
    </details>
  </div>;
}

export function AssignmentFieldEditor({ fields, onChange, lockedFields }: {
  fields: AssignmentField[]; onChange: (fields: AssignmentField[]) => void; lockedFields?: AssignmentField[];
}) {
  const locked = Boolean(lockedFields);
  const [preset, setPreset] = useState<keyof typeof presets | null>(null);
  function move(index: number, offset: number) {
    const next = fields.slice();
    const [item] = next.splice(index, 1);
    next.splice(index + offset, 0, item);
    onChange(next);
  }
  return <section className="min-w-0 border-t border-[var(--pbl-border)] pt-5" aria-labelledby="assignment-fields">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="assignment-fields" className="text-lg font-semibold">提交内容</h2>
      {!locked && <div className="flex flex-wrap gap-2" role="group" aria-label="应用作业模板">
        {(Object.keys(presets) as (keyof typeof presets)[]).map(name => <button key={name} type="button" className={editButton} onClick={() => setPreset(name)}>{name}</button>)}
      </div>}
    </div>
    <p className="mt-1 text-sm text-[var(--pbl-text-muted)]">姓名和学号由教学班自动提供。</p>
    <div className="min-w-0 divide-y divide-[var(--pbl-border)]">
      {fields.map((field, index) => {
        const replace = (next: AssignmentField) => onChange(fields.map(item => item.id === field.id ? next : item));
        const change = (patch: Partial<AssignmentField>) => replace({ ...field, ...patch });
        return <section key={field.id} aria-label={`第 ${index + 1} 项`} className="min-w-0 py-4">
          <fieldset disabled={locked} className="min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-x-2">
              <h3 className="font-semibold">第 {index + 1} 项</h3>
              <div className="flex items-center">
                <label className="mr-2 inline-flex min-h-11 items-center gap-2"><input type="checkbox" checked={field.required} onChange={event => change({ required: event.target.checked })} />必填</label>
                {!locked && <>
                  <button type="button" aria-label={`上移第 ${index + 1} 项`} className={iconButton} disabled={!index} onClick={() => move(index, -1)}><ArrowUp size={17} /></button>
                  <button type="button" aria-label={`下移第 ${index + 1} 项`} className={iconButton} disabled={index === fields.length - 1} onClick={() => move(index, 1)}><ArrowDown size={17} /></button>
                  <button type="button" aria-label={`删除第 ${index + 1} 项`} className={`${iconButton} text-[var(--pbl-danger)]`} disabled={fields.length === 1}
                    onClick={() => onChange(fields.filter(item => item.id !== field.id))}><Trash2 size={16} /></button>
                </>}
              </div>
            </div>
            <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
              <label className="min-w-0">名称<input required maxLength={100} className={editControl} placeholder="请填写学生要提交的内容" value={field.label} onChange={event => change({ label: event.target.value })} /></label>
              <label>类型<select className={editControl} value={field.type} onChange={event => replace({ ...makeField(event.target.value as AssignmentField["type"], field.label), id: field.id, required: field.required, hint: field.hint })}>
                {Object.entries(kinds).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
              </select></label>
              <label>填写提示（可选）<input maxLength={500} className={editControl} value={field.hint ?? ""} onChange={event => change({ hint: event.target.value })} /></label>
              {(field.type === "long" || field.type === "short") && <label>字数上限<input type="number" min={1} max={30000} required className={editControl} value={field.maxLength || ""} onChange={event => change({ maxLength: Number(event.target.value) })} /></label>}
            </div>
            {(field.type === "single" || field.type === "multiple") && <label className="mt-3 block">选项（每行一个）<textarea className={editControl} required rows={4}
              value={field.options?.join("\n") ?? ""} onChange={event => change({ options: event.target.value.split("\n") })} /></label>}
          </fieldset>
          {field.type === "file" && <FileRules field={field} original={lockedFields?.[index]} change={change} />}
        </section>;
      })}
    </div>
    {!locked && <button type="button" className={`${editButton} text-[var(--pbl-teacher)]`} disabled={fields.length >= 30} onClick={() => onChange([...fields, makeField("short")])}><Plus size={16} />添加字段</button>}
    <AlertDialog open={Boolean(preset)} onOpenChange={open => { if (!open) setPreset(null); }}>
      <AlertDialogContent className="pbl-platform-theme pbl-platform-dialog">
        <AlertDialogTitle>应用“{preset}”模板？</AlertDialogTitle>
        <AlertDialogDescription>当前提交字段会被替换，作业要求、材料和时间设置将保留。</AlertDialogDescription>
        <AlertDialogFooter><AlertDialogCancel>取消</AlertDialogCancel><AlertDialogAction onClick={() => preset && onChange(presets[preset]())}>替换字段</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>;
}
