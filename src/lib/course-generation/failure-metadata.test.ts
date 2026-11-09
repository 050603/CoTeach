import { beforeEach, describe, expect, it, vi } from 'vitest';

const { saveCheckpoint } = vi.hoisted(() => ({ saveCheckpoint: vi.fn() }));
vi.mock('./checkpoint-storage', () => ({ saveGenerationCheckpoint: saveCheckpoint }));

import { saveGenerationFailureMetadata } from './failure-metadata';

beforeEach(() => { saveCheckpoint.mockReset(); });

describe('generation failure capacity metadata', () => {
  it('persists only safe capacity fields from a cause while retaining execution ownership', async () => {
    const budget = { version: 'course-context-budget-v1', estimation: 'estimated',
      estimatedInputTokens: 100000, reservedOutputTokens: 32768, modelContextWindow: 65536,
      capacitySource: 'model-config', imageCount: 0, imageTokensPerImage: 8192 };
    await saveGenerationFailureMetadata('job', 'execution', new Error('scene failed', {
      cause: { code: 'LLM_CONTEXT_CAPACITY_EXCEEDED', pageId: 'page-1', stage: 'content',
        contextBudget: { ...budget, prompt: 'private prompt', credentials: 'sk-private-secret',
          capacityStatus: 'future-status' } },
    }));
    expect(saveCheckpoint).toHaveBeenCalledWith('job', 'failure:current', {
      schemaVersion: 1, at: expect.any(String), code: 'LLM_CONTEXT_CAPACITY_EXCEEDED',
      pageId: 'page-1', artifactId: 'page-1', stage: 'content', contextBudget: budget,
    }, { executionId: 'execution' });
    expect(JSON.stringify(saveCheckpoint.mock.calls)).not.toContain('private');
  });

  it('drops non-finite or unsafe numeric values and ignores budgets on unrelated errors', async () => {
    const failure: Record<string, unknown> = { code: 'LLM_CONTEXT_CAPACITY_EXCEEDED',
      contextBudget: { estimatedInputTokens: Infinity, reservedOutputTokens: NaN,
        modelContextWindow: 0, imageCount: -1, imageTokensPerImage: Number.MAX_SAFE_INTEGER + 1 } };
    failure.cause = failure;
    await saveGenerationFailureMetadata('job', 'execution', failure);
    expect(saveCheckpoint.mock.calls[0][2]).not.toHaveProperty('contextBudget');
    await saveGenerationFailureMetadata('job', 'execution', {
      code: 401, message: 'unauthorized', contextBudget: { modelContextWindow: 8192 },
    });
    expect(saveCheckpoint.mock.calls[1][2]).not.toHaveProperty('contextBudget');
    expect(saveCheckpoint.mock.calls[1][2]).toMatchObject({ code: 401 });
  });
});
