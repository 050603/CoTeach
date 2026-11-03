import type { SceneOutline } from '@/lib/openmaic/types/generation';
import { fingerprintGenerationValue, fingerprintSceneOutline, sceneStageRequestCheckpointKey,
  type SceneGenerationCheckpointStage, type SceneStageAttemptSnapshot } from './page-checkpoints';
import { COURSE_FIRST_PASS_CONTRACT_VERSION } from './first-pass-policy';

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

/** Raw drafts are deliberately separate from accepted, playable stage results. */
export type AuthoringResponseCheckpoint = {
  schemaVersion: 1;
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
  systemCharacters: number;
  promptCharacters: number;
};

/** The old singleton and every exact new request must survive one reload. */
export function indexSceneStageAuthoringCheckpoints(input: { stageAttempts: readonly unknown[];
  authoringResponses: readonly unknown[] }) {
  const attempts = new Map<string, SceneStageAttemptSnapshot>();
  const responses = new Map<string, AuthoringResponseCheckpoint>();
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
  checkpoint?: AuthoringResponseCheckpoint;
}): string | null {
  const saved = input.checkpoint;
  const matches = saved?.schemaVersion === 1 && saved.pageKey === input.outline.id
    && saved.stage === input.stage
    && saved.outlineFingerprint === fingerprintSceneOutline(input.outline)
    && saved.modelFingerprint === input.modelFingerprint
    && saved.inputFingerprint === input.inputFingerprint
    && typeof saved.text === 'string';
  if (matches && saved.complete === false) throw Object.assign(new Error('已保存响应来自截断请求，保留首稿并停止，不能将其作为完整输出继续生成。'),
    { code: 'LLM_STREAM_INCOMPLETE', isRetryable: false });
  return matches ? saved.text : null;
}
