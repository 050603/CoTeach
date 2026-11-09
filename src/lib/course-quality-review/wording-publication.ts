import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Course } from '@/lib/session/types';
import type { PersistedClassroomData } from '@/lib/openmaic/server/classroom-storage';
import { encodePblTemplate } from '@/lib/platform/pbl-template';
import { hashJson } from './audio-publication';
import { computeCourseQualitySignature } from './signature';

export type CourseWordingPatch = {
  target: 'classroom' | 'snapshot';
  path: Array<string | number>;
  oldText: string;
  newText: string;
};

/** An operational receipt for an exact authorized correction, never a new full-course review. */
export type CourseWordingPublication = {
  schemaVersion: 1;
  kind: 'course-wording-publication';
  courseId: string;
  teacherId: string;
  teacherReviewSeal: string;
  sourceVersionId: string;
  sourceClassroomId: string;
  sourceSnapshotFingerprint: string;
  sourceClassroomFingerprint: string;
  classroomId: string;
  classroomFingerprint: string;
  snapshotFingerprint: string;
  signature: string;
  authorization: string;
  sourceRevisionIds: string[];
  patches: CourseWordingPatch[];
  regeneratedSpeechIds: string[];
  publishedAt: string;
  seal: string;
};

export function wordingPublicationSnapshotFingerprint(course: Course): string {
  const snapshot = encodePblTemplate(course);
  // Existing reports retain their original signatures and remain stale.
  delete snapshot.design.content.qualityReview;
  delete snapshot.design.content.renderReview;
  if (snapshot.design.content.teachingRevisionState) {
    snapshot.design.content.teachingRevisionState = { ...snapshot.design.content.teachingRevisionState };
    delete snapshot.design.content.teachingRevisionState.wordingPublication;
  }
  return hashJson(snapshot);
}

function sealReceipt(receipt: Omit<CourseWordingPublication, 'seal'>): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new Error('措辞修订发布凭证无法签名，请检查服务认证配置。');
  return createHmac('sha256', secret).update(hashJson(['course-wording-publication-v1', receipt])).digest('hex');
}

/** Internal publication boundary only, after exact patch, provenance and media validation. */
export function signCourseWordingPublication(receipt: Omit<CourseWordingPublication, 'seal'>): CourseWordingPublication {
  return { ...receipt, seal: sealReceipt(receipt) };
}

export function hasAuthenticCourseWordingPublication(course: Course, classroom: PersistedClassroomData, teacherId?: string): boolean {
  const receipt = course.content.teachingRevisionState?.wordingPublication;
  const review = course.content.teacherReview;
  if (!receipt || !review || receipt.schemaVersion !== 1 || receipt.kind !== 'course-wording-publication'
    || receipt.courseId !== course.id || receipt.teacherId !== review.teacherId
    || (teacherId && receipt.teacherId !== teacherId) || receipt.teacherReviewSeal !== review.seal
    || receipt.classroomId !== classroom.id || !receipt.sourceVersionId || !receipt.sourceClassroomId
    || !receipt.authorization?.trim() || !receipt.patches?.length
    || !Number.isFinite(Date.parse(receipt.publishedAt)) || !/^[a-f0-9]{64}$/.test(receipt.seal)) return false;
  try {
    const { seal, ...unsigned } = receipt;
    return timingSafeEqual(Buffer.from(seal, 'hex'), Buffer.from(sealReceipt(unsigned), 'hex'))
      && receipt.classroomFingerprint === hashJson(classroom)
      && receipt.snapshotFingerprint === wordingPublicationSnapshotFingerprint(course)
      && receipt.signature === computeCourseQualitySignature({ ...course, id: review.courseId }, classroom);
  } catch { return false; }
}
