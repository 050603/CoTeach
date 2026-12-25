import { GROUNDED_SELECTION, onlyRevealsText } from './grounded-design';
import { FREE_DESIGN_OUTLINE, FREE_DESIGN_PLANNING, FREE_DESIGN_SELECTION, freeDesignGap } from './free-design';
import { EXPERIENCE_OUTLINE, EXPERIENCE_PLANNING, EXPERIENCE_SELECTION, experienceGap } from './subject-experience';
import { LEARNER_AGENCY_OUTLINE, usesFreeDesign, usesGroundedDesign, usesLearnerAgency, usesSubjectExperience } from './learner-agency';
import { LEARNER_AGENCY_PLANNING } from './learner-agency-planning';
import type { SceneOutline, UserRequirements } from '../types/generation';
import { resolveCourseGenerationMode } from './outline-prompt-plan';

type InteractionRequirements = Pick<UserRequirements, 'generationMode' | 'interactiveMode' | 'generationPolicyVersion' | 'demoInteractionPolicy'>;

/** Only the live contract retires guided questioning; saved prompts keep identity. */
export function usesContinuousLecturePolicy(requirements: Pick<InteractionRequirements, 'generationPolicyVersion'>): boolean {
  return requirements.generationPolicyVersion === undefined
    || requirements.generationPolicyVersion === 'course-first-pass-v57-continuous-lecture-and-whole-page-authoring'
    || requirements.generationPolicyVersion === 'course-first-pass-v58-teacher-explanation-and-guidance'
    || requirements.generationPolicyVersion === 'course-first-pass-v59-ppt-case-context-planning'
    || requirements.generationPolicyVersion === 'course-first-pass-v60-concise-knowledge-topic-names'
    || requirements.generationPolicyVersion === 'course-first-pass-v61-topic-titles-and-teaching-arc'
    || requirements.generationPolicyVersion === 'course-first-pass-v62-coherent-case-thread-and-explanation'
    || requirements.generationPolicyVersion === 'course-first-pass-v63-goal-led-instructional-design'
    || requirements.generationPolicyVersion === 'course-first-pass-v64-teacher-priority-textbook-progression'
    || requirements.generationPolicyVersion === 'course-first-pass-v65-teacher-led-material-library'
    || requirements.generationPolicyVersion === 'course-first-pass-v66-teacher-led-selection'
    || requirements.generationPolicyVersion === 'course-first-pass-v67-selected-materials-and-visible-grounding'
    || requirements.generationPolicyVersion === 'course-first-pass-v68-coherent-source-and-presentation-contracts'
    || requirements.generationPolicyVersion === 'course-first-pass-v69-observation-led-ppt-composition'
    || requirements.generationPolicyVersion === 'course-first-pass-v70-concrete-learning-entry'
    || requirements.generationPolicyVersion === 'course-first-pass-v71-exploration-handoff'
    || requirements.generationPolicyVersion === 'course-first-pass-v72-synchronized-exploration'
    || requirements.generationPolicyVersion === 'course-first-pass-v73-classroom-instruments'
    || usesLearnerAgency(requirements.generationPolicyVersion);
}

/** Direct calls are new requests. Durable legacy jobs resolve their saved pin
 * before reaching authoring, so an explicit older contract stays unchanged. */
