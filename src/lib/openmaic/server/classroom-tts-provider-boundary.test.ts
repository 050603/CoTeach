// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import type { Scene } from '../types/stage';
import type { TTSProviderAudioResult } from '../audio/types';
import { buildTtsTimingPlan } from '../audio/tts-timing';
import { TEACHING_TTS_INSTRUCTION } from '../audio/teaching-tts';
import { runWithGenerationExecution } from '@/lib/course-generation/execution-context';

const mocks = vi.hoisted(() => ({
  root: `/tmp/openpbl-tts-boundary-${process.pid}-${Math.random().toString(36).slice(2)}`,
  synthesize: vi.fn(), download: vi.fn(), ownership: vi.fn(), align: vi.fn(),
}));
vi.mock('./classroom-storage', () => ({ CLASSROOMS_DIR: mocks.root, assertClassroomMutationOwnership: mocks.ownership }));
vi.mock('../audio/tts-providers', () => ({ generateTTS: mocks.synthesize, downloadTTSProviderAudioResult: mocks.download }));
vi.mock('./provider-config', () => ({
  getServerTTSProviders: () => ({ 'qwen-tts': {} }),
  resolveTTSApiKey: () => 'test-key', resolveTTSBaseUrl: () => 'https://tts.example.test',
  resolveTTSModel: () => 'model', resolveTTSVoice: () => 'voice',
  resolveTTSTimingCalibration: () => undefined, getTtsConcurrencyLimit: () => 1,
}));
vi.mock('./speech-alignment', async original => ({
  ...await original<typeof import('./speech-alignment')>(), alignSpeechFile: mocks.align,
}));
import { generateTTSForClassroom } from './classroom-media-generation';
import { prewarmClassroomPageAssets, prepareClassroomPageAssets } from './classroom-asset-generation';
import type { SceneOutline } from '../types/generation';

function scenes(): Scene[] {
  return [{ id: 'scene', order: 0, type: 'slide',
    actions: [{ id: 'speech', type: 'speech', text: 'Keep the original narration.' }],
    timingPlan: buildTtsTimingPlan({ targetDurationSec: 10, providerId: 'qwen-tts', modelId: 'model', voiceId: 'voice', language: 'en-US' }),
  }] as unknown as Scene[];
}
function wav(): Uint8Array {
  const data = new Uint8Array(48); const view = new DataView(data.buffer);
  for (const [offset, text] of [[0, 'RIFF'], [8, 'WAVE'], [12, 'fmt '], [36, 'data']] as const)
    data.set(new TextEncoder().encode(text), offset);
  view.setUint32(4, 40, true); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, 8000, true); view.setUint32(28, 8000, true);
  view.setUint16(32, 1, true); view.setUint16(34, 8, true); view.setUint32(40, 4, true);
  data.set([128, 128, 128, 128], 44); return data;
}
const run = (input: Scene[]) => runWithGenerationExecution({ jobId: 'job', courseId: 'course', executionId: 'execution' },
  () => generateTTSForClassroom(input, 'classroom', ''));

beforeEach(async () => {
  vi.resetAllMocks(); await fs.mkdir(mocks.root, { recursive: true });
  mocks.ownership.mockResolvedValue(undefined);
  mocks.align.mockImplementation(async ({ text }: { text: string }) => ({ version: 'test', textHash: 'text',
    audioHash: 'audio', inputHash: 'input', language: 'English', durationMs: 1,
    spans: [{ text, startChar: 0, endChar: text.length, startMs: 0, endMs: 1 }] }));
});
afterEach(async () => { await fs.rm(mocks.root, { recursive: true, force: true }); });

