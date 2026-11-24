import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ContentMonitorEvent } from '@/lib/project-practice/content-monitor-contract';
import { DocumentContentReminder } from './document-content-reminder';

const event: ContentMonitorEvent = {
  id: 'event', studentId: 'student', studentName: '学生', createdAt: '', pastedCharacters: 400,
  excerpt: '我们比较了两个方案并选择第二种。', requirementQuote: '比较方案并形成自己的结论。',
  reason: '粘贴片段包含任务要求的完整比较与结论。', status: 'pending', contentState: 'unchanged', history: [],
};
// jsdom does not implement the native top layer. Chromium exercises the actual backdrop.
const dialogPrototype = HTMLDialogElement.prototype;
const originalShow = Object.getOwnPropertyDescriptor(dialogPrototype, 'showModal');
const originalClose = Object.getOwnPropertyDescriptor(dialogPrototype, 'close');
beforeAll(() => {
  Object.defineProperties(dialogPrototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
  });
});
afterEach(cleanup);
afterAll(() => {
  if (originalShow) Object.defineProperty(dialogPrototype, 'showModal', originalShow);
  else Reflect.deleteProperty(dialogPrototype, 'showModal');
  if (originalClose) Object.defineProperty(dialogPrototype, 'close', originalClose);
  else Reflect.deleteProperty(dialogPrototype, 'close');
});

describe('document content reminder', () => {
  it('requires a source to keep the passage and exposes evidence on demand', async () => {
    const undo = vi.fn(), explain = vi.fn();
    render(<DocumentContentReminder event={event} onUndo={undo} onExplain={explain} />);
    const dialog = screen.getByRole('dialog', { name: '核对粘贴来源' });
    expect(dialog).toHaveAccessibleDescription(/不自动扣分/);
    expect(screen.getByRole('heading', { name: '核对粘贴来源' })).toHaveFocus();
    const details = dialog.querySelector('details')!;
    expect(details.open).toBe(false);
    fireEvent.click(screen.getByText('查看粘贴片段与任务要求'));
    expect(details.open).toBe(true);
    for (const text of [event.excerpt, event.requirementQuote, event.reason]) expect(screen.getByText(text)).toBeVisible();
    const save = screen.getByRole('button', { name: '保存说明并继续' });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByRole('combobox', { name: '内容来源' }), { target: { value: 'other' } });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText('补充说明'), { target: { value: '课后讨论时记录的方案。' } });
    fireEvent.click(save);
    await waitFor(() => expect(explain).toHaveBeenCalledWith('other', '课后讨论时记录的方案。'));
    expect(undo).not.toHaveBeenCalled();
  });
  it('keeps the modal open on Escape and backdrop clicks, only withdrawing after the explicit choice', async () => {
    const undo = vi.fn(), explain = vi.fn();
    const view = render(<main><div tabIndex={0} data-slate-editor="true" contentEditable suppressContentEditableWarning>正文</div>
      <DocumentContentReminder event={event} onUndo={undo} onExplain={explain} /></main>);
    const dialog = screen.getByRole('dialog');
    expect(document.body.style.overflow).toBe('hidden');
    const cancel = new Event('cancel', { cancelable: true });
    fireEvent(dialog, cancel);
    fireEvent.click(dialog);
    expect(cancel.defaultPrevented).toBe(true);
    expect(undo).not.toHaveBeenCalled();
    expect(explain).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '关闭' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '撤销本次粘贴' }));
    await waitFor(() => expect(undo).toHaveBeenCalledOnce());
    view.rerender(<main><div tabIndex={0} data-slate-editor="true" contentEditable suppressContentEditableWarning>正文</div></main>);
    expect(screen.getByText('正文')).toHaveFocus();
    expect(document.body.style.overflow).toBe('');
  });
  it('retains input after a failed save or withdrawal and permits retry', async () => {
    const explain = vi.fn().mockRejectedValue(new Error('来源说明暂未保存，请重试。'));
    const undo = vi.fn().mockRejectedValueOnce(new Error('版本发生变化')).mockResolvedValueOnce(undefined);
    render(<DocumentContentReminder event={event} onUndo={undo} onExplain={explain} />);
    fireEvent.change(screen.getByLabelText('内容来源'), { target: { value: 'template' } });
    fireEvent.change(screen.getByLabelText('补充说明（可选）'), { target: { value: '我在模板上做了修改。' } });
    fireEvent.click(screen.getByRole('button', { name: '保存说明并继续' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('暂未保存'));
    expect(explain).toHaveBeenCalledWith('template', '我在模板上做了修改。');
    expect(screen.getByLabelText('补充说明（可选）')).toHaveValue('我在模板上做了修改。');
    fireEvent.click(screen.getByRole('button', { name: '撤销本次粘贴' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('版本发生变化'));
    fireEvent.click(screen.getByRole('button', { name: '撤销本次粘贴' }));
    await waitFor(() => expect(undo).toHaveBeenCalledTimes(2));
  });
});
