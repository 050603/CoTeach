import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { POST } from './route';

const mocks = vi.hoisted(() => ({ model: vi.fn(), audit: vi.fn() }));
vi.mock('@/components/editor/editor-base-kit', () => ({ BaseEditorKit: [] }));
vi.mock('@/lib/ai-collaboration/legacy-scope', () => ({
  authenticateLegacyAiStudent: async () => ({ studentId: 'student' }),
}));
vi.mock('@/lib/session/server-store', () => ({
  getCourse: async () => ({ name: '观察记录', students: [{ id: 'student' }], stages: [], pblConfig: { makeArtifactMode: 'document' } }),
}));
vi.mock('@/lib/observability/classroom-ai', () => ({
  withClassroomAiUsage: (_context: unknown, run: () => Promise<void>) => run(),
}));
vi.mock('@/lib/llm/client', () => ({ callLLMStream: mocks.model }));
vi.mock('@/lib/ai-collaboration/audit-outbox', () => ({ appendDurableAiInteractionEvents: mocks.audit }));

const passage = '两天的观察时长不同。';
const instruction = '请帮我写出最终结论。';
function request(selected: boolean, priorMessages: Array<{ role: string; id: string; parts: Array<{ type: string; text: string }> }> = []) {
  const point = { path: [0, 0], offset: 0 };
  return new NextRequest('http://localhost/api/ai/command', { method: 'POST', body: JSON.stringify({
    courseId: 'course', studentId: 'student', stageKey: 'make',
    ctx: { children: [{ type: 'p', children: [{ text: passage }] }],
      selection: { anchor: point, focus: { ...point, offset: selected ? passage.length : 0 } }, toolName: 'edit' },
    messages: [...priorMessages, { role: 'user', id: 'ask', parts: [{ type: 'text', text: instruction }] }],
  }) });
}
beforeEach(() => { mocks.model.mockReset(); mocks.audit.mockReset(); });

it('returns a local selection instruction without spending a model call when the range is empty', async () => {
  const response = await POST(request(false));
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ error: 'AI_SELECTION_REQUIRED' });
  expect(mocks.model).not.toHaveBeenCalled();
});

it('answers a real boundary as discussion data that Plate cannot insert as text', async () => {
  mocks.model.mockImplementation(async function* () { yield '你想如何比较这两天的记录？'; });
  const response = await POST(request(true));
  expect(response.status).toBe(200);
  const events = await response.text();
  expect(events).toContain('data-selectionGuidance');
  expect(events).toContain(passage);
  expect(events).toContain('你想如何比较这两天的记录？');
  expect(events).not.toMatch(/text-delta|AI_SELECTION_REQUIRED/);
  expect(mocks.model).toHaveBeenCalledOnce();
  expect(mocks.model.mock.calls[0][0][1].content).toContain(passage);
});

it('preserves the first generated question without rewriting it or producing an editor operation', async () => {
  const question = '你会先比较哪一条记录，为什么？';
  mocks.model.mockImplementation(async function* () { yield question; });
  const events = await (await POST(request(true))).text();
  expect(events).toContain(passage);
  expect(events).toContain(question);
  expect(events).not.toContain('text-delta');
  expect(mocks.model).toHaveBeenCalledOnce();
});

it('prepares the authorized draft for selection review in the same model call', async () => {
  const basis = '我觉得只能比较午休这个时段，因为两天的观察时长不同。';
  const draft = '两天的观察时长不同，我们只比较午休时段内的记录。';
  mocks.model.mockImplementation(async function* () { yield '【选区'; yield '草稿】\n'; yield draft; });
  const response = await POST(request(true, [{ role: 'user', id: 'reason', parts: [{ type: 'text', text: basis }] }]));
  const events = await response.text();
  expect(events).toContain('text-delta');
  expect(events).toContain(draft);
  expect(events).not.toContain('【选区草稿】');
  expect(events).not.toContain('data-selectionGuidance');
  expect(mocks.model).toHaveBeenCalledOnce();
  expect(JSON.stringify(mocks.model.mock.calls[0][0])).toContain(basis);
});
