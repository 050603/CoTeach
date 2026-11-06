import type { LearningProfileClassroom, LearningProfileSummary, LearningProfileTimeline } from "../../src/lib/platform/learning-profile-contract";

/** Explicit browser fixtures: these values never represent classroom research. */
export function learningProfileFixture(role: "teacher" | "student", student = { id: "profile-student", enrollmentId: "profile-enrollment", displayName: "模拟学生", username: "profile-student", status: "active" }, offeringId = "profile-offering"): LearningProfileSummary {
  const classroom: LearningProfileClassroom = {
    instanceId: "fixture-run", participationId: `participation-${student.enrollmentId}`, activityId: "classroom-activity", title: "模拟探究课堂", runNo: 2, status: "finished",
    firstEnteredAt: "2026-11-04T01:00:00Z", lastLearningAt: "2026-11-04T02:00:00Z", completedAt: "2026-11-04T02:00:00Z",
    stages: ([['launch', '项目启动'], ['ai-learning', '知识讲授'], ['make', '项目实践'], ['showcase', '成果汇报'], ['reflection', '项目评价']] as const).map(([key, label], index) => ({ key, label, progress: index < 3 ? 100 : null, status: index < 3 ? "completed" : "no_record" })),
    knowledge: [{ id: "variables", name: "控制变量与证据求证", earned: 0, possible: 5, percentage: 0, questionCount: 1,
      questions: [{ id: "saved-question", sectionId: "section", sectionTitle: "实验方法", submittedAt: "2026-11-04T01:30:00Z", question: "为什么需要控制实验条件？", answer: "保存的模拟答案", feedback: "请说明变量关系", earned: 0, possible: 5 }] }],
    evaluation: { teacherStatus: "none", publishedAt: "2026-11-04T03:00:00Z", teacherEvaluation: null,
      processReport: { id: role === "teacher" ? "private-current" : "published-snapshot", generatedAt: "2026-11-04T02:30:00Z", summary: role === "teacher" ? "模拟教师当前参考判断" : "模拟已发布的个人反馈", confidence: "medium",
        dimensions: [{ id: "knowledge-application", name: "知识理解与应用", score: 72, judgment: "依据已保存的学生表现。", gaps: [], suggestion: "请补充实验条件。", evidence: [{ id: "quiz:saved", label: "课堂小测", detail: "已保存的模拟作答片段" }] },
          { id: "inquiry-validation", name: "问题分析与求证", score: null, judgment: "缺少可支持判断的证据。", gaps: ["尚无求证过程记录"], suggestion: "", evidence: [] },
          { id: "iteration-improvement", name: "迭代与改进", score: 0, judgment: "这是有效的零分记录。", gaps: [], suggestion: "", evidence: [] },
          { id: "ai-judgment", name: "AI 协作与自主判断", score: null, judgment: "未观察到相关表现。", gaps: ["不能按 AI 使用次数推断能力"], suggestion: "", evidence: [] }],
      }, ...(role === "teacher" ? { classDistribution: { sampleCount: 3, scores: [0, 75, 100] } } : {}),
    },
    href: `/${role}/participations/participation-${student.enrollmentId}`, evaluationHref: `/${role}/participations/participation-${student.enrollmentId}?tab=evaluation`,
  };
  return { view: "summary", role, offering: { id: offeringId, name: "模拟探究教学班", term: "2026 秋季" }, student,
    metrics: { participatedClassrooms: 2, completedOpenActivities: 3, openActivityCount: 4, submittedArtifacts: 2, publishedEvaluations: 1 },
    classrooms: [classroom, { ...classroom, instanceId: "fixture-earlier", participationId: "earlier-participation", title: "模拟前次课堂", runNo: 1, firstEnteredAt: "2026-11-01T01:00:00Z", evaluation: { teacherStatus: "none", publishedAt: null, teacherEvaluation: null, processReport: null } }],
    defaultInstanceId: classroom.instanceId, todos: [], updatedAt: "2026-11-05T01:00:00Z" };
}

export function learningTimelineFixture(cursor: string | null, role: "teacher" | "student" = "student"): LearningProfileTimeline {
  const start = cursor ? 50 : 0;
  return { view: "timeline", items: Array.from({ length: cursor ? 1 : 50 }, (_, index) => ({ id: `fixture-event-${start + index}`, kind: "artifact_version", at: new Date(Date.parse("2026-11-04T02:00:00Z") - (start + index) * 60000).toISOString(), title: `模拟作品版本 ${start + index + 1}`, detail: "已保存的模拟版本", instanceId: "fixture-run", classroomTitle: "模拟探究课堂", stageKey: "make", href: `/${role}/participations/profile-participation?tab=project` })), nextCursor: cursor ? null : "fixture-page-two", pageSize: 50, updatedAt: "2026-11-05T01:00:00Z" };
}
