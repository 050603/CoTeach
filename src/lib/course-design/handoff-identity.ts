import type { ConfirmedPreparation } from '@/lib/collaborative-preparation/types';
import { fingerprintGenerationValue } from '@/lib/course-generation/page-checkpoints';
import type { ClassroomGenerationScope } from '@/lib/course-generation/generation-scope';
import { preparationIdentity } from './preparation-source';

export type HandoffSource = {
  authoringRequestId?: string;
  testSectionId?: string;
  confirmedPreparation?: ConfirmedPreparation;
  resourcePackage?: { id: string; revision: number };
  sourceContractRepair?: unknown;
};

/** Used by both the real handoff and read-only attribution of historical requests. */
export function designHandoffFingerprint(designJobId: string, request: HandoffSource, scope: ClassroomGenerationScope): string {
  return fingerprintGenerationValue({ designJobId, authoringRequestId: request.authoringRequestId,
    scope, testSectionId: scope === 'test-lesson' ? request.testSectionId : undefined,
    preparation: preparationIdentity(request.confirmedPreparation),
    resourcePackage: request.resourcePackage && { id: request.resourcePackage.id, revision: request.resourcePackage.revision },
    sourceContractRepair: request.sourceContractRepair });
}