export function usesExplicitInteractionOptIn(requirements: Pick<InteractionRequirements, 'generationPolicyVersion'>): boolean {
  return requirements.generationPolicyVersion === undefined
    || requirements.generationPolicyVersion === 'course-first-pass-v52-guided-thinking-and-case-context'
    || requirements.generationPolicyVersion === 'course-first-pass-v53-upfront-capabilities-and-illustrated-cases'
    || requirements.generationPolicyVersion === 'course-first-pass-v54-case-image-state-consistency'
    || requirements.generationPolicyVersion === 'course-first-pass-v55-relation-led-visual-teaching'
    || requirements.generationPolicyVersion === 'course-first-pass-v56-background-case-provenance-and-inline-labels'
    || requirements.generationPolicyVersion === 'course-first-pass-v57-continuous-lecture-and-whole-page-authoring'
    || requirements.generationPolicyVersion === 'course-first-pass-v58-teacher-explanation-and-guidance'
    || requirements.generationPolicyVersion === 'course-first-pass-v59-ppt-case-context-planning'
    || requirements.generationPolicyVersion === 'course-first-pass-v60-concise-knowledge-topic-names'
    || requirements.generationPolicyVersion === 'course-first-pass-v61-topic-titles-and-teaching-arc'
    || requirements.generationPolicyVersion === 'course-first-pass-v62-coherent-case-thread-and-explanation'
    || requirements.generationPolicyVersion === 'course-first-pass-v63-goal-led-instructional-design'
    || requirements.generationPolicyVersion === 'course-first-pass-v64-teacher-priority-textbook-progression'
    || requirements.generationPolicyVersion === 'course-first-pass-v65-teacher-led-material-library'
    || requirements.generationPolicyVersion === 'course-first-pass-v66-teacher-led-selection'
    || requirements.generationPolicyVersion === 'course-first-pass-v67-selected-materials-and-visible-grounding'
    || requirements.generationPolicyVersion === 'course-first-pass-v68-coherent-source-and-presentation-contracts'
    || requirements.generationPolicyVersion === 'course-first-pass-v69-observation-led-ppt-composition'
    || requirements.generationPolicyVersion === 'course-first-pass-v70-concrete-learning-entry'
    || requirements.generationPolicyVersion === 'course-first-pass-v71-exploration-handoff'
    || requirements.generationPolicyVersion === 'course-first-pass-v72-synchronized-exploration'
    || requirements.generationPolicyVersion === 'course-first-pass-v73-classroom-instruments'
    || usesLearnerAgency(requirements.generationPolicyVersion);
}

/** New authoring selects supported responsibilities before any outline exists. */
export function usesUpfrontInteractionPlanning(requirements: Pick<InteractionRequirements, 'generationPolicyVersion'>): boolean {
  return requirements.generationPolicyVersion === undefined
    || requirements.generationPolicyVersion === 'course-first-pass-v53-upfront-capabilities-and-illustrated-cases'
    || requirements.generationPolicyVersion === 'course-first-pass-v54-case-image-state-consistency'
    || requirements.generationPolicyVersion === 'course-first-pass-v55-relation-led-visual-teaching'
    || requirements.generationPolicyVersion === 'course-first-pass-v56-background-case-provenance-and-inline-labels'
    || requirements.generationPolicyVersion === 'course-first-pass-v57-continuous-lecture-and-whole-page-authoring'
    || requirements.generationPolicyVersion === 'course-first-pass-v58-teacher-explanation-and-guidance'
    || requirements.generationPolicyVersion === 'course-first-pass-v59-ppt-case-context-planning'
    || requirements.generationPolicyVersion === 'course-first-pass-v60-concise-knowledge-topic-names'
    || requirements.generationPolicyVersion === 'course-first-pass-v61-topic-titles-and-teaching-arc'
    || requirements.generationPolicyVersion === 'course-first-pass-v62-coherent-case-thread-and-explanation'
    || requirements.generationPolicyVersion === 'course-first-pass-v63-goal-led-instructional-design'
    || requirements.generationPolicyVersion === 'course-first-pass-v64-teacher-priority-textbook-progression'
    || requirements.generationPolicyVersion === 'course-first-pass-v65-teacher-led-material-library'
    || requirements.generationPolicyVersion === 'course-first-pass-v66-teacher-led-selection'
    || requirements.generationPolicyVersion === 'course-first-pass-v67-selected-materials-and-visible-grounding'
    || requirements.generationPolicyVersion === 'course-first-pass-v68-coherent-source-and-presentation-contracts'
    || requirements.generationPolicyVersion === 'course-first-pass-v69-observation-led-ppt-composition'
    || requirements.generationPolicyVersion === 'course-first-pass-v70-concrete-learning-entry'
    || requirements.generationPolicyVersion === 'course-first-pass-v71-exploration-handoff'
    || requirements.generationPolicyVersion === 'course-first-pass-v72-synchronized-exploration'
    || requirements.generationPolicyVersion === 'course-first-pass-v73-classroom-instruments'
    || usesLearnerAgency(requirements.generationPolicyVersion);
}

