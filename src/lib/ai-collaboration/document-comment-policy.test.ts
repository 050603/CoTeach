import { describe, expect, it } from 'vitest';

import {
  buildDocumentCommentReplyPrompts,
  documentParagraphVersionFingerprint,
  normalizeDocumentCommentReply,
} from './document-comment-policy';
import { documentAiCommentStatus } from './document-comment-types';

const course = {
  id: 'course-1',
  name: '校园新闻项目',
  currentStageIndex: 0,
  stages: [{ key: 'make', label: '制作', description: '完成新闻作品' }],
  students: [],
  groups: [],
  content: { knowledgePoints: [], evaluationPlan: { dimensions: [] } },
} as never;

describe('document comment collaboration policy', () => {
  it('uses content rather than transient Plate IDs to identify a reviewed paragraph version', () => {
    expect(documentParagraphVersionFingerprint('  我们选择这个方案。\n因为成本更低。  '))
      .toBe(documentParagraphVersionFingerprint('我们选择这个方案。 因为成本更低。'));
    expect(documentParagraphVersionFingerprint('我们选择这个方案，因为成本更低。'))
      .not.toBe(documentParagraphVersionFingerprint('我们选择这个方案，因为效果更好。'));
  });

  it('keeps read and resolution separate for old and new comments', () => {
    const base = {
      id: 'thread-1', blockIndex: 0, targetText: '原文', comments: [],
      createdAt: '2026-09-25T00:00:00.000Z', readAt: '2026-09-25T00:01:00.000Z',
    };
    expect(documentAiCommentStatus(base)).toBe('open');
    expect(documentAiCommentStatus({ ...base, status: 'deferred' })).toBe('deferred');
    expect(documentAiCommentStatus({ ...base, status: 'invalidated' })).toBe('invalidated');
  });

  it('trims replies', () => {
    expect(normalizeDocumentCommentReply({ message: '  围绕这段继续讨论。  ' }))
      .toEqual({ kind: 'discussion', message: '围绕这段继续讨论。' });
  });

  it('accepts an exact local deletion but rejects an ambiguous target', () => {
    expect(normalizeDocumentCommentReply({
      kind: 'edit-suggestion',
      message: '可以，我先把删除标记放到正文中，由你确认。',
      suggestion: {
        operation: 'replace',
        title: '删除无关句子',
        targetText: '这句话与当前论证无关。',
        replacement: '',
        reason: '它没有为当前结论提供依据。',
      },
    }, '核心依据。这句话与当前论证无关。下一段依据。')).toEqual({
      kind: 'edit-suggestion',
      message: '它没有为当前结论提供依据。',
      suggestion: {
        operation: 'replace',
        title: '删除无关句子',
        targetText: '这句话与当前论证无关。',
        replacement: '',
        reason: '它没有为当前结论提供依据。',
      },
    });
    expect(normalizeDocumentCommentReply({
      kind: 'edit-suggestion',
      message: '准备删除。',
      suggestion: {
        targetText: '重复句。',
        replacement: '',
      },
    }, '重复句。中间内容。重复句。')).toEqual({
      kind: 'discussion',
      message: '准备删除。',
      operationError: '这次修改建议无法准确定位到批注原文，已保留回复，尚未应用修改。',
    });
  });

  it('uses the same course evidence and v2 natural reply contract in comment follow-ups', () => {
    const prompts = buildDocumentCommentReplyPrompts({
      course, studentId: 'student-1', stageKey: 'make', documentText: '当前作品。', targetText: '当前作品。',
      history: [], studentReply: '这里为什么不对？', projectSupportContext: '【已公布评价要求】结论需要记录支持。',
    });
    expect(prompts.system).toContain('完整且唯一');
    expect(prompts.system).toContain('不预估分数');
    expect(prompts.user).toContain('结论需要记录支持');
  });

  it('keeps a v2 comment explanation intact and reports invalid edits without losing the reply', () => {
    const message = `这段的问题在于来源与判断的关系。${'保留完整解释。'.repeat(250)}`;
    const response = normalizeDocumentCommentReply({
      kind: 'edit-suggestion', message, support: { responseVersion: 2 },
      suggestion: { operation: 'replace', targetText: '不存在的句子', replacement: '新句子', reason: '不应覆盖正文' },
    }, '实际锚定原文。');
    expect(response?.message).toBe(message);
    expect(response?.suggestion).toBeUndefined();
    expect(response?.operationError).toContain('尚未应用修改');
    const valid = normalizeDocumentCommentReply({
      kind: 'edit-suggestion', message, support: { responseVersion: 2 },
      suggestion: { operation: 'replace', targetText: '实际锚定原文。', replacement: '改后的原文。', reason: '仅调整表达。' },
    }, '实际锚定原文。');
    expect(valid?.message).toBe(message);
    expect(valid?.suggestion).toMatchObject({ targetText: '实际锚定原文。' });
  });

  it('replaces punctuation-only edit reasons with a useful confirmation reason', () => {
    expect(normalizeDocumentCommentReply({
      kind: 'edit-suggestion',
      message: '。',
      suggestion: {
        targetText: '原句。',
        replacement: '',
        reason: '。',
      },
    }, '前文。原句。后文。')).toEqual({
      kind: 'edit-suggestion',
      message: '这项调整可以让当前内容更清楚，同时保持学生对正文的最终决定权。',
      suggestion: {
        operation: 'replace',
        title: '删除内容建议',
        targetText: '原句。',
        replacement: '',
        reason: '这项调整可以让当前内容更清楚，同时保持学生对正文的最终决定权。',
      },
    });
  });
});
it('only drafts a core judgment in a comment when the quoted reasoning comes from that student or the anchored paragraph', () => {
  const quote = '我们只在这次午休观察过，结论要限定在这个时段。';
  const target = '填写我们的观察判断。';
  const raw = { kind: 'edit-suggestion', message: '已准备这处修改。', support: { responseVersion: 2 },
    studentBasis: { source: 'student-turn', quote },
    suggestion: { operation: 'replace', title: '限定观察范围', targetText: target, replacement: quote, reason: '按已确定的观察范围表达' } };
  const context = { request: '帮我写出核心结论。', history: [{ role: 'user', content: quote }] };
  expect(normalizeDocumentCommentReply(raw, target, '核心结论', context)).toMatchObject({ kind: 'edit-suggestion', suggestion: { targetText: target } });
  expect(normalizeDocumentCommentReply({ ...raw, studentBasis: { source: 'document', quote } }, target, '核心结论',
    { request: context.request, documentText: `${target}\n\n观察记录：${quote}`, history: [] })).toMatchObject({ kind: 'edit-suggestion', suggestion: { targetText: target } });
  for (const history of [[], [{ role: 'assistant', content: quote }], [{ role: 'user', content: '好的' }]]) {
    expect(normalizeDocumentCommentReply(raw, target, '核心结论', { ...context, history })).toMatchObject({ kind: 'boundary' });
  }
});

