import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Course } from '@/lib/session/types';
import type { CourseMindMap } from './types';

const mocks = vi.hoisted(() => ({ getCourse: vi.fn(), updateCourse: vi.fn(), readClassroom: vi.fn(),
  initialize: vi.fn(), resolveModel: vi.fn(), aiCall: vi.fn(), generate: vi.fn(), fingerprint: vi.fn(), currentFingerprint: vi.fn(),
  bindingFingerprint: vi.fn() }));
vi.mock('@/lib/session/server-store', () => ({ getCourse: mocks.getCourse, updateCourse: mocks.updateCourse }));
vi.mock('@/lib/openmaic/server/classroom-storage', () => ({ readClassroom: mocks.readClassroom }));
vi.mock('@/lib/openmaic/server/provider-config', () => ({ initializeServerProviderConfig: mocks.initialize,
  resolveServerThinkingConfig: () => undefined }));
vi.mock('@/lib/openmaic/server/resolve-model', () => ({ resolveModel: mocks.resolveModel }));
vi.mock('@/lib/openmaic/server/course-generation-ai-call', () => ({ createCourseGenerationAiCall: mocks.aiCall }));
vi.mock('./generation', () => ({ generateCourseMindMap: mocks.generate }));
vi.mock('./source', () => ({ computeCourseMindMapSourceFingerprint: mocks.fingerprint, computeCourseMindMapBindingFingerprint: mocks.bindingFingerprint,
  isCourseMindMapSourceFingerprintCurrent: mocks.currentFingerprint }));
import { generateAndSaveCourseMindMap, prepareCourseMindMap } from './job';
import { createPblTemplateCourse } from '@/lib/platform/pbl-template';
import type { Scene } from '@/lib/openmaic/types/stage';
import { createCourseOutputBudget } from '@/lib/openmaic/generation/course-output-budget';

const map: CourseMindMap = { schemaVersion: 1, sourceFingerprint: 'source', bindingFingerprint: 'audio', rootId: 'root',
  nodes: [{ id: 'root', label: '教学方法', knowledgePointIds: [] }], relations: [], bindings: [], diagnostics: [] };
let course: Course;
beforeEach(() => {
  vi.resetAllMocks();
  course = createPblTemplateCourse('course', { aiLearningClassroomId: 'classroom' });
  mocks.getCourse.mockResolvedValue(course);
  mocks.readClassroom.mockResolvedValue({ id: 'classroom', scenes: [{ id: 'page' }] });
  mocks.resolveModel.mockResolvedValue({ model: {}, modelString: 'original-model', providerId: 'provider', modelInfo: { outputWindow: 32000 } });
  mocks.fingerprint.mockReturnValue('source');
  mocks.currentFingerprint.mockReturnValue(true);
  mocks.bindingFingerprint.mockReturnValue('aligned-audio');
  mocks.aiCall.mockReturnValue(vi.fn());
  mocks.generate.mockImplementation(async ({ checkpoint, resolveAiCall }) => {
    if (!checkpoint?.complete) await resolveAiCall();
    return map;
  });
  mocks.updateCourse.mockImplementation(async (_id, update) => { course = update(course); return course; });
});
const input = () => ({ courseId: 'course', classroomId: 'classroom', modelString: 'original-model',
  assertExecution: vi.fn().mockResolvedValue(undefined), saveCheckpoint: vi.fn().mockResolvedValue(undefined) });

