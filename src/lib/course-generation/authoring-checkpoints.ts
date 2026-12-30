import type { SceneOutline } from '@/lib/openmaic/types/generation';
import { fingerprintGenerationValue, fingerprintSceneOutline, sceneStageRequestCheckpointKey,
  type SceneGenerationCheckpointStage, type SceneStageAttemptSnapshot } from './page-checkpoints';
import { COURSE_FIRST_PASS_CONTRACT_VERSION } from './first-pass-policy';
import type { CourseOutputBudgetVersion } from '@/lib/openmaic/generation/course-output-budget';

export const AUTHORING_RESPONSE_PREFIX = 'authoring-response:';

/** Raw-response identity also includes its output protocol. A compiled stage
 * can have a different input hash after native slide pagination. */
export function fingerprintStageAuthoringInput(outline: Pick<SceneOutline, 'type'>,
  stage: SceneGenerationCheckpointStage, inputFingerprint: string): string {
  return fingerprintGenerationValue({ inputFingerprint,
    contract: COURSE_FIRST_PASS_CONTRACT_VERSION,
    protocol: outline.type === 'quiz' && stage === 'content' ? 'questions-with-phase-narration-v1' : 'source-catalog-v1',
  });
}

type StageIdentity = Partial<Record<'pageKey' | 'stage' | 'outlineFingerprint' | 'modelFingerprint', unknown>>;

/** A compiled native slide can have a new input fingerprint. Recovery and
 * explicit replacement must agree on which paid authoring it accepted. */
export function indexStageAuthoringAcceptances(rows: readonly unknown[]) {
  const key = (row: StageIdentity, input: string) =>
    JSON.stringify([row.pageKey, row.stage, row.outlineFingerprint, row.modelFingerprint, input]);
  const accepted = new Set<string>();
  for (const value of rows) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const receipt = value as Record<string, unknown>;
    if (receipt.schemaVersion === 1 && receipt.accepted === true && typeof receipt.pageKey === 'string'
      && typeof receipt.stage === 'string' && typeof receipt.inputFingerprint === 'string'
      && typeof receipt.outlineFingerprint === 'string' && typeof receipt.modelFingerprint === 'string') {
      accepted.add(key(receipt, receipt.inputFingerprint));
    }
  }
  return (attempt: StageIdentity, authoringInput: string | undefined) =>
    authoringInput !== undefined && accepted.has(key(attempt, authoringInput));
}

/** Raw drafts are deliberately separate from accepted, playable stage results. */
export type AuthoringResponseCheckpoint = {
  schemaVersion: 1;
  /** Actual allocation contract and provider maximum; not a content-quality verdict. */
  outputBudgetPolicy?: CourseOutputBudgetVersion;
  maxOutputTokens?: number;
  contractVersion?: string;
  pageKey: string;
  stage: SceneGenerationCheckpointStage;
  outlineFingerprint: string;
  modelFingerprint: string;
  inputFingerprint?: string;
  requestScoped?: true;
  source: string;
  text: string;
  /** False means an interrupted provider stream, even if its text looks parseable. */
  complete?: boolean;
  headersTimedOut?: true;
  systemCharacters: number;
  promptCharacters: number;
  /** Optional original published diagram request. Legacy length-only records
   * remain exact-key readable, but cannot authorize geometry compatibility. */
  system?: string;
  prompt?: string;
};

/** Worker indexes keep identity and request-budget evidence without retaining
 * every historical model document. The full row remains immutable in PostgreSQL. */
export type DeferredAuthoringResponseCheckpoint = Omit<AuthoringResponseCheckpoint, 'text' | 'system' | 'prompt'> & {
  deferredResponseStep: string;
  deferredPublishedPrompt: boolean;
  text?: never;
  system?: never;
  prompt?: never;
};
export type IndexedAuthoringResponseCheckpoint = AuthoringResponseCheckpoint | DeferredAuthoringResponseCheckpoint;

export function deferAuthoringResponse(checkpoint: AuthoringResponseCheckpoint, step: string): DeferredAuthoringResponseCheckpoint {
  const metadata = { ...checkpoint, text: undefined, system: undefined, prompt: undefined };
  return { ...metadata, deferredResponseStep: step,
    deferredPublishedPrompt: typeof checkpoint.system === 'string' && typeof checkpoint.prompt === 'string' };
}

