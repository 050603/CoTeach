// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ configured: true, first: vi.fn(), create: vi.fn(), update: vi.fn(), list: vi.fn(), remove: vi.fn(), lock: vi.fn(), reload: vi.fn(), transaction: vi.fn(), clear: vi.fn(), readFile: vi.fn(), writeFile: vi.fn(), mkdir: vi.fn(), rename: vi.fn(), unlink: vi.fn() }));
vi.mock('@/lib/db/client', () => {
  const tx = { providerCredential: { findFirst: mocks.first, create: mocks.create, update: mocks.update, findMany: mocks.list, deleteMany: mocks.remove }, $queryRaw: mocks.lock };
  return { isProviderDatabaseConfigured: () => mocks.configured, providerPrisma: { ...tx, $transaction: async (fn: (value: typeof tx) => unknown) => { mocks.transaction(); return fn(tx); } } };
});
vi.mock('node:fs/promises', () => ({ readFile: mocks.readFile, writeFile: mocks.writeFile, mkdir: mocks.mkdir, rename: mocks.rename, unlink: mocks.unlink }));
vi.mock('@openmaic/lib/server/provider-config', () => ({ clearServerProviderConfigCache: mocks.clear, refreshServerProviderConfigAfterWrite: mocks.reload }));
import yaml from 'js-yaml';
import { saveProviderEntry, getProviderEntry, listProviders, deleteProviderEntry, importProviderEntries } from './provider-config-editor';
import { decodeProviderSecret, encodeProviderSecret } from '@/lib/security/provider-secret';
beforeEach(() => { vi.resetAllMocks(); mocks.configured = true; mocks.first.mockResolvedValue(null); mocks.unlink.mockResolvedValue(undefined); });
it('creates encrypted V2 credentials scoped to global provider and section under a database lock', async () => {
  await saveProviderEntry('providers', 'openai', { apiKey: 'test-only-key', models: ['test-model'] });
  const data = mocks.create.mock.calls[0][0].data;
  expect(data).toMatchObject({ ownerId: null, name: 'providers', provider: 'openai', status: 'ACTIVE', config: { models: ['test-model'] } });
  expect(decodeProviderSecret(data.secret, 'providers:openai')).toBe('test-only-key');
  expect(mocks.lock).toHaveBeenCalled(); expect(mocks.reload).toHaveBeenCalled();
});
it('retains encrypted keys on empty input and merges saved config', async () => {
  mocks.first.mockResolvedValue({ id: 'credential', secret: encodeProviderSecret('retained', 'tts:voice'), config: { defaultVoice: 'voice-a' } });
  await saveProviderEntry('tts', 'voice', { apiKey: '', enabled: false });
  const data = mocks.update.mock.calls[0][0].data;
  expect(decodeProviderSecret(data.secret, 'tts:voice')).toBe('retained'); expect(data.config).toEqual({ defaultVoice: 'voice-a', enabled: false });
});
it('normalizes catalogs against the retained gateway endpoint when an update omits its URL', async () => {
  mocks.first.mockResolvedValue({ id: 'credential', name: 'image', provider: 'openai-image',
    secret: encodeProviderSecret('retained', 'image:openai-image'), config: {
      baseUrl: 'https://gateway.example/v1', models: ['gpt-image-1'], defaultModel: 'gpt-image-1',
    } });
  await saveProviderEntry('image', 'openai-image', { apiKey: '', models: ['gpt-image-1'], enabled: true });
  expect(mocks.update.mock.calls[0][0].data.config).toMatchObject({
    baseUrl: 'https://gateway.example/v1', models: ['gpt-image-1'], defaultModel: 'gpt-image-1', enabled: true,
  });
});
it('clears thinking overrides without changing the saved provider connection', async () => {
  mocks.first.mockResolvedValue({
    id: 'credential',
    secret: encodeProviderSecret('retained', 'providers:deepseek'),
    config: {
      baseUrl: 'https://deployment.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
      thinkingScenarioConfigs: { 'course-planning': 'max' },
    },
  });

  await saveProviderEntry('providers', 'deepseek', {
    apiKey: '',
    thinkingScenarioConfigs: {},
  });

  const data = mocks.update.mock.calls[0][0].data;
  expect(decodeProviderSecret(data.secret, 'providers:deepseek')).toBe('retained');
  expect(data.config).toEqual({
    baseUrl: 'https://deployment.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
    thinkingScenarioConfigs: {},
  });
});
it('reads V2 fields and excludes user-owned secrets from global operations', async () => {
  const row = { name: 'providers', provider: 'openai', secret: encodeProviderSecret('read-key', 'providers:openai'), config: { models: ['model'] } };
  mocks.first.mockResolvedValue(row); mocks.list.mockResolvedValue([row]);
  expect(await getProviderEntry('providers', 'openai')).toEqual({ apiKey: 'read-key', models: ['model'] });
  expect(await listProviders('providers')).toEqual({ openai: { apiKey: 'read-key', models: ['model'] } });
  await deleteProviderEntry('providers', 'openai');
  expect(mocks.remove).toHaveBeenCalledWith({ where: { ownerId: null, name: 'providers', provider: 'openai' } });
});

