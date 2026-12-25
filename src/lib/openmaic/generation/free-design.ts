/** This decision belongs to the existing authoring call. The page designer
 * owns the composition and the interaction, the player owns transport. */
export const FREE_DESIGN_SELECTION = 'free-design-v1';

export const FREE_DESIGN_PLANNING = [
  '对照教材和学生的难点，先想一幅值得学生亲手操作的画面。学生可以自己尝试什么？操作后从哪里看出变化、发现什么？若普通 PPT 图解一样清楚、只能点选答案或换文字，或没有依据把关键关系画对，就直接做讲授页。互动没有数量要求。',
  '因内容设计独特的体验。可以让学生在同一场景里自由移动、改变条件、搭建或执行并反复观察，也可以在同一对象上引导定位、分层揭示或追踪过程，允许回看。两者可自然结合。按学科保留有意义的外观、细节和空间关系。把布局、表现手法和操作方式留给页面设计。',
].join('\n');

export const FREE_DESIGN_CONTRACT = [
  '根 interactionDecision 填 selected 和具体 reason，说明比静态图解多看见什么，或为何用 PPT。选型理由仅留后台。',
  'interactive 页顶层填 widgetType（simulation|diagram|game|code|visualization3d，能力允许时也可 procedural-skill）、learningTask（一句话）、widgetOutline 和 interactionPlan。widgetOutline.designIdea 用简短的画面构想说明如何操作、观察和理解，保留必要原文、条件、初态与适用范围。直接操作的对象就能作为控件，画面本身也能呈现结果。无需统一面板。',
  'interactionPlan 为 {version:"guided-operation-v1",initialVisibleTargetIds,stages,estimatedOperationSec}。stages 每项有 id、targetIds、segmentIds、operation、feedback、completion。所有 Ids 是字符串数组。只给讲解和操作真正需要的对象指定简短 DOM id，首屏可见的放 initialVisibleTargetIds。segmentIds 引用本页活动前讲稿段落。completion 随时自主点“完成探索”继续，独立作答留在章节检测。estimatedOperationSec 是估计操作秒数，填正整数。',
  'displayGroups 留下已知条件和可独立讲授的材料。讲稿围绕对象提出观察问题，把如何尝试留给学生。后续讲解接住观察，讲清原因和必要结论，不假定学生做了某个操作。',
].join('\n');

export const FREE_DESIGN_OUTLINE = [
  'Choose an interaction only when the learner can reliably discover something a slide would miss. Otherwise teach it fully with slides. No quota.',
  'Design for the subject. Let the learner manipulate or construct something, or guide inspection of a persistent subject through meaningful, revisitable layers or stages. Reveal the relationship on the subject itself.',
  'Give widgetType, learningTask, a short widgetOutline.designIdea with the mechanism and necessary source conditions, and an interactionPlan with real targetIds, operations and feedback. Leave the composition to the designer. Completion is voluntary.',
].join(' ');

export const FREE_DESIGN_ART_DIRECTION = [
  'Design an original, inviting classroom experience for this particular subject. Choose the composition, illustration technique and interaction that make the idea come alive. Give the subject room to fill the available screen, clear visual hierarchy, bright colours, fine detail and readable labels at presentation scale.',
  'Make changes directly perceptible on the subject. Let learners investigate freely or revisit meaningful layers of the same object as appropriate. Let them discover the relationship before explaining it briefly. Avoid generic dashboards, duplicate text and slide shows.',
  'Respect the supplied facts and limits. Derive related geometry, labels and values from the same calculation and coordinate system. Check direction, scale, alignment and edge cases. Use the teaching language for all visible text.',
].join('\n');

export const FREE_DESIGN_HTML = [
  FREE_DESIGN_ART_DIRECTION,
  'Return one complete standalone HTML document with inline CSS and classic JS. No external resources, navigation or network access. Use responsive layout and touch-friendly controls. Keep the first view useful, including in a wide, short classroom frame.',
  'Use the exact interactionPlan targetIds as real DOM ids. Keep initialVisibleTargetIds visible on load. Place and style exactly one <button type="button" data-activity-reset>重置</button> and one <button type="button" data-activity-complete>完成探索</button>, always enabled. Translate labels if needed. The player handles both buttons and all messaging.',
  'The player supplies window.maic. At the end of body call window.maic.mount(initial, render) once with a small JSON object of all mutable learning state and your function render(state). It runs immediately and after every change. Redraw the entire view including inputs from state without side effects. Wire events once. On learner input call window.maic.set({key: value}) for changed initial keys. Read window.maic.state without mutation. Optional third argument to mount is a function to stop motion before reset or restore. Do not implement the player API or message listeners.',
].join('\n');

type Fields = Record<string, unknown>;
const text = (item: unknown) => typeof item === 'string' && item.trim();
const fields = (item: unknown) => item && typeof item === 'object' ? item as Fields : {};

/** Screen only unambiguous omissions. A small number of controls says
 * nothing about the richness of the model or the detail under inspection. */
export function freeDesignGap(page: Fields): string | undefined {
  const widget = fields(page.widgetOutline);
  if (widget.stateModel === 'finite-choices-v1') return '只有预填结果';
  if (!text(widget.designIdea)) return '缺少可实现的画面构想';
  const stages = fields(page.interactionPlan).stages;
  if (!Array.isArray(stages) || !stages.some(item => {
    const { operation, feedback, targetIds } = fields(item);
    return text(operation) && text(feedback) && Array.isArray(targetIds) && targetIds.some(text);
  })) return '缺少操作对象或可观察的反馈';
}
