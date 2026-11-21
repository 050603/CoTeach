import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import type { TTSGenerationResult } from '../audio/tts-providers';
import type { TTSProviderAudioResult } from '../audio/types';
import type { TeachingTtsDelivery } from '../audio/teaching-tts';
import { fingerprintGenerationValue } from '@/lib/course-generation/page-checkpoints';
import { restoreOrGenerateClassroomMedia, writeClassroomMediaAtomically } from './classroom-media-checkpoint';

const MAX_AUDIO_BYTES = 32 * 1024 * 1024;
type StoredSpeech = { audioBase64: string; format: string };
function failure(code: string, message: string, cause?: unknown): Error {
  return Object.assign(new Error(message, cause === undefined ? undefined : { cause }), { code, isRetryable: false });
}
async function jsonFile<T>(filename: string): Promise<T | undefined> {
  try { return JSON.parse(await fs.readFile(filename, 'utf8')) as T; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw failure('CLASSROOM_TTS_CHECKPOINT_INVALID', '已保存语音检查点无法读取，已停止重复合成。', error);
  }
}

/** Resume the original delivery contract, including legacy requests without
 * instructions. A deployment must not invalidate paid bytes or unknown calls. */
export async function resolveClassroomTtsDelivery(input: {
  audioDir: string;
  identity: Record<string, unknown>;
  delivery: TeachingTtsDelivery;
}): Promise<TeachingTtsDelivery> {
  const identityFile = path.join(input.audioDir, `.tts-${fingerprintGenerationValue(input.identity)}.request.json`);
  const saved = await jsonFile<Partial<Record<keyof TeachingTtsDelivery, unknown>>>(identityFile);
  if (!saved) return input.delivery;
  const delivery: TeachingTtsDelivery = {};
  for (const key of ['instruction', 'ssml', 'synthesisText'] as const) {
    if (saved[key] === undefined) continue;
    if (typeof saved[key] !== 'string' || !saved[key].trim()) {
      throw failure('CLASSROOM_TTS_CHECKPOINT_INVALID', '已保存语音表达要求无效，已停止重复合成。');
    }
    delivery[key] = saved[key];
  }
  return delivery;
}

/** Publish a complete owner directory, then hold it only until the durable
 * provider reservation exists. Dead owners are recoverable without deleting
 * a newer owner's lock: its unique owner filename keeps that directory nonempty. */
async function lockRequestIdentity(identityFile: string): Promise<() => Promise<void>> {
  const processStart = async (pid: number): Promise<string | undefined> => {
    try {
      const stat = await fs.readFile(`/proc/${pid}/stat`, 'utf8');
      const start = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
      if (!/^\d+$/u.test(start ?? '')) throw failure('CLASSROOM_TTS_CHECKPOINT_INVALID', '无法确认语音请求锁的进程启动身份。');
      return start;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  };
  const lockDir = `${identityFile}.lock`, token = randomUUID(), ownerName = `${token}.json`;
  const temporary = `${lockDir}.${token}.tmp`;
  await fs.mkdir(temporary, { mode: 0o700 });
  try {
    const startTime = await processStart(process.pid);
    if (!startTime) throw failure('CLASSROOM_TTS_CHECKPOINT_INVALID', '无法确认当前语音请求的进程启动身份。');
    await fs.writeFile(path.join(temporary, ownerName), JSON.stringify({ token, pid: process.pid, host: hostname(), startTime }), { mode: 0o600 });
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        await fs.rename(temporary, lockDir);
        return async () => {
          await fs.unlink(path.join(lockDir, ownerName));
          await fs.rmdir(lockDir).catch((error: NodeJS.ErrnoException) => {
            if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code ?? '')) throw error;
          });
        };
      } catch (error) {
        if (!['ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      }
      const names = await fs.readdir(lockDir).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      if (!names.length) continue;
      if (names.length !== 1 || !/^[a-f0-9-]{36}\.json$/u.test(names[0]))
        throw failure('CLASSROOM_TTS_CHECKPOINT_INVALID', '语音请求身份锁无效，已停止重复合成。');
      const owner = await jsonFile<{ token: string; pid: number; host: string; startTime: string }>(path.join(lockDir, names[0]));
      if (!owner) continue;
      if (`${owner.token}.json` !== names[0] || !Number.isSafeInteger(owner.pid) || owner.pid <= 0 || typeof owner.host !== 'string' || !/^\d+$/u.test(owner.startTime ?? ''))
        throw failure('CLASSROOM_TTS_CHECKPOINT_INVALID', '语音请求身份锁无效，已停止重复合成。');
      let dead = false;
      if (owner.host === hostname()) dead = await processStart(owner.pid) !== owner.startTime;
      if (!dead) throw failure('CLASSROOM_TTS_IDENTITY_BUSY', owner.host === hostname()
        ? '另一执行正在确认该段语音的请求身份，请稍后继续。' : '语音请求身份由其他宿主持有，无法确认其状态，已停止重复合成。');
      // Another reclaimer can only remove this same dead token. If a new
      // complete directory has replaced it, neither operation can remove it.
      await fs.unlink(path.join(lockDir, names[0])).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
      await fs.rmdir(lockDir).catch((error: NodeJS.ErrnoException) => {
        if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code ?? '')) throw error;
      });
    }
    throw failure('CLASSROOM_TTS_IDENTITY_BUSY', '另一执行正在确认该段语音的请求身份，请稍后继续。');
  } finally { await fs.rm(temporary, { recursive: true, force: true }); }
}

