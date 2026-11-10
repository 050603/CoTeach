import { expect, it } from 'vitest';
import { resolveDocumentTextTarget } from './document-target';

it('locates a sentence without consuming surrounding student answers', () => {
  const before = '学生答案：条件相同。', target = '教师话术：请说明理由。', after = '学生答案：保留我的判断。';
  expect(resolveDocumentTextTarget(before + target + after, target)).toEqual({
    ok: true, from: before.length, to: before.length + target.length, text: target,
  });
});

it('maps table-row quotes and presentation differences back to actual source offsets', () => {
  const row = '２—５分钟\n\n揭示三步\n先“看到”，再判断。\n看—想—做\n建立模型';
  expect(resolveDocumentTextTarget(`上一行\n${row}\n学生答案保留`, '2-5 分钟\n揭示三步\n先"看到"，再判断。\n看-想-做\n建立模型'))
    .toEqual({ ok: true, from: 4, to: 4 + row.length, text: row });
});

it('does not guess between duplicate or overlapping occurrences', () => {
  expect(resolveDocumentTextTarget('教师：判断。学生：判断。', '判断。')).toEqual({ ok: false, reason: 'ambiguous' });
  expect(resolveDocumentTextTarget('哈哈哈', '哈哈')).toEqual({ ok: false, reason: 'ambiguous' });
  expect(resolveDocumentTextTarget('学生答案保留', '教师答案')).toEqual({ ok: false, reason: 'missing' });
  expect(resolveDocumentTextTarget('学生答案保留', ' \n ')).toEqual({ ok: false, reason: 'missing' });
});

it('keeps a unique full block distinct from a substring elsewhere', () => {
  expect(resolveDocumentTextTarget('请比较。\n学生答案：我想请比较。', '请比较。'))
    .toEqual({ ok: true, from: 0, to: 4, text: '请比较。' });
  expect(resolveDocumentTextTarget('请比较。\n请比较。', '请比较。')).toEqual({ ok: false, reason: 'ambiguous' });
});

it('retains UTF-16 offsets around emoji and normalized characters', () => {
  expect(resolveDocumentTextTarget('🙂Ａ判断🙂学生答案', 'A判断🙂')).toEqual({ ok: true, from: 2, to: 7, text: 'Ａ判断🙂' });
});