export function teachingInteractionCapabilities(requirements: InteractionRequirements) {
  const mode = resolveCourseGenerationMode(requirements);
  return {
    version: 'upfront-interaction-v1' as const,
    ...(mode === 'deep-interaction' && usesLearnerAgency(requirements.generationPolicyVersion)
      ? { interactionSelection: usesGroundedDesign(requirements.generationPolicyVersion) ? GROUNDED_SELECTION
        : usesFreeDesign(requirements.generationPolicyVersion) ? FREE_DESIGN_SELECTION
        : usesSubjectExperience(requirements.generationPolicyVersion) ? EXPERIENCE_SELECTION : 'learner-agency-v1' as const } : {}),
    mode,
    teachingPageTypes: mode === 'standard' ? ['slide'] as const : ['slide', 'interactive'] as const,
    studentOperationEnabled: mode === 'deep-interaction',
    completeExplanationRequired: true,
    thinkingQuestionsInLecture: !usesContinuousLecturePolicy(requirements),
    sectionAssessment: 'separately-configured' as const,
    visualResources: 'separately-configured' as const,
  };
}

export function upfrontInteractionPlanningPrompt(requirements: InteractionRequirements): string {
  if (!usesUpfrontInteractionPlanning(requirements)) return '';
  if (usesLearnerAgency(requirements.generationPolicyVersion) && resolveCourseGenerationMode(requirements) === 'deep-interaction') {
    return usesFreeDesign(requirements.generationPolicyVersion) ? FREE_DESIGN_PLANNING
        : usesSubjectExperience(requirements.generationPolicyVersion) ? EXPERIENCE_PLANNING : LEARNER_AGENCY_PLANNING;
  }
  const prompt = resolveCourseGenerationMode(requirements) === 'standard'
    ? '讲授模式的上游教学合同：从知识分组、小节目标与页面职责规划开始，以完整讲授、可见示范、具体问题后的思考停顿和节末检测达成目标。知识范围、核心原理、案例事实、推理、操作方法及安全边界均完整保留；需要理解操作的内容规划为教师示范和解释，不把必教内容寄托在学生操作控件、隐藏配置或后续纠错。知识规划的 description/masteryBoundary 说明应教范围与理解表现，不预设交互执行器或完成门槛。讲授页只有 slide，节末 quiz 独立按检测配置规划，白板、动画与图片分别遵守资源能力。此阶段直接设计可讲清的课程，不先设计操作页再转成讲授页。'
    : '深度交互的上游教学合同：先保证完整知识、推理、具体案例与可见材料，再按实际学习价值决定是否安排学生操作。只有操纵、实验、编程或探索能增加理解时，才规划具有真实对象、可观察变化和明确任务的 interactive；没有固定数量或类型配额，也允许全部讲授。核心解释不得只藏在控件或回答反馈中。节末检测及白板、动画、图片分别按自身配置规划，不能用互动代替必要知识或占用额外时间。';
  const lecture = usesContinuousLecturePolicy(requirements)
    ? prompt.replace('具体问题后的思考停顿和', '连续解释和') : prompt;
  // The current design prompt owns selection and pedagogy once. This shared
  // capability fragment only constrains the execution mode.
  if (requirements.generationPolicyVersion === 'course-first-pass-v66-teacher-led-selection'
    || requirements.generationPolicyVersion === 'course-first-pass-v67-selected-materials-and-visible-grounding'
    || requirements.generationPolicyVersion === 'course-first-pass-v68-coherent-source-and-presentation-contracts'
    || requirements.generationPolicyVersion === 'course-first-pass-v69-observation-led-ppt-composition'
    || requirements.generationPolicyVersion === 'course-first-pass-v70-concrete-learning-entry'
    || requirements.generationPolicyVersion === 'course-first-pass-v71-exploration-handoff'
    || requirements.generationPolicyVersion === 'course-first-pass-v72-synchronized-exploration'
    || requirements.generationPolicyVersion === 'course-first-pass-v73-classroom-instruments'
    || usesLearnerAgency(requirements.generationPolicyVersion)) return lecture
    .replace('知识范围、核心原理、案例事实、推理、操作方法及安全边界均完整保留',
      '必教知识范围、核心原理、本次采用案例的必要事实、推理、操作方法及安全边界均完整保留')
    .replace('先保证完整知识、推理、具体案例与可见材料', '先保证必教知识、完整推理、选定案例的解释与可见材料');
  const textbookProgression = requirements.generationPolicyVersion === 'course-first-pass-v64-teacher-priority-textbook-progression';
  const materialLibrary = requirements.generationPolicyVersion === 'course-first-pass-v65-teacher-led-material-library';
  const goalLedLecture = materialLibrary || textbookProgression || requirements.generationPolicyVersion === 'course-first-pass-v63-goal-led-instructional-design'
    ? `${lecture.replace('知识范围、核心原理、案例事实、推理、操作方法及安全边界均完整保留',
      '必教知识范围、核心原理、本次采用案例的必要事实、推理、操作方法及安全边界均完整保留')
      .replace('先保证完整知识、推理、具体案例与可见材料', '先保证必教知识、完整推理、选定案例的解释与可见材料')}\n${materialLibrary
      ? '教师明确的目标、范围、讲授顺序、教法和任务优先。教材与参考资料是素材库，提供准确的定义、事实、概念边界和可参考的解释关联；系统根据课程目标、学情和可用时间自主编排讲授顺序、主次、深度与例子，不默认照教材目录或逐段复述。选定主情境后，用持续解释把当前概念、具体条件、行动与结果连起来，让学生跟得上推理；必要时才引入有独立解释价值的辅助例子，先说明切换目的并建立新对象、任务和条件，再回扣概念，不把每个概念拆成互不相干的例子。案例分析先具名呈现所需材料，不从未给出的数值或产品细节自动新增资料缺口审查目标。教师指定任务、关键定义、实际采用素材的必要事实与真实关系完整保留；选材不等于省略解释，教学假设不冒充来源事实。'
      : textbookProgression ? '教师明确的目标、范围、讲授顺序、教法和任务优先；未指定顺序或教法时，默认沿实际采用教材的概念建立、解释与应用逻辑规划。按学情和可用内容时间分配重点、讲授深度与选材，保留必要前提和完整推理；案例分析先具名交代对象、问题、条件与判断依据，不从未给出的数值或产品细节自动新增资料缺口审查目标。教材来源事实与教师要求保持各自身份，教师指定任务、关键定义、已采用案例的必要事实与真实关系完整保留，教学假设不冒充来源事实。'
      : '教师确认目标、学情与可用内容时间决定教学路径；教材提供可核查的概念、事实及边界，目录、段落和并列例子不自动成为逐项授课清单。可重组解释顺序并选取或改编必要教学情境；教师指定任务、关键定义、已采用案例的必要事实与真实关系完整保留，创设条件不冒充来源事实。'}`
    : lecture;
  // Entry points resolve new requests to the latest pinned policy; an absent saved pin must not
  // silently replace an already purchased upstream planning prompt.
  if (requirements.generationPolicyVersion !== 'course-first-pass-v59-ppt-case-context-planning'
    && requirements.generationPolicyVersion !== 'course-first-pass-v60-concise-knowledge-topic-names'
    && requirements.generationPolicyVersion !== 'course-first-pass-v61-topic-titles-and-teaching-arc'
    && requirements.generationPolicyVersion !== 'course-first-pass-v62-coherent-case-thread-and-explanation'
    && requirements.generationPolicyVersion !== 'course-first-pass-v63-goal-led-instructional-design'
    && !textbookProgression && !materialLibrary) return goalLedLecture;
  return `${goalLedLecture}\n课程情境的页面职责：案例材料由PPT实际呈现。知识分组与小节安排时，识别已采用的较大或贯穿情境，把建立情境和后续分析所需的页面职责与时间一起纳入原预算；需要学生持续查看多个对象、目标、条件或样例时，后续页面规划安排清楚的情境呈现页，再展开分析，不把完整情境埋在讲稿或内部描述里。简短的辅助例子可与概念同页，不规定案例数、页数或固定栏目。跨页沿用同一案例事实和对象身份，每个分析页保留当前判断所需的条件与材料，不要求学生凭记忆补全。教材原图优先保留；启用图像生成且情境插图能帮助观察时，可通过既有图片规划表达对象、场景和动作，精确文字、数据与关系仍用原生PPT元素。插图不能代替必要案例事实，不以装饰增加图片，也不恢复案例专用白板、提问等待或额外生成阶段。`;
}

