/** Shared by planning and saved-manuscript authoring for newly pinned jobs. */
export const TEACHING_ANIMATION_NARRATION_GUIDANCE = `独立教学动画资源：
动画是依据本页重难点创设的新资源，白板区域只是播放容器。先确定学生需要观察的真实对象、条件或关系，以及哪一种可见变化能帮助理解，再设计连续场景。编写讲稿时就围绕“当前观察什么、发生什么变化、变化说明什么”形成连贯推理，不先写知识列表再把短句塞进画面。不要把固定示范区、支持区、独立区或左右分栏写入讲稿来限制后续创设；空间术语只用于教学对象本身必要的真实空间关系。可以放大实际特征、改变状态、展示数据如何形成结构、显现因果过程或对照变化前后；不得统一套用分栏、图标卡片分类和装饰性移动。
讲稿需要清楚说明观察对象与已知条件、为什么发生变化、变化中应关注什么、如何得到结论，最后自然返回PPT。程序执行和因果过程按真实顺序说明前提、条件检查、实际操作与结果，不能先把操作讲成已经发生，再补述它本应先满足的条件；前提尚未成立时也不能把依赖结果讲成正在发生。每次聚焦当前变化及其必要条件，已完成状态只在支持下一步判断时保留，不把多轮状态重新堆成知识清单。保留原教材的事实、边界与教学顺序。不要为了动画虚构特征、数据或关系，不要增加第二套解说。后续动画严格绑定已经保存的讲稿。
仅对确有过程展示价值的重难点采用动画；目录、目标清单、普通知识罗列与已有总结不触发。公式、代码和抽象关系应选能说明本内容推演的视觉表达，不强制把一切拟物化。`;


/** Policies are persisted on each authoring request; a new default must not
 * silently rewrite a saved course, narration prompt or action checkpoint. */
export type TeachingAnimationPolicy = 'teaching-animation-v1' | 'teaching-animation-v2' | 'teaching-animation-v3' | 'teaching-animation-v4' | 'teaching-animation-v5' | 'teaching-animation-v6';
export const isTeachingAnimationPolicy = (value: unknown): value is TeachingAnimationPolicy =>
  value === 'teaching-animation-v1' || value === 'teaching-animation-v2' || value === 'teaching-animation-v3' || value === 'teaching-animation-v4' || value === 'teaching-animation-v5' || value === 'teaching-animation-v6';

/** Used only when creating a request; saved requests keep their own pin. */
export const CURRENT_TEACHING_ANIMATION_POLICY: TeachingAnimationPolicy = 'teaching-animation-v5';
export const SINGLE_PASS_TEACHING_ANIMATION_POLICY: TeachingAnimationPolicy = 'teaching-animation-v6';
/** Fixed only on fresh requests; absence preserves every saved authoring contract. */
export const PLANNED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION = 'planned-first-pass-v1' as const;
export const STRUCTURED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION = 'planned-first-pass-v2' as const;
/** Explicit experiments only; the accepted new-request selector stays on v2. */
export const IMMUTABLE_CUE_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION = 'planned-first-pass-v3' as const;
export const PLANNED_PPT_ROUTING_TEACHING_ANIMATION_AUTHORING_VERSION = 'planned-ppt-routing-v1' as const;
export type TeachingAnimationAuthoringVersion = typeof PLANNED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION
  | typeof STRUCTURED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION
  | typeof IMMUTABLE_CUE_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION
  | typeof PLANNED_PPT_ROUTING_TEACHING_ANIMATION_AUTHORING_VERSION;
export const isStructuredFirstPassTeachingAnimationAuthoringVersion = (value: unknown): value is
  typeof STRUCTURED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION | typeof IMMUTABLE_CUE_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION =>
  value === STRUCTURED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION || value === IMMUTABLE_CUE_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION;
export const isFirstPassTeachingAnimationAuthoringVersion = (value: unknown): value is
  typeof PLANNED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION | typeof STRUCTURED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION
    | typeof IMMUTABLE_CUE_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION =>
  value === PLANNED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION || isStructuredFirstPassTeachingAnimationAuthoringVersion(value);
export const isTeachingAnimationAuthoringVersion = (value: unknown): value is TeachingAnimationAuthoringVersion =>
  isFirstPassTeachingAnimationAuthoringVersion(value) || value === PLANNED_PPT_ROUTING_TEACHING_ANIMATION_AUTHORING_VERSION;
