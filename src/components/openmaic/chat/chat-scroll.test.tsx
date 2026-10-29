import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatSession } from '@openmaic/lib/types/chat';

const state = vi.hoisted(() => ({ sessions: [] as ChatSession[], scenes: [] }));
vi.mock('@openmaic/lib/hooks/use-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/hooks/use-display-scale', () => ({ useDisplayScale: () => 1 }));
vi.mock('@openmaic/lib/store', () => ({ useStageStore: (select: (value: typeof state) => unknown) => select(state) }));
vi.mock('./use-chat-sessions', () => ({ useChatSessions: () => ({
  sessions: state.sessions,
  expandedSessionIds: new Set(state.sessions.map((session) => session.id)),
  isStreaming: true,
  endSession: vi.fn(),
}) }));
vi.mock('./session-list', () => ({ SessionList: ({ sessions }: { sessions: ChatSession[] }) => (
  <div data-testid="session-list">{sessions.flatMap((session) => session.messages.map((message) => (
    <p key={message.id}>{message.parts.map((part) => part.type === 'text' ? part.text : '').join('')}</p>
  )))}</div>
) }));
vi.mock('./lecture-notes-view', () => ({ LectureNotesView: () => <div>lecture notes</div> }));
vi.mock('@openmaic/components/ui/avatar-display', () => ({ AvatarDisplay: () => <span /> }));
vi.mock('@openmaic/lib/store/user-profile', () => ({ useUserProfileStore: () => '' }));
vi.mock('@/components/ai/ink-stream', () => ({
  InkStreamMarkdown: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  useAiMotionEnabled: () => false,
}));
vi.mock('./inline-action-tag', () => ({ InlineActionTag: () => null }));

import { ChatArea, type ChatAreaRef } from './chat-area';
import { ChatSessionComponent } from './chat-session';

function session(text = 'first answer', second = false): ChatSession {
  return {
    id: 'qa-1', type: 'qa', title: 'Question', status: 'active',
    messages: [
      { id: 'assistant-1', role: 'assistant', parts: [{ type: 'text', text }] },
      ...(second ? [{ id: 'assistant-2', role: 'assistant' as const, parts: [{ type: 'text' as const, text: 'next answer' }] }] : []),
    ],
    config: { agentIds: ['teacher'] }, toolCalls: [], pendingToolCalls: [], createdAt: 1, updatedAt: 1,
  };
}

function configureViewport(element: HTMLElement) {
  let height = 1000;
  let top = 700;
  Object.defineProperties(element, {
    scrollHeight: { configurable: true, get: () => height },
    clientHeight: { configurable: true, get: () => 300 },
    scrollTop: { configurable: true, get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, height - 300)); } },
    scrollTo: { configurable: true, value: ({ top: value }: ScrollToOptions) => { element.scrollTop = value ?? 0; } },
    getBoundingClientRect: { configurable: true, value: () => ({ top: 40, bottom: 340, left: 20, right: 360, width: 340, height: 300, x: 20, y: 40, toJSON() {} }) },
  });
  element.style.fontSize = '14px';
  element.style.lineHeight = '20px';
  return { grow: () => { height += 120; } };
}

const originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
beforeEach(() => { state.sessions = [session()]; });
afterEach(() => {
  vi.restoreAllMocks();
  if (originalScrollIntoView) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView);
  else delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollIntoView;
});

describe('classroom session scroll ownership', () => {
  it('shows one waiting indicator for the latest empty assistant placeholder and removes it on first text', () => {
    const pending = session('');
    pending.messages.unshift({ id: 'older-empty', role: 'assistant', parts: [{ type: 'text', text: '' }] });
    const view = render(<ChatSessionComponent session={pending} isActive isStreaming />);
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(view.container.querySelectorAll('[data-ai-thinking-dots]')).toHaveLength(1);

    view.rerender(<ChatSessionComponent session={session(' \n\t ')} isActive isStreaming />);
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(view.container.querySelectorAll('[data-ai-thinking-dots]')).toHaveLength(1);

    view.rerender(<ChatSessionComponent session={session('first streamed text')} isActive isStreaming />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('first streamed text')).toBeInTheDocument();

    view.rerender(<ChatSessionComponent session={pending} isActive isStreaming={false} />);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('keeps the outer chat viewport fixed through streamed text and new assistant bubbles, then resumes after jumping', async () => {
    const ref = createRef<ChatAreaRef>();
    const view = render(<ChatArea ref={ref} />);
    act(() => ref.current?.switchToTab('chat'));
    const viewport = screen.getByTestId('session-list').parentElement!.parentElement!;
    const geometry = configureViewport(viewport);
    fireEvent.scroll(viewport);
    viewport.scrollTop = 400;
    fireEvent.scroll(viewport);
    expect(await screen.findByRole('button', { name: '回到最新消息' })).toBeVisible();

    geometry.grow();
    state.sessions = [session('first answer continues', true)];
    view.rerender(<ChatArea ref={ref} activeBubbleId="assistant-2" />);
    await waitFor(() => expect(screen.getByText('next answer')).toBeInTheDocument());
    expect(viewport.scrollTop).toBe(400);

    fireEvent.click(screen.getByRole('button', { name: '回到最新消息' }));
    await waitFor(() => expect(viewport.scrollTop).toBe(820));
    geometry.grow();
    state.sessions = [session('a further streamed continuation', true)];
    view.rerender(<ChatArea ref={ref} activeBubbleId="assistant-2" />);
    await waitFor(() => expect(viewport.scrollTop).toBe(940));
  });

  it('lets the owner follow messages without a child scrollIntoView moving the outer page', () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView });
    const view = render(<ChatSessionComponent session={session()} isActive isStreaming activeBubbleId="assistant-1" />);
    view.rerender(<ChatSessionComponent session={session('new tokens', true)} isActive isStreaming activeBubbleId="assistant-2" />);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });
});
