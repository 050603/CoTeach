import type { AssignmentGrade as Grade, Prisma } from "@prisma/client";
import type { AuthClaims } from "@/lib/auth/session";
import { prisma } from "@/lib/db/client";
import { PlatformError } from "@/lib/platform/platform-error";
import type { AssignmentAnswers, AssignmentAttempt, AssignmentBoard, AssignmentGrade, AssignmentInfo, StudentAssignment } from "./contract";
import { assignmentConfig, assignmentWindow, fileAnswers } from "./config";
import { memberStatuses, studentAccess, teacherAccess, type AssignmentActivity } from "./access";
import { fileInfo } from "./files";

const fileInclude = {asset: true} as const;
const submissionInclude = {
  assignmentGrade: true, assignmentAttachments: {include: {file: {include: fileInclude}}},
} as const;
const orderBy = [{submittedAt: "desc" as const}, {id: "desc" as const}];
type Submission = Prisma.ActivitySubmissionGetPayload<{include:typeof submissionInclude}>;
type Role = "student" | "teacher" | "present";

function gradeForRole(grade: Grade | null, role: Role): AssignmentGrade | null {
  if (!grade || role === "present") return null;
  if (role === "student") {
    if (!grade.publishedAt || grade.publishedScore === null) return null;
    return {score: grade.publishedScore, comment: grade.publishedComment ?? "", publishedAt: grade.publishedAt.toISOString(), version: 0};
  }
  const published = grade.score === grade.publishedScore && grade.comment === grade.publishedComment;
  return {score:grade.score, comment:grade.comment, version:grade.version, publishedAt: published ? grade.publishedAt?.toISOString() ?? null : null};
}
function attempt(row: Submission, sequence: number, role: Role): AssignmentAttempt {
  const value = row.payload as {answer?: string; answers?: AssignmentAnswers};
  const answers = value.answer ? {answer: value.answer} : value.answers ?? {};
  return {
    id: row.id, submittedAt:row.submittedAt.toISOString(), sequence, answers,
    files: row.assignmentAttachments.map(ref => fileInfo(ref.file)),
    grade: gradeForRole(row.assignmentGrade, role),
  };
}
async function activityInfo(activity: AssignmentActivity, role: Role, locked: boolean): Promise<AssignmentInfo> {
  const config = assignmentConfig(activity.config);
  const {chapter} = activity;
  const courseStatus = chapter.offering.status.toUpperCase();
  const collectionBlockedBy = courseStatus === "FINISHED" ? "finished" : courseStatus !== "OPEN" ? "course"
    : !chapter.isOpen || (chapter.opensAt && chapter.opensAt > new Date()) ? "chapter" : undefined;
  if (role === "present") config.materials = [];
  const ids = config.materials.flatMap(item => item.fileId ? [item.fileId] : []);
  const files = ids.length ? await prisma.assignmentFile.findMany({
    where: {activityId:activity.id, enrollmentId:null, id:{in:ids}, asset:{deletedAt:null}}, include: fileInclude,
  }) : [];
  return {
    id: activity.id, title: activity.title, description: role === "present" ? "" : activity.description ?? "",
    offeringId: activity.chapter.offeringId, offeringName: activity.chapter.offering.name,
    chapterId: activity.chapterId, chapterTitle: activity.chapter.title, version: activity.version,
    isOpen:activity.isOpen, opensAt: activity.opensAt?.toISOString() ?? null, locked,
    collectionBlockedBy: role === "teacher" ? collectionBlockedBy : undefined,
    readOnly: activity.chapter.offering.status.toUpperCase() === "ARCHIVED", config, files:files.map(fileInfo),
  };
}
export async function getBoard(claims: AuthClaims, id: string, present = false): Promise<AssignmentBoard> {
  const activity = await teacherAccess(claims, id);
  const role = present ? "present" : "teacher";
  const members = await prisma.enrollment.findMany({
    where: {offeringId:activity.chapter.offeringId, status:{in:memberStatuses},
      ...(present ? {submissions:{some:{activityId:id}}} : {})},
    orderBy:[{joinedAt:"asc"},{id:"asc"}],
    select:{id:true, user:{select:{displayName:true,username:!present}},
      assignmentStates:{where:{activityId:id},select:{extendedUntil:true}},
      submissions:{where:{activityId:id}, orderBy, ...(present ? {take:1} : {}),
        include:{...submissionInclude, assignmentGrade:!present}},
    },
  });
  const locked = members.some(row => row.submissions.length) || Boolean(await prisma.activitySubmission.findFirst({where:{activityId:id},select:{id:true}}));
  const info = await activityInfo(activity, role, locked);
  return {activity:info, students:members.map(row => {
    const {dueAt, extended} = assignmentWindow(info.config.dueAt, row.assignmentStates[0]?.extendedUntil);
    return {
      enrollmentId:row.id, name:row.user.displayName, username:present ? "" : row.user.username,
      dueAt:present ? null : dueAt, extended: !present && extended,
      attempts:row.submissions.map((entry,index) => attempt(entry, row.submissions.length-index, role)),
    };
  })};
}
export async function getStudentAssignment(claims: AuthClaims, id: string): Promise<StudentAssignment> {
  const {activity, enrollment, state, canSubmit, open, dueAt, extended, expired, config} = await studentAccess(claims, id);
  if (!open) throw new PlatformError("ACTIVITY_LOCKED", "作业尚未开放或已暂停", 403);
  const submissions = await prisma.activitySubmission.findMany({
    where:{activityId:id, enrollmentId:enrollment.id}, orderBy, include: submissionInclude,
  });
  const attempts = submissions.map((row,index) => attempt(row,submissions.length-index,"student"));
  const answers = state?.draft as AssignmentAnswers | null;
  const draftIds = answers ? fileAnswers(config.fields, answers).map(item => item.fileId) : [];
  const files = draftIds.length ? await prisma.assignmentFile.findMany({
    where:{id:{in:draftIds},activityId:id,enrollmentId:enrollment.id,asset:{deletedAt:null}},include:fileInclude,
  }) : [];
  return {
    activity:await activityInfo(activity, "student", submissions.length>0),
    status:{canSubmit, dueAt, extended, expired, hasDraft:Boolean(answers), submittedAt:attempts[0]?.submittedAt ?? null, published:Boolean(attempts[0]?.grade)},
    attempts, draft:answers ? {answers,files:files.map(fileInfo),version:state!.draftVersion} : null,
  };
}
