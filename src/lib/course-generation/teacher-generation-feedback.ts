import type { GenerationRecoveryCapability } from './recovery-policy';

export const GENERATION_SUPPORT_MESSAGE = '请联系管理员协助排查。';

export function teacherGenerationFailureMessage(recovery?: Partial<Pick<GenerationRecoveryCapability, 'category' | 'action' | 'available'>> | null): string {
  if (recovery?.category === 'source-conflict' || recovery?.action === 'confirm-source') {
    return '课程资料已有变更，本次生成暂未完成。请核对并确认最新资料后继续。';
  }
  if (recovery?.category === 'configuration') return '当前模型或媒体服务配置需要处理，已保存的课程进度可以继续使用。请联系管理员。';
  if (recovery?.category === 'unknown-result') return '上次请求已发出，暂未确认完整响应。已保存课程进度，请查看对应页面的恢复选项。';
  if (recovery?.category === 'diagram' || recovery?.category === 'invalid-output') {
    return recovery.available ? `当前页面或讲稿未通过检查，可从已保存的首稿恢复生成。${GENERATION_SUPPORT_MESSAGE}` : '局部修复已结束，请核对该页内容和诊断。';
  }
  const nextStep = recovery?.available && recovery.action === 'recover' ? '可以点击“恢复生成”，接着完成课程。' : '';
  return `课程生成遇到问题，已保存的内容可以继续使用。${nextStep}${GENERATION_SUPPORT_MESSAGE}`;
}

export function teacherCourseRequestError(status: number, detail: string | undefined, fallback: string): string {
  return status >= 500 ? `${fallback}。${GENERATION_SUPPORT_MESSAGE}` : detail || `${fallback}。`;
}

type GenerationJobFeedback = { status: string; error?: string | null } | null;

export function savedGenerationFailure(jobs?: { design: GenerationJobFeedback; classroom: GenerationJobFeedback }): string | undefined {
  const failure = jobs?.design?.status === 'failed' ? jobs.design : jobs?.classroom?.status === 'failed' ? jobs.classroom : null;
  return failure ? failure.error || teacherGenerationFailureMessage() : undefined;
}
