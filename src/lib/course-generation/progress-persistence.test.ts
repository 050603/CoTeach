import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGenerationProgressWriter } from './progress-persistence';
afterEach(() => vi.useRealTimers());
describe('display-only progress coalescing', () => {
  it('stores the latest burst without delaying generation and fences later phases', async () => {
    vi.useFakeTimers();
    const written: Array<{ step: string; completed: number }> = [];
    const writer = createGenerationProgressWriter(async (value: { step: string; completed: number }) => { written.push(value); });
    await writer.push({ step: 'content', completed: 0 });
    for (let completed = 1; completed <= 20; completed++) await writer.push({ step: 'content', completed });
    expect(written).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(written.at(-1)).toEqual({ step: 'content', completed: 20 });
    await writer.push({ step: 'content', completed: 21 });
    await writer.push({ step: 'persisting', completed: 22 });
    await writer.flush(); writer.close();
    await vi.advanceTimersByTimeAsync(1000);
    expect(written.at(-1)).toEqual({ step: 'persisting', completed: 22 });
    expect(written).toHaveLength(3);
  });
  it('retains asynchronous persistence failure for the caller instead of claiming a successful final flush', async () => {
    vi.useFakeTimers();
    const failure = new Error('display storage unavailable');
    const persist = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(failure);
    const writer = createGenerationProgressWriter(persist);
    await writer.push({ step: 'content' }); await writer.push({ step: 'content' });
    await vi.advanceTimersByTimeAsync(500);
    await expect(writer.flush()).rejects.toBe(failure);
    writer.close();
    await vi.advanceTimersByTimeAsync(1000);
    expect(persist).toHaveBeenCalledTimes(2);
  });
});
