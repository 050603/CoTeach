import type { GenerationRecoveryCapability } from './recovery-policy';

export const GENERATION_SUPPORT_MESSAGE = '请联系管理员协助排查。';

export type TeacherGenerationRecovery =
  | { available: false; action: 'wait'; notice: 'interrupted' }
  | { available: false; action: 'confirm-source'; notice: 'source' }
  | { available: true; action: 'recover'; notice: 'quota' | 'queue' | 'service' };

const interrupted = { available: false, action: 'wait', notice: 'interrupted' } as const;

/** A worker's repair budget is not permission to purchase a replacement from
 * the teacher UI. Both the status projection and commands use this decision. */
export function teacherGenerationRecovery(plan: GenerationRecoveryCapability): TeacherGenerationRecovery {
  const { failureCode, category, action } = plan;
  if (category === 'source-conflict' && action === 'confirm-source'
    && (failureCode === 'PREPARATION_SOURCE_CHANGED' || failureCode === 'SOURCE_CHANGED')) {
    return { available: false, action: 'confirm-source', notice: 'source' };
  }
  if (!plan.available || plan.strategy !== 'resume' || plan.requestState !== 'not-started'
    || plan.interruptedPages?.length || plan.artifactId === 'job-persistence' || plan.stage === 'persistence') return interrupted;
  if (category === 'configuration' && failureCode === 'INSUFFICIENT_BALANCE' && (action === 'configure' || action === 'recover')) {
    return { available: true, action: 'recover', notice: 'quota' };
  }
  if (category !== 'infrastructure' || action !== 'recover') return interrupted;
  if (plan.stage === 'provider-admission' && failureCode === 'PROVIDER_ADMISSION_TIMEOUT') return { available: true, action: 'recover', notice: 'queue' };
  if (['SERVICE_BUSY', 'SERVICE_UNAVAILABLE', 'ECONNREFUSED', 'P1001', 'P1002', 'P2024'].includes(failureCode ?? '')) {
    return { available: true, action: 'recover', notice: 'service' };
  }
  return interrupted;
}

export function teacherGenerationFailureMessage(recovery?: TeacherGenerationRecovery | null): string {
  switch (recovery?.notice) {
    case 'source': return '课程资料已有变更，本次生成暂未完成。请核对并确认最新资料后继续。';
    case 'quota': return '课程生成额度不足，已保存当前进度。请联系管理员补充额度后继续生成。';
    case 'queue': return '课程生成排队超时，已保存当前进度，请稍后继续生成。';
    case 'service': return '课程生成服务暂时中断，已保存当前进度，请稍后继续生成。';
    default: return '课程生成异常中断，已保存当前进度，请联系管理员处理。';
  }
}

export function teacherCourseRequestError(status: number, detail: string | undefined, fallback: string): string {
  return status >= 500 ? `${fallback}。${GENERATION_SUPPORT_MESSAGE}` : detail || `${fallback}。`;
}

type GenerationJobFeedback = { status: string; recovery?: TeacherGenerationRecovery | null } | null;

export function savedGenerationFailure(jobs?: { design: GenerationJobFeedback; classroom: GenerationJobFeedback }): string | undefined {
  const failure = jobs?.design?.status === 'failed' ? jobs.design : jobs?.classroom?.status === 'failed' ? jobs.classroom : null;
  return failure ? teacherGenerationFailureMessage(failure.recovery) : undefined;
}
