import { act, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const preview = vi.hoisted(() => ({ load: vi.fn(), ready: undefined as (() => void) | undefined }));
vi.mock('./rich-document-preview-content', async () => {
  preview.load();
  await new Promise<void>(resolve => { preview.ready = resolve; });
  return { RichDocumentPreviewContent: ({ html }: { html: string }) => <div>{html}</div> };
});

import { RichDocumentPreview } from './rich-document-preview';

describe('document preview loading boundary', () => {
  it('defers Plate until a preview is shown and preserves size and the newest draft during loading', async () => {
    expect(preview.load).not.toHaveBeenCalled();
    const { container, rerender } = render(<RichDocumentPreview html="第一版草稿" minHeight={280} className="saved-preview" />);
    expect(screen.getByRole('status').textContent).toContain('正在加载文档预览');
    const shell = container.querySelector<HTMLElement>('[data-document-preview=true]')!;
    expect(shell.style.minHeight).toBe('280px');
    expect(shell.classList.contains('saved-preview')).toBe(true);
    await waitFor(() => expect(preview.load).toHaveBeenCalledOnce());
    rerender(<RichDocumentPreview html="最新保存草稿" minHeight={280} className="saved-preview" />);
    await act(async () => { preview.ready!(); });
    expect(await screen.findByText('最新保存草稿')).toBeTruthy();
    expect(screen.queryByText('第一版草稿')).toBeNull();
    expect(preview.load).toHaveBeenCalledOnce();
  });
});
