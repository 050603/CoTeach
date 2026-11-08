import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ scheduled: vi.fn().mockResolvedValue({ width: 1024, height: 1024 }) }));
vi.mock('@/lib/course-generation/shared-provider-quota', () => ({ withScheduledProviderCall: mocks.scheduled }));
vi.mock('@/lib/course-generation/provider-quota-ledger', () => ({ generationProviderQuotaLedger: () => ({}) }));

import { generateVideo, testVideoConnectivity } from './video-providers';
import { generateImage } from './image-providers';
import { DEFAULT_OPENAI_IMAGE_MODEL } from './openai-image-catalog';
import { VIDEO_PROVIDERS } from './video-provider-config';

describe('OpenAI media lifecycle boundaries', () => {
  beforeEach(() => vi.clearAllMocks());

  it('rejects shut-down Sora before reserving quota or making a request', async () => {
    const config = { providerId: 'sora' as const, apiKey: 'test-key', model: 'sora-2' };
    expect(VIDEO_PROVIDERS.sora.models).toEqual([]);
    await expect(testVideoConnectivity(config)).resolves.toMatchObject({ success: false, message: expect.stringContaining('2026-09-24') });
    await expect(generateVideo(config, { prompt: 'classroom video' })).rejects.toMatchObject({
      message: expect.stringContaining('2026-09-24'), isRetryable: false, mediaSubmissionRejected: true,
    });
    expect(mocks.scheduled).not.toHaveBeenCalled();
  });

  it('schedules and fingerprints the resolved official image model', async () => {
    await generateImage({ providerId: 'openai-image', apiKey: 'test-key', model: 'gpt-image-1' }, { prompt: 'classroom image' });
    expect(mocks.scheduled).toHaveBeenCalledWith(expect.objectContaining({ modelId: DEFAULT_OPENAI_IMAGE_MODEL }), expect.any(Function));
  });

  it('preserves gateway model aliases at the scheduling boundary', async () => {
    await generateImage({ providerId: 'openai-image', apiKey: 'test-key', model: 'gpt-image-1', baseUrl: 'https://gateway.test/v1' }, { prompt: 'classroom image' });
    expect(mocks.scheduled).toHaveBeenCalledWith(expect.objectContaining({ modelId: 'gpt-image-1' }), expect.any(Function));
  });
});
