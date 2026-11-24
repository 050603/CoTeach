import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/llm/client', () => ({ parseLLMJson: JSON.parse }));
import { parseSingleGeneration, singleGeneration } from './single-generation';

describe('single paid collaboration generation', () => {
  const raw = '{"message":"请核对原始记录。","support":{"sourceIds":[]}}';
  const setup = () => ({ fingerprint: 'current-input', generate: vi.fn().mockResolvedValue(raw),
    checkpoint: vi.fn().mockResolvedValue(undefined), record: vi.fn().mockResolvedValue(undefined),
    signal: new AbortController().signal });

  it('checkpoints exact paid bytes before parsing or recording them', async () => {
    const input = setup();
    const order: string[] = [];
    input.generate.mockImplementation(async () => { order.push('generate'); return raw; });
    input.checkpoint.mockImplementation(async () => { order.push('checkpoint'); });
    input.record.mockImplementation(async () => { order.push('record'); });
    expect(await singleGeneration(input)).toEqual(JSON.parse(raw));
    expect(order).toEqual(['generate', 'checkpoint', 'record']);
    expect(input.checkpoint).toHaveBeenCalledExactlyOnceWith({ singleGeneration: { fingerprint: 'current-input', raw } });
    expect(input.record).toHaveBeenCalledWith(expect.objectContaining({ raw, attempt: 1, validation: 'valid', sha256: expect.stringMatching(/^[a-f0-9]{64}$/) }));
  });

  it('replays a matching checkpoint with no generation or paid review', async () => {
    const input = setup();
    expect(await singleGeneration({ ...input, prepared: { singleGeneration: { fingerprint: 'current-input', raw } } })).toEqual(JSON.parse(raw));
    expect(input.generate).not.toHaveBeenCalled();
    expect(input.checkpoint).not.toHaveBeenCalled();
    expect(input.record).toHaveBeenCalledOnce();
  });

  it('does not reuse paid output from a different prompt or contract version', async () => {
    const input = setup();
    await expect(singleGeneration({ ...input, prepared: { singleGeneration: { fingerprint: 'previous-version', raw } } }))
      .rejects.toMatchObject({ code: 'AI_REQUEST_CONTEXT_CHANGED', status: 409 });
    expect(input.generate).not.toHaveBeenCalled();
  });

  it('retains malformed output and records one invalid attempt without a repair call', async () => {
    const input = setup();
    input.generate.mockResolvedValue('malformed output');
    await expect(singleGeneration(input)).rejects.toMatchObject({ reason: 'INVALID_JSON', attempts: 1 });
    expect(input.checkpoint).toHaveBeenCalledWith({ singleGeneration: { fingerprint: 'current-input', raw: 'malformed output' } });
    expect(input.record).toHaveBeenCalledWith(expect.objectContaining({ raw: 'malformed output', validation: 'invalid-json', attempt: 1 }));
    expect(input.generate).toHaveBeenCalledOnce();
  });

  it('cannot buy a second generation after malformed paid output is checkpointed', async () => {
    const input = setup();
    await expect(singleGeneration({ ...input, prepared: { singleGeneration: { fingerprint: 'current-input', raw: 'broken' } } })).rejects.toMatchObject({ reason: 'INVALID_JSON' });
    expect(input.generate).not.toHaveBeenCalled();
    expect(input.checkpoint).not.toHaveBeenCalled();
  });

  it('recovers one complete answer envelope from the original checkpoint without a second call', async () => {
    const input = setup();
    const wrapped = JSON.stringify([JSON.parse(raw)]);
    expect(await singleGeneration({ ...input, allowTextReply: true, prepared: { singleGeneration: { fingerprint: 'current-input', raw: wrapped } } })).toEqual(JSON.parse(raw));
    expect(input.record).toHaveBeenCalledWith(expect.objectContaining({ raw: wrapped, validation: 'valid' }));
    expect(input.generate).not.toHaveBeenCalled();
    for (const invalid of [`[${raw},${raw}]`, `[[${raw}]]`, `[${raw}`, '[1]', '[]']) {
      expect(() => parseSingleGeneration(invalid, true)).toThrow();
    }
    expect(() => parseSingleGeneration(wrapped)).toThrow();
  });

  it('does not generate or commit after a request has already been cancelled', async () => {
    const input = setup();
    const controller = new AbortController();
    controller.abort(new Error('student cancelled'));
    await expect(singleGeneration({ ...input, signal: controller.signal })).rejects.toThrow('student cancelled');
    expect(input.generate).not.toHaveBeenCalled();
    expect(input.checkpoint).not.toHaveBeenCalled();
    expect(input.record).not.toHaveBeenCalled();
  });

  it('keeps paid bytes for recovery when the deadline arrives during the audit', async () => {
    const input = setup();
    const controller = new AbortController();
    input.record.mockImplementation(async () => { controller.abort(new Error('deadline reached')); });
    await expect(singleGeneration({ ...input, signal: controller.signal })).rejects.toThrow('deadline reached');
    expect(input.checkpoint).toHaveBeenCalledWith({ singleGeneration: { fingerprint: 'current-input', raw } });
    expect(input.generate).toHaveBeenCalledOnce();
  });

  it('keeps Markdown or complete public fields from a broken envelope as a read-only reply', async () => {
    const input = setup();
    const body = '[观察记录](#当天)\n\n温度是一项直接记录。';
    expect(parseSingleGeneration(body, true)).toEqual({ kind: 'discussion', message: body });
    input.generate.mockResolvedValue('{"message":"这是清单。","reason":"内部推断","deliverable":{"content":"完整清单。","documentActions":[');
    expect(await singleGeneration({ ...input, allowTextReply: true })).toEqual({ kind: 'discussion', message: '这是清单。\n\n完整清单。' });
    expect(input.generate).toHaveBeenCalledOnce();
    expect(() => parseSingleGeneration('{"reason":"内部推断","message":', true)).toThrow();
  });

  it('only fills a missing outer delimiter and never invents incomplete content', () => {
    expect(parseSingleGeneration('{"message":"可读回答","support":{"sourceIds":[]}')).toEqual({ message: '可读回答', support: { sourceIds: [] } });
    expect(() => parseSingleGeneration('{"message":"未完成')).toThrow();
    expect(() => parseSingleGeneration('[]')).toThrow();
  });
});
