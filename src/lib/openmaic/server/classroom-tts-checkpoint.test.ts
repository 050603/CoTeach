import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { fingerprintGenerationValue } from '@/lib/course-generation/page-checkpoints';
import { resolveClassroomTtsDelivery, restoreOrGenerateClassroomTts } from './classroom-tts-checkpoint';

let directory: string;
beforeEach(async () => { directory = await fs.mkdtemp(path.join(os.tmpdir(), 'classroom-tts-recovery-')); });
afterEach(async () => { vi.restoreAllMocks(); await fs.rm(directory, { recursive: true, force: true }); });
function request() {
  let invoked = false;
  const generate = vi.fn(async () => { invoked = true; return { audio: Buffer.from('paid-original-audio'), format: 'wav' }; });
  return {
    audioDir: directory,
    identity: { classroomId: 'classroom', sceneId: 'page', actionId: 'speech', text: '原始授课正文', timing: { modelId: 'pinned' } },
    request: { providerId: 'provider', modelId: 'pinned', voice: 'original', speed: 1 },
    generate, wasProviderInvoked: () => invoked,
    withProviderSlot: async <T>(operation: () => Promise<T>) => operation(),
  };
}

describe('durable classroom synthesis result', () => {
  it('pins new delivery instructions for response replay after a policy update', async () => {
    const first = request();
    const instruction = await resolveClassroomTtsDelivery({ ...first, delivery: { instruction: 'natural teaching v1', ssml: '<speak>原文</speak>' } });
    expect(instruction).toEqual({ instruction: 'natural teaching v1', ssml: '<speak>原文</speak>' });
    await restoreOrGenerateClassroomTts({ ...first, request: { ...first.request, ...instruction } });
    const restarted = request();
    const retained = await resolveClassroomTtsDelivery({ ...restarted, delivery: { instruction: 'natural teaching v2', ssml: '<speak rate="0.8">原文</speak>' } });
    expect(retained).toEqual(instruction);
    expect((await restoreOrGenerateClassroomTts({ ...restarted,
      request: { ...restarted.request, ...retained } })).audio.toString()).toBe('paid-original-audio');
    expect(restarted.generate).not.toHaveBeenCalled();
  });

  it('replays legacy paid audio without adding new delivery instructions', async () => {
    await restoreOrGenerateClassroomTts(request());
    const restarted = request();
    const instruction = await resolveClassroomTtsDelivery({ ...restarted, delivery: { instruction: 'natural teaching', ssml: '<speak>原文</speak>', synthesisText: 'N U I' } });
    expect(instruction).toEqual({});
    expect((await restoreOrGenerateClassroomTts(restarted)).audio.toString()).toBe('paid-original-audio');
    expect(restarted.generate).not.toHaveBeenCalled();
  });

  it('replays paid dynamic-delivery bytes after the synthesis policy is retired', async () => {
    const input = request();
    const oldDelivery = { instruction: 'vary delivery', ssml: '<speak rate="0.7">原始授课正文</speak>' };
    await restoreOrGenerateClassroomTts({ ...input, request: { ...input.request, ...oldDelivery } });
    const restarted = request();
    const retained = await resolveClassroomTtsDelivery({ ...restarted, delivery: { instruction: 'fixed rate' } });
    expect(retained).toEqual(oldDelivery);
    expect((await restoreOrGenerateClassroomTts({ ...restarted,
      request: { ...restarted.request, ...retained }, currentDelivery: { instruction: 'fixed rate' },
    })).audio.toString()).toBe('paid-original-audio');
    expect(restarted.generate).not.toHaveBeenCalled();
  });

  it('prevents an unsubmitted retired delivery contract from starting a new synthesis', async () => {
    const input = request();
    const oldDelivery = { instruction: 'vary delivery', ssml: '<speak rate="0.7">原始授课正文</speak>' };
    const oldRequest = { ...input.request, ...oldDelivery };
    const fingerprint = fingerprintGenerationValue({ schemaVersion: 1, ...input.identity, request: oldRequest });
    const identityFile = path.join(directory, `.tts-${fingerprintGenerationValue(input.identity)}.request.json`);
    await fs.writeFile(identityFile, JSON.stringify({ fingerprint, ...oldDelivery }));
    const retained = await resolveClassroomTtsDelivery({ ...input, delivery: { instruction: 'fixed rate' } });
    await expect(restoreOrGenerateClassroomTts({ ...input,
      request: { ...input.request, ...retained }, currentDelivery: { instruction: 'fixed rate' },
    })).rejects.toMatchObject({ code: 'CLASSROOM_TTS_REQUEST_CHANGED', isRetryable: false });
    expect(input.generate).not.toHaveBeenCalled();
    expect(await fs.readdir(directory)).toEqual([path.basename(identityFile)]);
  });

  it('reuses paid bytes across a fresh caller without invoking the provider or slot', async () => {
    const first = request();
    expect(await restoreOrGenerateClassroomTts(first)).toEqual({ audio: Buffer.from('paid-original-audio'), format: 'wav' });
    const restarted = request();
    restarted.withProviderSlot = vi.fn(async () => { throw new Error('a saved response must not wait for a provider slot'); });
    expect(await restoreOrGenerateClassroomTts(restarted)).toEqual({ audio: Buffer.from('paid-original-audio'), format: 'wav' });
    expect(first.generate).toHaveBeenCalledTimes(1);
    expect(restarted.generate).not.toHaveBeenCalled();
    expect(restarted.withProviderSlot).not.toHaveBeenCalled();
  });

  it('retains a successful raw response when later publication fails', async () => {
    const input = request();
    const rename = fs.rename.bind(fs);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(to).endsWith('.ready.json')) throw Object.assign(new Error('disk unavailable'), { code: 'EIO' });
      return rename(from, to);
    });
    await expect(restoreOrGenerateClassroomTts(input)).rejects.toMatchObject({ code: 'CLASSROOM_TTS_PERSISTENCE_FAILED' });
    expect((await restoreOrGenerateClassroomTts(input)).audio.toString()).toBe('paid-original-audio');
    expect(input.generate).toHaveBeenCalledTimes(1);
  });

  it('never resends an unknown synthesis after a process restart', async () => {
    const input = request();
    input.wasProviderInvoked = () => true;
    input.generate.mockImplementation(async () => { throw new Error('connection lost after submission'); });
    await expect(restoreOrGenerateClassroomTts(input)).rejects.toMatchObject({ code: 'CLASSROOM_TTS_RESULT_UNKNOWN' });
    const restarted = request();
    expect(await resolveClassroomTtsDelivery({ ...restarted, delivery: { instruction: 'new teaching policy' } })).toEqual({});
    await expect(restoreOrGenerateClassroomTts({ ...restarted, currentDelivery: { instruction: 'fixed rate' } }))
      .rejects.toMatchObject({ code: 'CLASSROOM_TTS_RESULT_UNKNOWN' });
    expect(input.generate).toHaveBeenCalledTimes(1);
    expect(restarted.generate).not.toHaveBeenCalled();
  });

  it('does not reserve a possibly paid request while merely queued', async () => {
    const input = request();
    input.withProviderSlot = async () => { throw new DOMException('queue cancelled', 'AbortError'); };
    await expect(restoreOrGenerateClassroomTts(input)).rejects.toMatchObject({ name: 'AbortError' });
    expect(await fs.readdir(directory)).toEqual([]);
    expect(input.generate).not.toHaveBeenCalled();
  });

  it('checks execution and source ownership before recording or purchasing a request', async () => {
    const input = request();
    const error = Object.assign(new Error('old execution'), { code: 'GENERATION_JOB_EXECUTION_LOST' });
    await expect(restoreOrGenerateClassroomTts({ ...input, beforeProvider: async () => { throw error; } })).rejects.toBe(error);
    expect(await fs.readdir(directory)).toEqual([]);
    expect(input.generate).not.toHaveBeenCalled();
  });

  it('requires the pinned provider identity instead of silently buying another voice', async () => {
    const input = request();
    await restoreOrGenerateClassroomTts(input);
    const changed = request(); changed.request.voice = 'different';
    await expect(restoreOrGenerateClassroomTts(changed)).rejects.toMatchObject({ code: 'CLASSROOM_TTS_REQUEST_CHANGED' });
    expect(changed.generate).not.toHaveBeenCalled();
  });

  it('retains a maximum of two explicit replacements across different request IDs', async () => {
    const make = () => {
      const input = request();
      // The function was actually entered, even though it returned no bytes.
      input.wasProviderInvoked = () => true;
      input.generate.mockRejectedValue(new Error('provider result unknown'));
      return input;
    };
    const original = make();
    await expect(restoreOrGenerateClassroomTts(original)).rejects.toMatchObject({ code: 'CLASSROOM_TTS_RESULT_UNKNOWN' });
    for (const retryRequestId of ['teacher-first', 'teacher-second']) {
      const next = make();
      await expect(restoreOrGenerateClassroomTts({ ...next, retryRequestId })).rejects.toMatchObject({ code: 'CLASSROOM_TTS_RESULT_UNKNOWN' });
      expect(next.generate).toHaveBeenCalledTimes(1);
    }
    const exhausted = make();
    await expect(restoreOrGenerateClassroomTts({ ...exhausted, retryRequestId: 'teacher-third' }))
      .rejects.toMatchObject({ code: 'CLASSROOM_TTS_RECOVERY_BUDGET_EXHAUSTED' });
    expect(exhausted.generate).not.toHaveBeenCalled();
    const duplicate = make();
    await expect(restoreOrGenerateClassroomTts({ ...duplicate, retryRequestId: 'teacher-first' }))
      .rejects.toMatchObject({ code: 'CLASSROOM_TTS_RESULT_UNKNOWN' });
    expect(duplicate.generate).not.toHaveBeenCalled();
  });

  it('rejects corrupt saved bytes without purchasing a replacement', async () => {
    const input = request(); await restoreOrGenerateClassroomTts(input);
    const filename = (await fs.readdir(directory)).find((name) => name.endsWith('.result.json'))!;
    const saved = JSON.parse(await fs.readFile(path.join(directory, filename), 'utf8'));
    saved.result.audioBase64 = 'not-base64';
    await fs.writeFile(path.join(directory, filename), JSON.stringify(saved));
    await expect(restoreOrGenerateClassroomTts(input)).rejects.toMatchObject({ code: 'CLASSROOM_TTS_CHECKPOINT_INVALID' });
    expect(input.generate).toHaveBeenCalledTimes(1);
  });
});

