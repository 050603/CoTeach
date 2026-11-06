import type { Course } from '@/lib/session/types';
import type { Scene } from '@/lib/openmaic/types/stage';
import { fingerprintGenerationValue } from './page-checkpoints';

/** The adopted source and page contract, not a warning or request id, own the repair. */
export function animationResourceSourceFingerprint(course: Course, outlineId: string): string {
  return fingerprintGenerationValue({ outline: course.content._openmaicSceneOutlines?.find((outline) => outline.id === outlineId),
    evidence: course.content.courseEvidence, resourcePackage: course.content.resourcePackage,
    preparationSource: course.content.preparationSource, knowledgePoints: course.content.knowledgePoints,
    teachingRequirements: course.content.teachingRequirements });
}

export function teachingAnimationRepairDiagnostics(scene: Scene): string[] {
  const findings = [...(scene.teachingAnimationDiagnostics ?? []),
    ...(scene.teachingAnimationAudits ?? []).flatMap((audit) => audit.status === 'unavailable'
      ? ['实际播放器检查未完成：' + (audit.reason ?? '浏览器不可用')] : audit.issues)];
  if (scene.teachingAnimationGeneration && ['pending', 'retained', 'deferred'].includes(scene.teachingAnimationGeneration.repairStatus)) {
    findings.push('教学动画局部修复尚未完成，已保留原页面与可用首稿。');
  }
  return [...new Set(findings)];
}
