import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGenerationProgressWriter } from './progress-persistence';
import { Prisma } from '@prisma/client';
const expired = () => new Prisma.PrismaClientKnownRequestError(
  'Transaction API error: Transaction already closed: A commit cannot be executed on an expired transaction. The timeout was 10000 ms, however 13358 ms passed.',
  { code: 'P2028', clientVersion: '6.19.3' },
);
afterEach(() => vi.useRealTimers());
describe('display-only progress coalescing', () => {
  it('recovers a confirmed expired transaction without poisoning later page progress', async () => {
    vi.useFakeTimers();
    const written: number[] = [];
    const persist = vi.fn().mockRejectedValueOnce(expired()).mockImplementation(async (value) => { written.push(value.completed); });
    const writer = createGenerationProgressWriter(persist);
    const first = writer.push({ step: 'content', completed: 0 });
    await vi.advanceTimersByTimeAsync(100);
    await first;
    await writer.push({ step: 'content', completed: 7 });
    await writer.flush();
    expect(written).toEqual([0, 7]);
    expect(persist).toHaveBeenCalledTimes(3);
    writer.close();
  });
  it('bounds rollback retries and surfaces persistent failure to the final flush', async () => {
    vi.useFakeTimers();
    const error = expired();
    const persist = vi.fn().mockRejectedValue(error);
    const writer = createGenerationProgressWriter(persist);
    const result = writer.push({ step: 'content' }).catch(value => value);
    await vi.runAllTimersAsync();
    expect(await result).toBe(error);
    await expect(writer.flush()).rejects.toBe(error);
    expect(persist).toHaveBeenCalledTimes(3);
    writer.close();
  });
  it.each([
    new Error('GENERATION_JOB_EXECUTION_LOST'),
    new Error('Transaction already closed: expired transaction'),
    new Prisma.PrismaClientKnownRequestError('Transaction outcome unknown', { code: 'P2028', clientVersion: '6.19.3' }),
    new Prisma.PrismaClientKnownRequestError('Connection lost', { code: 'P1017', clientVersion: '6.19.3' }),
  ])('does not replay identity loss or unconfirmed database outcomes: %s', async (error) => {
    const persist = vi.fn().mockRejectedValue(error);
    const writer = createGenerationProgressWriter(persist);
    await expect(writer.push({ step: 'content' })).rejects.toBe(error);
    expect(persist).toHaveBeenCalledOnce();
    writer.close();
  });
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
