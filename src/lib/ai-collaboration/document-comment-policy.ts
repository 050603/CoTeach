import type { CollaborationWorkspaceKind } from './workspace-kind';
import type { Course } from '@/lib/session/types';

import { TEAMMATE_SCOPE_RULE, buildAuthoritativeCourseContext, COURSE_GROUNDED_COLLABORATION_RULE, DOCUMENT_STUDENT_REASONING_RULE, DOCUMENT_TEAMMATE_VOICE, DOCUMENT_BOUNDARY_TURN_RULE,
  LOCAL_DOCUMENT_BASIS_INSTRUCTION, LOCAL_DOCUMENT_DRAFT_INSTRUCTION, selectDocumentDiscussionTurns, verifiesDocumentStudentBasis,
  documentBoundaryGuidance, documentFailedEditMessage } from './document-policy';
import { cleanProjectReplyText, projectSupportJsonInstruction } from './project-support-types';
import type {
  DocumentAiComment,
  DocumentAiCommentReplyResult,
} from './document-comment-types';

// Identify checkpoints from the retired automatic document review.
export const DOCUMENT_COMMENT_REVIEW_VERSION = 4;

function normalizeDocumentParagraphText(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[\u0000-\u001F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Stable across Plate remounts: paragraph IDs are intentionally not included. */
export function documentParagraphVersionFingerprint(value: string): string {
  const normalized = normalizeDocumentParagraphText(value);
  let hash = 2_166_136_261;
  for (let index = 0; index < normalized.length; index += 1) {
    hash ^= normalized.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return `${normalized.length}:${(hash >>> 0).toString(36)}`;
}

function clean(value: unknown, maxLength: number): string {
  return typeof value === 'string'
    ? value.replace(/[\u0000-\u001F]/g, '').trim().slice(0, maxLength)
    : '';
}

function boundedDocument(value: string): string {
  const text = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
  return text.length <= 40_000 ? text : text.slice(0, 4_000);
}

export function buildDocumentCommentReplyPrompts(input: {
  course: Course;
  studentId: string;
  stageKey: string;
  documentText: string;
  targetText: string;
  history: DocumentAiComment[];
  studentReply: string;
  workspaceKind?: CollaborationWorkspaceKind;
  protectedBoundary?: string;
  projectSupportContext?: string;
}): { system: string; user: string } {
  const localCore = input.protectedBoundary && input.protectedBoundary !== '完整成果或最终提交';
  const history = selectDocumentDiscussionTurns(input.history, input.studentReply, input.targetText, 8).map((comment) =>
    `${comment.role === 'student' ? '学生' : 'AI组员'}：${clean(comment.content, 800)}`
  ).join('\n');
  return {
    system: [
      input.workspaceKind === 'external-artifact' ? '你是学生项目小组中的 AI 成员。' : DOCUMENT_TEAMMATE_VOICE,
      '始终围绕被批注段落和当前成果任务回答，不把对话扩展成泛化聊天，不复述整份项目要求。',
      '从批注原文中正在讨论的那一点接话，把对方最新的想法与它联系起来。最多提出一个问题。',
      TEAMMATE_SCOPE_RULE,
      COURSE_GROUNDED_COLLABORATION_RULE,
      DOCUMENT_STUDENT_REASONING_RULE,
      ...(input.workspaceKind === 'external-artifact' ? [] : [DOCUMENT_BOUNDARY_TURN_RULE]),
      ...(localCore ? [input.workspaceKind === 'external-artifact' ? LOCAL_DOCUMENT_BASIS_INSTRUCTION : LOCAL_DOCUMENT_DRAFT_INSTRUCTION] : []),
      '当学生明确要求删除、改写、精简、整理这段里的具体内容时，你可以像框选修改一样生成局部修改建议，但不能声称已经写入；界面会先显示 Plate 红删绿增标记，并由学生接受或拒绝。',
      'kind=edit-suggestion 时，message 完整说明本轮回应和修改理由，不再询问是否修改；接受或拒绝由界面的修改建议卡表达一次。',
      '修改建议只能处理【批注锚定段落】中的一段连续原文：targetText 必须逐字复制该段中的唯一片段，replacement 是替换结果；删除时 replacement 为空字符串。不得把修改扩大到其他段落。',
      '若学生要求在这段中新增内容，选择相邻的唯一原文作为 targetText：在其后新增时 replacement 必须为“targetText原文 + 新增内容”，在其前新增时为“新增内容 + targetText原文”。不要把新增误写成整段重写。',
      '若学生只是讨论、解释想法或询问原因，返回 discussion，不要擅自生成修改。若请求需要你替学生发明或决定核心问题、关键方案、核心结论，返回 boundary，并提供帮助学生自己判断的支架。',
      '只返回严格 JSON，不使用 Markdown 代码块：',
      localCore && input.workspaceKind === 'external-artifact' ? '{"kind":"discussion","message":"回应","studentBasis":null,"suggestion":null}'
        : '{"kind":"discussion","message":"给学生看的完整自然回复","suggestion":null}',
      'kind 必须从 "discussion"、"edit-suggestion"、"boundary" 中选择一个值，不得使用竖线连接多个值。',
      'kind=edit-suggestion 时 suggestion 必须为：',
      '{"operation":"replace","title":"修改标题","targetText":"逐字复制锚定段落中的唯一原文","replacement":"建议替换文字；删除时为空","reason":"为什么这样修改"}',
      projectSupportJsonInstruction('concise-document', 'kind'),
    ].join('\n'),
    user: [
      '【项目与课程要求】',
      buildAuthoritativeCourseContext(input.course, input.studentId, input.stageKey),
      '',
      '【当前成果上下文】',
      boundedDocument(input.documentText),
      '',
      '【批注锚定段落】',
      clean(input.targetText, 3_000),
      '',
      '【本批注线程】',
      history || '无',
      '',
      '【学生刚才的回复】',
      clean(input.studentReply, 1_200),
      ...(input.projectSupportContext ? ['', '【本轮课程依据与相关历史】', input.projectSupportContext] : []),
      ...(input.protectedBoundary && !localCore ? [
        '',
        '【协作边界提醒】',
        `该请求可能涉及学生必须亲自完成的核心工作：${clean(input.protectedBoundary, 200)}。不得返回修改建议。`,
      ] : []),
    ].join('\n'),
  };
}

function uniqueOccurrence(haystack: string, needle: string): boolean {
  const first = haystack.indexOf(needle);
  return first >= 0 && haystack.indexOf(needle, first + needle.length) < 0;
}

export function normalizeDocumentCommentReply(
  raw: unknown,
  targetParagraph = '',
  protectedBoundary?: string,
  studentContext?: { request: string; documentText?: string; workspaceKind?: CollaborationWorkspaceKind; readOnly?: boolean; history: Array<{ role: string; content: string }> },
): DocumentAiCommentReplyResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const support = record.support && typeof record.support === 'object' ? record.support as Record<string, unknown> : {};
  const isNaturalReply = support.responseVersion === 2;
  const document = studentContext?.workspaceKind !== 'external-artifact';
  const message = document && typeof record.message === 'string'
    ? cleanProjectReplyText(record.message, { maxLength: record.message.length })
    : isNaturalReply && typeof record.message === 'string' ? cleanProjectReplyText(record.message) : clean(record.message, 1_200);
  if (!message) return null;
  const requestedKind = clean(record.kind, 40);
  if (protectedBoundary && !document && !(protectedBoundary !== '完整成果或最终提交' && studentContext && requestedKind === 'edit-suggestion'
    && verifiesDocumentStudentBasis(record.studentBasis, { ...studentContext, target: targetParagraph }))) {
    return { kind: 'boundary', message: requestedKind === 'edit-suggestion'
      ? '看一下这条批注锚定的原句，你准备用哪条记录支撑这里的判断？我可以接着把你确定的理由整理进这一段。'
      : documentBoundaryGuidance(message, { ...studentContext, target: targetParagraph }, record.guidance) };
  }

  let chatDraft = '';
  if (requestedKind !== 'boundary' && record.suggestion && typeof record.suggestion === 'object') {
    const suggestion = record.suggestion as Record<string, unknown>;
    const targetText = clean(suggestion.targetText, document ? Number.MAX_SAFE_INTEGER : 3_000);
    const rawReplacement = typeof suggestion.replacement === 'string'
      ? suggestion.replacement.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim()
      : '';
    if (document) chatDraft = rawReplacement;
    if (
      requestedKind === 'edit-suggestion' && !studentContext?.readOnly && targetText
      && (document || (rawReplacement.length <= 6_000 && typeof suggestion.targetText === 'string' && suggestion.targetText.trim().length <= 3_000))
      && typeof suggestion.replacement === 'string'
      && (suggestion.operation === 'replace' || (!isNaturalReply && suggestion.operation === undefined))
      && uniqueOccurrence(targetParagraph, targetText)
      && rawReplacement !== targetText
    ) {
      const rawReason = clean(suggestion.reason, 500);
      const reason = rawReason.replace(/[\p{P}\p{S}\s]/gu, '').length >= 4
        ? rawReason
        : '这项调整可以让当前内容更清楚，同时保持学生对正文的最终决定权。';
      return {
        kind: 'edit-suggestion',
        message: document || isNaturalReply ? message : reason,
        suggestion: {
          operation: 'replace',
          title: clean(suggestion.title, 80) || (rawReplacement ? '局部修改建议' : '删除内容建议'),
          targetText,
          replacement: rawReplacement,
          reason,
        },
      };
    }
  }

  return {
    kind: requestedKind === 'boundary' ? 'boundary' : 'discussion',
    message: requestedKind === 'boundary' ? documentBoundaryGuidance(message, { ...studentContext, target: targetParagraph }, record.guidance)
      : chatDraft ? documentFailedEditMessage(message, { ...studentContext, target: targetParagraph }, chatDraft) : message,
    ...(requestedKind === 'edit-suggestion' && !chatDraft ? { operationError: '这次修改建议无法准确定位到批注原文，已保留回复，尚未应用修改。' } : {}),
  };
}
