import { withClassroomAiUsage } from '@/lib/observability/classroom-ai';
import type { NextRequest } from 'next/server';

import { createUIMessageStream, createUIMessageStreamResponse } from 'ai';
import { createSlateEditor, nanoid, NodeApi } from 'platejs';

import type { ChatMessage, ToolName } from '@/components/editor/use-chat';
import { BaseEditorKit } from '@/components/editor/editor-base-kit';
import { appendDurableAiInteractionEvents } from '@/lib/ai-collaboration/audit-outbox';
import {
  DOCUMENT_TEAMMATE_VOICE,
  DOCUMENT_STUDENT_REASONING_RULE,
  documentBoundaryGuidance,
  evaluateAiWorkPolicy,
  type DocumentCollaborationIntent,
} from '@/lib/ai-collaboration/document-policy';
import { authenticateLegacyAiStudent } from '@/lib/ai-collaboration/legacy-scope';
import { callLLMStream } from '@/lib/llm/client';
import { normalizePblCourseConfig } from '@/lib/pbl-course-config';
import { getCourse } from '@/lib/session/server-store';

import { getEditPrompt, getGeneratePrompt } from './prompt';
import { formatTextFromMessages, getLastUserInstruction } from './utils';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

type CommandBody = {
  courseId?: unknown;
  studentId?: unknown;
  stageKey?: unknown;
  currentTask?: unknown;
  projectGoal?: unknown;
  ctx?: {
    children?: unknown;
    selection?: unknown;
    toolName?: ToolName;
  };
  messages?: ChatMessage[];
};

const bounded = (value: unknown, max: number) =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

