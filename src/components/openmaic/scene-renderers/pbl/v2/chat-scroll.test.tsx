import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PBLProjectV2 } from '@openmaic/lib/pbl/v2/types';
import type { StreamDisplayState } from './use-instructor-stream';

vi.mock('@openmaic/lib/hooks/use-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@openmaic/components/audio/speech-button', () => ({ SpeechButton: () => null }));
vi.mock('@openmaic/components/ui/avatar-display', () => ({ AvatarDisplay: () => <span /> }));
vi.mock('./markdown-text', () => ({ MarkdownText: ({ content }: { content: string }) => <p>{content}</p> }));
vi.mock('./use-instructor-stream', () => ({ useInstructorStream: () => ({
  streaming: false, status: 'idle', draftAssistant: '', streamCommittedOutput: false,
  error: null, simPhase: null, run: vi.fn(), clearError: vi.fn(),
}) }));

import { PBLV2Chat } from './chat';

function project(): PBLProjectV2 {
  return {
    uiPhase: 'workspace', title: 'Project', description: '', status: 'in_progress',
    createdAt: '2026-10-28T00:00:00Z',
    roles: [{ id: 'instructor', type: 'instructor', name: 'Instructor' }],
    milestones: [], evaluations: [], submissions: [], engagementEvents: [],
    threads: [{ agentId: 'instructor', messages: [] }],
  } as unknown as PBLProjectV2;
}
function stream(text: string): StreamDisplayState {
  return { status: 'instructor', draftAssistant: text, streamCommittedOutput: false } as StreamDisplayState;
}

describe('PBL external streaming scroll', () => {
  it('follows external tokens near the bottom, retains historical reading through commit, and jumps locally', async () => {
    const saved = project();
    const props = { project: saved, onProjectChange: vi.fn(), instructorStreaming: true, onInstructorStreamingChange: vi.fn() };
    const view = render(<PBLV2Chat {...props} externalStream={stream('first')} />);
    const viewport = view.container.querySelector<HTMLElement>('.pbl-v2-scroll-fade')!;
    let height = 1000;
    let top = 700;
    Object.defineProperties(viewport, {
      scrollHeight: { configurable: true, get: () => height },
      clientHeight: { configurable: true, get: () => 300 },
      scrollTop: { configurable: true, get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, height - 300)); } },
      getBoundingClientRect: { configurable: true, value: () => ({ top: 40, bottom: 340, left: 20, right: 420, width: 400, height: 300, x: 20, y: 40, toJSON() {} }) },
    });
    viewport.style.lineHeight = '20px';
    fireEvent.scroll(viewport);
    height = 1100;
    view.rerender(<PBLV2Chat {...props} externalStream={stream('first more tokens')} />);
    await waitFor(() => expect(viewport.scrollTop).toBe(800));

    viewport.scrollTop = 400;
    fireEvent.scroll(viewport);
    expect(await screen.findByRole('button', { name: '回到最新消息' })).toBeVisible();
    height = 1250;
    view.rerender(<PBLV2Chat {...props} externalStream={stream('first more tokens and continuation')} />);
    expect(viewport.scrollTop).toBe(400);

    height = 1350;
    const committed = { ...saved, threads: [{ agentId: 'instructor', messages: [{
      id: 'committed', roleType: 'instructor', content: 'Complete formatted response', createdAt: '2026-10-28T00:00:01Z',
    }] }] } as unknown as PBLProjectV2;
    view.rerender(<PBLV2Chat {...props} project={committed} instructorStreaming={false} externalStream={null} />);
    expect(viewport.scrollTop).toBe(400);
    fireEvent.click(screen.getByRole('button', { name: '回到最新消息' }));
    await waitFor(() => expect(viewport.scrollTop).toBe(1050));
  });
});
