import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { CodeAiCommentThreadPanel } from './code-ai-comment-thread';

function props(): ComponentProps<typeof CodeAiCommentThreadPanel> {
  return {
    busy: true, processingThreadId: 'thread-1', changeSet: null, draft: '', error: null, positionTop: 20,
    previewChangeIndex: 0, siblingCount: 1, siblingIndex: 0,
    thread: {
      id: 'thread-1', title: '检查数组边界', filePath: 'main.c', startLine: 4, endLine: 4,
      severity: 'warning', quotedCode: 'items[index]', createdAt: '2026-10-29T00:00:00Z',
      comments: [{ id: 'comment-1', role: 'student', content: '请结合运行结果解释这里。', createdAt: '2026-10-29T00:00:00Z' }],
    },
    onAcceptChangeSet: vi.fn(), onChangeDraft: vi.fn(), onClose: vi.fn(), onNavigate: vi.fn(),
    onPreviewChange: vi.fn(), onRejectChangeSet: vi.fn(), onRequestEdit: vi.fn(), onSubmit: vi.fn(),
  };
}

describe('code comment waiting state', () => {
  it('keeps file preview and closing separate from accepting a proposed change', () => {
    const input = props();
    render(<CodeAiCommentThreadPanel {...input} busy={false} changeSet={{ title: '补充边界检查', summary: '仅在读取数组前核对有效范围。', changes: [
      { filePath: 'src/validation/check_array_bounds.c', operation: 'modify', proposedContent: 'if (index < count) return items[index];', reason: '避免越界' },
      { filePath: 'src/validation/check_input.c', operation: 'create', proposedContent: 'return count > 0;', reason: '验证输入' },
    ] }} />);
    expect(screen.getByText('主编辑区已显示红绿差异，确认前不会写入代码。')).toBeVisible();
    expect(screen.getByRole('textbox', { name: '回复代码批注' })).toBeDisabled();
    const selected = screen.getByRole('button', { name: /src\/validation\/check_array_bounds\.c.*修改/ });
    expect(selected).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: /src\/validation\/check_input\.c.*新增/ }));
    expect(input.onPreviewChange).toHaveBeenCalledWith(1);
    expect(input.onAcceptChangeSet).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '收起修改说明，仍可从顶部决定是否采用' }));
    expect(input.onClose).toHaveBeenCalledTimes(1);
    expect(input.onAcceptChangeSet).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '接受修改' }));
    expect(input.onAcceptChangeSet).toHaveBeenCalledTimes(1);
  });
  it('shows one shared thinking indicator while pending and replaces it with the saved reply', () => {
    const input = props();
    const view = render(<CodeAiCommentThreadPanel {...input} />);
    expect(screen.getAllByRole('status')).toHaveLength(1);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('正在结合这处代码和运行结果思考');
    expect(within(status).getByText('正在结合这处代码和运行结果思考', { selector: '[data-ai-thinking-text]' })).toHaveTextContent(/思考$/);
    expect(status.querySelectorAll('[data-ai-thinking-dots]')).toHaveLength(1);
    expect(view.container.querySelector('.lucide-loader-circle')).toBeNull();
    expect(screen.getByRole('button', { name: '发送批注回复' })).toBeDisabled();

    view.rerender(<CodeAiCommentThreadPanel {...input} busy={false} thread={{
      ...input.thread,
      comments: [...input.thread.comments, { id: 'comment-2', role: 'assistant', content: '这里需要先检查索引范围。', createdAt: '2026-10-29T00:00:10Z' }],
    }} />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('这里需要先检查索引范围。')).toBeInTheDocument();
    expect(screen.getByText('请结合运行结果解释这里。')).toBeInTheDocument();
  });

  it('keeps a pending reply on its own thread while other threads stay blocked from sending', () => {
    const input = props();
    const view = render(<CodeAiCommentThreadPanel {...input} />);
    expect(screen.getAllByRole('status')).toHaveLength(1);

    view.rerender(<CodeAiCommentThreadPanel {...input} thread={{ ...input.thread, id: 'thread-2', title: '另一条批注' }} />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('button', { name: '发送批注回复' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '请提出局部修改' })).toBeDisabled();

    view.rerender(<CodeAiCommentThreadPanel {...input} />);
    expect(screen.getAllByRole('status')).toHaveLength(1);

    view.rerender(<CodeAiCommentThreadPanel {...input} processingThreadId={null} />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('button', { name: '发送批注回复' })).toBeDisabled();
  });

  it('opens saved rubric evidence beside a code reply without applying a modification', () => {
    const input = props();
    render(<CodeAiCommentThreadPanel {...input} busy={false} thread={{ ...input.thread,
      comments: [...input.thread.comments, {
        id: 'comment-2', role: 'assistant', content: '本课要求验证输入边界，当前索引可以先与数组长度比较。', createdAt: '2026-10-29T00:00:10Z',
        support: { responseVersion: 2, sources: [{ id: 'rubric:criterion-1', type: 'rubric', title: '可测试性',
          locator: '本场评价要求', excerpt: '测试需要覆盖输入边界。' }], knowledgePointIds: [], knowledgePoints: [],
          retrievalStatus: 'textbook-supported', operationError: '这次修改范围无效，尚未应用修改。' },
      }],
    }} />);
    expect(screen.getByText('请结合运行结果解释这里。')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('这次修改范围无效，尚未应用修改。');
    const reference = screen.getByRole('link', { name: '查看参考 1：可测试性' });
    const source = document.getElementById(reference.getAttribute('href')!.slice(1));
    expect(source?.closest('details')).not.toHaveAttribute('open');
    fireEvent.click(reference);
    expect(source?.closest('details')).toHaveAttribute('open');
    expect(document.activeElement).toBe(source);
    expect(screen.getByText('评价要求 · 本场评价要求')).toBeInTheDocument();
    expect(input.onAcceptChangeSet).not.toHaveBeenCalled();
    expect(input.onPreviewChange).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '接受修改' })).not.toBeInTheDocument();
  });
});
