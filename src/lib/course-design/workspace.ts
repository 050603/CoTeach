import type {
  Course,
  CourseContent,
  CourseDesignWorkspaceArtifactStatus,
  CourseDesignWorkspacePendingUpdate,
  CourseDesignWorkspaceRevision,
  CourseDesignWorkspaceSectionKey,
} from "@/lib/session/types";
import { resourcePackageStageTimingIssues } from "@/lib/resource-package/types";

export const COURSE_DESIGN_WORKSPACE_SECTIONS: ReadonlyArray<{
  key: CourseDesignWorkspaceSectionKey;
  phase: string;
  label: string;
  shortLabel: string;
  description: string;
}> = [
  { key: "materials", phase: "01", label: "课程资料与定位", shortLabel: "资料定位", description: "课程信息、学习目标、学情、资源包与教材依据" },
  { key: "stage-plan", phase: "02", label: "教学阶段安排", shortLabel: "教学安排", description: "已选阶段的时长、任务、师生职责与成果" },
  { key: "knowledge", phase: "03", label: "知识结构", shortLabel: "知识结构", description: "知识点、知识图谱、来源映射与范围规划" },
  { key: "timing", phase: "04", label: "讲授时间规划", shortLabel: "时间规划", description: "知识讲授预算、知识簇分配与容量依据" },
  { key: "blueprint", phase: "05", label: "教学蓝图与大纲", shortLabel: "蓝图大纲", description: "小节、解释内容、互动、检测与页面安排" },
  { key: "classroom", phase: "06", label: "课堂内容与资源", shortLabel: "课堂资源", description: "课件、讲稿、互动、小测、音频与资源状态" },
] as const;

const DOWNSTREAM: Record<CourseDesignWorkspaceSectionKey, readonly CourseDesignWorkspaceSectionKey[]> = {
  materials: ["stage-plan", "knowledge", "timing", "blueprint", "classroom"],
  "stage-plan": ["timing", "blueprint", "classroom"],
  knowledge: ["timing", "blueprint", "classroom"],
  timing: ["blueprint", "classroom"],
  blueprint: ["classroom"],
  classroom: [],
};

function artifactExists(course: Course, key: CourseDesignWorkspaceSectionKey): boolean {
  const content = course.content;
  if (key === "materials") {
    return Boolean(course.name.trim() && course.subject.trim() && course.grade.trim()
      && course.hours > 0 && (course.learningObjectives?.some((item) => item.trim()) ?? false));
  }
  if (key === "stage-plan") {
    return Boolean(content.stagePlan && content.stagePlan.totalMinutes > 0
      && resourcePackageStageTimingIssues(content.stagePlan).length === 0);
  }
  if (key === "knowledge") return (content.knowledgePoints?.length ?? 0) > 0;
  if (key === "timing") return Boolean(content.moduleTimingPlan?.allocations.length);
  if (key === "blueprint") {
    return Boolean(content.teachingBlueprint?.sections.length
      && content._openmaicSceneOutlines?.length);
  }
  return Boolean(course.aiLearningClassroomId ?? content._openmaicClassroomId);
}

export function courseDesignWorkspaceStatus(
  course: Course,
  key: CourseDesignWorkspaceSectionKey,
): CourseDesignWorkspaceArtifactStatus {
  const recorded = course.content.designWorkspaceRevision?.sections[key]?.status;
  if (recorded === "generating" || recorded === "failed") return recorded;
  if (course.content.designWorkspaceRevision?.pendingUpdates.some((item) => item.target === key)) {
    return "stale";
  }
  return artifactExists(course, key) ? "ready" : "missing";
}

export function courseDesignWorkspaceStatuses(
  course: Course,
): Record<CourseDesignWorkspaceSectionKey, CourseDesignWorkspaceArtifactStatus> {
  return Object.fromEntries(COURSE_DESIGN_WORKSPACE_SECTIONS.map((section) => [
    section.key,
    courseDesignWorkspaceStatus(course, section.key),
  ])) as Record<CourseDesignWorkspaceSectionKey, CourseDesignWorkspaceArtifactStatus>;
}

function affectedIds(
  course: Course,
  source: CourseDesignWorkspaceSectionKey,
  changedKnowledgePointIds: readonly string[],
): { sectionIds: string[]; outlineIds: string[] } {
  const blueprintSections = course.content.teachingBlueprint?.sections ?? [];
  const relevantSections = source === "knowledge" && changedKnowledgePointIds.length
    ? blueprintSections.filter((section) => section.knowledgePointIds.some((id) => changedKnowledgePointIds.includes(id)))
    : blueprintSections;
  const sectionIds = relevantSections.map((section) => section.id);
  const finalQuiz = course.content._openmaicSceneOutlines?.find(page => page.type === "quiz" && page.assessmentPlacement === "lecture-end");
  if (sectionIds.length && finalQuiz?.lectureSectionId) sectionIds.push(finalQuiz.lectureSectionId);
  const sectionIdSet = new Set(sectionIds);
  const outlineIds = (course.content._openmaicSceneOutlines ?? [])
    .filter((outline) => sectionIdSet.size === 0 || !outline.lectureSectionId || sectionIdSet.has(outline.lectureSectionId))
    .map((outline) => outline.id);
  return { sectionIds, outlineIds };
}