it('imports all entries in one transaction with ordered locks and one cache refresh', async () => {
  await importProviderEntries([
    { section: 'tts', providerId: 'voice', entry: { apiKey: 'voice-test-key', models: ['custom-voice-model'] } },
    { section: 'providers', providerId: 'openai', entry: { apiKey: 'llm-test-key', baseUrl: 'https://gateway.example/v1', proxy: 'http://127.0.0.1:17890', models: ['custom-only'] } },
  ]);
  expect(mocks.transaction).toHaveBeenCalledTimes(1);
  expect(mocks.lock.mock.calls.map((call) => call[1])).toEqual(['provider:providers:openai', 'provider:tts:voice']);
  expect(mocks.lock.mock.invocationCallOrder[1]).toBeLessThan(mocks.create.mock.invocationCallOrder[0]);
  expect(mocks.create).toHaveBeenCalledTimes(2);
  const data = mocks.create.mock.calls[0][0].data;
  expect(data.config).toEqual({ baseUrl: 'https://gateway.example/v1', proxy: 'http://127.0.0.1:17890', models: ['custom-only'] });
  expect(decodeProviderSecret(data.secret, 'providers:openai')).toBe('llm-test-key');
  expect(mocks.first).toHaveBeenCalledWith({ where: { ownerId: null, name: 'tts', provider: 'voice' } });
  expect(mocks.remove).not.toHaveBeenCalled();
  expect(mocks.reload).toHaveBeenCalledTimes(1);
});

it('replaces imported entries completely, including clearing a key and omitted old fields', async () => {
  mocks.first.mockResolvedValue({ id: 'credential', secret: encodeProviderSecret('old-test-key', 'providers:openai'), config: { baseUrl: 'https://old.example/v1', models: ['old-model'], priority: 0 } });
  await importProviderEntries([{ section: 'providers', providerId: 'openai', entry: { apiKey: '', models: ['imported-model'], enabled: false } }]);
  const data = mocks.update.mock.calls[0][0].data;
  expect(data).toEqual({ secret: '', config: { models: ['imported-model'], enabled: false }, status: 'ACTIVE' });
  expect(mocks.reload).toHaveBeenCalledTimes(1);
});

it('propagates a failed batch transaction without refreshing the runtime cache', async () => {
  mocks.create.mockRejectedValueOnce(new Error('write failed'));
  await expect(importProviderEntries([
    { section: 'providers', providerId: 'first', entry: { apiKey: '' } },
    { section: 'providers', providerId: 'second', entry: { apiKey: '' } },
  ])).rejects.toThrow('write failed');
  expect(mocks.transaction).toHaveBeenCalledTimes(1);
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(mocks.reload).not.toHaveBeenCalled();
});

it('imports YAML entries with one private atomic write while retaining unrelated settings', async () => {
  mocks.configured = false;
  mocks.readFile.mockResolvedValue(yaml.dump({ providers: { retained: { apiKey: 'retained-test-key' }, openai: { apiKey: 'old-test-key', priority: 0 } }, tts: { voice: { apiKey: 'voice-test-key' } } }));
  await importProviderEntries([{ section: 'providers', providerId: 'openai', entry: { apiKey: '', models: ['custom-only'] } }]);
  expect(mocks.writeFile).toHaveBeenCalledTimes(1);
  const [temporaryPath, contents, options] = mocks.writeFile.mock.calls[0];
  expect(options).toEqual({ encoding: 'utf8', mode: 0o600, flag: 'wx' });
  expect(yaml.load(contents)).toEqual({ providers: { retained: { apiKey: 'retained-test-key' }, openai: { apiKey: '', models: ['custom-only'] } }, tts: { voice: { apiKey: 'voice-test-key' } } });
  expect(mocks.rename).toHaveBeenCalledWith(temporaryPath, expect.stringMatching(/\/server-providers\.yml$/));
  expect(mocks.clear).toHaveBeenCalledTimes(1);
  expect(mocks.transaction).not.toHaveBeenCalled();
});

it('keeps the previous YAML and cache when installing the imported file fails', async () => {
  mocks.configured = false;
  mocks.readFile.mockResolvedValue('{}');
  mocks.rename.mockRejectedValueOnce(new Error('rename failed'));
  await expect(importProviderEntries([{ section: 'providers', providerId: 'openai', entry: { apiKey: '' } }])).rejects.toThrow('rename failed');
  expect(mocks.unlink).toHaveBeenCalledWith(mocks.writeFile.mock.calls[0][0]);
  expect(mocks.clear).not.toHaveBeenCalled();
});

it('does not replace unreadable or malformed existing YAML during import', async () => {
  mocks.configured = false;
  const entries = [{ section: 'providers' as const, providerId: 'openai', entry: { apiKey: '' } }];
  mocks.readFile.mockRejectedValueOnce(Object.assign(new Error('permission denied'), { code: 'EACCES' }));
  await expect(importProviderEntries(entries)).rejects.toThrow('permission denied');
  mocks.readFile.mockResolvedValueOnce('providers: [');
  await expect(importProviderEntries(entries)).rejects.toThrow();
  mocks.readFile.mockResolvedValueOnce('[]');
  await expect(importProviderEntries(entries)).rejects.toThrow('must be an object');
  mocks.readFile.mockResolvedValueOnce('providers: []');
  await expect(importProviderEntries(entries)).rejects.toThrow('section must be an object');
  expect(mocks.writeFile).not.toHaveBeenCalled();
  expect(mocks.clear).not.toHaveBeenCalled();
});
