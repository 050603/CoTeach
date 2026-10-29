import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PBLProjectV2 } from '@openmaic/lib/pbl/v2/types';
import type { StreamDisplayState } from './use-instructor-stream';
import type { SubmissionEvaluationStatus } from './submission';

const state = vi.hoisted(() => ({ simPhase: null as 'narration' | null }));
const labels: Record<string, string> = {
  'pbl.v2.chat.thinking': 'Instructor · 思考中',
  'pbl.v2.chat.typing': 'Instructor · 输入中…',
  'pbl.v2.chat.evaluatingTask': 'Instructor · 点评任务中',
  'pbl.v2.chat.generatingMilestoneFeedback': '阶段反馈正在生成中…',
  'pbl.v2.chat.generatingFinalEval': '项目总评正在生成…',
  'pbl.v2.chat.narrating': '正在描述场景…',
  'pbl.v2.chat.evaluatingSubmission': '正在评测你的提交…',
};
vi.mock('@openmaic/lib/hooks/use-i18n', () => ({ useI18n: () => ({ t: (key: string) => labels[key] ?? key }) }));
vi.mock('@openmaic/components/audio/speech-button', () => ({ SpeechButton: () => null }));
vi.mock('@openmaic/components/ui/avatar-display', () => ({ AvatarDisplay: () => <span /> }));
vi.mock('./markdown-text', () => ({ MarkdownText: ({ content }: { content: string }) => <p>{content}</p> }));
vi.mock('./use-instructor-stream', () => ({ useInstructorStream: () => ({
  streaming: false, status: 'idle', draftAssistant: '', streamCommittedOutput: false,
  error: null, simPhase: state.simPhase, run: vi.fn(), clearError: vi.fn(),
}) }));

import { PBLV2Chat } from './chat';

function project(): PBLProjectV2 {
  return {
    uiPhase: 'workspace', title: 'Project', description: '', status: 'in_progress',
    createdAt: '2026-10-29T00:00:00Z',
    roles: [{ id: 'instructor', type: 'instructor', name: 'Instructor' }],
    milestones: [], evaluations: [], submissions: [], engagementEvents: [],
    threads: [{ agentId: 'instructor', messages: [] }],
  } as unknown as PBLProjectV2;
}

function renderStream(status: StreamDisplayState['status'] = 'instructor', draftAssistant = '',
  submissionEvaluationStatus?: SubmissionEvaluationStatus) {
  return render(<PBLV2Chat project={project()} onProjectChange={vi.fn()} instructorStreaming
    onInstructorStreamingChange={vi.fn()} submissionEvaluationStatus={submissionEvaluationStatus}
    externalStream={{ status, draftAssistant, streamCommittedOutput: false } as StreamDisplayState} />);
}

beforeEach(() => { state.simPhase = null; });
afterEach(() => vi.restoreAllMocks());

describe('PBL thinking cue ownership', () => {
  it.each([
    ['instructor', 'Instructor · 思考中'],
    ['eval-task', 'Instructor · 点评任务中'],
    ['eval-milestone', '阶段反馈正在生成中'],
    ['eval-final', '项目总评正在生成'],
  ] as const)('shows one accurate waiting cue for %s without a second generic line', (status, label) => {
    renderStream(status);
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status').querySelector('[data-ai-thinking-text]')).toHaveTextContent(label);
    expect(screen.getByRole('status').querySelectorAll('[data-ai-thinking-dots]')).toHaveLength(1);
    expect(screen.queryByText('正在思考')).toBeNull();
  });

  it('uses a single narration cue and removes the translated static ellipsis', () => {
    state.simPhase = 'narration';
    renderStream();
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.queryByText('正在描述场景…')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('正在描述场景');
  });

  it.each(['evaluating', 'followup'] as const)('gives submission %s one cue while suppressing the background stream', (phase) => {
    renderStream('instructor', '', {
      microtaskId: 'task', microtaskTitle: '观察记录', phase, startedAt: '2026-10-29T00:00:00Z',
    });
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent(phase === 'followup' ? 'Instructor · 思考中' : '正在评测你的提交');
    expect(screen.queryByText('正在思考')).toBeNull();
  });

  it('keeps a submission evaluator stream to one cue with no generic thinking below it', () => {
    renderStream('instructor', '', {
      microtaskId: 'task', microtaskTitle: '观察记录', phase: 'evaluating', streamStatus: 'eval-task',
      startedAt: '2026-10-29T00:00:00Z', draft: '',
    });
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent('Instructor · 点评任务中');
    expect(screen.queryByText('正在思考')).toBeNull();
  });

  it('replaces waiting with the actual answer and an identity heading when the first readable text arrives', async () => {
    renderStream('instructor', '回答');
    expect(screen.getAllByRole('status')).toHaveLength(1);
    await screen.findByText('回答');
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(screen.getByText('Instructor', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText(/输入中/)).toBeNull();
  });
});