export function planCourseDesignImpacts(
  course: Course,
  source: CourseDesignWorkspaceSectionKey,
  options: {
    changedKnowledgePointIds?: readonly string[];
    impactTargets?: readonly CourseDesignWorkspaceSectionKey[];
    now?: string;
  } = {},
): CourseDesignWorkspacePendingUpdate[] {
  const createdAt = options.now ?? new Date().toISOString();
  const { sectionIds, outlineIds } = affectedIds(course, source, options.changedKnowledgePointIds ?? []);
  const revision = (course.content.designWorkspaceRevision?.revision ?? 0) + 1;
  const downstream = options.impactTargets === undefined
    ? DOWNSTREAM[source]
    : DOWNSTREAM[source].filter((target) => options.impactTargets!.includes(target));
  return downstream
    .filter((target) => artifactExists(course, target))
    .map((target) => ({
      id: `${revision}:${source}:${target}`,
      source,
      target,
      reason: `${COURSE_DESIGN_WORKSPACE_SECTIONS.find((item) => item.key === source)?.label ?? source}已修改，需要核对并更新${COURSE_DESIGN_WORKSPACE_SECTIONS.find((item) => item.key === target)?.label ?? target}`,
      affectedSectionIds: target === "timing" ? [] : sectionIds,
      affectedOutlineIds: target === "classroom" ? outlineIds : [],
      includesManualEdits: Boolean(
        course.content.designWorkspaceRevision?.sections[target]?.manuallyEdited
        || (target === "classroom" && course.content.teachingRevisionState),
      ),
      createdAt,
    }));
}

export function recordCourseDesignEdit(
  course: Course,
  source: CourseDesignWorkspaceSectionKey,
  options: {
    changedKnowledgePointIds?: readonly string[];
    impactTargets?: readonly CourseDesignWorkspaceSectionKey[];
    now?: string;
  } = {},
): CourseDesignWorkspaceRevision {
  const now = options.now ?? new Date().toISOString();
  const current = course.content.designWorkspaceRevision;
  const revision = (current?.revision ?? 0) + 1;
  const impacts = planCourseDesignImpacts(course, source, { ...options, now });
  const retained = (current?.pendingUpdates ?? []).filter((item) => (
    item.target !== source
    && !impacts.some((impact) => impact.target === item.target)
  ));
  const sections = { ...(current?.sections ?? {}) };
  sections[source] = {
    status: "ready",
    revision,
    manuallyEdited: true,
    updatedAt: now,
  };
  for (const impact of impacts) {
    const previous = sections[impact.target];
    sections[impact.target] = {
      status: "stale",
      revision: previous?.revision ?? 0,
      manuallyEdited: previous?.manuallyEdited ?? false,
      updatedAt: previous?.updatedAt ?? now,
    };
  }
  return {
    schemaVersion: 1,
    revision,
    updatedAt: now,
    lastEditedSection: source,
    sections,
    pendingUpdates: [...retained, ...impacts],
  };
}

export function resolveCourseDesignUpdate(
  content: CourseContent,
  target: CourseDesignWorkspaceSectionKey,
  now = new Date().toISOString(),
): CourseDesignWorkspaceRevision {
  const current = content.designWorkspaceRevision ?? {
    schemaVersion: 1 as const,
    revision: 0,
    updatedAt: now,
    sections: {},
    pendingUpdates: [],
  };
  const revision = current.revision + 1;
  return {
    ...current,
    revision,
    updatedAt: now,
    sections: {
      ...current.sections,
      [target]: {
        status: "ready",
        revision,
        manuallyEdited: current.sections[target]?.manuallyEdited ?? false,
        updatedAt: now,
      },
    },
    pendingUpdates: current.pendingUpdates.filter((item) => item.target !== target),
  };
}

export function hasPendingCourseDesignUpdates(course: Course): boolean {
  return Boolean(course.content.designWorkspaceRevision?.pendingUpdates.length);
}

export function mergeCourseDesignClassroomScenes<T extends { id: string; outlineId?: string }>(options: {
  outlineIds: readonly string[];
  affectedOutlineIds: readonly string[];
  baseScenes: readonly T[];
  candidateScenes: readonly T[];
}): T[] | null {
  const affected = new Set(options.affectedOutlineIds);
  const sceneOutlineId = (scene: T) => scene.outlineId || scene.id;
  const scenesForOutline = (scenes: readonly T[], outlineId: string) => scenes.filter((scene) => {
    const id = sceneOutlineId(scene);
    if (id === outlineId) return true;
    const continuationPrefix = `${outlineId}--continuation-`;
    return id.startsWith(continuationPrefix) && /^\d+$/.test(id.slice(continuationPrefix.length));
  });
  if (options.affectedOutlineIds.some((outlineId) =>
    !options.candidateScenes.some((scene) => sceneOutlineId(scene) === outlineId))) return null;
  const merged = options.outlineIds.flatMap((outlineId) => {
    const scenes = affected.has(outlineId) ? options.candidateScenes : options.baseScenes;
    return scenesForOutline(scenes, outlineId);
  });
  return options.outlineIds.every((outlineId) =>
    merged.some((scene) => sceneOutlineId(scene) === outlineId)) ? merged : null;
}

/** Keep manually inserted pages and continuation order when adding one candidate. */
export function insertClassroomSupplement<T extends { id: string; outlineId?: string }>(
  original: readonly T[], anchorId: string, addition: T,
): T[] | null {
  const id = (page: T) => page.outlineId ?? page.id;
  const index = original.findIndex(page => id(page) === anchorId);
  if (index < 0 || original.some(page => id(page) === id(addition) || page.id === addition.id)) return null;
  let next = index + 1;
  while (next < original.length) {
    const continuation = id(original[next]!);
    if (!continuation.startsWith(anchorId) || !/^--(?:continuation-)?\d+$/u.test(continuation.slice(anchorId.length))) break;
    next++;
  }
  return [...original.slice(0, next), addition, ...original.slice(next)];
}
