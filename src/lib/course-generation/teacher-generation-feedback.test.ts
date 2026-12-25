import { describe, expect, it } from 'vitest';
import type { GenerationRecoveryCapability } from './recovery-policy';
import { savedGenerationFailure, teacherGenerationFailureMessage, teacherGenerationRecovery } from './teacher-generation-feedback';

const plan: GenerationRecoveryCapability = {
  available: true, action: 'recover', category: 'infrastructure', strategy: 'resume', requestState: 'not-started',
  failureCode: 'SERVICE_UNAVAILABLE', reason: 'private internal reason', remainingContentCalls: 2,
};

describe('teacher generation feedback', () => {
  it.each([
    [{ stage: 'provider-admission', failureCode: 'PROVIDER_ADMISSION_TIMEOUT' }, 'queue', '排队超时'],
    [{ action: 'configure', category: 'configuration', failureCode: 'INSUFFICIENT_BALANCE' }, 'quota', '额度不足'],
    [{}, 'service', '服务暂时中断'],
  ] as const)('only permits a known safe pause (%s)', (overrides, notice, message) => {
    const feedback = teacherGenerationRecovery({ ...plan, ...overrides });
    expect(feedback).toEqual({ available: true, action: 'recover', notice });
    expect(teacherGenerationFailureMessage(feedback)).toContain(message);
  });

  it.each([
    { category: 'invalid-output', strategy: 'recompile', requestState: 'complete' },
    { category: 'diagram', strategy: 'targeted-repair' },
    { action: 'configure', category: 'configuration', failureCode: 'INVALID_API_KEY' },
    { action: 'configure', category: 'configuration', failureCode: 'INSUFFICIENT_BALANCE', requestState: 'unknown' },
    { action: 'confirm-source', category: 'source-conflict', failureCode: 'GENERATION_JOB_EXECUTION_LOST' },
    { action: 'confirm-source', category: 'source-conflict', failureCode: undefined },
    { failureCode: 'P1001', artifactId: 'job-persistence', stage: 'persistence' },
    { failureCode: undefined, stage: 'provider-admission' }, { failureCode: 'ECONNRESET' }, { requestState: 'unknown' }, { requestState: 'incomplete' }, { requestState: undefined },
    { available: false }, { strategy: 'alternate-generation' }, { strategy: undefined },
    { interruptedPages: [{ stage: 'content', artifactId: 'private-page', cycleId: 'private-cycle', remainingContentCalls: 1 }] },
  ] satisfies Partial<GenerationRecoveryCapability>[])('keeps uncertain or technical failures private (%j)', overrides => {
    const feedback = teacherGenerationRecovery({ ...plan, ...overrides });
    expect(feedback).toEqual({ available: false, action: 'wait', notice: 'interrupted' });
    expect(teacherGenerationFailureMessage(feedback)).toBe('课程生成异常中断，已保存当前进度，请联系管理员处理。');
  });

  it('shows confirmation for an actual source change and ignores legacy raw errors', () => {
    const recovery = teacherGenerationRecovery({ ...plan, category: 'source-conflict', action: 'confirm-source',
      failureCode: 'PREPARATION_SOURCE_CHANGED', available: false });
    const failed = { status: 'failed', error: 'PRIVATE_DIAGNOSTIC' };
    expect(savedGenerationFailure({ design: failed, classroom: null })).toBe(teacherGenerationFailureMessage());
    expect(savedGenerationFailure({ design: null, classroom: { ...failed, recovery } })).toContain('请核对并确认最新资料');
  });
});