/** Route already planned PPT pages safely; the full authoring contract uses
 * the same accepted v6 policy gate and never gains a separate default. */
export function teachingAnimationAuthoringVersionForNewRequest(policy: TeachingAnimationPolicy): TeachingAnimationAuthoringVersion {
  return policy === SINGLE_PASS_TEACHING_ANIMATION_POLICY
    ? STRUCTURED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION : PLANNED_PPT_ROUTING_TEACHING_ANIMATION_AUTHORING_VERSION;
}
/** Call only when pinning a NEW request. Passing the release gate explicitly
 * prevents a deploy from silently changing saved request identities. */
export function teachingAnimationPolicyForNewRequest(singlePassQualityAccepted = false): TeachingAnimationPolicy {
  return singlePassQualityAccepted ? SINGLE_PASS_TEACHING_ANIMATION_POLICY : CURRENT_TEACHING_ANIMATION_POLICY;
}

export const TEACHING_HTML_ANIMATION_NARRATION_GUIDANCE = `${TEACHING_ANIMATION_NARRATION_GUIDANCE}
HTML教学动画v2：后续场景由适合本内容的HTML、专业公式、代码与局部SVG构成，不预设固定画布坐标、卡片或分类模板。讲稿按真正发生的教学事件把前提、当前操作及结果说清楚；每次条件检查、分支选择、一次状态更新、索引递增、沿真实返回路径回到条件、条件不成立后的退出，分别在实际发生时解释。尤其不能把一轮或多轮循环的条件、读取、判断、累加、递增和返回压成一句概述，也不能先宣布结果再补述操作。算式变换说明使用的条件与变换依据；代码区分当前执行行、数据对象身份和变化后的值。用自然口语提供可准确绑定的短语，避免只用含糊的“这一步”串联多项操作。不要逐句摘抄板书，也不新增一套动画配音。`;

export const TEACHING_AUTHORED_ANIMATION_NARRATION_GUIDANCE = `${TEACHING_HTML_ANIMATION_NARRATION_GUIDANCE}
教学动作编排v3：先判断本页是否需要补充重难点推演，再按实际教学内容选择元素、动作和发生时机。没有动画是合法默认；普通文字按讲解自然出现即可，不要求每句、每拍或每个对象都运动，也不要求复制、代入或拟物。文字、词组或token需要逐个出现时，由作者按真实语义划分对象和解释时机，宿主不机械逐字拆分。对象描线、箭头、重点突出、短促出现、移动、旋转和沿真实路径展示仅在有明确教学目的时使用；不能为了动作配额改写讲解。尊重已确定的教学工具计划，已计划留在PPT的页面不另开动画；目录和已有总结直接使用PPT，讲解完成后返回PPT。`;

export const TEACHING_DESIGNED_ANIMATION_NARRATION_GUIDANCE = `${TEACHING_AUTHORED_ANIMATION_NARRATION_GUIDANCE}
视觉证据教学编排v4：从本页完整教学目的与真实来源确定学生需要看见的对象、可观察特征、关系和变化依据，再写连贯讲解。讲稿应说明当前对象是什么、观察哪里、前后状态为什么不同、据此能得出什么；实际提到的必要观察与推理不能被另一段更窄的文字总结替代。具体对象和抽象关系都选择足以解释当前问题的表达，不预设画面模板、主体外形或动作数量。视觉证据是否完整与元素是否运动分别判断：普通文字自然出现，动作仅服务确有价值的变化；保留事实、条件、实际事件顺序及已有PPT教学分工，不为画面新增依据或第二套解说。`;

export const teachingAnimationNarrationGuidance = (policy: unknown): string =>
  policy === 'teaching-animation-v4' || policy === 'teaching-animation-v5' || policy === 'teaching-animation-v6' ? TEACHING_DESIGNED_ANIMATION_NARRATION_GUIDANCE
    : policy === 'teaching-animation-v3' ? TEACHING_AUTHORED_ANIMATION_NARRATION_GUIDANCE
    : policy === 'teaching-animation-v2' ? TEACHING_HTML_ANIMATION_NARRATION_GUIDANCE : TEACHING_ANIMATION_NARRATION_GUIDANCE;
