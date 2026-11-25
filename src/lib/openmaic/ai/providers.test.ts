import { describe, expect, it } from 'vitest';

import {
  getCompatThinkingBodyParams,
  getModel,
  getModelInfo,
  getProvider,
} from './providers';

describe('OpenMAIC provider catalog synchronization', () => {
  it('resolves a saved GPT-5.6 alias only when calling the official OpenAI endpoint', () => {
    const native = getModel({ providerId: 'openai', modelId: 'gpt-5.6', apiKey: 'test-key' });
    expect((native.model as { modelId: string }).modelId).toBe('gpt-5.6-sol');
    expect(native.modelInfo).toMatchObject({ id: 'gpt-5.6-sol', capabilities: { thinking: { defaultEffort: 'medium' } } });
    const gateway = getModel({ providerId: 'openai', modelId: 'gpt-5.6', apiKey: 'test-key', baseUrl: 'https://gateway.internal/v1' });
    expect((gateway.model as { modelId: string }).modelId).toBe('gpt-5.6');
  });

  it.each(['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-luna'])(
    'matches official text, vision, reasoning and API capabilities for %s', (modelId) => {
      const supportsNone = modelId === 'gpt-6.1-terra' || modelId === 'gpt-6-luna';
      expect(getModelInfo('openai', modelId)).toMatchObject({
        contextWindow: 1_050_000, outputWindow: 128_000,
        capabilities: { vision: true, streaming: true, tools: true, thinking: {
          effortValues: [...(supportsNone ? ['none'] : []), 'low', 'medium', 'high', 'xhigh', 'max'],
          defaultEffort: 'medium', toggleable: supportsNone,
        } },
      });
      expect((getModel({ providerId: 'openai', modelId, apiKey: 'test-key' }).model as { provider: string }).provider)
        .toBe('openai.responses');
      expect((getModel({ providerId: 'openai', modelId, apiKey: 'test-key',
        baseUrl: 'https://gateway.internal/v1' }).model as { provider: string }).provider)
        .toBe('openai.chat');
    },
  );

  it('recognizes the deployed dated vision model without replacing its configured API ID', () => {
    const { model, modelInfo } = getModel({ providerId: 'deepseek', modelId: 'deepseek-v4.1-flash-1017',
      apiKey: 'test-key', baseUrl: 'https://deployment.cn-beijing.maas.aliyuncs.com/compatible-mode/v1' });
    expect(modelInfo).toMatchObject({ id: 'deepseek-v4.1-flash-1017', capabilities: { streaming: true, vision: true } });
    expect((model as { modelId: string }).modelId).toBe('deepseek-v4.1-flash-1017');
  });
  it('keeps the current DeepSeek catalog and compatible endpoint support', () => {
    const provider = getProvider('deepseek');
    expect(provider).toMatchObject({
      type: 'openai',
      defaultBaseUrl: 'https://api.deepseek.com/v1',
    });
    expect(provider?.models.map((model) => model.id)).toEqual(
      expect.arrayContaining([
        'deepseek-v4.1-flash',
        'deepseek-v4-pro',
        'deepseek-v4-flash',
        'deepseek-v4-flash-vision-exp',
      ]),
    );

    expect(getModelInfo('deepseek', 'deepseek-v4.1-flash')).toMatchObject({
      name: 'DeepSeek V4.1 Flash',
      contextWindow: 1048576,
      outputWindow: 393216,
      capabilities: {
        streaming: true,
        tools: true,
        vision: true,
        thinking: {
          effortValues: ['none', 'low', 'high', 'max'],
          defaultEffort: 'high',
        },
      },
    });
  });

  it.each(['deepseek-v4.1-flash', 'deepseek-v4.1-flash-1017'])('uses the public API model ID for %s on DeepSeek', (modelId) => {
    const { model, modelInfo } = getModel({
      providerId: 'deepseek',
      modelId,
      apiKey: 'test-key',
    });

    expect((model as { modelId: string }).modelId).toBe('deepseek-flash');
    expect(modelInfo?.id).toBe(modelId);
  });

  it.each(['deepseek-v4.1-flash', 'deepseek-v4.1-flash-1017'])('preserves %s on a compatible DeepSeek gateway', (modelId) => {
    const { model } = getModel({
      providerId: 'deepseek',
      modelId,
      apiKey: 'test-key',
      baseUrl: 'https://deployment.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
    });

    expect((model as { modelId: string }).modelId).toBe(modelId);
  });

  it('uses Alibaba Model Studio thinking parameters for hosted DeepSeek', () => {
    const baseUrl = 'https://deployment.cn-beijing.maas.aliyuncs.com/compatible-mode/v1';

    expect(getCompatThinkingBodyParams(
      'deepseek',
      'deepseek-v4.1-flash',
      { mode: 'enabled', effort: 'low' },
      baseUrl,
    )).toEqual({ enable_thinking: true, reasoning_effort: 'low' });
    expect(getCompatThinkingBodyParams(
      'deepseek',
      'deepseek-v4.1-flash',
      { mode: 'disabled', effort: 'none' },
      baseUrl,
    )).toEqual({ enable_thinking: false });
  });

  it('registers the new Azure, Atlas Cloud, and Bedrock providers', () => {
    expect(getProvider('azure')).toMatchObject({ type: 'azure', requiresApiKey: true });
    expect(getProvider('atlascloud')).toMatchObject({
      type: 'openai',
      defaultBaseUrl: 'https://api.atlascloud.ai/v1',
    });
    expect(getProvider('bedrock')).toMatchObject({
      type: 'bedrock',
      requiresApiKey: false,
      icon: '/logos/bedrock.svg',
    });
  });

  it('includes current upstream model generations', () => {
    expect(getProvider('openai')?.models.some((model) => model.id === 'gpt-5.6-sol')).toBe(true);
    expect(getProvider('anthropic')?.models.some((model) => model.id === 'claude-sonnet-5')).toBe(
      true,
    );
    expect(getProvider('google')?.models.some((model) => model.id === 'gemini-3.6-flash')).toBe(
      true,
    );
    expect(getProvider('kimi')?.models.some((model) => model.id === 'kimi-k3')).toBe(true);
  });
});