export async function POST(request: NextRequest) {
  let body: CommandBody;
  try {
    body = (await request.json()) as CommandBody;
  } catch {
    return Response.json({ error: 'INVALID_JSON' }, { status: 400 });
  }

  const courseId = bounded(body.courseId, 120);
  const studentId = bounded(body.studentId, 120);
  const stageKey = bounded(body.stageKey, 80);
  if (!courseId || !studentId || !['proposal', 'make'].includes(stageKey)) {
    return Response.json({ error: 'INVALID_COLLABORATION_SCOPE' }, { status: 400 });
  }

  const authentication = await authenticateLegacyAiStudent(request, courseId, studentId);
  if (authentication instanceof Response) return authentication;

  const course = await getCourse(courseId, { studentId: authentication.studentId });
  const student = course?.students.find((item) => item.id === studentId);
  if (!course || !student) {
    return Response.json({ error: 'STUDENT_NOT_IN_COURSE' }, { status: 403 });
  }

  const ctx = body.ctx;
  if (!ctx?.children || !Array.isArray(ctx.children)) {
    return Response.json({ error: 'INVALID_EDITOR_CONTEXT' }, { status: 400 });
  }

  const editor = createSlateEditor({
    plugins: BaseEditorKit,
    selection: (ctx.selection ?? null) as never,
    value: ctx.children as never,
  });
  const messages = Array.isArray(body.messages) ? body.messages.slice(-8) : [];
  const isSelecting = editor.api.isExpanded();
  const selectedText = isSelecting ? editor.api.fragment(editor.selection!)
    .map(node => NodeApi.string(node)).join('\n\n').trim() : '';
  const toolName: ToolName = ctx.toolName ?? (isSelecting ? 'edit' : 'generate');
  const requestId = request.headers.get('x-request-id') ?? nanoid();
  const userInstruction = bounded(getLastUserInstruction(messages), 1_200);
  const artifactText = (editor.children as never[])
    .map((node) => NodeApi.string(node))
    .join('\n')
    .trim();
  const policyIntent: DocumentCollaborationIntent = toolName === 'edit' ? 'edit' : 'organize';
  const policy = evaluateAiWorkPolicy({
    intent: policyIntent,
    request: userInstruction || `${toolName === 'edit' ? '局部修改' : '局部辅助'}请求`,
    scope: isSelecting ? 'selection' : 'document',
    hasStudentArtifact: Boolean(artifactText),
    selectedText,
  });

  async function recordAudit(
    eventType: 'request' | 'response' | 'policy' | 'error',
    actorRole: 'student' | 'ai' | 'system',
    content: string,
    payload: Record<string, unknown> = {},
  ) {
    await appendDurableAiInteractionEvents([{
        courseId,
        studentId,
        stageKey,
        source: 'selection',
        eventType,
        actorRole,
        actorId: actorRole === 'student' ? studentId : undefined,
        content: content.slice(0, 120_000),
        payload: { toolName, ...payload },
        requestId,
    }]);
  }

  await recordAudit('request', 'student', userInstruction || `${toolName} 请求`, {
    selected: isSelecting,
    documentLength: artifactText.length,
  });
  await recordAudit('policy', 'system', policy.reason, policy as unknown as Record<string, unknown>);

  if (!selectedText) {
    const message = '请先选中想讨论或修改的文字，再打开这个菜单。';
    await recordAudit('error', 'system', message, { code: 'AI_SELECTION_REQUIRED' });
    return Response.json({
      error: 'AI_SELECTION_REQUIRED',
      message,
      policy,
    }, { status: 422 });
  }

  if (policy.outcome !== 'local_suggestion') {
    const isPracticeDocument = stageKey === 'make' && normalizePblCourseConfig(course.pblConfig).makeArtifactMode === 'document';
    if (!isPracticeDocument) {
      await recordAudit('error', 'system', policy.reason, { code: 'AI_WORK_BOUNDARY' });
      return Response.json({ error: 'AI_WORK_BOUNDARY', message: policy.reason, policy }, { status: 422 });
    }
    // Plate treats text deltas as an editor operation. The first response
    // identifies whether its text belongs in the chat or in a selection preview.
    const stream = createUIMessageStream<ChatMessage>({
      execute: async ({ writer }) => withClassroomAiUsage({ feature: 'document-command', courseId, studentId, requestId }, async () => {
        try {
          let response = '';
          const draftMarker = '【选区草稿】';
          for await (const delta of callLLMStream([
            { role: 'system', content: [DOCUMENT_TEAMMATE_VOICE, DOCUMENT_STUDENT_REASONING_RULE,
              '只使用选区和对话提供的材料。保留原有数字、引用和不确定性，设计预期不能写成实测。',
              `学生已给出判断和依据、并明确要求落稿时，首行单独写${draftMarker}，下一行起只写用于当前选区的 Markdown 草稿，保留原来的段落和格式。`,
              '其余情况直接给对话回复。需要学生作决定时，界面会展示选中原话，从其中一个具体问题接着问。',
            ].join('\n') },
            { role: 'user', content: JSON.stringify({ project: course.name, request: userInstruction,
              selectedText: selectedText.slice(0, 12000), history: formatTextFromMessages(messages).slice(-12000) }) },
          ], { abortSignal: request.signal, thinkingScenario: 'project-teammate' })) response += delta;
          const output = response.trim();
          if (!output) throw new Error('没有收到这次讨论的回复。');
          const draft = output.match(/^【选区草稿】[ \t]*\r?\n([\s\S]+)$/u)?.[1]?.trim();
          if (draft && toolName !== 'comment') {
            const id = nanoid();
            await recordAudit('response', 'ai', draft, { mode: 'local-replace' });
            writer.write({ type: 'data-toolName', data: toolName });
            writer.write({ type: 'text-start', id });
            writer.write({ type: 'text-delta', id, delta: draft });
            writer.write({ type: 'text-end', id });
          } else {
            const guidance = documentBoundaryGuidance('', { target: selectedText, workspaceKind: 'document' },
              { quote: '', question: draft || output });
            await recordAudit('response', 'ai', guidance, { mode: 'selection-guidance' });
            writer.write({ type: 'data-selectionGuidance', data: guidance });
          }
        } catch (error) {
          await recordAudit('error', 'system', error instanceof Error ? error.message : 'AI 生成失败', { code: 'AI_GENERATION_FAILED' });
          throw error;
        }
      }),
    });
    return createUIMessageStreamResponse({ stream });
  }

  if (toolName === 'comment') {
    await recordAudit('error', 'system', '当前编辑器不支持 AI 直接添加批注。', {
      code: 'AI_COMMENT_NOT_ENABLED',
    });
    return Response.json({ error: 'AI_COMMENT_NOT_ENABLED' }, { status: 422 });
  }

  const promptInstruction = toolName === 'edit'
    ? getEditPrompt(editor, { isSelecting, messages })[0]
    : getGeneratePrompt(editor, { isSelecting, messages });
  const system = [
    '你是项目式学习小组中的辅助型 AI 成员。',
    `项目：${bounded(body.projectGoal, 500) || course.name}`,
    `当前任务：${bounded(body.currentTask, 500) || course.stages[course.currentStageIndex]?.label || stageKey}`,
    DOCUMENT_TEAMMATE_VOICE, DOCUMENT_STUDENT_REASONING_RULE,
    '只改选区中的文字，保留数字、原话与来源，缺少的材料保持待补。',
    '可以检查、解释、整理和提出局部修改建议。修改必须保持为建议，等待学生在编辑器中接受或拒绝。',
    '严格遵循用户要求的输出格式；不要声称已经替学生完成或提交项目。',
  ].join('\n');

  const stream = createUIMessageStream<ChatMessage>({
    execute: async ({ writer }) => withClassroomAiUsage({ feature: 'document-command', courseId, studentId, requestId }, async () => {
      const textId = nanoid();
      writer.write({ data: toolName, type: 'data-toolName' });
      writer.write({ id: textId, type: 'text-start' });
      try {
        let generated = '';
        for await (const delta of callLLMStream(
          [
            { role: 'system', content: system },
            { role: 'user', content: promptInstruction },
          ],
          { abortSignal: request.signal, thinkingScenario: 'project-teammate' },
        )) {
          generated += delta;
          writer.write({ delta, id: textId, type: 'text-delta' });
        }
        await recordAudit('response', 'ai', generated, {
          resultLength: generated.length,
          mode: toolName === 'edit' ? 'local-replace' : 'local-context',
        });
      } catch (error) {
        await recordAudit('error', 'system', error instanceof Error ? error.message : 'AI 生成失败', {
          code: 'AI_GENERATION_FAILED',
        });
        throw error;
      } finally {
        writer.write({ id: textId, type: 'text-end' });
      }
    }),
  });

  return createUIMessageStreamResponse({ stream });
}
