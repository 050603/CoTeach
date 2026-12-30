// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthClaims } from "@/lib/auth/session";
import type { StudentAssignmentAction } from "./contract";
import { assignmentConfig } from "./config";
import { validateAssignmentEdit } from "./management";
import { getAssignmentHistory, getAssignmentSettings, getBoard, getNewAssignmentTarget, getStudentAssignment } from "./read";
import { saveStudentAssignment } from "./student";
import { changeBoard } from "./teacher";

const mocks = vi.hoisted(() => {
  const db = {
    $queryRaw: vi.fn(), $executeRaw: vi.fn(),
    chapter: { findFirst: vi.fn() },
    enrollment: { findMany: vi.fn(), count: vi.fn() },
    activitySubmission: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn() },
    assignmentState: { upsert: vi.fn(), createMany: vi.fn(), updateMany: vi.fn() },
    assignmentGrade: { upsert: vi.fn(), updateMany: vi.fn() },
    assignmentFile: { findMany: vi.fn() },
    assignmentAttachment: { createMany: vi.fn() },
    activityProgress: { upsert: vi.fn() },
  };
  return { db, student: vi.fn(), teacher: vi.fn(), offering: vi.fn() };
});
vi.mock("@/lib/db/client", () => ({ prisma: mocks.db }));
vi.mock("@/lib/db/transaction-retry", () => ({ runMutationTransaction: (fn: (db: typeof mocks.db) => unknown) => fn(mocks.db) }));
vi.mock("@/lib/platform/repository", () => ({ updateActivity: vi.fn(), teacherForOffering: mocks.offering }));
vi.mock("./access", () => ({ studentAccess: mocks.student, teacherAccess: mocks.teacher, memberStatuses: ["ACTIVE"] }));