describe('durable TTS synthesis and download boundary', () => {
  it('allows maintenance synthesis to persist and replay paid bytes without a generation execution', async () => {
    mocks.synthesize.mockResolvedValue({ audio: wav(), format: 'wav' });
    const maintenance = () => generateTTSForClassroom(scenes(), 'maintenance', '', undefined, {}, { durableCheckpoint: true });
    await maintenance();
    const files = await fs.readdir(`${mocks.root}/maintenance/audio`);
    expect(files.some(file => file.endsWith('.result.json'))).toBe(true);
    await maintenance();
    expect(mocks.synthesize).toHaveBeenCalledOnce();
    expect(mocks.ownership).toHaveBeenCalledWith('maintenance');
    const config = mocks.synthesize.mock.calls[0][0];
    expect(config).toMatchObject({ instruction: TEACHING_TTS_INSTRUCTION, speed: 1 });
    expect(config).not.toHaveProperty('ssml');
  });

  it('pins the letter-by-letter synthesis while keeping the manuscript and its alignment offsets', async () => {
    const build = () => {
      const batch = scenes();
      batch[0].actions = [{ id: 'speech', type: 'speech', text: '比较 GUI 和 NUI。' }];
      return batch;
    };
    mocks.synthesize.mockResolvedValue({ audio: wav(), format: 'wav' });
    const scene = build();
    await run(scene);
    expect(mocks.synthesize).toHaveBeenCalledWith(expect.objectContaining({
      ssml: '<speak>比较 GUI 和 <say-as interpret-as="characters">N</say-as><break time="140ms"/><say-as interpret-as="characters">U</say-as><break time="140ms"/><say-as interpret-as="characters">I</say-as>。</speak>',
    }), '比较 GUI 和 NUI。');
    expect(scene[0].actions![0]).toMatchObject({ text: '比较 GUI 和 NUI。', audioUrl: expect.any(String) });
    expect(mocks.align).toHaveBeenCalledWith(expect.objectContaining({ text: '比较 GUI 和 NUI。', initialismPronunciation: 'separate-letters-v1' }));
    await run(build());
    expect(mocks.synthesize).toHaveBeenCalledTimes(1);
  });

  it('fences unknown maintenance synthesis across callers without a generation execution', async () => {
    mocks.synthesize.mockRejectedValue(new Error('connection lost'));
    const maintenance = () => generateTTSForClassroom(scenes(), 'maintenance', '', undefined, {}, { durableCheckpoint: true });
    await expect(maintenance()).rejects.toMatchObject({ code: 'CLASSROOM_TTS_RESULT_UNKNOWN' });
    await expect(maintenance()).rejects.toMatchObject({ code: 'CLASSROOM_TTS_RESULT_UNKNOWN' });
    expect(mocks.synthesize).toHaveBeenCalledOnce();
  });

  it('warms exact canonical speech and reuses its paid bytes during final assembly and restart', async () => {
    mocks.synthesize.mockResolvedValue({ audio: wav(), format: 'wav' });
    const original = scenes()[0];
    original.content = { type: 'quiz', questions: [] };
    const outline = { id: 'page', type: 'slide', title: 'Original page', description: '', keyPoints: [], order: 0 } as SceneOutline;
    const selection = { providerId: 'qwen-tts', modelId: 'model', voiceId: 'voice', language: 'en-US', speed: 1 };
    await runWithGenerationExecution({ jobId: 'job', courseId: 'course', executionId: 'execution' }, async () => {
      const warmup = prewarmClassroomPageAssets({ kind: 'tts', outline, scene: original, classroomId: 'classroom',
        enableImageGeneration: false, enableTTS: true, ttsTimingSelection: selection })!;
      expect((await warmup.settled).status).toBe('fulfilled');
      expect(mocks.synthesize).toHaveBeenCalledWith(expect.objectContaining({
        instruction: TEACHING_TTS_INSTRUCTION, speed: 1,
      }), 'Keep the original narration.');
      expect(original.actions![0]).not.toHaveProperty('audioUrl');
      const final = structuredClone(original);
      final.actions!.unshift({ id: 'actual-final-cue', type: 'spotlight', speechId: 'speech',
        speechAnchor: { quote: 'original narration', occurrence: 0 }, elementId: 'actual-slide-node' });
      await prepareClassroomPageAssets({ outline, scene: final, classroomId: 'classroom', enableImageGeneration: false,
        enableTTS: true, ttsTimingSelection: selection, prewarmed: [warmup] });
      const speech = final.actions!.find(action => action.type === 'speech');
      expect(speech).toMatchObject({ id: 'speech', text: 'Keep the original narration.', audioUrl: expect.any(String),
        audioDurationSec: expect.any(Number), speechAlignment: { status: 'aligned' } });
      expect(final.actions!.some(action => action.id === 'actual-final-cue')).toBe(true);
      expect(mocks.synthesize).toHaveBeenCalledOnce();
      await prepareClassroomPageAssets({ outline, scene: structuredClone(original), classroomId: 'classroom',
        enableImageGeneration: false, enableTTS: true, ttsTimingSelection: selection });
      expect(mocks.synthesize).toHaveBeenCalledOnce();
    });
  });

  it.each([403, 404])('retains a published URL on download %s and resumes it without another synthesis', async statusCode => {
    const published = { url: 'https://cdn.example.test/saved.wav', format: 'wav' };
    mocks.synthesize.mockImplementationOnce(async (config: { onProviderAudioResult?: (result: TTSProviderAudioResult) => Promise<void> }) => {
      await config.onProviderAudioResult!(published);
      throw Object.assign(new Error('download rejected'), { statusCode });
    });
    await expect(run(scenes())).rejects.toMatchObject({ code: 'CLASSROOM_TTS_PROVIDER_RESULT_EXPIRED' });
    expect(mocks.synthesize).toHaveBeenCalledOnce();
    const files = await fs.readdir(`${mocks.root}/classroom/audio`);
    expect(files.some(file => file.endsWith('.provider-result.json'))).toBe(true);
    expect(files.some(file => file.endsWith('.started'))).toBe(true);
    mocks.download.mockResolvedValue({ audio: wav(), format: 'wav' });
    await run(scenes());
    expect(mocks.download).toHaveBeenCalledWith(published, undefined);
    expect(mocks.synthesize).toHaveBeenCalledOnce();
  });

  it('reports an initial configuration refusal separately from a completed synthesis download', async () => {
    mocks.synthesize.mockRejectedValue(Object.assign(new Error('request forbidden'), { statusCode: 403 }));
    await expect(run(scenes())).rejects.toMatchObject({ code: 'CLASSROOM_TTS_CONFIGURATION_REQUIRED', mediaSubmissionRejected: true });
    expect(mocks.download).not.toHaveBeenCalled();
    expect(mocks.synthesize).toHaveBeenCalledOnce();
  });

  it('keeps an unacknowledged disconnection unknown and blocks ordinary repurchase', async () => {
    mocks.synthesize.mockRejectedValue(new Error('connection lost'));
    await expect(run(scenes())).rejects.toMatchObject({ code: 'CLASSROOM_TTS_RESULT_UNKNOWN' });
    await expect(run(scenes())).rejects.toMatchObject({ code: 'CLASSROOM_TTS_RESULT_UNKNOWN' });
    expect(mocks.synthesize).toHaveBeenCalledOnce();
  });
});

// Provider fixtures exercise saved results; shared quota has separate Redis integration coverage.
vi.mock('@/lib/course-generation/shared-provider-quota', () => ({
  withScheduledProviderCall: <T>(_request: unknown, work: () => Promise<T>) => work(),
}));
