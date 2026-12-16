export const defaultExportName = "{学号}_{姓名}_{作业名称}";
export const exportFields = ["学号", "姓名", "作业名称", "提交项", "原文件名"] as const;
const placeholder = new RegExp(`\\{(${exportFields.join("|")})\\}`, "g");
const unsafe = /[\\/:*?"<>|\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;

export function exportNameError(value: string) {
  const literal = value.replace(placeholder, "");
  if (/[{}]/.test(literal)) return "请使用下方提供的字段，并保留成对的花括号。";
  if (literal === value) return "请至少插入一个命名字段。";
  if (unsafe.test(literal)) return "分隔符不能包含斜杠、冒号、星号、问号、双引号、尖括号或竖线。";
  return "";
}

export function safeExportStem(value: string) {
  const safe = value.normalize("NFC").replace(new RegExp(unsafe, "gu"), "_").replace(/^[.\s]+|[.\s]+$/gu, "") || "作业";
  // Leave space for a collision suffix and the original extension on common filesystems.
  let bytes = 0;
  let result = "";
  for (const char of safe) {
    const code = char.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (bytes > 220) break;
    result += char;
  }
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(result) ? "_" + result : result;
}

type Values = Record<typeof exportFields[number], string>;
export function exportFileName(template: string, fields: Values, used = new Map<string, number>()) {
  const original = fields.原文件名;
  const dot = original.lastIndexOf(".");
  const extension = dot > 0 && /^\.[a-z0-9]{1,10}$/i.test(original.slice(dot)) ? original.slice(dot) : "";
  const values = { ...fields, 原文件名: extension ? original.slice(0, dot) : original };
  const stem = safeExportStem(template.replace(placeholder, (_, key: keyof Values) => values[key]));
  const key = (stem + extension).toLowerCase();
  let next = used.get(key) ?? 1;
  let name = stem + extension;
  while (used.has(name.toLowerCase())) name = stem + "_" + (++next) + extension;
  used.set(key, next);
  if (next > 1) used.set(name.toLowerCase(), 1);
  return name;
}