it('grounds a bare refusal or failed readiness claim in the original comment without overwriting substantive feedback', () => {
  const target = '午间样本只覆盖了食堂门口。';
  const context = { request: '帮我写出最终结论。', history: [] };
  const refusal = { kind: 'boundary', message: '这部分需要由你自己完成。' };
  expect(normalizeDocumentCommentReply(refusal, target, '核心结论', context)?.message).toContain(target);
  expect(normalizeDocumentCommentReply(refusal, target, '核心结论', { ...context, workspaceKind: 'external-artifact' })?.message).toBe(refusal.message);
  const raw = { kind: 'edit-suggestion', message: '我已经把这处写入文稿。', suggestion: { targetText: '不存在的原句', replacement: '另一句' } };
  const failed = normalizeDocumentCommentReply(raw, target, undefined, context);
  expect(failed?.message).toContain(target);
  expect(failed?.message).not.toContain('已经把这处写入');
  expect(failed?.suggestion).toBeUndefined();
  const feedback = '你原文的“我已写入8份记录”还需要和附件数量核对。先比一下附件中能找到几份。';
  expect(normalizeDocumentCommentReply({ ...raw, message: feedback }, target, undefined, context)?.message).toBe(feedback);
  const mixed = normalizeDocumentCommentReply({ ...raw, message: '我已写入8份记录。' + feedback }, target, undefined, context)?.message;
  expect(mixed).toContain(feedback);
  expect(mixed).not.toContain('我已写入8份记录。');
  const guided = '我不能替你决定。先对照门口和走廊的记录，看两组是否在同一时段。';
  expect(normalizeDocumentCommentReply({ ...refusal, message: guided }, target, '核心结论', context)?.message).toBe(guided);
});

it('projects grounded boundary guidance from the comment paragraph and discards ungrounded alternatives', () => {
  const target = '本段观察时段为午休。';
  const question = '这条记录可以支持你对哪个时段的判断？';
  const message = '把结论写成所有时段都适用。';
  const context = { request: '替我完成结论。', documentText: '另一段写了早读。', history: [] };
  const raw = { kind: 'boundary', message, guidance: { quote: '观察时段为午休', question } };
  expect(normalizeDocumentCommentReply(raw, target, '核心结论', context)?.message).toBe(`“观察时段为午休”\n\n${question}`);
  const fallback = normalizeDocumentCommentReply({ ...raw, guidance: { quote: '早读', question } }, target, '核心结论', context)?.message;
  expect(fallback).toContain(target);
  expect(fallback).not.toContain('早读');
  expect(fallback).not.toContain('所有时段');
});
