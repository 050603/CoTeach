import { afterEach, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { promises as fs } from 'node:fs';
import type { SceneOutline } from '@openmaic/lib/types/generation';
import type { Scene } from '@openmaic/lib/types/stage';
import { isMediaPlaceholder } from '@openmaic/lib/store/media-generation';
import {
  buildInstructionalImagePrompt,
  findUnresolvedClassroomMedia,
  mediaServingUrl,
  normalizeCourseImageToAspectRatio,
  persistGeneratedClassroomImage,
  replaceMediaPlaceholders,
  resolveCourseImageDimensions,
  validateGeneratedCourseImage,
} from './classroom-media-generation';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('classroom media URL and placeholder backfill', () => {
  it('recognizes both legacy and teaching-blueprint media placeholders', () => {
    expect(isMediaPlaceholder('gen_img_randomized')).toBe(true);
    expect(isMediaPlaceholder('teaching-section-1-page-1:media-1')).toBe(true);
    expect(isMediaPlaceholder('/api/openmaic/classroom-media/c1/media/image.png')).toBe(false);
  });

  it('always builds migration-safe same-origin URLs', () => {
    expect(mediaServingUrl('', 'classroom-1', 'media/image.png')).toBe(
      '/api/openmaic/classroom-media/classroom-1/media/image.png',
    );
    expect(mediaServingUrl('https://school.example/', 'classroom-1', 'media/image.png')).toBe(
      '/api/openmaic/classroom-media/classroom-1/media/image.png',
    );
  });

  it('matches a normalized placeholder to the sole planned image for its outline', () => {
    const outlines: SceneOutline[] = [{
      id: 'outline-1',
      type: 'slide',
      title: '页面',
      description: '说明',
      keyPoints: [],
      order: 0,
      mediaGenerations: [{
        type: 'image',
        elementId: 'gen_img_randomized',
        prompt: '课堂插图',
      }],
    }];
    const scenes = [{
      id: 'scene-1',
      outlineId: 'outline-1',
      type: 'slide',
      content: {
        canvas: {
          elements: [{ id: 'image-1', type: 'image', src: 'gen_img_1' }],
        },
      },
    }] as unknown as Scene[];

    replaceMediaPlaceholders(
      scenes,
      { gen_img_randomized: '/api/openmaic/classroom-media/c1/media/generated.png' },
      outlines,
    );

    const element = (scenes[0]!.content as { canvas: { elements: Array<{ src: string }> } })
      .canvas.elements[0];
    expect(element?.src).toBe('/api/openmaic/classroom-media/c1/media/generated.png');
  });

  it('backfills deterministic teaching-blueprint media IDs with the generated URL', () => {
    const mediaId = 'teaching-section-1-page-1:media-1';
    const outlines = [{
      id: 'teaching-section-1-page-1',
      type: 'slide',
      title: '页面',
      description: '说明',
      keyPoints: [],
      order: 0,
      mediaGenerations: [{ type: 'image', elementId: mediaId, prompt: '课堂情境插图' }],
    }] as SceneOutline[];
    const scenes = [{
      id: 'scene-1',
      outlineId: 'teaching-section-1-page-1',
      type: 'slide',
      content: { canvas: { elements: [{ id: 'image-1', type: 'image', src: mediaId }] } },
    }] as unknown as Scene[];

    replaceMediaPlaceholders(
      scenes,
      { [mediaId]: `/api/openmaic/classroom-media/c1/media/${mediaId}.png` },
      outlines,
    );

    const element = (scenes[0]!.content as { canvas: { elements: Array<{ src: string }> } })
      .canvas.elements[0];
    expect(element?.src).toBe(`/api/openmaic/classroom-media/c1/media/${mediaId}.png`);
    expect(findUnresolvedClassroomMedia(outlines, scenes)).toEqual([]);
  });

  it('binds one generated case illustration to PPT and every board page without changing timing or healthy images', () => {
    const mediaId = 'case-page:media-1';
    const outlines = [{ id: 'case-page', mediaGenerations: [{ type: 'image', elementId: mediaId, prompt: '情境' }] }] as SceneOutline[];
    const scenes = [{ id: 'scene', outlineId: 'case-page', type: 'slide',
      content: { canvas: { elements: [{ id: 'picture', type: 'image', src: mediaId }] } },
      actions: [
        { id: 'page-1', type: 'wb_draw_image', src: mediaId, groupId: 'case-board', speechId: 'facts', speechAnchor: { quote: '小林' } },
        { id: 'page-2', type: 'wb_draw_image', src: mediaId, groupId: 'case-board', speechId: 'facts', speechAnchor: { quote: '然后' } },
        { id: 'adopted', type: 'wb_draw_image', src: '/adopted-photo.png' },
      ] }] as unknown as Scene[];
    const originalActions = structuredClone(scenes[0]!.actions!);
    expect(findUnresolvedClassroomMedia(outlines, scenes)).toHaveLength(1);
    replaceMediaPlaceholders(scenes, { [mediaId]: '/generated-scene.png' }, outlines);
    expect((scenes[0]!.content as { canvas: { elements: Array<{ src: string }> } }).canvas.elements[0]!.src).toBe('/generated-scene.png');
    expect(scenes[0]!.actions).toEqual(originalActions.map(action => action.type === 'wb_draw_image' && action.src === mediaId
      ? { ...action, src: '/generated-scene.png' } : action));
    expect(findUnresolvedClassroomMedia(outlines, scenes)).toEqual([]);
    const saved = structuredClone(scenes);
    replaceMediaPlaceholders(scenes, { [mediaId]: '/generated-scene.png' }, outlines);
    expect(scenes).toEqual(saved);
  });

  it('detects and restores a board-only case image when the PPT was already saved with its URL', () => {
    const mediaId = 'case-page:media-1';
    const outlines = [{ id: 'case-page', mediaGenerations: [{ type: 'image', elementId: mediaId, prompt: '情境' }] }] as SceneOutline[];
    const scenes = [{ id: 'scene', outlineId: 'case-page', type: 'slide',
      content: { canvas: { elements: [{ id: 'picture', type: 'image', src: '/saved-scene.png' }] } },
      actions: [{ id: 'board', type: 'wb_draw_image', src: mediaId }] }] as unknown as Scene[];
    expect(findUnresolvedClassroomMedia(outlines, scenes)).toEqual([
      { elementId: mediaId, type: 'image', error: '页面仍包含未解析的媒体占位符' },
    ]);
    replaceMediaPlaceholders(scenes, { [mediaId]: '/saved-scene.png' }, outlines);
    expect(scenes[0]!.actions![0]).toMatchObject({ src: '/saved-scene.png' });
    expect(findUnresolvedClassroomMedia(outlines, scenes)).toEqual([]);
  });

  it('resolves legacy board aliases only for an unambiguous adopted image plan', () => {
    const scenes = [{ id: 'scene', outlineId: 'case-page', type: 'slide', content: {},
      actions: [{ id: 'board', type: 'wb_draw_image', src: 'gen_img_1' }] }] as unknown as Scene[];
    const outlines = [{ id: 'case-page', mediaGenerations: [{ type: 'image', elementId: 'gen_img_original', prompt: '情境' }] }] as SceneOutline[];
    const ambiguous = structuredClone(scenes);
    replaceMediaPlaceholders(scenes, { gen_img_original: '/scene.png' }, outlines);
    expect(scenes[0]!.actions![0]).toMatchObject({ src: '/scene.png' });
    replaceMediaPlaceholders(ambiguous, { gen_img_original: '/one.png', gen_img_other: '/two.png' }, [
      { ...outlines[0]!, mediaGenerations: [...outlines[0]!.mediaGenerations!, { type: 'image', elementId: 'gen_img_other', prompt: '另一图' }] },
    ]);
    expect(ambiguous[0]!.actions![0]).toMatchObject({ src: 'gen_img_1' });
    replaceMediaPlaceholders(ambiguous, { gen_img_original: '/one.png' }, [
      { ...outlines[0]!, mediaGenerations: [...outlines[0]!.mediaGenerations!, { type: 'image', elementId: 'gen_img_other', prompt: '另一图' }] },
    ]);
    expect(ambiguous[0]!.actions![0]).toMatchObject({ src: 'gen_img_1' });
    const failedOnly = structuredClone(ambiguous);
    replaceMediaPlaceholders(failedOnly, { unrelated: '/other.png' }, outlines);
    expect(failedOnly[0]!.actions![0]).toMatchObject({ src: 'gen_img_1' });
  });

  it('reports a raw board placeholder even when an old saved scene has no media plan', () => {
    const scenes = [{ id: 'scene', type: 'slide', content: {},
      actions: [{ id: 'board', type: 'wb_draw_image', src: 'gen_img_missing' }] }] as unknown as Scene[];
    expect(findUnresolvedClassroomMedia([], scenes)).toEqual([
      { elementId: 'gen_img_missing', type: 'image', error: '媒体生成计划缺失，无法生成真实资源' },
    ]);
  });

  it('reports an unresolved deterministic media ID instead of marking the batch complete', () => {
    const mediaId = 'teaching-section-1-page-1:media-1';
    const outlines = [{
      id: 'teaching-section-1-page-1',
      type: 'slide',
      title: '页面',
      description: '说明',
      keyPoints: [],
      order: 0,
      mediaGenerations: [{ type: 'image', elementId: mediaId, prompt: '课堂情境插图' }],
    }] as SceneOutline[];
    const scenes = [{
      id: 'scene-1',
      outlineId: 'teaching-section-1-page-1',
      type: 'slide',
      content: { canvas: { elements: [{ id: 'image-1', type: 'image', src: mediaId }] } },
    }] as unknown as Scene[];

    expect(findUnresolvedClassroomMedia(outlines, scenes)).toEqual([{
      elementId: mediaId,
      type: 'image',
      error: '页面仍包含未解析的媒体占位符',
    }]);
  });

  it('discovers unresolved placeholders even when no asset failure was recorded', () => {
    const outlines = [{
      id: 'outline-1',
      type: 'slide',
      title: '页面',
      description: '说明',
      keyPoints: [],
      order: 0,
      mediaGenerations: [{ type: 'image', elementId: 'gen_img_expected', prompt: '课堂插图' }],
    }] as SceneOutline[];
    const scenes = [{
      id: 'scene-1',
      outlineId: 'outline-1',
      type: 'slide',
      content: { canvas: { elements: [{ type: 'image', src: 'gen_img_1' }] } },
    }] as unknown as Scene[];

    expect(findUnresolvedClassroomMedia(outlines, scenes)).toEqual([{
      elementId: 'gen_img_expected',
      type: 'image',
      error: '页面仍包含未解析的媒体占位符',
    }]);
  });

  it('reports a raw placeholder when its durable media plan is missing', () => {
    const scenes = [{
      id: 'scene-1',
      outlineId: 'outline-1',
      type: 'slide',
      content: { canvas: { elements: [{ type: 'image', src: 'gen_img_lost' }] } },
    }] as unknown as Scene[];

    expect(findUnresolvedClassroomMedia([], scenes)).toEqual([{
      elementId: 'gen_img_lost',
      type: 'image',
      error: '媒体生成计划缺失，无法生成真实资源',
    }]);
  });

  it('adds accuracy constraints and uses classroom-ready image dimensions', () => {
    const prompt = buildInstructionalImagePrompt({
      type: 'image',
      elementId: 'gen_img_1',
      prompt: '带有中文标签的教学流程图',
      observationContext: '牛的四条腿和花斑属于本页需要观察的可见特征。',
      style: 'infographic',
      aspectRatio: '16:9',
    });

    expect(prompt).toContain('精确文字、数值、公式和关系标签由页面原生可编辑元素呈现');
    expect(prompt).toContain('不增加未经要求的事实');
    expect(prompt).toContain('四条腿和花斑');
    expect(resolveCourseImageDimensions('16:9')).toEqual({ width: 1280, height: 720 });
  });

  it('validates image integrity without rejecting a readable image for visual dimensions', async () => {
    const valid = await sharp({
      create: {
        width: 1280,
        height: 720,
        channels: 3,
        background: '#f5f5f4',
      },
    }).png().toBuffer();
    await expect(validateGeneratedCourseImage(valid, '16:9')).resolves.toMatchObject({
      extension: 'png',
      width: 1280,
      height: 720,
    });

    const tooSmall = await sharp({
      create: {
        width: 320,
        height: 180,
        channels: 3,
        background: '#f5f5f4',
      },
    }).png().toBuffer();
    await expect(validateGeneratedCourseImage(tooSmall, '16:9')).resolves.toMatchObject({ width: 320, height: 180 });

    const wrongRatio = await sharp({
      create: {
        width: 1024,
        height: 1024,
        channels: 3,
        background: '#f5f5f4',
      },
    }).png().toBuffer();
    await expect(validateGeneratedCourseImage(wrongRatio, '16:9')).resolves.toMatchObject({ width: 1024, height: 1024 });
    await expect(validateGeneratedCourseImage(Buffer.from('invalid'))).rejects.toMatchObject({ code: 'GENERATED_IMAGE_INVALID', isRetryable: false });
  });

  it('normalizes provider output to a consistent 16:9 WebP cover', async () => {
    const providerImage = await sharp({
      create: {
        width: 1536,
        height: 1024,
        channels: 3,
        background: '#dbeafe',
      },
    }).png().toBuffer();

    const normalized = await normalizeCourseImageToAspectRatio(providerImage, '16:9');
    await expect(validateGeneratedCourseImage(normalized, '16:9')).resolves.toEqual({
      extension: 'webp',
      width: 1280,
      height: 720,
    });
  });

  it('persists the first readable image without calling any vision reviewer', async () => {
    const source = await sharp({ create: { width: 1280, height: 720, channels: 3, background: '#ffffff' } }).png().toBuffer();
    const write = vi.spyOn(fs, 'writeFile').mockResolvedValue(undefined);
    vi.spyOn(fs, 'mkdir').mockResolvedValue(undefined);
    vi.spyOn(fs, 'rename').mockResolvedValue(undefined);
    vi.spyOn(fs, 'unlink').mockResolvedValue(undefined);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(persistGeneratedClassroomImage({
      result: { base64: source.toString('base64'), width: 1280, height: 720 },
      classroomId: 'single-pass-test', elementId: 'cover', baseUrl: '',
    })).resolves.toContain('cover.png');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledTimes(1);
  });

});

// Provider fixtures exercise saved results; shared quota has separate Redis integration coverage.
vi.mock('@/lib/course-generation/shared-provider-quota', () => ({
  withScheduledProviderCall: <T>(_request: unknown, work: () => Promise<T>) => work(),
}));
