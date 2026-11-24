import { expect, it } from 'vitest';
import { rebaseDocumentActions } from './document-edit-anchor';
import type { DocumentBlockCandidate } from './document-comment-types';
const block = (blockId: string, text: string, blockIndex = 0): DocumentBlockCandidate => ({ blockId, text, blockIndex, type: 'p' });
const action = (targetText: string) => ({ operation: 'replace' as const, targetText, content: '组员拟稿。', description: '修改说明' });

it('tracks a moved paragraph even if a new paragraph now contains the old quote', () => {
  const a = action('这一段待补。');
  const next = rebaseDocumentActions([a], [block('original', a.targetText)], [
    block('copy', a.targetText, 0), block('original', '这一段待补。学生刚添加的理由。', 1),
  ]);
  expect(next).toEqual([{ ...a, targetText: '这一段待补。学生刚添加的理由。', anchorBlockId: 'original', anchorEndBlockId: 'original' }]);
});

it('rebases a changed sentence between its original boundaries without including its neighbors', () => {
  const a = action('待复核');
  expect(rebaseDocumentActions([a], [block('a', '甲。待复核。乙。')], [block('a', '甲。学生刚核对过。乙。')]))
    .toEqual([{ ...a, targetText: '学生刚核对过', anchorBlockId: 'a', anchorEndBlockId: 'a' }]);
});

it('does not transfer ownership to a copy or overwrite intervening paragraphs', () => {
  const before = [block('a', '原段'), block('b', '第二段', 1)];
  expect(rebaseDocumentActions([action('原段')], before, [block('copy', '原段')])).toBeNull();
  expect(rebaseDocumentActions([action('原段\n第二段')], before,
    [block('a', '原段'), block('c', '新段', 1), block('b', '第二段', 2)])).toBeNull();
  expect(rebaseDocumentActions([action('原段')], before, [block('a', ''), block('a', '副本', 1)])).toBeNull();
});
