import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useThinkingTimers } from '@openmaic/lib/agent/client/thinking-timers';

const state = vi.hoisted(() => ({
  message: {
    id: 'message-1',
    status: { type: 'running' },
    content: [] as { type: string; text?: string }[],
  },
}));

vi.mock('@assistant-ui/react', () => ({
  useMessage: (selector: (message: typeof state.message) => unknown) => selector(state.message),
}));
vi.mock('@openmaic/lib/hooks/use-i18n', () => ({ useI18n: () => ({
  t: (key: string) => {
    const labels: Record<string, string> = {
      'edit.agent.thinking': '思考中…',
      'edit.agent.thought': '已思考',
      'edit.agent.stopped': '已停止',
      'edit.agent.reasoning': '思考过程',
    };
    return labels[key] ?? key;
  },
}) }));

import { ReasoningPart } from './reasoning-part';

afterEach(() => { useThinkingTimers.getState().clear(); });

describe('editor reasoning activity', () => {
  it('shows only the current reasoning block as active when timing data has not arrived', () => {
    state.message.status = { type: 'running' };
    state.message.content = [
      { type: 'reasoning', text: 'first block' },
      { type: 'tool-call' },
      { type: 'reasoning', text: 'second block' },
    ];
    const view = render(<><ReasoningPart text="first block" /><ReasoningPart text="second block" /></>);
    expect(screen.getAllByRole('button', { name: '思考中' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: '已思考' })).toBeInTheDocument();

    state.message.content.push({ type: 'text', text: 'answer' });
    view.rerender(<><ReasoningPart text="first block" /><ReasoningPart text="second block" /></>);
    expect(screen.queryByRole('button', { name: '思考中' })).toBeNull();
    expect(screen.getAllByRole('button', { name: '已思考' })).toHaveLength(2);
  });

  it('stops the earlier reasoning indicator as soon as a tool follows, even with an open timer', () => {
    state.message.status = { type: 'running' };
    state.message.content = [{ type: 'reasoning', text: 'first block' }, { type: 'tool-call' }];
    useThinkingTimers.getState().observe('message-1:0', { end: false, now: Date.now() });
    const view = render(<ReasoningPart text="first block" />);
    expect(screen.getByRole('button', { name: '已思考' })).toBeInTheDocument();
    expect(view.container.querySelector('.ai-thinking-shimmer')).toBeNull();
  });

  it('marks only the interrupted active block as stopped', () => {
    state.message.status = { type: 'incomplete' };
    state.message.content = [
      { type: 'reasoning', text: 'first block' },
      { type: 'tool-call' },
      { type: 'reasoning', text: 'second block' },
    ];
    render(<><ReasoningPart text="first block" /><ReasoningPart text="second block" /></>);
    expect(screen.getByRole('button', { name: '已思考' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '已停止' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '思考中' })).toBeNull();
  });
});
