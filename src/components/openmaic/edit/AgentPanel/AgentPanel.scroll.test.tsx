import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useMemo } from 'react';
import { useExternalStoreRuntime } from '@assistant-ui/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@openmaic/lib/hooks/use-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@openmaic/components/audio/speech-button', () => ({ SpeechButton: () => null }));
vi.mock('./markdown-text', () => ({ MarkdownText: ({ text }: { text: string }) => <p>{text}</p> }));
vi.mock('./reasoning-part', () => ({ ReasoningPart: () => null }));
vi.mock('./regenerate-tool-ui', () => ({ RegenerateSceneActionsUI: () => null }));
vi.mock('./regenerate-scene-tool-ui', () => ({ RegenerateSceneUI: () => null }));
vi.mock('./edit-interactive-html-tool-ui', () => ({ EditInteractiveHtmlUI: () => null }));
vi.mock('./edit-whiteboard-tool-ui', () => ({ EditWhiteboardUI: () => null }));
vi.mock('./read-tool-ui', () => ({ ReadSceneContentUI: () => null }));

import { AgentPanel } from './AgentPanel';

function Editor({ text, naked }: { text: string; naked: boolean }) {
  const messages = useMemo(() => [{
    id: 'assistant-1', role: 'assistant' as const,
    content: [{ type: 'text' as const, text }],
  }], [text]);
  const runtime = useExternalStoreRuntime({ messages, isRunning: true, onNew: async () => {}, convertMessage: (message) => message });
  return <AgentPanel runtime={runtime} clearThread={() => {}} hasMessages canSend
    sessions={[]} activeSessionId="edit-1" switchSession={async () => {}}
    deleteSessionAndRefresh={async () => {}} refreshSessions={async () => {}} naked={naked} />;
}

function configureViewport(element: HTMLElement) {
  let height = 1200;
  let top = 900;
  Object.defineProperties(element, {
    scrollHeight: { configurable: true, get: () => height },
    clientHeight: { configurable: true, get: () => 300 },
    scrollTop: { configurable: true, get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, height - 300)); } },
    scrollTo: { configurable: true, value: ({ top: value }: ScrollToOptions) => { element.scrollTop = value ?? 0; } },
    getBoundingClientRect: { configurable: true, value: () => ({ top: 50, bottom: 350, left: 20, right: 404, width: 384, height: 300, x: 20, y: 50, toJSON() {} }) },
  });
  element.style.fontSize = '13px';
  element.style.lineHeight = '20px';
  return { grow: () => { height += 120; } };
}

describe('editor AI viewport', () => {
  it.each([true, false])('preserves the reading position and resumes shared following (naked: %s)', async (naked) => {
    const view = render(<Editor text="first streamed answer" naked={naked} />);
    const paragraph = await screen.findByText('first streamed answer');
    const viewport = paragraph.closest<HTMLElement>('[data-aui-thread-viewport]')
      ?? [...view.container.querySelectorAll<HTMLElement>('div')].find((element) => element.classList.contains('overflow-y-auto'))!;
    const geometry = configureViewport(viewport);
    fireEvent.scroll(viewport);
    viewport.scrollTop = 500;
    fireEvent.scroll(viewport);
    expect(await screen.findByRole('button', { name: '回到最新消息' })).toBeVisible();

    geometry.grow();
    view.rerender(<Editor text="first streamed answer with more tokens" naked={naked} />);
    await waitFor(() => expect(screen.getByText('first streamed answer with more tokens')).toBeInTheDocument());
    expect(viewport.scrollTop).toBe(500);

    fireEvent.click(screen.getByRole('button', { name: '回到最新消息' }));
    await waitFor(() => expect(viewport.scrollTop).toBe(1020));
    geometry.grow();
    view.rerender(<Editor text="first streamed answer with another continuation" naked={naked} />);
    await waitFor(() => expect(viewport.scrollTop).toBe(1140));
  });
});