const config = assignmentConfig(null);
const activity = {
  id:"a", title:"实践作业", type:"ASSIGNMENT", version:2, config, isOpen:true, opensAt:null,
  chapter:{title:"第一章",offeringId:"course",offering:{status:"OPEN",name:"课程"}},
};
const me = {role:"student",sub:"owner"} as AuthClaims;
const teacher = {role:"teacher",sub:"t"} as AuthClaims;
const access = {activity, config, enrollment:{id:"e",userId:"owner"}, state:null, canSubmit:true, open:true};
const input: StudentAssignmentAction = {
  action:"submit", requestId:"req", draftVersion:0, version:2, latestId:null, answers:{answer:"新作品"},
};
const record = {id:"old", submittedAt:new Date(), payload:{answer:"上次正式提交"}, assignmentAttachments:[],
  assignmentGrade:{version:2,score:98,comment:"修改中的教师评语",publishedAt:new Date(),publishedScore:80,publishedComment:"已发布内容"}};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.student.mockResolvedValue(access);
  mocks.teacher.mockResolvedValue(activity);
  mocks.db.activitySubmission.findFirst.mockResolvedValue(record);
  mocks.db.activitySubmission.findMany.mockResolvedValue([record]);
});
describe("versioned hand-in and review",()=>{
  it("saves a replacement privately without changing the submitted version",async()=>{
    await saveStudentAssignment(me,"a",{...input,latestId:"old",action:"draft"});
    expect(mocks.db.assignmentState.upsert).toHaveBeenCalledWith(expect.objectContaining({update:expect.objectContaining({draft:input.answers,draftVersion:1})}));
    expect(mocks.db.activityProgress.upsert).not.toHaveBeenCalled();
    expect(mocks.db.activitySubmission.create).not.toHaveBeenCalled();
  });
  it("rejects stale forms, stale attempts and submissions after closing",async()=>{
    await expect(saveStudentAssignment(me,"a",input)).rejects.toMatchObject({status:409});
    await expect(saveStudentAssignment(me,"a",{...input,latestId:"old",version:1})).rejects.toMatchObject({status:409});
    mocks.student.mockResolvedValueOnce({...access,canSubmit:false});
    await expect(saveStudentAssignment(me,"a",{...input,latestId:"old"})).rejects.toMatchObject({status:403});
    expect(mocks.db.assignmentState.upsert).not.toHaveBeenCalled();
  });
  it("requires an owned file in the correct upload field",async()=>{
    mocks.student.mockResolvedValueOnce({...access,config:{...config,fields:[{id:"f",label:"演示",type:"file",required:true,extensions:["pptx"],maxFiles:1,maxMiB:10}]}});
    mocks.db.assignmentFile.findMany.mockResolvedValueOnce([]);
    await expect(saveStudentAssignment(me,"a",{...input,latestId:"old",answers:{f:["wrong"]}})).rejects.toMatchObject({code:"INVALID_ATTACHMENT"});
    expect(mocks.db.assignmentFile.findMany).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({enrollmentId:"e",activityId:"a",asset:expect.objectContaining({uploadedById:"owner"})})}));
    expect(mocks.db.activitySubmission.create).not.toHaveBeenCalled();
  });
  it("locks rules after the first formal attempt, including changes via a general edit",async()=>{
    await expect(validateAssignmentEdit(mocks.db as never,activity,{config:{...config,maxScore:20}})).rejects.toMatchObject({code:"ASSIGNMENT_LOCKED"});
    await expect(validateAssignmentEdit(mocks.db as never,activity,{config:{...config,dueAt:"2027-01-01T00:00:00Z"}})).resolves.toBeUndefined();
  });
  it("permits only additive file edits after submission and locks the newly saved limits", async () => {
    const file = { id: "f", type: "file", required: true, label: "汇报", extensions: ["pptx"], maxFiles: 1, maxMiB: 100 };
    const expanded = { ...file, extensions: ["pptx", "pdf", "mp4"], maxFiles: 2 };
    const original = { ...config, fields: [file, ...config.fields] };
    const updated = { ...config, fields: [expanded, ...config.fields] };
    const check = (before: unknown, after: unknown) => validateAssignmentEdit(mocks.db as never, { ...activity, config: before }, { config: after });
    await expect(check(original, updated)).resolves.toBeUndefined();
    for (const change of [{ maxFiles: 1 }, { extensions: ["pptx", "mov", "mp4"] }, { maxMiB: 90 }, { required: false }, { id: "other" }, { label: "新名称" }]) {
      await expect(check(updated, { ...updated, fields: [{ ...expanded, ...change }, ...config.fields] })).rejects.toMatchObject({ code: "ASSIGNMENT_LOCKED" });
    }
    for (const fields of [[expanded], [...config.fields, expanded], [expanded, { ...config.fields[0], required: false }]]) {
      await expect(check(original, { ...updated, fields })).rejects.toMatchObject({ code: "ASSIGNMENT_LOCKED" });
    }
    await expect(check(original, { ...updated, materials: [{ title: "资料", fileId: "new" }] })).rejects.toMatchObject({ code: "ASSIGNMENT_LOCKED" });
    mocks.db.activitySubmission.findFirst.mockResolvedValueOnce(null);
    await expect(check(updated, original)).resolves.toBeUndefined();
  });
  it("records a new attempt with the original PPTX plus a second file after an expansion", async () => {
    const expanded = { ...config, fields: [{ id: "f", type: "file", required: true, label: "汇报", extensions: ["pptx", "pdf"], maxFiles: 2, maxMiB: 100 }] };
    mocks.student.mockResolvedValueOnce({ ...access, config: expanded, activity: { ...activity, version: 3 } });
    mocks.db.assignmentFile.findMany.mockResolvedValueOnce([
      { id: "first", fieldId: "f", asset: { originalName: "汇报.pptx", size: 42 } },
      { id: "extra", fieldId: "f", asset: { originalName: "补充.pdf", size: 42 } },
    ]);
    mocks.db.activitySubmission.create.mockResolvedValueOnce({ id: "new" });
    const answers = { f: ["first", "extra"] };
    await saveStudentAssignment(me, "a", { ...input, version: 3, latestId: "old", answers });
    expect(mocks.db.activitySubmission.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      activityVersion: 3, payload: expect.objectContaining({ answers }), activitySnapshot: expect.objectContaining({ config: expanded }),
    }) }));
    expect(mocks.db.assignmentAttachment.createMany).toHaveBeenCalledWith({ data: answers.f.map(fileId => ({ fileId, fieldId: "f", submissionId: "new" })) });
  });
  it("only returns the last published snapshot to its author",async()=>{
    const result = await getStudentAssignment(me,"a");
    expect(result.attempts[0].grade).toMatchObject({score:80,comment:"已发布内容"});
    expect(JSON.stringify(result)).not.toContain("修改中的教师评语");
  });
  it("reads the assignment settings and submission lock without querying the class roster", async () => {
    const settings = await getAssignmentSettings(teacher, "a");
    expect(mocks.teacher).toHaveBeenCalledWith(teacher, "a");
    expect(settings).toMatchObject({ id: "a", locked: true, version: 2 });
    expect(mocks.db.enrollment.findMany).not.toHaveBeenCalled();
    expect(mocks.db.activitySubmission.findFirst).toHaveBeenCalledWith({ where: { activityId: "a" }, select: { id: true } });
    expect(mocks.db.activitySubmission.findMany).not.toHaveBeenCalled();
  });
  it("checks teacher access before loading only the requested chapter for a new task", async () => {
    mocks.offering.mockRejectedValueOnce(new Error("denied"));
    await expect(getNewAssignmentTarget(teacher, "course", "chapter")).rejects.toThrow("denied");
    expect(mocks.db.chapter.findFirst).not.toHaveBeenCalled();
    mocks.db.chapter.findFirst.mockResolvedValue({ title: "第一章", offering: { name: "教学班", status: "ARCHIVED" } });
    const initial = await getNewAssignmentTarget(teacher, "course", "chapter");
    expect(initial).toMatchObject({ offeringName: "教学班", chapterTitle: "第一章", readOnly: true, isOpen: false });
    expect(mocks.db.chapter.findFirst).toHaveBeenCalledWith({
      where: { id: "chapter", offeringId: "course", archivedAt: null },
      select: { title: true, offering: { select: { name: true, status: true } } },
    });
  });
  it("limits grading to the latest work but preserves the real attempt number and the full board history", async () => {
    const member = { id: "e", user: { displayName: "学生", username: "private-id" }, assignmentStates: [] };
    mocks.db.enrollment.findMany.mockResolvedValueOnce([{ ...member, submissions: [record], _count: { submissions: 4 } }])
      .mockResolvedValueOnce([{ ...member, submissions: [{ ...record, _count: { assignmentAttachments: 3 } }], _count: { submissions: 2 } }]);
    const grading = await getBoard(teacher, "a", "grading");
    expect(grading.students[0].attempts[0]).toMatchObject({ sequence: 4, grade: { score: 98 } });
    expect(mocks.db.enrollment.findMany.mock.calls[0][0].select.submissions.take).toBe(1);
    const board = await getBoard(teacher, "a");
    expect(board.students[0]).toMatchObject({ latest: { sequence: 2, fileCount: 3, grade: { version: 2 } }, attempts: [] });
    const query = mocks.db.enrollment.findMany.mock.calls[1][0].select.submissions;
    expect(query.take).toBe(1);
    expect(query.select).not.toHaveProperty("assignmentAttachments");
    expect(query.select).not.toHaveProperty("payload");
    expect(JSON.stringify(board)).not.toMatch(/上次正式提交|修改中的教师评语/);
    mocks.db.activitySubmission.findMany.mockResolvedValueOnce([record, { ...record, id: "oldest" }]);
    const history = await getAssignmentHistory(teacher, "a", "e");
    expect(history.map(a => a.sequence)).toEqual([2, 1]);
    expect(mocks.db.activitySubmission.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { activityId: "a", enrollmentId: "e", enrollment: { offeringId: "course", status: { in: ["ACTIVE"] } } },
    }));
  });
  it("orders only the presentation by numeric student number and redacts the numbers", async () => {
    const members = ["S10", "S02", "S1"].map((username, i) => ({
      id: "e" + i, user: {displayName: "学生" + i, username}, submissions: [{ ...record, _count: { assignmentAttachments: 0 } }], _count: { submissions: 1 }, assignmentStates: [],
    }));
    mocks.db.enrollment.findMany.mockResolvedValue(members);
    const result = await getBoard(teacher, "a", "present");
    expect(mocks.db.enrollment.findMany.mock.calls[0][0].select.user.select.username).toBe(true);
    expect(result.students.map(row => [row.enrollmentId,row.rosterOrder])).toEqual([["e2",2],["e1",1],["e0",0]]);
    expect(JSON.stringify(result)).not.toMatch(/S10|S02|S1/);
    for (const mode of ["board","grading"] as const) {
      const board = await getBoard(teacher, "a", mode);
      expect(board.students.map(row => row.username)).toEqual(["S10","S02","S1"]);
      expect(board.students[0]).not.toHaveProperty("rosterOrder");
    }
  });
  it("never projects usernames, scores, comments or teaching materials on the big screen",async()=>{
    const file = { id: "f", status: "ready", asset: { originalName: "private-id.pptx", size: 45, mimeType: "application/pdf" } };
    mocks.db.enrollment.findMany.mockResolvedValue([{id:"e",user:{displayName:"学生",username:"private-id"},
      submissions:[{ ...record, assignmentAttachments: [{ file }] }],assignmentStates:[]}]);
    const result = await getBoard(teacher,"a","present");
    expect(result.students[0].attempts[0].grade).toBeNull();
    expect(result.students[0].username).toBe("");
    expect(result.students[0].attempts[0].files[0].name).toBe("附件 1.pptx");
    expect(JSON.stringify(result)).not.toMatch(/private-id|教师评语|已发布内容/);
    expect(result.activity.config.materials).toEqual([]);
  });
  it("prevents grading or publishing a superseded submission",async()=>{
    mocks.db.activitySubmission.findMany.mockResolvedValue([{...record,enrollment:{submissions:[{id:"new"}]}}]);
    await expect(changeBoard(teacher,"a",{action:"grade",submissionId:"old",version:2,score:76,comment:""})).rejects.toMatchObject({status:409});
    await expect(changeBoard(teacher,"a",{action:"publish",grades:[{submissionId:"old",version:2}]})).rejects.toMatchObject({status:409});
    expect(mocks.db.assignmentGrade.upsert).not.toHaveBeenCalled();
    expect(mocks.db.assignmentGrade.updateMany).not.toHaveBeenCalled();
  });
});
