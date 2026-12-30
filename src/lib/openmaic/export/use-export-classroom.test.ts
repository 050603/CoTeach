/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import JSZip from 'jszip';
import { expect, it, vi } from 'vitest';
import { useExportClassroom } from './use-export-classroom';
import { CLASSROOM_ZIP_EXTENSION, CLASSROOM_ZIP_FORMAT_VERSION } from './classroom-zip-types';

const mocks = vi.hoisted(() => ({ save: vi.fn(), error: vi.fn() }));
vi.mock('file-saver', () => ({ saveAs: mocks.save }));
vi.mock('sonner', () => ({ toast: { loading: vi.fn(), success: vi.fn(), error: mocks.error } }));
vi.mock('@openmaic/lib/hooks/use-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@openmaic/lib/store/stage', () => ({
  useStageStore: { getState: () => ({
    stage: { id: 'lesson', name: '初稿' },
    scenes: [
      { type: 'slide', title: '引入', order: 0, content: { type: 'slide' },
        actions: [{ type: 'speech', audioId: 'voice' }] },
      { type: 'interactive', title: '探索', order: 1, content: { type: 'interactive', html: '<p>🌍</p>' } },
    ],
  }) },
}));
vi.mock('@openmaic/lib/utils/database', () => ({
  db: {
    stages: { get: async () => ({ name: '课堂/练习' }) },
    audioFiles: { get: async () => ({ id: 'voice', format: 'wav', blob: new Blob(['voice bytes']) }) },
    mediaFiles: { where: () => ({ equals: () => ({ toArray: async () => [
      { id: 'lesson:photo', mimeType: 'image/png', blob: new Blob(['image bytes']) },
    ] }) }) },
  },
  getGeneratedAgentsByStageId: async () => [],
}));

it('round-trips Unicode scene fragments and binary entries through the streamed classroom ZIP', async () => {
  const { result } = renderHook(useExportClassroom);
  await act(async () => result.current.exportClassroomZip());
  expect(mocks.error).not.toHaveBeenCalled();
  expect(mocks.save).toHaveBeenCalledWith(expect.any(Blob), '课堂_练习' + CLASSROOM_ZIP_EXTENSION);
  const zip = await JSZip.loadAsync(mocks.save.mock.calls[0][0], { checkCRC32: true });
  const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'));
  expect(manifest).toMatchObject({
    formatVersion: CLASSROOM_ZIP_FORMAT_VERSION,
    stage: { name: '课堂/练习' },
    scenes: [
      { title: '引入', actions: [{ type: 'speech', audioRef: 'audio/voice.wav' }] },
      { title: '探索', content: { html: expect.stringContaining('🌍') } },
    ],
    mediaIndex: { 'audio/voice.wav': { type: 'audio' }, 'media/photo.png': { type: 'generated' } },
  });
  expect(await zip.file('audio/voice.wav')!.async('string')).toEqual('voice bytes');
  expect(await zip.file('media/photo.png')!.async('string')).toEqual('image bytes');
});
