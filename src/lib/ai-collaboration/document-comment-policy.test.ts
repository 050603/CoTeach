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
      message: '可以，我先把删除标记放到正文中，由你确认。',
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
    expect(response?.message).toContain(message);
    expect(response?.message).toContain('新句子');
    expect(response?.suggestion).toBeUndefined();
    expect(response?.operationError).toBeUndefined();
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
      message: '。',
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
it('prepares the comment edit chosen on the first pass without a second evidence check', () => {
  const target = '填写我们的观察判断。';
  const replacement = '这次午休的观察只代表食堂门口。';
  const raw = { kind: 'edit-suggestion', message: '按你选的地点和时段整理好了。',
    suggestion: { operation: 'replace', targetText: target, replacement } };
  const context = { request: '帮我写出核心结论。', history: [] };
  expect(normalizeDocumentCommentReply(raw, target, '核心结论', context)).toMatchObject({ kind: 'edit-suggestion', suggestion: { replacement } });
  expect(normalizeDocumentCommentReply(raw, target, '核心结论', { ...context, workspaceKind: 'external-artifact' })?.kind).toBe('boundary');
});

it.each([undefined, 'discussion', 'edit-suggestion'])('keeps replacement text from a read-only comment with kind %s', kind => {
  const replacement = '这条记录还需要和午休的观察时间对照。';
  const result = normalizeDocumentCommentReply({ kind, message: '这两处可以一起看。', suggestion: { operation: 'replace', targetText: '原句', replacement } },
    '原句', undefined, { request: '只讨论这句。', readOnly: true, history: [] });
  expect(result?.message).toContain(replacement);
  expect(result?.kind).toBe('discussion');
  expect(result?.suggestion).toBeUndefined();
});

it('displays the first question or the original message for comment guidance without preparing an edit', () => {
  const target = '本段观察时段为午休。';
  const question = '这条记录可以支持你对哪个时段的判断？';
  const message = '先看看你们实际观察了哪一段时间。';
  const context = { request: '替我完成结论。', history: [] };
  const raw = { kind: 'boundary', message, suggestion: { operation: 'replace', replacement: '不执行' } };
  expect(normalizeDocumentCommentReply({ ...raw, guidance: { quote: target, question } }, target, '核心结论', context))
    .toEqual({ kind: 'boundary', message: `“${target}”\n\n${question}` });
  expect(normalizeDocumentCommentReply(raw, target, '核心结论', context)).toEqual({ kind: 'boundary', message });
});