type ProviderResult = import('../audio/types').TTSProviderAudioResult;
type RecordProviderResult = (result: ProviderResult) => Promise<void>;
const originalUrl: ProviderResult = { url: 'https://audio.example.test/original.wav?signature=original', format: 'wav', requestId: 'original-paid-request' };
const replacementUrl: ProviderResult = { url: 'https://audio.example.test/replacement.wav?signature=replacement', format: 'wav', requestId: 'replacement-paid-request' };
const downloadStatus = (statusCode: number) => new Error('download wrapper', { cause: Object.assign(new Error('download response'), { statusCode }) });
async function seedExpiredProviderResult() {
  const initial = request();
  const generate = vi.fn(async (record: RecordProviderResult) => { await record(originalUrl); throw downloadStatus(403); });
  await expect(restoreOrGenerateClassroomTts({ ...initial, generate, wasProviderInvoked: () => true })).rejects.toMatchObject({ code: 'CLASSROOM_TTS_PROVIDER_RESULT_EXPIRED' });
  return { generate, originalFile: (await fs.readdir(directory)).find(name => name.endsWith('.provider-result.json'))! };
}

describe('expired successful provider URLs', () => {
  it('ordinary continuation only downloads the saved URL and never synthesizes again', async () => {
    const { originalFile } = await seedExpiredProviderResult(); const retained = await fs.readFile(path.join(directory, originalFile), 'utf8');
    const next = request(); const resumeProviderResult = vi.fn(async () => { throw downloadStatus(404); });
    await expect(restoreOrGenerateClassroomTts({ ...next, resumeProviderResult, currentDelivery: { instruction: 'fixed rate' } }))
      .rejects.toMatchObject({ code: 'CLASSROOM_TTS_PROVIDER_RESULT_EXPIRED' });
    expect(resumeProviderResult).toHaveBeenCalledExactlyOnceWith(originalUrl); expect(next.generate).not.toHaveBeenCalled();
    expect(await fs.readFile(path.join(directory, originalFile), 'utf8')).toBe(retained);
    expect((await fs.readdir(directory)).filter(name => /\.replacement-\d\.json$/u.test(name))).toEqual([]);
  });

  it('explicitly replaces an expired result once while preserving the original URL and first usable raw', async () => {
    const { originalFile } = await seedExpiredProviderResult(); const retained = await fs.readFile(path.join(directory, originalFile), 'utf8');
    const next = request(), generate = vi.fn(async (record: RecordProviderResult) => {
      await record(replacementUrl); return { audio: Buffer.from('replacement-audio'), format: 'wav' };
    });
    const resumeProviderResult = vi.fn(async () => { throw downloadStatus(403); });
    expect(await restoreOrGenerateClassroomTts({ ...next, generate, wasProviderInvoked: () => true,
      retryRequestId: 'teacher-expired-replacement-1', resumeProviderResult })).toEqual({ audio: Buffer.from('replacement-audio'), format: 'wav' });
    expect(generate).toHaveBeenCalledOnce(); expect(resumeProviderResult).toHaveBeenCalledExactlyOnceWith(originalUrl);
    expect(await fs.readFile(path.join(directory, originalFile), 'utf8')).toBe(retained);
    expect((await fs.readdir(directory)).some(name => name.endsWith('.replacement-1.provider-result.json'))).toBe(true);
    const duplicate = request();
    expect((await restoreOrGenerateClassroomTts({ ...duplicate, retryRequestId: 'teacher-expired-replacement-1', resumeProviderResult })).audio.toString()).toBe('replacement-audio');
    const unrelatedTicket = request();
    expect((await restoreOrGenerateClassroomTts({ ...unrelatedTicket, retryRequestId: 'a-new-id-cannot-replace-healthy-bytes' })).audio.toString()).toBe('replacement-audio');
    expect(duplicate.generate).not.toHaveBeenCalled(); expect(unrelatedTicket.generate).not.toHaveBeenCalled();
  });

  it('keeps an unknown replacement fenced for the same authorization ID', async () => {
    await seedExpiredProviderResult();
    const resumeProviderResult = vi.fn(async () => { throw downloadStatus(403); });
    const first = request(); first.generate.mockRejectedValue(new Error('new provider request result unknown'));
    await expect(restoreOrGenerateClassroomTts({ ...first, wasProviderInvoked: () => true,
      retryRequestId: 'teacher-stable-ticket', resumeProviderResult })).rejects.toMatchObject({ code: 'CLASSROOM_TTS_RESULT_UNKNOWN' });
    const duplicate = request();
    await expect(restoreOrGenerateClassroomTts({ ...duplicate,
      retryRequestId: 'teacher-stable-ticket', resumeProviderResult })).rejects.toMatchObject({ code: 'CLASSROOM_TTS_RESULT_UNKNOWN' });
    expect(first.generate).toHaveBeenCalledOnce(); expect(duplicate.generate).not.toHaveBeenCalled();
  });

  it('never resets the two-ticket allowance for expired results across callers or IDs', async () => {
    await seedExpiredProviderResult(); const resumeProviderResult = async () => { throw downloadStatus(404); };
    for (const retryRequestId of ['expired-ticket-one', 'expired-ticket-two']) {
      const next = request(); next.generate.mockRejectedValue(new Error('new provider request result unknown'));
      await expect(restoreOrGenerateClassroomTts({ ...next, wasProviderInvoked: () => true, retryRequestId, resumeProviderResult }))
        .rejects.toMatchObject({ code: 'CLASSROOM_TTS_RESULT_UNKNOWN' });
      expect(next.generate).toHaveBeenCalledOnce();
    }
    const exhausted = request();
    await expect(restoreOrGenerateClassroomTts({ ...exhausted, retryRequestId: 'expired-ticket-three', resumeProviderResult }))
      .rejects.toMatchObject({ code: 'CLASSROOM_TTS_RECOVERY_BUDGET_EXHAUSTED' });
    expect(exhausted.generate).not.toHaveBeenCalled();
  });

  it('ordinary restart resumes the latest replacement URL after its download was interrupted', async () => {
    await seedExpiredProviderResult();
    const next = request(), generate = vi.fn(async (record: RecordProviderResult) => {
      await record(replacementUrl); throw new Error('replacement download network interruption');
    });
    await expect(restoreOrGenerateClassroomTts({ ...next, generate, wasProviderInvoked: () => true,
      retryRequestId: 'teacher-download-ticket', resumeProviderResult: async () => { throw downloadStatus(403); } }))
      .rejects.toMatchObject({ code: 'CLASSROOM_TTS_DOWNLOAD_INCOMPLETE' });
    const restarted = request(), resumeProviderResult = vi.fn(async (saved: ProviderResult) => {
      expect(saved).toEqual(replacementUrl); return { audio: Buffer.from('downloaded-existing-replacement'), format: 'wav' };
    });
    expect((await restoreOrGenerateClassroomTts({ ...restarted, resumeProviderResult })).audio.toString()).toBe('downloaded-existing-replacement');
    expect(resumeProviderResult).toHaveBeenCalledExactlyOnceWith(replacementUrl); expect(restarted.generate).not.toHaveBeenCalled();
  });

  it('the same ticket cannot resynthesize its own expired replacement URL', async () => {
    await seedExpiredProviderResult();
    const next = request(), generate = vi.fn(async (record: RecordProviderResult) => { await record(replacementUrl); throw downloadStatus(404); });
    const resumeProviderResult = vi.fn(async () => { throw downloadStatus(403); });
    await expect(restoreOrGenerateClassroomTts({ ...next, generate, wasProviderInvoked: () => true,
      retryRequestId: 'one-ticket-one-purchase', resumeProviderResult })).rejects.toMatchObject({ code: 'CLASSROOM_TTS_PROVIDER_RESULT_EXPIRED' });
    const duplicate = request();
    await expect(restoreOrGenerateClassroomTts({ ...duplicate, retryRequestId: 'one-ticket-one-purchase', resumeProviderResult }))
      .rejects.toMatchObject({ code: 'CLASSROOM_TTS_PROVIDER_RESULT_EXPIRED' });
    expect(duplicate.generate).not.toHaveBeenCalled(); expect(resumeProviderResult).toHaveBeenLastCalledWith(replacementUrl);
  });

  it.each([new Error('HTTP 403 is merely prose'), Object.assign(new Error('network'), { status: 403 }),
    Object.assign(new Error('network'), { code: 'ECONNRESET' })])('never authorizes a replacement without machine download evidence: %s', async error => {
    await seedExpiredProviderResult(); const next = request();
    await expect(restoreOrGenerateClassroomTts({ ...next, retryRequestId: 'must-not-be-spent', resumeProviderResult: async () => { throw error; } }))
      .rejects.toMatchObject({ code: 'CLASSROOM_TTS_DOWNLOAD_INCOMPLETE' });
    expect(next.generate).not.toHaveBeenCalled();
    expect((await fs.readdir(directory)).filter(name => /\.replacement-\d\.json$/u.test(name))).toEqual([]);
  });

  it('preserves a provider-result persistence failure without silently spending a second ticket', async () => {
    await seedExpiredProviderResult(); const next = request();
    const link = fs.link.bind(fs);
    vi.spyOn(fs, 'link').mockImplementation(async (from, to) => {
      if (String(to).endsWith('.replacement-1.provider-result.json')) throw Object.assign(new Error('disk unavailable'), { code: 'EIO' });
      return link(from, to);
    });
    const generate = vi.fn(async (record: RecordProviderResult) => { await record(replacementUrl); return { audio: Buffer.from('not-published'), format: 'wav' }; });
    await expect(restoreOrGenerateClassroomTts({ ...next, generate, wasProviderInvoked: () => true,
      retryRequestId: 'storage-failure-ticket', resumeProviderResult: async () => { throw downloadStatus(404); } }))
      .rejects.toMatchObject({ code: 'CLASSROOM_TTS_PERSISTENCE_FAILED' });
    const duplicate = request();
    await expect(restoreOrGenerateClassroomTts({ ...duplicate, retryRequestId: 'storage-failure-ticket',
      resumeProviderResult: async () => { throw downloadStatus(404); } })).rejects.toMatchObject({ code: 'CLASSROOM_TTS_RESULT_UNKNOWN' });
    expect(duplicate.generate).not.toHaveBeenCalled();
  });

  it('a lost execution while resuming never becomes permission to spend an expired-result ticket', async () => {
    await seedExpiredProviderResult(); const next = request();
    const lost = Object.assign(new Error('execution replaced'), { code: 'GENERATION_JOB_EXECUTION_LOST' });
    await expect(restoreOrGenerateClassroomTts({ ...next, retryRequestId: 'must-not-be-spent', resumeProviderResult: async () => { throw lost; } })).rejects.toBe(lost);
    expect(next.generate).not.toHaveBeenCalled();
    expect((await fs.readdir(directory)).filter(name => /\.replacement-\d\.json$/u.test(name))).toEqual([]);
  });

  it.each([401, 403])('does not mistake a new synthesis configuration rejection %s for an old expired URL', async statusCode => {
    await seedExpiredProviderResult(); const next = request();
    const configurationError = Object.assign(new Error('provider credentials rejected'), { statusCode });
    next.generate.mockRejectedValue(configurationError);
    await expect(restoreOrGenerateClassroomTts({ ...next, wasProviderInvoked: () => true,
      retryRequestId: 'configuration-error-ticket', resumeProviderResult: async () => { throw downloadStatus(403); } })).rejects.toBe(configurationError);
    expect(next.generate).toHaveBeenCalledOnce();
  });
});