export function outlineInteractionPlanningVariables(requirements: InteractionRequirements) {
  const upfront = usesUpfrontInteractionPlanning(requirements);
  const lecturePlanning = upfront && resolveCourseGenerationMode(requirements) === 'standard';
  return { lecturePlanning, operationPlanning: !lecturePlanning,
    legacyOperationPlanning: !upfront, upfrontOperationPlanning: upfront && !lecturePlanning };
}

export function isLectureOnlyMode(requirements: InteractionRequirements): boolean {
  return usesExplicitInteractionOptIn(requirements) && resolveCourseGenerationMode(requirements) === 'standard';
}

export function interactionModePrompt(requirements: InteractionRequirements): string {
  if (usesLearnerAgency(requirements.generationPolicyVersion) && resolveCourseGenerationMode(requirements) === 'deep-interaction') {
    const selection = usesFreeDesign(requirements.generationPolicyVersion) ? FREE_DESIGN_OUTLINE
        : usesSubjectExperience(requirements.generationPolicyVersion) ? EXPERIENCE_OUTLINE : LEARNER_AGENCY_OUTLINE;
    return selection + (requirements.demoInteractionPolicy
      ? ' In this preview select at most one such page for the entire course.' : '');
  }
  if (requirements.demoInteractionPolicy && resolveCourseGenerationMode(requirements) === 'deep-interaction') {
    return 'Compare the teaching value of hands-on exploration across the whole course. Plan at most one interactive scene for the strongest observable relationship, or none. Specify its controls and feedback. Teach every other topic through complete PPT slides, examples and narration. Keep scheduled quizzes.';
  }
  const prompt = isLectureOnlyMode(requirements)
    ? 'Teacher-selected lecture mode: do not create interactive scenes or student-operation widgets. Use slide scenes with complete case context, materials and explanation independent of any widget. Natural questions, predictions, comparisons and brief thinking pauses belong in the lecture; they do not require a separate interactive page or a submission/completion gate. Keep section quizzes and separately enabled whiteboard, animation and image resources. Describe only supplied case facts and established results; never invent an operation result to replace a widget.'
    : '';
  return usesContinuousLecturePolicy(requirements)
    ? prompt.replace('Natural questions, predictions, comparisons and brief thinking pauses belong in the lecture; they do not require a separate interactive page or a submission/completion gate.',
      'Teach the complete explanation continuously. Do not add independent question segments, thinking or observation waits, or automatic case-board switches. Independent answering belongs in the configured section quiz or interactive task.')
    : prompt;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

type SelectionContext = InteractionRequirements & {
  teacherBrief?: string;
  requirement?: string;
  teachingRequirements?: { items: readonly { text: string; responsibility?: string }[] };
};

const actionDependent = /点[击按]|拖[动放拽]|滑块|按钮|下拉|移到|移至|操作区|互动区|屏幕上|完成探索|试一试|请(?:你|大家)?(?:先)?(?:操作|调节|移动|切换|输入|运行|选择|把|将)|\b(?:click|drag|tap|slider|press|toggle|interact|on screen)\b/iu;
const directsChange = /(?:把|将)[^，。！？；]{1,40}(?:改[成为到]|调[成到至为]|换[成为])|(?:你|大家)(?:可以|来|再|先|继续|试着)*(?:改变|调[整节]|移动|切换|选[择中]|设置|输入|运行)|\b(?:set|change|move|adjust|select) (?:the|your)\b/iu;

// A self-contained change of conditions can be read as a comparison. Keep
// the condition and its values verbatim. Ambiguous instructions, UI verbs
// and required activities must keep the original page and spoken text.
function comparisonSpeech(speech: string) {
  return speech.replace(/(^|[。！？；，])(?:你可以|大家可以|我们可以)?(先|再|继续|接着|然后)?(?:把|将)([^，。！？；：“”‘’]{1,32}?(?:改[成到为]|调[到至为]|换[成为])[^，。！？；：“”‘’]{1,24})(?=[，。！？；]|$)/gu,
    (_, boundary: string, order: string | undefined, condition: string) =>
      boundary + (order === '先' ? '先看' : order ? '再看' : '看') + condition + '时的情况');
}
const requestedAction = /动手|亲自|操作|互动页|交互页|仿真|模拟器|实操|\b(?:interactive|hands-on|simulat\w*)\b/iu;

/** Fresh, optional proposals only. The spoken compiler calls this before
 * accepting the manuscript. Approved outlines and explicit activities are
 * never reclassified by the renderer. */
export function projectSubjectExperience<T extends object>(page: T, input: SelectionContext, narration?: readonly string[]) {
  const source = page as Record<string, unknown>;
  if (!usesSubjectExperience(input.generationPolicyVersion) || input.generationMode !== 'deep-interaction'
    || source.type !== 'interactive') return { page };
  const reason = usesGroundedDesign(input.generationPolicyVersion) && onlyRevealsText(source)
    ? '操作仅用于揭示已有文字'
    : usesFreeDesign(input.generationPolicyVersion) ? freeDesignGap(source) : experienceGap(source);
  if (!reason) return { page };
  const title = String(source.title || '页面');
  const widget = record(source.widgetOutline);
  const requests = (s: string) => requestedAction.test(s) || /点[击按]|拖[动放拽]|滑块|按钮|下拉|\b(?:click|drag|slider|toggle)\b/iu.test(s);
  const required = requests(input.teacherBrief ?? '') || requests(input.requirement ?? '') || input.teachingRequirements?.items.some(
    item => item.responsibility === 'learner-activity' || requests(item.text));
  const material = [source.displayGroups, source.keyPoints, source.presentationItems].some(items =>
    Array.isArray(items) && items.some(item => typeof item === 'string' ? item.trim() : record(item)));
  const lectureNarration = narration?.map(comparisonSpeech);
  const depends = narration && (!narration.length || narration.some(s => !s.trim() || actionDependent.test(s))
    || lectureNarration?.some(s => directsChange.test(s)));
  if (required || depends || !material || actionDependent.test(title) || widget?.responseInputs || source.responseInputs
    || source.widgetType === 'procedural-skill' || source.widgetType === 'quiz') {
    return { page, diagnostic: title + '：' + reason + '。原任务或讲稿无法无损改为静态讲授，保留原稿供教师核对。' };
  }
  const projected = projectInteractivePageToLecture(page);
  const slide = projected.page as Record<string, unknown>;
  delete slide.interactiveGenerationPolicy;
  if (Array.isArray(slide.resourceNeeds)) slide.resourceNeeds = slide.resourceNeeds.filter(need => record(need)?.kind !== 'interactive');
  const adjusted = lectureNarration?.some((s, index) => s !== narration?.[index]);
  return { page: projected.page, lectureNarration: adjusted ? lectureNarration : undefined,
    diagnostic: title + '：' + reason + '。已在生成互动页前改用 PPT，保留讲授材料。'
      + (adjusted ? '已将改变条件的操作提示改为观察提示，保留原条件和数值。' : '') };
}

/** Only a newly planned, closed comparison can be projected. A saved page,
 * a teacher-selected task or speech that relies on the live widget must keep
 * its controls. Never infer a substitute lecture from a list of readouts. */
export function projectLearnerExploration<T extends Record<string, unknown>>(
  page: T,
  input: InteractionRequirements & {
    teacherBrief?: string;
    teachingRequirements?: { items: readonly { text: string; responsibility?: string }[] };
  },
  narration: string[],
): { page: T; diagnostic?: string } {
  if (!usesLearnerAgency(input.generationPolicyVersion) || input.generationMode !== 'deep-interaction'
    || page.type !== 'interactive' || page.widgetType !== 'simulation') return { page };
  const widget = record(page.widgetOutline);
  const stages = record(page.interactionPlan)?.stages;
  if (!widget || !Array.isArray(widget.controls) || widget.controls.length !== 1
    || !Array.isArray(stages) || stages.length !== 1
    || widget.experiment && widget.stateModel !== 'finite-choices-v1'
    || widget.interactions || widget.playerControls || widget.responseInputs || page.responseInputs
    || widget.stateModel && widget.stateModel !== 'finite-choices-v1') return { page };
  const control = record(widget.controls[0]);
  if (control?.type !== 'select' || !Array.isArray(control.options) || control.options.length < 2
    || control.multiple || control.editable) return { page };
  const labels = control.options.map(option => record(option)?.label ?? option);
  const comparison = Array.isArray(page.displayGroups) && page.displayGroups.some(group => {
    if (group?.kind !== 'comparison' || !Array.isArray(group.subjects)
      || !Array.isArray(group.rows) || !group.rows.length) return false;
    return labels.every(label => typeof label === 'string' && label.trim() && group.subjects.includes(label))
      && group.rows.every((row: unknown) => {
        const values = record(row)?.values;
        return Array.isArray(values) && values.length === group.subjects.length
          && values.every(value => typeof value === 'string' && value.trim());
      });
  });
  const requiresOperation = /互动|交互|动手|操作|点[击按]|拖[动拽]|滑[动块]|切换|按钮|下拉|控件|操控|调节|试一试|试试看|\b(?:interactiv\w*|hands-on|click|drag|toggle|slider|select|simulate|switch)\b/iu;
  const required = requiresOperation.test(input.teacherBrief ?? '') || input.teachingRequirements?.items.some(
    item => item.responsibility === 'learner-activity' || requiresOperation.test(item.text));
  if (!comparison || required || !narration.length || narration.some(line => !line.trim() || requiresOperation.test(line))
    || requiresOperation.test(String(page.title ?? ''))) {
    return { page, diagnostic: `${page.title}：当前仅见单项预设切换。请核对学生能否自行设计尝试，或用完整的 PPT 对照讲授。` };
  }
  const projected = projectInteractivePageToLecture(page);
  return { page: projected.page, diagnostic: `${page.title}：单项预设与已有对照材料相同，已保留原有讲稿和对照表，用 PPT 讲授。` };
}

/** Rank authored teaching activities by the relationship students can explore.
 * A multi-control widget earns priority only when it also shows an outcome.
 * Stable input order resolves ties across sections or within one manuscript. */
export function bestDemoInteraction(pages: readonly unknown[]): number {
  let selected = -1;
  let best = 0;
  for (const [index, value] of pages.entries()) {
    const page = record(value);
    if (page?.type !== 'interactive') continue;
    const widget = record(page.widgetOutline);
    const task = record(page.learningTask) ?? record(record(page.teachingBrief)?.pageTask);
    const plan = record(page.interactionPlan) ?? record(record(page.teachingBrief)?.interactionPlan);
    const count = (items: unknown) => Array.isArray(items) ? Math.min(3, items.filter(Boolean).length) : 0;
    const controls = count(widget?.controls) + count(widget?.keyVariables) + count(widget?.interactions) + count(widget?.playerControls);
    const feedback = count(widget?.readouts) + count(widget?.successCriteria) + count(widget?.errorConsequences);
    const stages = Array.isArray(plan?.stages) ? plan.stages.filter(step => {
      const action = record(step);
      return action?.operation && action.feedback;
    }).length : 0;
    const evidence = Boolean(widget?.expectedOutput || task?.expectedOutput || feedback || stages
      || (widget?.visualizationType && count(widget.objects)) || (widget?.diagramType && count(widget.nodes)));
    const operation = Boolean(controls || stages || count(task?.steps) || count(widget?.steps));
    if (!evidence || !operation) continue;
    const score = (controls > 0 && feedback > 0 ? 8 : 0) + Math.min(3, stages) * 2 + Math.min(3, controls) + feedback;
    if (selected < 0 || score > best) { selected = index; best = score; }
  }
  return selected;
}

/** Reuse the already authored lecture without an extra model call. Source
 * responses retain the original widget; this projection never invents its
 * results or interprets executor configuration as student-facing facts. */
export function projectInteractivePageToLecture<T extends object>(input: T, demo = false): { page: T; diagnostic?: string } {
  const source = input as Record<string, unknown>;
  if (source.type !== 'interactive') return { page: input };
  const page: Record<string, unknown> = { ...source, type: 'slide' };
  for (const key of ['widgetType', 'widgetOutline', 'interactiveConfig', 'interactionPlan', 'learningTask', 'responseInputs', 'widgetOutlineResponseInputs']) delete page[key];
  if (demo) {
    delete page.interactiveGenerationPolicy;
    // Some instrument pages use their labeled readings as the visible material.
    const readouts = record(source.widgetOutline)?.readouts;
    if (!(Array.isArray(page.displayGroups) && page.displayGroups.length) && !(Array.isArray(page.keyPoints) && page.keyPoints.length) && Array.isArray(readouts)) {
      page.keyPoints = readouts.filter((entry): entry is string => typeof entry === 'string' && Boolean(entry.trim()));
    }
  }
  if (page.detailKind === 'interactive-practice') page.detailKind = 'knowledge-explanation';
  if (Array.isArray(page.teachingToolPlan)) page.teachingToolPlan = page.teachingToolPlan.filter((plan) => record(plan)?.tool !== 'interactive-widget');
  if (Array.isArray(page.resourceTypes)) page.resourceTypes = [...new Set(['ppt', ...page.resourceTypes.filter((type) => !['interactive-demo', 'code-interactive'].includes(String(type)))])];
  const brief = record(page.teachingBrief);
  if (brief) {
    const next = { ...brief };
    for (const key of ['interactionPlan', 'interactivePolicy', 'pageTask']) delete next[key];
    page.teachingBrief = next;
  }
  const planned = record(page.plannedTiming);
  if (planned) {
    const next: Record<string, unknown> = { ...planned, learnerActivitySec: 0,
      ...(typeof planned.narrationSec === 'number' && typeof planned.learnerActivitySec === 'number'
        ? { narrationSec: planned.narrationSec + planned.learnerActivitySec } : {}) };
    delete next.completionPolicy;
    page.plannedTiming = next;
  }
  const timing = record(page.timingPlan);
  if (timing) {
    const next: Record<string, unknown> = { ...timing, pageKind: 'slide', operationSec: 0, studentActivitySec: 0,
      ...(typeof timing.narrationSec === 'number' && typeof timing.studentActivitySec === 'number'
        ? { narrationSec: timing.narrationSec + timing.studentActivitySec } : {}),
      ...(typeof timing.targetDurationSec === 'number' && typeof timing.studentActivitySec === 'number'
        ? { targetDurationSec: timing.targetDurationSec + timing.studentActivitySec } : {}) };
    for (const key of ['recommendedStudentActivitySec', 'taskComplexity', 'taskFitsBudget']) delete next[key];
    page.timingPlan = next;
  }
  const diagnostic = demo ? `${page.title || '页面'}：演示模式采用 PPT 讲授。` : `${typeof page.title === 'string' ? page.title : '页面'}：未开启深度交互，已保留现有正文、案例与显示材料并转为讲授页；已移除操作提交与完成门槛，未补造操作结果。`;
  return { page: page as T, diagnostic };
}

export function applyInteractionModeToOutlines(outlines: readonly SceneOutline[], requirements: SelectionContext,
  freshProposals = false): SceneOutline[] {
  if (freshProposals && usesSubjectExperience(requirements.generationPolicyVersion)) {
    outlines = outlines.map(outline => {
      const { page, diagnostic } = projectSubjectExperience(outline, requirements);
      return diagnostic ? { ...page, qualityDiagnostics: [...new Set([...(page.qualityDiagnostics ?? []), diagnostic])] } : page;
    });
  }
  const demo = requirements.demoInteractionPolicy === 'single-best-page-v1';
  if (!demo && !isLectureOnlyMode(requirements)) return [...outlines];
  const selected = demo && resolveCourseGenerationMode(requirements) === 'deep-interaction' ? bestDemoInteraction(outlines) : -1;
  return outlines.map((outline, index) => {
    if (index === selected) return outline;
    const { page, diagnostic } = projectInteractivePageToLecture(outline, demo);
    return diagnostic ? { ...page, qualityDiagnostics: [...new Set([...(page.qualityDiagnostics ?? []), diagnostic])] } : page;
  });
}
