import { z } from "zod";
import { exportNameError } from "./export-name";
import { assignmentExtensions, type AssignmentConfig, type AssignmentField, type AssignmentAnswers } from "./contract";

const identifier = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/).refine(id => !Object.hasOwn(Object.prototype, id) && id !== "prototype");
const link = z.string().trim().url().max(2000).refine(value => /^https?:\/\//i.test(value));
const field = z.object({
  id: identifier, label: z.string().trim().min(1).max(100), hint: z.string().trim().max(500).optional(),
  type: z.enum(["short", "long", "link", "single", "multiple", "file"]), required: z.boolean(),
  maxLength: z.number().int().min(1).max(30000).optional(),
  options: z.array(z.string().trim().min(1).max(200)).max(30).optional(),
  extensions: z.array(z.string().refine(value => assignmentExtensions.includes(value))).max(assignmentExtensions.length).optional(),
  maxFiles: z.number().int().min(1).max(10).optional(), maxMiB: z.number().int().min(1).max(100).optional(),
}).strict().refine(value => {
  if (value.type === "file") return value.extensions?.length && value.maxFiles && value.maxMiB;
  if (value.type === "single" || value.type === "multiple") {
    return value.options && value.options.length >= 2 && new Set(value.options).size === value.options.length;
  }
  return true;
}, "请完善字段的选项或上传限制");
export const assignmentConfigSchema = z.object({
  exportNameTemplate: z.string().trim().max(160).refine(value => !exportNameError(value)).optional(),
  schemaVersion: z.literal(2), dueAt: z.string().datetime().nullable(), maxScore: z.number().int().min(1).max(1000),
  fields: z.array(field).min(1).max(30).refine(fields => new Set(fields.map(item => item.id)).size === fields.length),
  materials: z.array(z.object({
    title: z.string().trim().min(1).max(200), url: link.optional(), fileId: identifier.optional(),
  }).strict().refine(item => Boolean(item.url) !== Boolean(item.fileId))).max(20),
}).strict();
export function assignmentConfig(raw: unknown): AssignmentConfig {
  if (raw && typeof raw === "object" && ("fields" in raw || ("schemaVersion" in raw && raw.schemaVersion === 2))) {
    return assignmentConfigSchema.parse(raw);
  }
  return {
    schemaVersion: 2, dueAt: null, maxScore: 100, materials: [],
    fields: [{id: "answer", label: "作业内容", type: "long", maxLength: 30000, required: true}],
  };
}
// After a submission, only a wider file allowance can change within a field.
// Compare each field in place so a rename, reorder or unrelated edit still locks the entire update.
function lockedFieldChanged(before: AssignmentField, after: AssignmentField) {
  if (before.type !== "file" || after.type !== "file") return JSON.stringify(before) !== JSON.stringify(after);
  if ((after.maxFiles ?? 0) < (before.maxFiles ?? 0)) return true;
  if (before.extensions?.some(ext => !after.extensions?.includes(ext))) return true;
  return JSON.stringify(before) !== JSON.stringify({ ...after, maxFiles: before.maxFiles, extensions: before.extensions });
}

export function rulesChanged(before: AssignmentConfig, after: AssignmentConfig) {
  return before.maxScore !== after.maxScore || before.fields.length !== after.fields.length
    || before.fields.some((field, index) => lockedFieldChanged(field, after.fields[index]))
    || JSON.stringify(before.materials) !== JSON.stringify(after.materials);
}
export function assignmentWindow(classDue: string | null, extension: Date | null | undefined, now = new Date()) {
  const extended = Boolean(classDue && extension && extension.getTime() > Date.parse(classDue));
  const dueAt = extended ? extension!.toISOString() : classDue;
  return { dueAt, extended, expired: dueAt !== null && now.getTime() >= Date.parse(dueAt) };
}
export function validFile(field: AssignmentField, name: string, size: number) {
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return field.type === "file" && field.extensions?.includes(extension) && size > 0 && size <= (field.maxMiB ?? 0) * 1024 * 1024;
}
export function fileAnswers(fields: AssignmentField[], answers: AssignmentAnswers) {
  return fields.flatMap(field => {
    const ids = answers[field.id];
    return field.type === "file" && Array.isArray(ids) ? ids.map(fileId => ({fieldId: field.id, fileId})) : [];
  });
}
export function validateAnswers(fields: AssignmentField[], answers: AssignmentAnswers, formal: boolean) {
  if (Object.keys(answers).some(key => !fields.some(field => field.id === key))) return "作业字段有变动，请刷新后核对";
  let filled = false;
  for (const item of fields) {
    const value = answers[item.id];
    const isList = item.type === "file" || item.type === "multiple";
    if (value !== undefined && isList !== Array.isArray(value)) return `请检查“${item.label}”的格式`;
    if (value === undefined || !(typeof value === "string" ? value.trim() : value).length) {
      if (formal && item.required) return `请完成“${item.label}”`;
      continue;
    }
    filled = true;
    if (Array.isArray(value)) {
      if (new Set(value).size !== value.length) return `“${item.label}”中有重复内容`;
      if (item.type === "file" && (value.length > (item.maxFiles ?? 0) || value.some(id => !identifier.safeParse(id).success))) return `请检查“${item.label}”的文件数量和内容`;
      if (item.type === "multiple" && value.some(option => !item.options?.includes(option))) return `请检查“${item.label}”的选项`;
    } else {
      if (value.length > (item.maxLength ?? 30000)) return `“${item.label}”超出字数限制`;
      if (item.type === "link" && formal && !link.safeParse(value).success) return `“${item.label}”应填写完整的网址`;
      if (item.type === "single" && !item.options?.includes(value)) return `请检查“${item.label}”的选项`;
    }
  }
  return formal && !filled ? "请至少填写一项作业内容" : null;
}