export type PreviousStageAuthoringPrompt = Pick<AuthoringResponseCheckpoint,
  'pageKey' | 'stage' | 'outlineFingerprint' | 'modelFingerprint' | 'source'> & {
    inputFingerprint: string; system: string; prompt: string; complete: true;
  };

/** Metadata only. The response itself is always read with its original key. */
export function previousStageAuthoringPrompts(outline: SceneOutline, stage: SceneGenerationCheckpointStage,
  modelFingerprint: string, checkpoints: Iterable<IndexedAuthoringResponseCheckpoint>): PreviousStageAuthoringPrompt[] {
  const result: PreviousStageAuthoringPrompt[] = [];
  for (const saved of checkpoints) {
    if (saved.pageKey !== outline.id || saved.stage !== stage || saved.outlineFingerprint !== fingerprintSceneOutline(outline)
      || saved.modelFingerprint !== modelFingerprint || saved.complete !== true || typeof saved.inputFingerprint !== 'string'
      || typeof saved.system !== 'string' || typeof saved.prompt !== 'string') continue;
    result.push({ pageKey: saved.pageKey, stage, outlineFingerprint: saved.outlineFingerprint, modelFingerprint,
      source: saved.source, inputFingerprint: saved.inputFingerprint, system: saved.system, prompt: saved.prompt, complete: true });
    if (result.length === 16) break;
  }
  return result;
}

/** The old singleton and every exact new request must survive one reload. */
export function indexSceneStageAuthoringCheckpoints(input: { stageAttempts: readonly unknown[];
  authoringResponses: readonly unknown[] }) {
  const attempts = new Map<string, SceneStageAttemptSnapshot>();
  const responses = new Map<string, IndexedAuthoringResponseCheckpoint>();
  const index = <T extends { pageKey: string; stage: SceneGenerationCheckpointStage; inputFingerprint?: string;
    requestScoped?: true }>(rows: readonly unknown[], target: Map<string, T>) => {
    for (const value of rows) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      const saved = value as T & { schemaVersion?: number };
      if (saved.schemaVersion !== 1 || typeof saved.pageKey !== 'string' || typeof saved.stage !== 'string') continue;
      const key = saved.requestScoped === true ? sceneStageRequestCheckpointKey(saved.pageKey, saved.stage, saved.inputFingerprint)
        : `${saved.pageKey}:${saved.stage}`;
      target.set(key, saved);
    }
  };
  index(input.stageAttempts, attempts); index(input.authoringResponses, responses);
  return { stageAttemptCheckpoints: attempts, authoringResponses: responses };
}

export function restoreAuthoringResponse(input: {
  outline: SceneOutline;
  stage: SceneGenerationCheckpointStage;
  modelFingerprint: string;
  inputFingerprint?: string;
  checkpoint?: IndexedAuthoringResponseCheckpoint;
}): string | null {
  const saved = input.checkpoint;
  const matches = saved?.schemaVersion === 1 && saved.pageKey === input.outline.id
    && saved.stage === input.stage
    && saved.outlineFingerprint === fingerprintSceneOutline(input.outline)
    && saved.modelFingerprint === input.modelFingerprint
    && saved.inputFingerprint === input.inputFingerprint
    && typeof saved.text === 'string';
  if (matches && saved.complete === false && saved.text === '') {
    throw Object.assign(new Error(saved.headersTimedOut
      ? '等待模型接口的响应头超时，本页未收到正文。已保留原请求记录。'
      : '模型请求中断，本页未收到正文，原请求的执行结果未知。'), {
      code: saved.headersTimedOut ? 'UND_ERR_HEADERS_TIMEOUT' : 'LLM_STREAM_NO_RESPONSE', isRetryable: false,
    });
  }
  if (matches && saved.complete === false) throw Object.assign(new Error('已保存响应来自截断请求，保留首稿并停止，不能将其作为完整输出继续生成。'),
    { code: 'LLM_STREAM_INCOMPLETE', isRetryable: false });
  return matches ? saved.text : null;
}