function machineStatus(error: unknown, statuses: readonly number[]): Error | undefined {
  const visited = new Set<object>();
  while (error && typeof error === 'object' && !visited.has(error)) {
    visited.add(error);
    if (error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number' && statuses.includes(error.statusCode)) return error;
    error = 'cause' in error ? error.cause : undefined;
  }
}
function savedTtsFailure(error: unknown): Error | undefined {
  const visited = new Set<object>();
  while (error && typeof error === 'object' && !visited.has(error)) {
    visited.add(error);
    if (error instanceof Error && 'code' in error && typeof error.code === 'string' && error.code.startsWith('CLASSROOM_TTS_')) return error;
    error = 'cause' in error ? error.cause : undefined;
  }
}

/** The two explicitly authorized replacements belong to the resource, not a
 * process or HTTP request. Exclusive files also fence concurrent request IDs. */
async function reserveReplacement(prefix: string, requestId: string): Promise<number> {
  const identity = createHash('sha256').update(requestId).digest('hex');
  for (let slot = 1; slot <= 2; slot++) {
    const filename = `${prefix}.replacement-${slot}.json`;
    try { await fs.writeFile(filename, JSON.stringify({ identity }), { flag: 'wx', mode: 0o600 }); return slot; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if ((await jsonFile<{ identity: string }>(filename))?.identity === identity) return slot;
    }
  }
  throw failure('CLASSROOM_TTS_RECOVERY_BUDGET_EXHAUSTED', '该段语音的两次独立替代请求已使用，原音频与请求记录均已保留。');
}

/** Save paid bytes before conversion, alignment or classroom mutation. The
 * media receipt's ready URL is internal metadata and never reaches a learner. */
export async function restoreOrGenerateClassroomTts(input: {
  audioDir: string;
  identity: Record<string, unknown>;
  request: Record<string, unknown>;
  /** A previous request may be replayed, but a retired delivery contract must
   * never silently enter a new provider call. */
  currentDelivery?: TeachingTtsDelivery;
  retryRequestId?: string;
  wasProviderInvoked: () => boolean;
  beforeProvider?: () => Promise<void>;
  generate: (recordProviderResult: (result: TTSProviderAudioResult) => Promise<void>) => Promise<TTSGenerationResult>;
  resumeProviderResult?: (result: TTSProviderAudioResult) => Promise<TTSGenerationResult>;
  withProviderSlot: <T>(operation: () => Promise<T>) => Promise<T>;
}): Promise<TTSGenerationResult> {
  const fingerprint = fingerprintGenerationValue({ schemaVersion: 1, ...input.identity, request: input.request });
  const prefix = path.join(input.audioDir, `.resource-${fingerprint}`);
  const identityFile = path.join(input.audioDir, `.tts-${fingerprintGenerationValue(input.identity)}.request.json`);
  const providerResultFile = (slot: number) => slot === 0 ? `${prefix}.provider-result.json`
    : `${prefix}.replacement-${slot}.provider-result.json`;
  const encode = (result: TTSGenerationResult): StoredSpeech => {
    if (!result.audio.length || result.audio.length > MAX_AUDIO_BYTES || !result.format)
      throw failure('CLASSROOM_TTS_INVALID_OUTPUT', '语音供应商返回的音频为空、过大或缺少格式。');
    return { audioBase64: Buffer.from(result.audio).toString('base64'), format: result.format };
  };
  type Published = { slot: number; result: TTSProviderAudioResult };
  const providerResult = async (slot: number): Promise<Published | undefined> => {
    const saved = await jsonFile<{ fingerprint: string; result: TTSProviderAudioResult; ticketIdentity?: string }>(providerResultFile(slot));
    if (!saved) return;
    let validUrl = false;
    try { const parsed = new URL(saved.result.url); validUrl = ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password; }
    catch { /* Invalid stored result. */ }
    if (saved.fingerprint !== fingerprint || !validUrl || typeof saved.result?.format !== 'string' || !saved.result.format)
      throw failure('CLASSROOM_TTS_CHECKPOINT_INVALID', '语音供应商结果身份无效，已停止重新合成。');
    if (slot) {
      const ticket = await jsonFile<{ identity: string }>(`${prefix}.replacement-${slot}.json`);
      if (!ticket || !/^[a-f0-9]{64}$/u.test(ticket.identity) || saved.ticketIdentity !== ticket.identity)
        throw failure('CLASSROOM_TTS_CHECKPOINT_INVALID', '语音替代请求与已保存供应商结果身份不一致。');
    }
    return { slot, result: saved.result };
  };
  const latestProviderResult = async (): Promise<Published | undefined> => {
    // Reserved-but-unpublished tickets are not results. A later successful URL
    // must never be hidden behind an older expired URL after a restart.
    for (const slot of [2, 1, 0]) {
      const saved = await providerResult(slot);
      if (saved) return saved;
    }
  };
  const recordProviderResult = (slot: number) => async (result: TTSProviderAudioResult) => {
    const ticket = slot ? await jsonFile<{ identity: string }>(`${prefix}.replacement-${slot}.json`) : undefined;
    if (slot && !ticket?.identity) throw failure('CLASSROOM_TTS_CHECKPOINT_INVALID', '语音替代请求缺少授权票据。');
    try {
      await writeClassroomMediaAtomically(providerResultFile(slot), JSON.stringify({ fingerprint, result,
        ...(ticket ? { ticketIdentity: ticket.identity } : {}) }), true);
    } catch (error) { throw failure('CLASSROOM_TTS_PERSISTENCE_FAILED', '语音供应商结果保存失败，已保留请求记录并停止重复合成。', error); }
    await providerResult(slot);
  };
  const expired = (error: unknown) => machineStatus(error, [403, 404]) !== undefined;
  const downloadFailure = (error: unknown) => expired(error)
    ? failure('CLASSROOM_TTS_PROVIDER_RESULT_EXPIRED', '已保存的供应商音频下载地址已过期；原请求和结果仍保留，需教师明确授权独立替代语音。', error)
    : failure('CLASSROOM_TTS_DOWNLOAD_INCOMPLETE', '供应商已成功合成，原结果已保存；后续只恢复下载或保存，不会重新合成。', error);
  const persistResult = async (result: TTSGenerationResult) => {
    await writeClassroomMediaAtomically(`${prefix}.result.json`, JSON.stringify({ fingerprint, result: encode(result) }), true);
  };
  const verifyIdentity = async (rotate = false, allowCorrection = true): Promise<boolean> => {
    const saved = await jsonFile<{ fingerprint: string }>(identityFile);
    if (!saved || saved.fingerprint === fingerprint) return true;
    if (!/^[a-f0-9]{64}$/u.test(saved.fingerprint ?? ''))
      throw failure('CLASSROOM_TTS_CHECKPOINT_INVALID', '已保存语音请求身份无效，已停止重复合成。');
    const oldPrefix = `.resource-${saved.fingerprint}`;
    const rejectedFile = `${oldPrefix}.submission-rejected.json`;
    const rejected = await jsonFile<{ schemaVersion: number; fingerprint: string; disposition: string }>(path.join(input.audioDir, rejectedFile));
    const files = await fs.readdir(input.audioDir);
    // A stale rejection receipt never overrides later started markers, URLs,
    // paid bytes or replacement tickets. Changing config cannot reset budget.
    const definitelyUnaccepted = allowCorrection && rejected?.schemaVersion === 1
      && rejected.fingerprint === saved.fingerprint && rejected.disposition === 'rejected-before-acceptance'
      && !files.some(name => name.startsWith(`${oldPrefix}.`) && name !== rejectedFile);
    if (!definitelyUnaccepted) throw failure('CLASSROOM_TTS_REQUEST_CHANGED',
      '该段语音已锁定其他供应商请求身份，请核对原模型、声音与服务配置；不会自动购买新的语音。');
    if (rotate) {
      await writeClassroomMediaAtomically(`${identityFile}.rejected-${saved.fingerprint}.json`, JSON.stringify({
        schemaVersion: 1, fingerprint: saved.fingerprint, rejection: rejected,
      }), true);
      await writeClassroomMediaAtomically(identityFile, JSON.stringify({ fingerprint,
        instruction: input.request.instruction, ssml: input.request.ssml, synthesisText: input.request.synthesisText }));
    }
    return rotate;
  };
  const readResult = async (): Promise<TTSGenerationResult | undefined> => {
    const saved = await jsonFile<{ fingerprint: string; result: StoredSpeech }>(`${prefix}.result.json`);
    if (!saved) return;
    if (saved.fingerprint !== fingerprint || typeof saved.result?.audioBase64 !== 'string'
      || !saved.result.audioBase64 || saved.result.audioBase64.length > Math.ceil(MAX_AUDIO_BYTES / 3) * 4
      || typeof saved.result.format !== 'string' || !saved.result.format) {
      throw failure('CLASSROOM_TTS_CHECKPOINT_INVALID', '已保存语音结果身份或内容无效，已停止重复合成。');
    }
    const audio = Buffer.from(saved.result.audioBase64, 'base64');
    if (!audio.length || audio.length > MAX_AUDIO_BYTES || audio.toString('base64') !== saved.result.audioBase64)
      throw failure('CLASSROOM_TTS_CHECKPOINT_INVALID', '已保存语音字节不完整，已停止重复合成。');
    return { audio, format: saved.result.format };
  };
  const identityMatches = await verifyIdentity();
  const retained = identityMatches ? await readResult() : undefined;
  if (retained) return retained;
  // Reserving while merely queued would incorrectly turn an unstarted call
  // into an unknown paid request after a worker restart.
  return input.withProviderSlot(async () => {
    let generatingSlot: number | undefined;
    let releaseIdentity: (() => Promise<void>) | undefined;
    const unlock = async () => {
      const release = releaseIdentity;
      releaseIdentity = undefined;
      await release?.();
    };
    try {
      await input.beforeProvider?.();
      await fs.mkdir(input.audioDir, { recursive: true });
      releaseIdentity = await lockRequestIdentity(identityFile);
      await writeClassroomMediaAtomically(identityFile, JSON.stringify({ fingerprint,
        instruction: input.request.instruction, ssml: input.request.ssml, synthesisText: input.request.synthesisText }), true);
      await verifyIdentity(true);
      const paid = await readResult();
      if (paid) return paid;
      const submitted = await latestProviderResult();
      let expiredResult: Error | undefined;
      if (submitted) {
        // A published result permanently fences configuration changes; no
        // short identity lock is held while downloading or contacting providers.
        await unlock();
        if (!input.resumeProviderResult) throw failure('CLASSROOM_TTS_DOWNLOAD_INCOMPLETE', '供应商已成功合成，请恢复原音频下载，不能重新合成。');
        let recovered: TTSGenerationResult | undefined;
        try { recovered = await input.resumeProviderResult(submitted.result); }
        catch (error) {
          if (error instanceof Error && (error.name === 'AbortError'
            || /^(?:GENERATION_JOB_EXECUTION_LOST|.*SOURCE_CHANGED|CLASSROOM_TTS_(?:CHECKPOINT_INVALID|REQUEST_CHANGED|PERSISTENCE_FAILED))$/u.test(String((error as { code?: string }).code ?? '')))) throw error;
          const downloadError = downloadFailure(error);
          if ((downloadError as { code?: string }).code !== 'CLASSROOM_TTS_PROVIDER_RESULT_EXPIRED' || !input.retryRequestId) throw downloadError;
          expiredResult = downloadError;
        }
        if (recovered) {
          await persistResult(recovered);
          return (await readResult())!;
        }
      }
      const slot = input.retryRequestId ? await reserveReplacement(prefix, input.retryRequestId) : 0;
      if (expiredResult && submitted && slot <= submitted.slot) {
        // This teacher ticket already owns the expired URL. It cannot buy
        // another synthesis, even if its old started marker is unavailable.
        throw expiredResult;
      }
      generatingSlot = slot;
      let enteredProvider = false;
      await restoreOrGenerateClassroomMedia<StoredSpeech>({
        mediaDir: input.audioDir, fingerprint, retryRequestId: input.retryRequestId,
        wasProviderInvoked: () => enteredProvider && input.wasProviderInvoked(),
        generate: async () => {
          const currentDelivery = input.currentDelivery;
          if (currentDelivery && (['instruction', 'ssml'] as const).some(
            key => input.request[key] !== currentDelivery[key],
          )) throw failure('CLASSROOM_TTS_REQUEST_CHANGED',
            '该段语音保留旧的表达要求，不能继续按已移除的动态语速合成；请使用独立音频更新任务，原请求与结果继续保留。');
          // The generic helper has durably created started before entering
          // here. Verify/rotation/reservation therefore share one short lock.
          await verifyIdentity(false, false);
          await unlock();
          enteredProvider = true;
          try { return encode(await input.generate(recordProviderResult(slot))); }
          catch (error) {
            if (error && typeof error === 'object' && 'mediaSubmissionRejected' in error && error.mediaSubmissionRejected === true) {
              if (await providerResult(slot) || await readResult()) throw failure('CLASSROOM_TTS_CHECKPOINT_INVALID',
                '供应商拒绝标记与已保存语音结果冲突，已保留原请求并停止重复合成。', error);
              try {
                await writeClassroomMediaAtomically(`${prefix}.submission-rejected.json`, JSON.stringify({
                  schemaVersion: 1, fingerprint, disposition: 'rejected-before-acceptance',
                }), true);
              } catch (cause) { throw failure('CLASSROOM_TTS_PERSISTENCE_FAILED', '未受理语音请求的证据保存失败，已保留执行记录。', cause); }
            }
            throw error;
          }
        },
        // The result JSON itself is the complete immutable paid artifact.
        persist: async () => `http://localhost/internal-tts/${path.basename(prefix)}.result.json`,
      });
      const result = await readResult();
      if (!result) throw failure('CLASSROOM_TTS_CHECKPOINT_INVALID', '语音结果未成功保存，已停止重复合成。');
      return result;
    } catch (error) {
      const code = (error as { code?: string })?.code;
      const savedFailure = savedTtsFailure(error);
      if (savedFailure) throw savedFailure;
      // Only the URL published by this exact synthesis proves that a later
      // error belongs to its download. An old expired URL is never evidence
      // that a new synthesis's 401/403 configuration rejection is a download.
      if (generatingSlot !== undefined && await providerResult(generatingSlot)) throw downloadFailure(error);
      if (code === 'CLASSROOM_MEDIA_RESULT_UNKNOWN') {
        const configuration = machineStatus(error, [401, 403]);
        if (configuration) throw configuration;
        throw failure('CLASSROOM_TTS_RESULT_UNKNOWN',
          '该段语音请求已发出但没有完整结果，需显式授权独立替代请求，不能自动重复购买。', error);
      }
      if (/^(?:EACCES|EPERM|EROFS|ENOSPC|EIO|ENOENT)$/u.test(code ?? ''))
        throw failure('CLASSROOM_TTS_PERSISTENCE_FAILED', '语音结果保存失败，已保留请求记录并停止重复合成。', error);
      throw error;
    } finally { await unlock(); }
  });
}
