import type { AssignmentGrade as Grade, Prisma } from "@prisma/client";
import type { AuthClaims } from "@/lib/auth/session";
import { prisma } from "@/lib/db/client";
import { PlatformError } from "@/lib/platform/platform-error";
import type { AssignmentAnswers, AssignmentAttempt, AssignmentBoard, AssignmentBoardMode, AssignmentGrade, AssignmentInfo, StudentAssignment } from "./contract";
import { assignmentConfig, assignmentWindow, fileAnswers } from "./config";
import { memberStatuses, studentAccess, teacherAccess, type AssignmentActivity } from "./access";
import { fileInfo } from "./files";
import { assignmentExtensions } from "./contract";
import { newAssignmentTarget } from "./editor-target";
import { teacherForOffering } from "@/lib/platform/repository";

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
    files: row.assignmentAttachments.map((ref, index) => {
      const file = fileInfo(ref.file);
      if (role !== "present") return file;
      // A display label alone would still leak original filenames in the HTML / RSC payload.
      const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
      return { ...file, name: `附件 ${index + 1}${assignmentExtensions.includes(ext) ? "." + ext : ""}`, error: undefined };
    }),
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
  if (role !== "teacher") delete config.exportNameTemplate;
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
export async function getAssignmentSettings(claims: AuthClaims, id: string) {
  const activity = await teacherAccess(claims, id);
  const submitted = await prisma.activitySubmission.findFirst({ where: { activityId: id }, select: { id: true } });
  return activityInfo(activity, "teacher", Boolean(submitted));
}

export async function getNewAssignmentTarget(claims: AuthClaims, offeringId: string, chapterId: string) {
  await teacherForOffering(claims, offeringId);
  const chapter = await prisma.chapter.findFirst({
    where: { id: chapterId, offeringId, archivedAt: null },
    select: { title: true, offering: { select: { name: true, status: true } } },
  });
  if (!chapter) return;
  return newAssignmentTarget(offeringId, chapterId, chapter.offering.name, chapter.title, chapter.offering.status);
}

export async function getAssignmentHistory(claims: AuthClaims, id: string, enrollmentId: string) {
  const activity = await teacherAccess(claims, id);
  const submissions = await prisma.activitySubmission.findMany({
    where: { activityId: id, enrollmentId, enrollment: { offeringId: activity.chapter.offeringId, status: { in: memberStatuses } } },
    orderBy, include: submissionInclude,
  });
  return submissions.map((row, index) => attempt(row, submissions.length - index, "teacher"));
}

async function boardSummary(activity: AssignmentActivity): Promise<AssignmentBoard> {
  const activityId = activity.id;
  const members = await prisma.enrollment.findMany({
    where: { offeringId: activity.chapter.offeringId, status: { in: memberStatuses } },
    orderBy: [{ joinedAt: "asc" }, { id: "asc" }],
    select: {
      id: true, user: { select: { displayName: true, username: true } },
      assignmentStates: { where: { activityId }, select: { extendedUntil: true } },
      _count: { select: { submissions: { where: { activityId } } } },
      submissions: { where: { activityId }, orderBy, take: 1, select: {
        id: true, submittedAt: true, assignmentGrade: true, _count: { select: { assignmentAttachments: true } },
      } },
    },
  });
  const locked = members.some(row => row.submissions.length) || Boolean(await prisma.activitySubmission.findFirst({ where: { activityId }, select: { id: true } }));
  const info = await activityInfo(activity, "teacher", locked);
  return { activity: info, students: members.map(row => {
    const latest = row.submissions[0];
    const grade = gradeForRole(latest?.assignmentGrade ?? null, "teacher");
    const { dueAt, extended } = assignmentWindow(info.config.dueAt, row.assignmentStates[0]?.extendedUntil);
    return {
      enrollmentId: row.id, name: row.user.displayName, username: row.user.username, dueAt, extended, attempts: [],
      latest: latest && { id: latest.id, submittedAt: latest.submittedAt.toISOString(), sequence: row._count.submissions,
        fileCount: latest._count.assignmentAttachments, grade: grade && { version: grade.version, publishedAt: grade.publishedAt } },
    };
  }) };
}

export async function getBoard(claims: AuthClaims, id: string, mode: AssignmentBoardMode = "board"): Promise<AssignmentBoard> {
  const present = mode === "present";
  const activity = await teacherAccess(claims, id);
  if (mode === "board") return boardSummary(activity);
  const role = present ? "present" : "teacher";
  const members = await prisma.enrollment.findMany({
    where: {offeringId:activity.chapter.offeringId, status:{in:memberStatuses}, submissions:{some:{activityId:id}}},
    orderBy:[{joinedAt:"asc"},{id:"asc"}],
    select:{id:true, user:{select:{displayName:true,username:true}},
      assignmentStates:{where:{activityId:id},select:{extendedUntil:true}},
      _count: mode === "grading" ? {select:{submissions:{where:{activityId:id}}}} : false,
      submissions:{where:{activityId:id}, orderBy, take:1,
        include:{...submissionInclude, assignmentGrade:!present}},
    },
  });
  const locked = members.some(row => row.submissions.length) || Boolean(await prisma.activitySubmission.findFirst({where:{activityId:id},select:{id:true}}));
  const info = await activityInfo(activity, role, locked);
  // Sort before redaction. Only the original roster position may accompany the projected work.
  const ordered = members.map((row, rosterOrder) => ({row, rosterOrder}));
  if (present) {
    const numbers = new Intl.Collator("zh-CN", {numeric:true});
    ordered.sort((a,b) => numbers.compare(a.row.user.username, b.row.user.username));
  }
  return {activity:info, students:ordered.map(({row, rosterOrder}) => {
    const {dueAt, extended} = assignmentWindow(info.config.dueAt, row.assignmentStates[0]?.extendedUntil);
    return {
      enrollmentId:row.id, name:row.user.displayName, username:present ? "" : row.user.username,
      ...(present ? {rosterOrder} : {}),
      dueAt:present ? null : dueAt, extended: !present && extended,
      attempts:row.submissions.map((entry,index) => attempt(entry, (row._count?.submissions ?? row.submissions.length) - index, role)),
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
    lastRequestId:state?.lastRequestId ?? undefined,
    status:{canSubmit, dueAt, extended, expired, hasDraft:Boolean(answers), submittedAt:attempts[0]?.submittedAt ?? null, published:Boolean(attempts[0]?.grade)},
    attempts, draft:answers ? {answers,files:files.map(fileInfo),version:state!.draftVersion} : null,
  };
}
