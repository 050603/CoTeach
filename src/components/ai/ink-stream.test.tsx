import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InkStreamMarkdown } from './ink-stream';
import { AiThinkingStatus, normalizeAiThinkingLabel } from './ai-thinking-status';

let reduced = false;
let visibility: DocumentVisibilityState = 'visible';
let mediaListeners: Set<() => void>;
const visibilityDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');

beforeEach(() => {
  reduced = false;
  visibility = 'visible';
  mediaListeners = new Set();
  vi.stubGlobal('matchMedia', vi.fn(() => ({
    get matches() { return reduced; },
    addEventListener: (_event: string, listener: () => void) => mediaListeners.add(listener),
    removeEventListener: (_event: string, listener: () => void) => mediaListeners.delete(listener),
  })));
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  if (visibilityDescriptor) Object.defineProperty(document, 'visibilityState', visibilityDescriptor);
  else delete (document as unknown as Record<string, unknown>).visibilityState;
});

describe('ink stream rendering', () => {
  it('animates newly added characters without animating the visible prefix again', async () => {
    const view = render(<InkStreamMarkdown active>你好</InkStreamMarkdown>);
    const animated = () => [...view.container.querySelectorAll<HTMLElement>('[data-sd-animate]')];
    await waitFor(() => expect(animated()).toHaveLength(2));
    expect(animated().map(node => node.style.getPropertyValue('--sd-duration'))).toEqual(['200ms', '200ms']);
    view.rerender(<InkStreamMarkdown active>你好世界</InkStreamMarkdown>);
    await waitFor(() => expect(animated()).toHaveLength(4));
    expect(animated().map(node => node.style.getPropertyValue('--sd-duration'))).toEqual(['0ms', '0ms', '200ms', '200ms']);
    expect(animated().every(node => !node.style.getPropertyValue('--sd-delay'))).toBe(true);
  });

  it('keeps completed history static and preserves markdown links and code', () => {
    const view = render(<InkStreamMarkdown linkSafety={{ enabled: false }}>{'已保存的 **回答** [教材](https://example.com)\n\n```python\nprint(1)\n```'}</InkStreamMarkdown>);
    expect(view.container.querySelector('[data-sd-animate]')).toBeNull();
    expect(screen.getByRole('link', { name: '教材' })).toHaveAttribute('href', 'https://example.com/');
    expect(view.container.querySelector('pre code')).toHaveTextContent('print(1)');
  });

  it('settles a newly received complete result back to static markup after 250ms', () => {
    vi.useFakeTimers();
    const view = render(<InkStreamMarkdown reveal>新收到的结果</InkStreamMarkdown>);
    expect(view.container.querySelector('[data-sd-animate]')).not.toBeNull();
    act(() => vi.advanceTimersByTime(250));
    expect(view.container.querySelector('[data-sd-animate]')).toBeNull();
    expect(screen.getByText('新收到的结果')).toBeVisible();
    view.rerender(<InkStreamMarkdown reveal>新收到的结果</InkStreamMarkdown>);
    expect(view.container.querySelector('[data-sd-animate]')).toBeNull();
  });

  it('disables token animation in reduced motion and when the page is hidden', () => {
    reduced = true;
    const view = render(<InkStreamMarkdown active>即时可读</InkStreamMarkdown>);
    expect(view.container.querySelector('[data-sd-animate]')).toBeNull();
    act(() => { reduced = false; visibility = 'hidden'; mediaListeners.forEach(listener => listener()); });
    view.rerender(<InkStreamMarkdown active>隐藏页面的新增内容</InkStreamMarkdown>);
    expect(view.container.querySelector('[data-sd-animate]')).toBeNull();
    expect(view.container).toHaveTextContent('隐藏页面的新增内容');
  });
});

describe('AI thinking status', () => {
  it('rotates visual text while keeping the live region stable, then cleans up', () => {
    vi.useFakeTimers();
    const view = render(<AiThinkingStatus />);
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    const accessibleText = status.querySelector('span:not([aria-hidden])');
    const initial = accessibleText?.textContent;
    act(() => vi.advanceTimersByTime(2_500));
    expect(status.querySelector('[data-ai-thinking-text]')).toHaveTextContent('正在梳理你的问题');
    expect(status.querySelectorAll('[data-ai-thinking-dots]')).toHaveLength(1);
    expect(accessibleText?.textContent).toBe(initial);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
    expect(mediaListeners.size).toBe(0);
  });

  it('pauses rotation while hidden or in reduced motion and preserves real phases', () => {
    vi.useFakeTimers();
    const view = render(<AiThinkingStatus label="正在排队…" phase="queued" />);
    act(() => { visibility = 'hidden'; document.dispatchEvent(new Event('visibilitychange')); });
    expect(vi.getTimerCount()).toBe(0);
    act(() => vi.advanceTimersByTime(10_000));
    expect(view.container.querySelector('[data-ai-thinking-text]')?.textContent).toBe('正在排队');
    act(() => { visibility = 'visible'; document.dispatchEvent(new Event('visibilitychange')); });
    act(() => vi.advanceTimersByTime(2_500));
    expect(view.container.querySelector('[data-ai-thinking-text]')?.textContent).toBe('正在排队');
    expect(vi.getTimerCount()).toBe(0);
    view.rerender(<AiThinkingStatus inlineOnly label="正在发送…" phase="sending" />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(view.container.querySelector('[data-ai-thinking-text]')?.textContent).toBe('正在发送');
    act(() => { reduced = true; mediaListeners.forEach(listener => listener()); });
    expect(vi.getTimerCount()).toBe(0);
    expect(view.container.querySelector('[data-ai-thinking-text]')?.textContent).toBe('正在发送');
    expect(view.container.querySelector('[data-ai-thinking-dots]')).toHaveAttribute('data-paused', 'true');
  });

  it.each(['正在思考…', '正在思考……', '正在思考...', '正在思考．．．', '正在思考⋯ ', '正在思考'])
    ('shows only one status and one decorative indicator for %s', label => {
      vi.useFakeTimers();
      const view = render(<AiThinkingStatus label={label} />);
      expect(normalizeAiThinkingLabel(label)).toBe('正在思考');
      expect(view.container.querySelectorAll('[data-ai-thinking-status]')).toHaveLength(1);
      expect(view.container.querySelectorAll('[data-ai-thinking-dots]')).toHaveLength(1);
      expect(view.container.querySelectorAll('[data-ai-thinking-dots] i')).toHaveLength(3);
      expect(view.container.querySelector('[data-ai-thinking-text]')?.textContent).toBe('正在思考');
      act(() => vi.advanceTimersByTime(10_000));
      expect(view.container.querySelector('[data-ai-thinking-text]')?.textContent).toBe('正在思考');
      expect(vi.getTimerCount()).toBe(0);
    });
});
