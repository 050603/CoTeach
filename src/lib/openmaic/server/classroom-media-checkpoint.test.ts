import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { restoreOrGenerateClassroomMedia, writeClassroomMediaAtomically } from './classroom-media-checkpoint';

let mediaDir: string;
beforeEach(async () => {
  await fs.mkdir(path.join(process.cwd(), '.cache'), { recursive: true });
  mediaDir = await fs.mkdtemp(path.join(process.cwd(), '.cache/media-checkpoint-'));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(mediaDir, { recursive: true, force: true });
});

function resource(fingerprint = 'request-one') {
  return {
    mediaDir, fingerprint,
    generate: vi.fn(async () => ({ url: 'https://provider.example/original' })),
    persist: vi.fn(async (_result: { url: string }, storageId: string) => {
      await writeClassroomMediaAtomically(path.join(mediaDir, `${storageId}.mp4`), Buffer.from('video'));
      return `/api/openmaic/classroom-media/lesson/media/${storageId}.mp4`;
    }),
  };
}

describe('durable classroom media resource recovery', () => {
  it('removes an aborted output write while retaining the already paid result', async () => {
    const input = resource();
    const controller = new AbortController();
    const writeFile = fs.writeFile.bind(fs);
    vi.spyOn(fs, 'writeFile').mockImplementation(async (file, value, options) => {
      await writeFile(file, value, options);
      if (String(file).includes('generated-request-one.mp4.')) controller.abort();
    });
    input.persist.mockImplementationOnce(async (_result, storageId) => {
      await writeClassroomMediaAtomically(path.join(mediaDir, `${storageId}.mp4`), Buffer.from('video'), false, controller.signal);
      throw new Error('The interrupted media output was unexpectedly published');
    });
    await expect(restoreOrGenerateClassroomMedia(input)).rejects.toMatchObject({ name: 'AbortError' });
    expect((await fs.readdir(mediaDir)).sort()).toEqual(['.resource-request-one.result.json', '.resource-request-one.started']);
    await expect(restoreOrGenerateClassroomMedia(input)).resolves.toContain('generated-request-one.mp4');
    expect(input.generate).toHaveBeenCalledOnce();
  });

  it('keeps the provider result across failed downloads and completed files across missing scene backfill', async () => {
    const input = resource();
    input.persist.mockRejectedValueOnce(new Error('download failed'));
    await expect(restoreOrGenerateClassroomMedia(input)).rejects.toThrow('download failed');
    const url = await restoreOrGenerateClassroomMedia(input);
    expect(await restoreOrGenerateClassroomMedia(input)).toBe(url);
    expect(input.generate).toHaveBeenCalledOnce();
    expect(input.persist).toHaveBeenCalledTimes(2);
    expect(input.persist.mock.calls[1]?.[0]).toEqual({ url: 'https://provider.example/original' });
  });

  it('reuses the saved result if interrupted between publishing the file and publishing its ready manifest', async () => {
    const input = resource();
    const rename = fs.rename.bind(fs);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(to).endsWith('.ready.json')) throw new Error('interrupted before manifest');
      return rename(from, to);
    });
    await expect(restoreOrGenerateClassroomMedia(input)).rejects.toThrow('interrupted');
    vi.restoreAllMocks();
    await expect(restoreOrGenerateClassroomMedia(input)).resolves.toContain('generated-request-one.mp4');
    expect(input.generate).toHaveBeenCalledOnce();
  });

  it('downloads a missing completed file from the original result without purchasing another resource', async () => {
    const input = resource();
    await restoreOrGenerateClassroomMedia(input);
    await fs.unlink(path.join(mediaDir, 'generated-request-one.mp4'));
    await restoreOrGenerateClassroomMedia(input);
    expect(input.generate).toHaveBeenCalledOnce();
    expect(input.persist).toHaveBeenCalledTimes(2);
  });

  it('does not treat an interrupted provider call as safe to resubmit', async () => {
    const input = resource();
    input.generate.mockRejectedValueOnce(new Error('connection closed after request'));
    await expect(restoreOrGenerateClassroomMedia(input)).rejects.toThrow('connection closed');
    await expect(restoreOrGenerateClassroomMedia(input)).rejects.toMatchObject({ code: 'CLASSROOM_MEDIA_RESULT_UNKNOWN', isRetryable: false });
    expect(input.generate).toHaveBeenCalledOnce();
    expect(input.persist).not.toHaveBeenCalled();
  });

  it('does not resubmit when the provider returned but the result could not be durably published', async () => {
    const input = resource();
    vi.spyOn(fs, 'link').mockRejectedValueOnce(new Error('disk failure'));
    await expect(restoreOrGenerateClassroomMedia(input)).rejects.toThrow('disk failure');
    vi.restoreAllMocks();
    await expect(restoreOrGenerateClassroomMedia(input)).rejects.toMatchObject({ code: 'CLASSROOM_MEDIA_RESULT_UNKNOWN' });
    expect(input.generate).toHaveBeenCalledOnce();
    expect(input.persist).not.toHaveBeenCalled();
  });

  it('reserves the resource before a concurrent caller can submit it', async () => {
    const input = resource();
    let release!: () => void;
    let entered!: () => void;
    const providerEntered = new Promise<void>((resolve) => { entered = resolve; });
    input.generate.mockImplementation(async () => {
      entered();
      await new Promise<void>((resolve) => { release = resolve; });
      return { url: 'https://provider.example/original' };
    });
    const first = restoreOrGenerateClassroomMedia(input);
    await providerEntered;
    await expect(restoreOrGenerateClassroomMedia(input)).rejects.toMatchObject({ code: 'CLASSROOM_MEDIA_RESULT_UNKNOWN' });
    release();
    await first;
    expect(input.generate).toHaveBeenCalledOnce();
  });

  it('keeps distinct request fingerprints separate, including their immutable output files', async () => {
    const first = resource('original');
    const changed = resource('changed');
    const a = await restoreOrGenerateClassroomMedia(first);
    const b = await restoreOrGenerateClassroomMedia(changed);
    expect(a).not.toBe(b);
    expect(first.generate).toHaveBeenCalledOnce();
    expect(changed.generate).toHaveBeenCalledOnce();
    expect(await restoreOrGenerateClassroomMedia(first)).toBe(a);
  });

  it('adopts a legacy image result without generating again', async () => {
    const input = resource();
    const legacyResultPath = path.join(mediaDir, '.pending-image-legacy.json');
    await fs.writeFile(legacyResultPath, JSON.stringify({ url: 'https://provider.example/legacy' }));
    await restoreOrGenerateClassroomMedia({ ...input, legacyResultPath });
    expect(input.generate).not.toHaveBeenCalled();
    expect(input.persist.mock.calls[0]?.[0]).toEqual({ url: 'https://provider.example/legacy' });
  });

  it.each(['queue-cancel', 'submission-rejected'] as const)('releases a reservation only with proof of %s', async (failure) => {
    const input = resource();
    input.generate.mockRejectedValueOnce(failure === 'queue-cancel'
      ? new DOMException('Aborted before provider slot', 'AbortError')
      : Object.assign(new Error('insufficient funds'), { mediaSubmissionRejected: true }));
    await expect(restoreOrGenerateClassroomMedia({ ...input,
      ...(failure === 'queue-cancel' ? { wasProviderInvoked: () => false } : {}),
    })).rejects.toThrow();
    await expect(restoreOrGenerateClassroomMedia(input)).resolves.toContain('generated-request-one');
    expect(input.generate).toHaveBeenCalledTimes(2);
  });

  it('allows one new unknown attempt per explicit authorization and never reuses it automatically', async () => {
    const input = resource();
    input.generate.mockRejectedValue(new Error('unknown provider state'));
    await expect(restoreOrGenerateClassroomMedia(input)).rejects.toMatchObject({ code: 'CLASSROOM_MEDIA_RESULT_UNKNOWN' });
    const authorized = { ...input, retryRequestId: 'teacher-authorization-1' };
    await expect(restoreOrGenerateClassroomMedia(authorized)).rejects.toMatchObject({ code: 'CLASSROOM_MEDIA_RESULT_UNKNOWN' });
    await expect(restoreOrGenerateClassroomMedia(authorized)).rejects.toMatchObject({ code: 'CLASSROOM_MEDIA_RESULT_UNKNOWN' });
    await expect(restoreOrGenerateClassroomMedia(input)).rejects.toMatchObject({ code: 'CLASSROOM_MEDIA_RESULT_UNKNOWN' });
    expect(input.generate).toHaveBeenCalledTimes(2);
    input.generate.mockResolvedValue({ url: 'https://provider.example/approved-replacement' });
    const result = await restoreOrGenerateClassroomMedia({ ...input, retryRequestId: 'teacher-authorization-2' });
    expect(await restoreOrGenerateClassroomMedia(input)).toBe(result);
    expect(await restoreOrGenerateClassroomMedia({ ...input, retryRequestId: 'teacher-authorization-3' })).toBe(result);
    expect(input.generate).toHaveBeenCalledTimes(3);
  });

  it('does not spend the same authorization twice even when it was the initial request', async () => {
    const input = { ...resource(), retryRequestId: 'teacher-authorization-1' };
    input.generate.mockRejectedValue(new Error('unknown provider state'));
    await expect(restoreOrGenerateClassroomMedia(input)).rejects.toThrow();
    await expect(restoreOrGenerateClassroomMedia(input)).rejects.toMatchObject({ code: 'CLASSROOM_MEDIA_RESULT_UNKNOWN' });
    expect(input.generate).toHaveBeenCalledOnce();
  });

  it('retains the first published provider result when a previously unknown attempt returns late', async () => {
    const input = resource();
    let release!: () => void;
    let entered!: () => void;
    const providerEntered = new Promise<void>((resolve) => { entered = resolve; });
    input.generate.mockImplementationOnce(async () => {
      entered();
      await new Promise<void>((resolve) => { release = resolve; });
      return { url: 'https://provider.example/late-original' };
    }).mockResolvedValue({ url: 'https://provider.example/accepted-replacement' });
    const first = restoreOrGenerateClassroomMedia(input);
    await providerEntered;
    await restoreOrGenerateClassroomMedia({ ...input, retryRequestId: 'teacher-authorized-replacement' });
    release();
    await first;
    expect(input.persist.mock.calls.map(([result]) => result.url)).toEqual([
      'https://provider.example/accepted-replacement', 'https://provider.example/accepted-replacement',
    ]);
  });
});

it('persists the same received result through transient disk contention without a second purchase', async () => {
  const input = resource();
  const writeFile = fs.writeFile.bind(fs);
  let writes = 0;
  vi.spyOn(fs, 'writeFile').mockImplementation(async (file, value, options) => {
    if (String(file).includes('.result.json.') && ++writes <= 2) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    await writeFile(file, value, options);
  });
  const url = await restoreOrGenerateClassroomMedia(input);
  expect(await restoreOrGenerateClassroomMedia(input)).toBe(url);
  expect(writes).toBe(3);
  expect(input.generate).toHaveBeenCalledOnce();
  expect(input.persist).toHaveBeenCalledOnce();
});
