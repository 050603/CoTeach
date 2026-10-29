import { normalizePblCourseConfig } from "@/lib/pbl-course-config";
import type { Course, CourseContent, Stage } from "@/lib/session/types";
import type { CourseStagePlan } from "@/lib/resource-package/types";
import { getEnabledResourcePackageStages } from "@/lib/resource-package/types";

export type OpenPblSystemMode = "new";

const SYSTEM_STAGES: readonly Stage[] = [
  {
    key: "launch",
    label: "项目启动",
    view: "simple-resource",
    description: "查看教师发布的项目说明与授课资源",
  },
  {
    key: "ai-learning",
    label: "知识讲授",
    view: "ai-learning",
    description: "分节学习核心知识，通过节末小测与 AI 助教讲解及时巩固",
  },
  {
    key: "make",
    label: "项目实践",
    view: "ai-collaboration",
    description: "在文档或代码工作台中与 AI 组员协作完成项目成果",
  },
  {
    key: "showcase",
    label: "成果汇报",
    view: "showcase-reporting",
    description: "查看最终成果，由教师选择汇报学生并跟随全班同步展示",
  },
  {
    key: "reflection",
    label: "项目评价",
    view: "pbl-evaluation",
    description: "结合学习过程完成自评、互评与教师评价",
  },
];

/** The application now has one production mode. Kept as a tiny API boundary while callers migrate. */
export function resolveOpenPblSystemMode(value?: string | null): OpenPblSystemMode {
  void value;
  return "new";
}

export function getOpenPblSystemMode(): OpenPblSystemMode {
  return "new";
}

export function getStagesForSystemMode(mode?: string, evaluationContractVersion: 1 | 2 = 2): Stage[] {
  void mode;
  return SYSTEM_STAGES.map((stage) => stage.key === "reflection" && evaluationContractVersion !== 2
    ? { ...stage, label: "后测", view: "experiment-posttest", description: "完成教师设置的课堂后测" }
    : { ...stage });
}

/** Keep selected stages and order; classroom names come from the system contract. */
export function getStagesForCourseStagePlan(stagePlan?: CourseStagePlan, evaluationContractVersion: 1 | 2 = 2): Stage[] {
  const defaults = getStagesForSystemMode(undefined, evaluationContractVersion);
  if (!stagePlan) return defaults;
  return getEnabledResourcePackageStages(stagePlan).flatMap((planned) => {
    const stage = defaults.find((item) => item.key === planned.key);
    if (!stage) return [];
    return [{
      ...stage,
      description: [planned.requirements, planned.outputs ? `成果要求：${planned.outputs}` : ""]
        .filter(Boolean).join("\n") || stage.description,
    }];
  });
}

export function generationTemplateForSystemMode(mode?: string): "new-ai-learning-only" {
  void mode;
  return "new-ai-learning-only";
}

function cloneCourseContent(content: CourseContent): CourseContent {
  return {
    ...content,
    knowledgePoints: [...(content.knowledgePoints ?? [])],
    lessonOutline: [...(content.lessonOutline ?? [])],
    teachingOutline: content.teachingOutline ? [...content.teachingOutline] : undefined,
    _openmaicSceneOutlines: content._openmaicSceneOutlines
      ? [...content._openmaicSceneOutlines]
      : undefined,
  };
}

function deriveCurrentSystemContent(content: CourseContent): CourseContent {
  const sceneOutlines = (content._openmaicSceneOutlines ?? []).filter(
    (outline) => outline.stageKey === "ai-learning" && outline.audience !== "teacher",
  );
  return {
    ...cloneCourseContent(content),
    pblOutline: "",
    projectMainline: undefined,
    teachingOutline: (content.teachingOutline ?? []).filter(
      (section) => section.stageKey === "ai-learning",
    ),
    lessonOutline: (content.lessonOutline ?? []).filter(
      (section) => section.stageKey === "ai-learning",
    ),
    _openmaicSceneOutlines: sceneOutlines,
    _openmaicScenesCount: sceneOutlines.length,
    moduleTimingPlan: undefined,
    teacherResources: undefined,
    teacherClassroomId: undefined,
    adaptiveLearningPlan: undefined,
    designGenerationTrace: undefined,
  };
}

/** Normalize persisted pre-upgrade courses into the only supported generation contract. */
export function reconcileCourseGenerationMode(course: Course, mode?: string): Course {
  void mode;
  const isCurrent = course.pblConfig?.generationTemplate === "new-ai-learning-only";
  const uiState = { ...(course.uiState ?? {}) } as NonNullable<Course["uiState"]> & {
    systemGenerationByMode?: unknown;
    systemStageKeyByMode?: unknown;
    systemStagesByMode?: unknown;
  };
  delete uiState.systemGenerationByMode;
  delete uiState.systemStageKeyByMode;
  delete uiState.systemStagesByMode;
  return {
    ...course,
    teacherClassroomId: undefined,
    dynamicFacilitationScaffolds: [],
    content: isCurrent ? cloneCourseContent(course.content) : deriveCurrentSystemContent(course.content),
    pblConfig: normalizePblCourseConfig({
      ...course.pblConfig,
      generationTemplate: "new-ai-learning-only",
    }),
    uiState: {
      ...uiState,
      activeGenerationMode: "new",
    },
  };
}

export function inferStageCollectionMode(
  stages: readonly Pick<Stage, "key">[] | undefined,
): OpenPblSystemMode | undefined {
  return stages?.length ? "new" : undefined;
}

export function mapStageKeyToSystemMode(stageKey: string | undefined, mode?: string): string {
  void mode;
  if (stageKey === "launch" || stageKey === "ai-learning") return stageKey;
  if (stageKey === "showcase" || stageKey === "reflection") return stageKey;
  return "make";
}

export function collaborationBackHref(courseId?: string): string {
  void courseId;
  return "/student";
}
