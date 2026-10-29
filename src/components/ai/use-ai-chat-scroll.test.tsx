import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useCallback } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAiChatScroll } from './use-ai-chat-scroll';
import { AiChatScrollButton } from './ai-chat-scroll-button';

let height = 1000;
let viewportHeight = 200;
let rect = { left: 100, right: 500, top: 100, bottom: 500, width: 400, height: 400 };
const observers = new Set<{ callback: ResizeObserverCallback; targets: Set<Element> }>();

function Harness({ version = 1, scope = 'one' }: { version?: number; scope?: string }) {
  const { scrollRef, contentRef, onScroll, jumpToLatest, showJump } = useAiChatScroll({ contentKey: version, resetKey: scope });
  const attach = useCallback((element: HTMLDivElement | null) => {
    scrollRef.current = element;
    if (!element) return;
    let top = 0;
    Object.defineProperties(element, {
      scrollHeight: { get: () => height }, clientHeight: { get: () => viewportHeight },
      scrollTop: { get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, height - viewportHeight)); } },
    });
    element.getBoundingClientRect = () => ({ ...rect, x: rect.left, y: rect.top, toJSON: () => ({}) });
  }, [scrollRef]);
  return <><div aria-label="消息" onScroll={onScroll} ref={attach} role="log" style={{ lineHeight: '20px' }}>
    <div data-testid="content" ref={contentRef}>{version}</div>
  </div><AiChatScrollButton onClick={jumpToLatest} scrollRef={scrollRef} show={showJump} /></>;
}

beforeEach(() => {
  height = 1000;
  viewportHeight = 200;
  rect = { left: 100, right: 500, top: 100, bottom: 500, width: 400, height: 400 };
  vi.stubGlobal('ResizeObserver', class {
    record: { callback: ResizeObserverCallback; targets: Set<Element> };
    constructor(callback: ResizeObserverCallback) { this.record = { callback, targets: new Set() }; observers.add(this.record); }
    observe(target: Element) { this.record.targets.add(target); }
    disconnect() { observers.delete(this.record); }
  });
});
afterEach(() => { cleanup(); observers.clear(); vi.unstubAllGlobals(); });
const resize = () => act(() => { for (const observer of [...observers]) observer.callback([], {} as ResizeObserver); });

describe('AI chat reading and following', () => {
  it('follows within three to four lines, pauses farther up and resumes only on return', () => {
    const view = render(<Harness />);
    const log = screen.getByRole('log');
    expect(log.scrollTop).toBe(800);
    log.scrollTop = 750; fireEvent.scroll(log); // 2.5 lines away.
    height = 1200; view.rerender(<Harness version={2} />);
    expect(log.scrollTop).toBe(1000);
    log.scrollTop = 760; fireEvent.scroll(log);
    expect(screen.getByRole('button', { name: '回到最新消息' })).toBeVisible();
    height = 1800; view.rerender(<Harness version={3} />);
    expect(log.scrollTop).toBe(760);
    height = 1700; resize(); // Markdown finalization/image layout must not drag reading.
    expect(log.scrollTop).toBe(760);
    fireEvent.click(screen.getByRole('button', { name: '回到最新消息' }));
    expect(log.scrollTop).toBe(1500);
    expect(screen.queryByRole('button', { name: '回到最新消息' })).toBeNull();
    height = 1900; resize();
    expect(log.scrollTop).toBe(1700);
  });

  it('does not interpret a large incoming batch as manual scrolling', () => {
    height = 200;
    const view = render(<Harness />);
    const log = screen.getByRole('log');
    height = 2000;
    fireEvent.scroll(log); // Same top, newly increased scrollHeight.
    view.rerender(<Harness version={2} />);
    expect(log.scrollTop).toBe(1800);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('respects an upward scroll when the next chunk renders before its scroll event', () => {
    const view = render(<Harness />);
    const log = screen.getByRole('log');
    log.scrollTop = 550; // The browser has moved; its scroll event is still queued.
    height = 1500;
    view.rerender(<Harness version={2} />);
    expect(log.scrollTop).toBe(550);
    expect(screen.getByRole('button', { name: '回到最新消息' })).toBeVisible();
    height = 1400; resize();
    expect(log.scrollTop).toBe(550);
  });

  it('keeps following after a small queued scroll even when a large chunk then arrives', () => {
    const view = render(<Harness />);
    const log = screen.getByRole('log');
    log.scrollTop = 770;
    height = 2200;
    view.rerender(<Harness version={2} />);
    expect(log.scrollTop).toBe(2000);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('accepts further manual movement while paused even before its scroll event arrives', () => {
    const view = render(<Harness />);
    const log = screen.getByRole('log');
    log.scrollTop = 500; fireEvent.scroll(log);
    log.scrollTop = 300;
    height = 1400; view.rerender(<Harness version={2} />);
    expect(log.scrollTop).toBe(300);
    log.scrollTop = 100;
    fireEvent.click(screen.getByRole('button', { name: '回到最新消息' }));
    expect(log.scrollTop).toBe(1200);
    log.scrollTop = 300; fireEvent.scroll(log);
    log.scrollTop = 1160;
    height = 2000; view.rerender(<Harness version={3} />);
    expect(log.scrollTop).toBe(1800);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('resumes when manually scrolled near the bottom and observes delayed content height', () => {
    render(<Harness />);
    const log = screen.getByRole('log');
    log.scrollTop = 300; fireEvent.scroll(log);
    log.scrollTop = 740; fireEvent.scroll(log);
    expect(screen.queryByRole('button')).toBeNull();
    height = 1300; resize();
    expect(log.scrollTop).toBe(1100);
    expect([...observers].some(observer => observer.targets.has(screen.getByTestId('content')))).toBe(true);
  });

  it('keeps a paused location when the viewport resizes and resets for a different chat', () => {
    const view = render(<Harness />);
    const log = screen.getByRole('log');
    log.scrollTop = 300; fireEvent.scroll(log);
    viewportHeight = 300; resize();
    expect(log.scrollTop).toBe(300);
    view.rerender(<Harness scope="two" />);
    expect(log.scrollTop).toBe(700);
    view.unmount();
    expect(observers.size).toBe(0);
  });

  it('floats the icon at the visible viewport center rather than the content end', () => {
    render(<Harness />);
    const log = screen.getByRole('log');
    log.scrollTop = 300; fireEvent.scroll(log);
    const button = screen.getByRole('button', { name: '回到最新消息' });
    expect(button.style.left).toBe('300px');
    expect(button.style.top).toBe('490px');
    expect(log.contains(button)).toBe(false);
    rect.bottom = 2000;
    act(() => window.dispatchEvent(new Event('resize')));
    expect(button.style.top).toBe(`${window.innerHeight - 10}px`);
    rect.width = 0; rect.right = rect.left;
    resize();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
