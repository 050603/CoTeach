import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateWithOpenAIImage, testOpenAIImageConnectivity } from './openai-image-adapter';
import { DEFAULT_OPENAI_IMAGE_MODEL, OPENAI_IMAGE_MODELS, resolveOpenAIImageModel } from '../openai-image-catalog';

describe('OpenAI Images API contract', () => {
  afterEach(() => vi.unstubAllGlobals());

  function mockImageResponse(body: object = { data: [{ b64_json: 'cG5n' }] }) {
    const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify(body)));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('uses the current model and PNG base64 contract without retired response_format/style', async () => {
    const fetchMock = mockImageResponse();
    const result = await generateWithOpenAIImage(
      { providerId: 'openai-image', apiKey: 'test-key' }, { prompt: 'teaching illustration' },
    );
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.openai.com/v1/images/generations');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      model: DEFAULT_OPENAI_IMAGE_MODEL, prompt: 'teaching illustration', n: 1,
      size: '1024x1024', quality: 'auto', output_format: 'png',
    });
    expect(result).toMatchObject({ base64: 'cG5n', width: 1024, height: 1024 });
  });

  it('preserves custom endpoints and model IDs, credentials and cancellation', async () => {
    const fetchMock = mockImageResponse({ data: [{ url: 'https://cdn.test/image.png' }] });
    const controller = new AbortController();
    await generateWithOpenAIImage({ providerId: 'openai-image', apiKey: 'test-key',
      baseUrl: 'https://gateway.test/custom/v1///', model: 'gateway-image' },
    { prompt: 'course cover', width: 1200, height: 700, signal: controller.signal });
    const [url, request] = fetchMock.mock.calls[0];
    expect(url).toBe('https://gateway.test/custom/v1/images/generations');
    expect(request.headers.Authorization).toBe('Bearer test-key');
    expect(JSON.parse(request.body)).toMatchObject({ model: 'gateway-image', size: '1200x700' });
    controller.abort();
    expect(request.signal.aborted).toBe(true);
  });

  it.each([
    ['gpt-image-2.6-sunburst', 1024, 576],
    ['gpt-image-2.5-flare', 1201, 799],
    ['gpt-image-2', 100, 100],
    ['gpt-image-2.6-flare', 9999, 9999],
  ])('normalizes %s dimensions to supported pixel and edge limits', async (model, width, height) => {
    const fetchMock = mockImageResponse();
    const result = await generateWithOpenAIImage({ providerId: 'openai-image', apiKey: 'test-key', model },
      { prompt: 'diagram', width, height });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.size).toBe(`${result.width}x${result.height}`);
    expect(result.width % 16).toBe(0);
    expect(result.height % 16).toBe(0);
    expect(Math.max(result.width, result.height)).toBeLessThanOrEqual(3840);
    expect(Math.max(result.width, result.height) / Math.min(result.width, result.height)).toBeLessThanOrEqual(3);
    expect(result.width * result.height).toBeGreaterThanOrEqual(655_360);
    expect(result.width * result.height).toBeLessThanOrEqual(8_294_400);
  });

  it('honors aspect ratio and sends 2.6 complexity separately from rendering quality', async () => {
    const fetchMock = mockImageResponse({ data: [{ b64_json: 'cG5n' }], size: '1536x864' });
    const result = await generateWithOpenAIImage({ providerId: 'openai-image', apiKey: 'test-key' },
      { prompt: 'diagram', aspectRatio: '16:9', quality: 'max', complexity: 'medium' });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ size: '1536x864', quality: 'max', complexity: 'medium' });
    expect(result).toMatchObject({ width: 1536, height: 864 });
  });

  it('uses fixed legacy sizes and rejects unsupported new options before submission', async () => {
    const fetchMock = mockImageResponse();
    await generateWithOpenAIImage({ providerId: 'openai-image', apiKey: 'test-key', model: 'gpt-image-1.5' },
      { prompt: 'diagram', width: 1920, height: 1080 });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).size).toBe('1536x1024');
    await expect(generateWithOpenAIImage({ providerId: 'openai-image', apiKey: 'test-key', model: 'gpt-image-2' },
      { prompt: 'diagram', complexity: 'low' })).rejects.toMatchObject({ mediaSubmissionRejected: true });
    await expect(generateWithOpenAIImage({ providerId: 'openai-image', apiKey: 'test-key', model: 'gpt-image-2' },
      { prompt: 'diagram', quality: 'max' })).rejects.toMatchObject({ mediaSubmissionRejected: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retains empty-output failure instead of treating it as a usable image', async () => {
    mockImageResponse({ data: [] });
    await expect(generateWithOpenAIImage({ providerId: 'openai-image', apiKey: 'test-key' },
      { prompt: 'diagram' })).rejects.toMatchObject({ isRetryable: false });
  });

  it('probes the selected model through the same custom endpoint without redirects', async () => {
    const fetchMock = mockImageResponse();
    await testOpenAIImageConnectivity({ providerId: 'openai-image', apiKey: 'test-key',
      baseUrl: 'https://gateway.test/v1///', model: 'image/custom' });
    expect(fetchMock.mock.calls[0][0]).toBe('https://gateway.test/v1/models/image%2Fcustom');
    expect(fetchMock.mock.calls[0][1].redirect).toBe('manual');
  });
});

describe('OpenAI image catalog lifecycle', () => {
  it('lists active models and excludes shut-down models', () => {
    const ids = OPENAI_IMAGE_MODELS.map(model => model.id);
    expect(ids).toEqual(expect.arrayContaining(['gpt-image-2.6-flare', 'gpt-image-2.6-sunburst', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2']));
    expect(ids).not.toContain('gpt-image-1');
    expect(ids).not.toContain('dall-e-3');
  });

  it.each(['gpt-image-1', 'dall-e-2', 'dall-e-3'])('migrates retired official %s without changing gateway IDs', (model) => {
    expect(resolveOpenAIImageModel(model)).toBe(DEFAULT_OPENAI_IMAGE_MODEL);
    expect(resolveOpenAIImageModel(model, 'https://api.openai.com/v1')).toBe(DEFAULT_OPENAI_IMAGE_MODEL);
    expect(resolveOpenAIImageModel(model, 'https://gateway.test/v1')).toBe(model);
    expect(resolveOpenAIImageModel(model, 'https://api.openai.com.attacker.test/v1')).toBe(model);
  });
});
