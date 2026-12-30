import type { Course } from "@/lib/session/types";
import { buildAuthoritativeCourseContext } from "./document-policy";

/** A pure rendering operation. No invented fields, source claims or document writes. */
export function explicitBlankTable(request: string, course: Course, studentId: string, stageKey: string): string | undefined {
  const match = /^(?:请)?(?:帮我|给我)?(?:做|制作|生成|创建|列)(?:一[张个份])?(?:空白|空)(?:访谈|调查|观察|实验|数据)?(?:记录)?表(?:格)?[，,。\s]*(?:列名|表头|字段|列)(?:分别)?(?:是|为)?[：:]?\s*([^。；;\n]+?)(?:[，,。\s]*(?:只发到对话|只在对话中交付|不写入文档))?[。！!]?$/u.exec(request.trim());
  if (!match) return;
  const fields = match[1].split(/[、，,]/u).map(item => item.trim());
  if (fields.length < 2 || fields.length > 12 || new Set(fields).size !== fields.length
    || fields.some(field => !/^[\p{L}\p{N}（）() /%-]{1,24}$/u.test(field)
      || /(?:帮我|写入|追加|改成|再做|另外|同时|然后|顺便|不要|请|替我|结论由|填写|补充|生成|并且)/u.test(field))) return;
  // The same mechanical action can itself be assessed. Keep those courses
  // and any explicit limits on use of AI in the contextual policy path.
  const context = [buildAuthoritativeCourseContext(course, studentId, stageKey), course.content?.pblOutline].join("\n");
  if (/制表|排版|表头|表格|记录表|格式设计|电子表|Excel|(?:禁止|不得|不允许|不可|限制|禁用).{0,10}AI|AI.{0,8}(?:只可|仅可|只能|不得|不可|禁止)/iu.test(context)) return;
  const row = (cells: string[]) => "| " + cells.join(" | ") + " |";
  return [row(fields), row(fields.map(() => "---")), row(fields.map(() => " "))].join("\n");
}
