import { promises as fs } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash, randomUUID } from 'node:crypto';

/** Publish a complete file; a killed writer can leave only an unused temp file. */
export async function writeClassroomMediaAtomically(filename: string, value: string | Uint8Array,
  exclusive = false, signal?: AbortSignal): Promise<void> {
  // Only retry an uncommitted local write of these exact received bytes.
  // The provider call, reservation, download and decoding are outside this loop.
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try { return await publishMediaFile(filename, value, exclusive, signal); }
    catch (error) {
      if (attempt >= 2 || !['EAGAIN', 'EBUSY', 'EMFILE', 'ENFILE', 'EINTR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await delay(50 * (attempt + 1), undefined, { signal });
    }
  }
}

async function publishMediaFile(filename: string, value: string | Uint8Array, exclusive: boolean, signal?: AbortSignal) {
  const temporary = `${filename}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, value, { mode: 0o600, signal });
    signal?.throwIfAborted();
    if (exclusive) await fs.link(temporary, filename).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
    else await fs.rename(temporary, filename);
  } finally {
    await fs.unlink(temporary).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}

async function readJson<T>(filename: string): Promise<T | undefined> {
  try { return JSON.parse(await fs.readFile(filename, 'utf8')) as T; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** A cross-classroom reference can satisfy only the exact original supplier request. */
export async function hasReferencedMediaReceipt(mediaDir: string, fingerprint: string, filename: string, url: string): Promise<boolean> {
  const receipt = await readJson<{ fingerprint: string; filename: string; url: string }>(
    path.join(mediaDir, `.resource-${fingerprint}.ready.json`));
  return receipt?.fingerprint === fingerprint && receipt.filename === filename && receipt.url === url;
}

/** One durable provider reservation per exact resource request. Download and
 * persistence can resume independently; an interrupted unknown provider call
 * is never treated as permission to purchase a second resource. */
export async function restoreOrGenerateClassroomMedia<T>(input: {
  mediaDir: string;
  fingerprint: string;
  legacyResultPath?: string;
  /** Explicit teacher authorization, reused across HTTP retries. Never set by automatic recovery. */
  retryRequestId?: string;
  /** Exact local evidence that the provider function was never entered (e.g. aborted queue wait). */
  wasProviderInvoked?: () => boolean;
  generate: () => Promise<T>;
  persist: (result: T, storageId: string) => Promise<string>;
}): Promise<string> {
  const prefix = path.join(input.mediaDir, `.resource-${input.fingerprint}`);
  const ready = await readJson<{ fingerprint: string; filename: string; url: string }>(`${prefix}.ready.json`);
  if (ready) {
    if (ready.fingerprint !== input.fingerprint || path.basename(ready.filename) !== ready.filename) {
      throw new Error('媒体文件检查点身份不一致');
    }
    const exists = await fs.stat(path.join(input.mediaDir, ready.filename))
      .then((stat) => stat.isFile() && stat.size > 0, (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return false;
        throw error;
      });
    if (exists) return ready.url;
  }
  let saved = await readJson<{ fingerprint: string; result: T }>(`${prefix}.result.json`);
  if (saved && saved.fingerprint !== input.fingerprint) throw new Error('媒体生成结果检查点身份不一致');
  if (!saved && input.legacyResultPath) {
    const legacy = await readJson<T>(input.legacyResultPath);
    if (legacy) {
      saved = { fingerprint: input.fingerprint, result: legacy };
      await writeClassroomMediaAtomically(`${prefix}.result.json`, JSON.stringify(saved), true);
    }
  }
  if (!saved) {
    const reservation = input.retryRequestId
      ? `${prefix}.retry-${createHash('sha256').update(input.retryRequestId).digest('hex')}.started`
      : `${prefix}.started`;
    if (input.retryRequestId) {
      // Preserve the original unknown attempt. Ordinary continuation stays
      // blocked even if the explicitly authorized attempt is interrupted too.
      await fs.writeFile(`${prefix}.started`, '', { flag: 'wx', mode: 0o600 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error;
      });
    }
    try {
      // wx is cross-process exclusion. Even an empty reservation is durable
      // evidence of a possibly submitted request, never an expired lease.
      await fs.writeFile(reservation, '', { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      throw Object.assign(new Error('该媒体请求已有执行记录但尚无已保存结果，无法确认供应商状态；已停止自动重复生成'), {
        code: 'CLASSROOM_MEDIA_RESULT_UNKNOWN', isRetryable: false,
      });
    }
    let result: T;
    try { result = await input.generate(); }
    catch (error) {
      const rejectedSubmission = Boolean(error && typeof error === 'object'
        && 'mediaSubmissionRejected' in error && error.mediaSubmissionRejected === true);
      if (input.wasProviderInvoked?.() === false || rejectedSubmission) {
        await fs.unlink(reservation);
        throw error;
      }
      throw Object.assign(new Error(`无法确认媒体供应商是否已接受请求；重新请求可能重复计费。${error instanceof Error ? error.message : String(error)}`, { cause: error }), {
        code: 'CLASSROOM_MEDIA_RESULT_UNKNOWN', isRetryable: false,
      });
    }
    saved = { fingerprint: input.fingerprint, result };
    await writeClassroomMediaAtomically(`${prefix}.result.json`, JSON.stringify(saved), true);
    // An earlier attempt can finish during an explicit retry; keep the first
    // published result and never replace an already successful resource.
    saved = (await readJson<typeof saved>(`${prefix}.result.json`)) ?? saved;
  }
  const url = await input.persist(saved.result, `generated-${input.fingerprint}`);
  const filename = path.basename(new URL(url, 'http://localhost').pathname);
  await writeClassroomMediaAtomically(`${prefix}.ready.json`, JSON.stringify({
    fingerprint: input.fingerprint, filename, url,
  }));
  return url;
}