const rejectedSubmission = () => Object.assign(new Error('provider rejected request'), { statusCode: 404, mediaSubmissionRejected: true });
const changedConfiguration = (baseUrl: string) => ({ ...request(), request: { ...request().request, baseUrl } });
async function seedRejectedConfiguration() {
  const input = changedConfiguration('https://incorrect.example.test');
  const error = rejectedSubmission(); input.generate.mockRejectedValue(error);
  await expect(restoreOrGenerateClassroomTts({ ...input, wasProviderInvoked: () => true })).rejects.toBe(error);
  return input;
}

describe('definitively unaccepted TTS configuration recovery', () => {
  it('permits corrected configuration only after durable rejection, retaining the old identity and evidence', async () => {
    const original = await seedRejectedConfiguration();
    const before = await fs.readdir(directory);
    expect(before.some(name => name.endsWith('.started'))).toBe(false);
    const rejection = before.find(name => name.endsWith('.submission-rejected.json'))!;
    const oldEvidence = await fs.readFile(path.join(directory, rejection), 'utf8');
    const corrected = changedConfiguration('https://corrected.example.test');
    expect((await restoreOrGenerateClassroomTts(corrected)).audio.toString()).toBe('paid-original-audio');
    expect(original.generate).toHaveBeenCalledOnce(); expect(corrected.generate).toHaveBeenCalledOnce();
    expect(await fs.readFile(path.join(directory, rejection), 'utf8')).toBe(oldEvidence);
    const history = (await fs.readdir(directory)).find(name => /\.request\.json\.rejected-[a-f0-9]{64}\.json$/u.test(name))!;
    expect(JSON.parse(await fs.readFile(path.join(directory, history), 'utf8'))).toMatchObject({
      fingerprint: JSON.parse(oldEvidence).fingerprint, rejection: JSON.parse(oldEvidence),
    });
  });

  it.each(['unknown', 'paid', 'unstructured-rejection'] as const)('keeps configuration locked for %s', async disposition => {
    const original = changedConfiguration('https://original.example.test');
    if (disposition === 'unknown') original.generate.mockRejectedValue(new Error('connection lost'));
    if (disposition === 'unstructured-rejection') original.generate.mockRejectedValue(Object.assign(new Error('rejected before submission HTTP 404'), { statusCode: 404 }));
    await restoreOrGenerateClassroomTts({ ...original, wasProviderInvoked: () => true }).catch(() => undefined);
    const corrected = changedConfiguration('https://new.example.test');
    await expect(restoreOrGenerateClassroomTts(corrected)).rejects.toMatchObject({ code: 'CLASSROOM_TTS_REQUEST_CHANGED' });
    expect(corrected.generate).not.toHaveBeenCalled();
    expect((await fs.readdir(directory)).some(name => name.endsWith('.submission-rejected.json'))).toBe(false);
  });

  it('never lets an earlier rejection receipt release a later unknown request', async () => {
    const original = await seedRejectedConfiguration();
    original.generate.mockRejectedValue(new Error('later response unknown'));
    await expect(restoreOrGenerateClassroomTts({ ...original, wasProviderInvoked: () => true })).rejects.toMatchObject({ code: 'CLASSROOM_TTS_RESULT_UNKNOWN' });
    const corrected = changedConfiguration('https://new.example.test');
    await expect(restoreOrGenerateClassroomTts(corrected)).rejects.toMatchObject({ code: 'CLASSROOM_TTS_REQUEST_CHANGED' });
    expect(corrected.generate).not.toHaveBeenCalled();
  });

  it('retains replacement tickets across rejected submissions and configuration changes', async () => {
    const original = await seedRejectedConfiguration();
    for (const retryRequestId of ['rejected-replacement-first', 'rejected-replacement-second']) {
      await expect(restoreOrGenerateClassroomTts({ ...original, wasProviderInvoked: () => true, retryRequestId }))
        .rejects.toMatchObject({ mediaSubmissionRejected: true });
    }
    const tickets = (await fs.readdir(directory)).filter(name => /\.replacement-\d\.json$/u.test(name));
    expect(tickets).toHaveLength(2);
    // Even if all explicitly rejected attempts have no started markers left,
    // tickets alone retain the resource's lifetime replacement budget.
    for (const name of await fs.readdir(directory)) if (name.endsWith('.started')) await fs.unlink(path.join(directory, name));
    const corrected = changedConfiguration('https://new.example.test');
    await expect(restoreOrGenerateClassroomTts(corrected)).rejects.toMatchObject({ code: 'CLASSROOM_TTS_REQUEST_CHANGED' });
    expect(corrected.generate).not.toHaveBeenCalled();
    expect((await fs.readdir(directory)).filter(name => /\.replacement-\d\.json$/u.test(name))).toEqual(tickets);
    const spentCalls = original.generate.mock.calls.length;
    await expect(restoreOrGenerateClassroomTts({ ...original, wasProviderInvoked: () => true, retryRequestId: 'cannot-reset-third' }))
      .rejects.toMatchObject({ code: 'CLASSROOM_TTS_RECOVERY_BUDGET_EXHAUSTED' });
    expect(original.generate).toHaveBeenCalledTimes(spentCalls);
  });

  it('preserves a possible paid request if rejection evidence cannot be durably saved', async () => {
    const original = changedConfiguration('https://original.example.test'); original.generate.mockRejectedValue(rejectedSubmission());
    const link = fs.link.bind(fs);
    vi.spyOn(fs, 'link').mockImplementation(async (from, to) => {
      if (String(to).endsWith('.submission-rejected.json')) throw Object.assign(new Error('disk unavailable'), { code: 'EIO' });
      return link(from, to);
    });
    await expect(restoreOrGenerateClassroomTts({ ...original, wasProviderInvoked: () => true })).rejects.toMatchObject({ code: 'CLASSROOM_TTS_PERSISTENCE_FAILED' });
    expect((await fs.readdir(directory)).some(name => name.endsWith('.started'))).toBe(true);
    const corrected = changedConfiguration('https://new.example.test');
    await expect(restoreOrGenerateClassroomTts(corrected)).rejects.toMatchObject({ code: 'CLASSROOM_TTS_REQUEST_CHANGED' });
    expect(corrected.generate).not.toHaveBeenCalled();
  });

  it('does not release a provider URL even if a contradictory caller marks its error rejected', async () => {
    const original = changedConfiguration('https://original.example.test');
    const generate = vi.fn(async (record: RecordProviderResult) => { await record(originalUrl); throw rejectedSubmission(); });
    await expect(restoreOrGenerateClassroomTts({ ...original, generate, wasProviderInvoked: () => true }))
      .rejects.toMatchObject({ code: 'CLASSROOM_TTS_CHECKPOINT_INVALID' });
    const corrected = changedConfiguration('https://new.example.test');
    await expect(restoreOrGenerateClassroomTts(corrected)).rejects.toMatchObject({ code: 'CLASSROOM_TTS_REQUEST_CHANGED' });
    expect(corrected.generate).not.toHaveBeenCalled();
    expect((await fs.readdir(directory)).some(name => name.endsWith('.started'))).toBe(true);
  });

  it('fences a configuration correction once the old configuration has started concurrently', async () => {
    const original = await seedRejectedConfiguration();
    let entered!: () => void, finish!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const release = new Promise<void>(resolve => { finish = resolve; });
    original.generate.mockImplementation(async () => { entered(); await release; return { audio: Buffer.from('original-wins'), format: 'wav' }; });
    const running = restoreOrGenerateClassroomTts({ ...original, wasProviderInvoked: () => true });
    await started;
    try {
      const corrected = changedConfiguration('https://new.example.test');
      await expect(restoreOrGenerateClassroomTts(corrected)).rejects.toMatchObject({ code: 'CLASSROOM_TTS_REQUEST_CHANGED' });
      expect(corrected.generate).not.toHaveBeenCalled();
    } finally { finish(); }
    expect((await running).audio.toString()).toBe('original-wins');
  });

  it('allows only one of two simultaneous configuration corrections to purchase audio', async () => {
    await seedRejectedConfiguration();
    let arrivals = 0, open!: () => void;
    const gate = new Promise<void>(resolve => { open = resolve; });
    const beforeProvider = async () => { if (++arrivals === 2) open(); await gate; };
    const first = changedConfiguration('https://first.example.test'), second = changedConfiguration('https://second.example.test');
    const outcomes = await Promise.allSettled([
      restoreOrGenerateClassroomTts({ ...first, beforeProvider }),
      restoreOrGenerateClassroomTts({ ...second, beforeProvider }),
    ]);
    expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = outcomes.find(result => result.status === 'rejected') as PromiseRejectedResult;
    expect(['CLASSROOM_TTS_IDENTITY_BUSY', 'CLASSROOM_TTS_REQUEST_CHANGED']).toContain(rejected.reason.code);
    expect(first.generate.mock.calls.length + second.generate.mock.calls.length).toBe(1);
  });

  it.each(['dead-process', 'reused-pid', 'empty-release-window'] as const)('recovers an unstarted semantic lock after %s without treating it as a paid request', async owner => {
    const input = request(), token = randomUUID();
    const lockDir = path.join(directory, `.tts-${fingerprintGenerationValue(input.identity)}.request.json.lock`);
    await fs.mkdir(lockDir);
    if (owner !== 'empty-release-window') await fs.writeFile(path.join(lockDir, `${token}.json`), JSON.stringify({
      token, pid: owner === 'dead-process' ? 2147483647 : process.pid, host: hostname(), startTime: '0',
    }));
    expect((await restoreOrGenerateClassroomTts(input)).audio.toString()).toBe('paid-original-audio');
    expect(input.generate).toHaveBeenCalledOnce();
    expect((await fs.readdir(directory)).some(name => name.endsWith('.lock'))).toBe(false);
  });

  it('does not reclaim a lock on a host whose process status cannot be established', async () => {
    const input = request(), token = randomUUID();
    const lockDir = path.join(directory, `.tts-${fingerprintGenerationValue(input.identity)}.request.json.lock`);
    await fs.mkdir(lockDir);
    await fs.writeFile(path.join(lockDir, `${token}.json`), JSON.stringify({ token, pid: 2147483647, host: `${hostname()}-other`, startTime: '0' }));
    await expect(restoreOrGenerateClassroomTts(input)).rejects.toMatchObject({ code: 'CLASSROOM_TTS_IDENTITY_BUSY' });
    expect(input.generate).not.toHaveBeenCalled();
    expect(await fs.readdir(lockDir)).toEqual([`${token}.json`]);
  });
});