describe('saved classroom concept map finalization', () => {
  it('retains the configured output allowance when a host uses lower map thinking effort', async () => {
    const configured = { mode: 'enabled' as const, effort: 'high' as const };
    mocks.resolveModel.mockResolvedValue({ model: {}, modelString: 'original-model', providerId: 'provider',
      thinkingConfig: configured, modelInfo: { outputWindow: 200000 } });
    const selected = { mode: 'enabled' as const, enabled: true, effort: 'low' as const };
    await prepareCourseMindMap({ ...input(), course, scenes: [{ id: 'page' }] as Scene[], thinking: selected });
    const options = mocks.aiCall.mock.calls[0][0];
    expect(options.model).toEqual({});
    expect(options.thinking).toEqual(selected);
    const originalBudget = createCourseOutputBudget({ resource: 'planning', modelOutputWindow: 200000, thinking: configured });
    expect(options.outputBudget('complete system', 'full sources')).toBe(originalBudget('complete system', 'full sources'));
  });

  it('adds the map after saved audio and preserves all existing teaching artifacts', async () => {
    const before = structuredClone(course);
    await generateAndSaveCourseMindMap(input());
    expect(course).toEqual({ ...before, content: { ...before.content, courseMindMap: map } });
    expect(mocks.resolveModel).toHaveBeenCalledWith({ modelString: 'original-model' });
    expect(mocks.aiCall.mock.calls[0][0].outputBudget('system', 'prompt')).toBeGreaterThan(10000);
    expect(mocks.generate.mock.calls[0][0].scenes).toEqual([{ id: 'page' }]);
  });
  it('restores the independent checkpoint and guards its writes with execution ownership', async () => {
    const options = { ...input(), checkpoint: { schemaVersion: 1 as const, sourceFingerprint: 'source', attempts: 1,
      bestCandidate: map, complete: true } };
    await generateAndSaveCourseMindMap(options);
    const call = mocks.generate.mock.calls[0][0];
    expect(call.checkpoint).toEqual(options.checkpoint);
    await call.saveCheckpoint(options.checkpoint);
    expect(options.saveCheckpoint).toHaveBeenCalledWith(options.checkpoint);
    options.saveCheckpoint.mockClear();
    options.assertExecution.mockRejectedValueOnce(new Error('GENERATION_JOB_EXECUTION_LOST'));
    await expect(call.saveCheckpoint(options.checkpoint)).rejects.toThrow('EXECUTION_LOST');
    expect(options.saveCheckpoint).not.toHaveBeenCalled();
  });
  it('reuses exact early authoring, then binds the audio saved by the classroom', async () => {
    const draft = await prepareCourseMindMap({ ...input(), course, scenes: [{ id: 'page' }] as Scene[] });
    expect(mocks.updateCourse).not.toHaveBeenCalled();
    const waitForAudio = vi.fn(async () => { expect(mocks.updateCourse).not.toHaveBeenCalled(); });
    await generateAndSaveCourseMindMap({ ...input(), draft, waitForAudio });
    expect(waitForAudio).toHaveBeenCalledOnce();
    expect(mocks.generate).toHaveBeenCalledOnce();
    expect(course.content.courseMindMap?.bindingFingerprint).toBe('aligned-audio');
  });
  it('uses the current classroom input when the early source identity differs', async () => {
    const draft = { sourceFingerprint: 'old-source', map: { ...map, rootId: 'old-root' } };
    await generateAndSaveCourseMindMap({ ...input(), draft });
    expect(mocks.generate).toHaveBeenCalledOnce();
    expect(course.content.courseMindMap?.rootId).toBe('root');
  });
  it('keeps completed course pages when the independent model stage fails', async () => {
    mocks.generate.mockRejectedValue(new Error('model unavailable'));
    await expect(generateAndSaveCourseMindMap(input())).rejects.toThrow('model unavailable');
    expect(mocks.updateCourse).not.toHaveBeenCalled();
  });
  it('replays a completed candidate with its provider offline', async () => {
    mocks.resolveModel.mockRejectedValue(new Error('provider offline'));
    const checkpoint = { schemaVersion: 1 as const, sourceFingerprint: 'source', attempts: 1, bestCandidate: map, complete: true };
    await expect(generateAndSaveCourseMindMap({ ...input(), checkpoint })).resolves.toEqual(map);
    expect(mocks.initialize).not.toHaveBeenCalled();
    expect(mocks.resolveModel).not.toHaveBeenCalled();
  });
  it('reports an unavailable provider during new map setup without replacing the saved course', async () => {
    const error = new Error('provider offline');
    mocks.resolveModel.mockRejectedValue(error);
    const onUnavailable = vi.fn();
    await expect(generateAndSaveCourseMindMap({ ...input(), onUnavailable })).resolves.toBeUndefined();
    expect(onUnavailable).toHaveBeenCalledExactlyOnceWith(error);
    expect(mocks.updateCourse).not.toHaveBeenCalled();
  });
  it('reports an unavailable supplementary map and lets the saved classroom finish without replacing it', async () => {
    const error = new Error('model unavailable');
    mocks.generate.mockRejectedValue(error);
    const onUnavailable = vi.fn();
    const before = structuredClone(course);
    await expect(generateAndSaveCourseMindMap({ ...input(), onUnavailable })).resolves.toBeUndefined();
    expect(onUnavailable).toHaveBeenCalledExactlyOnceWith(error);
    expect(course).toEqual(before);
    expect(mocks.updateCourse).not.toHaveBeenCalled();
    expect(mocks.generate).toHaveBeenCalledOnce();
  });
  it.each(['checkpoint', 'execution', 'abort'])('propagates %s failure instead of treating it as optional output', async kind => {
    const options = { ...input(), onUnavailable: vi.fn(), signal: new AbortController().signal };
    const error = new Error(kind);
    mocks.generate.mockImplementation(async ({ saveCheckpoint }) => {
      if (kind === 'checkpoint') {
        options.saveCheckpoint.mockRejectedValue(error);
        await saveCheckpoint({ attempts: 1 });
      }
      if (kind === 'execution') options.assertExecution.mockRejectedValue(error);
      if (kind === 'abort') error.name = 'AbortError';
      throw error;
    });
    await expect(generateAndSaveCourseMindMap(options)).rejects.toBe(error);
    expect(options.onUnavailable).not.toHaveBeenCalled();
    expect(mocks.updateCourse).not.toHaveBeenCalled();
  });
  it('passes a compatible historical saved map to recovery without replacing its request identity', async () => {
    course.content.courseMindMap = { ...map, sourceFingerprint: 'legacy-source' };
    await generateAndSaveCourseMindMap(input());
    expect(mocks.generate.mock.calls[0][0].checkpoint).toMatchObject({ sourceFingerprint: 'legacy-source',
      bestCandidate: { sourceFingerprint: 'legacy-source' }, complete: true });
    mocks.currentFingerprint.mockReturnValue(false);
    await generateAndSaveCourseMindMap(input());
    expect(mocks.generate.mock.calls[1][0].checkpoint).toBeUndefined();
  });
  it('rejects a changed source or lost execution before attaching the candidate', async () => {
    mocks.fingerprint.mockReturnValueOnce('source').mockReturnValue('new-speech');
    await expect(generateAndSaveCourseMindMap(input())).rejects.toThrow('课堂内容已改变');
    expect(mocks.updateCourse).not.toHaveBeenCalled();
    const options = input();
    options.assertExecution.mockRejectedValue(new Error('GENERATION_JOB_EXECUTION_LOST'));
    await expect(generateAndSaveCourseMindMap(options)).rejects.toThrow('EXECUTION_LOST');
  });
});
