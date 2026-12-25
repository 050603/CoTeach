import { isSingleSlotSelection } from './single-slot-selection';

/** Shared by fresh deep-interaction plans. Selection happens inside the
 * existing authoring call, before any per-page HTML request. */
export const EXPERIENCE_SELECTION = 'subject-experience-v1';

export const EXPERIENCE_PLANNING = [
  '先按原文、教师目标和已有时间预算判断每个难点该怎么教。默认用 PPT。只有能可靠画出或执行教学对象，并且学生操作带来的证据值得单独占一页时才选 interactive。没有名额要求，整节可以零互动。',
  '先想象遮住解释和数值面板，学生通过操作在主体上还能看见什么、能据此理解什么？若仅换答案、数字、文案、选项颜色或图片，拖放只替代单选，或一张并排图表已能同样清楚地说明，就直接写完整的 slide。资料不支持推演、画不清关键关系、只能靠长说明补救时也用 slide。不要先做互动再筛选。',
  '探究式 explore 让学生操纵同一对象或工作环境，改变视野、条件、构造或可执行输入，连续看到真实后果，保留上下文再试。引导观察 guided 适合空间、结构和过程，在同一主体上逐层定位、剥离、追踪或对齐比较，可回看。有限按钮、预设或分步都可以，前提是每次操作揭示可指认的新关系。两种可以衔接，不能为配对拆页或重复同一内容。',
  '保留学科真实形态、方向、比例关系和有教学意义的细节。可以设计观察位置、视距或高亮等界面操作，不能借此捏造学科数据、机制或结论。原文、程序和材料本身也可以是操作对象，变化应直接落在对应证据上。',
].join('\n');

export const EXPERIENCE_SCHEMA = 'widgetOutline.experience = {mode: "explore" | "guided", subject, effect: "view" | "structure" | "process" | "path" | "construction" | "execution", before, after, insight}';

export const EXPERIENCE_OUTLINE = [
  'Default to complete slides. Choose an interactive page only for a source-supported experience worth the time to build. Imagine hiding captions and numeric readouts. The learner must still see evidence in the subject itself that a static comparison would lose.',
  'Explore by manipulating a persistent model, constructing or executing. Guide observation by letting learners revisit meaningful layers, locations, aligned differences or stages of the same subject. Both may coexist, neither is required. Use slides for text reveals, result selectors, ordinary comparisons, or unreliable visuals.',
  'Decide before narration. Specify ' + EXPERIENCE_SCHEMA + '. Use concrete short descriptions of the same subject before and after an operation and the inference visible there. Supply widgetType, learningTask, widgetOutline.designIdea, controls with stable ids, readouts, interactionPlan with targetIds, operation and feedback. Keep the adopted facts in the page material. Never require a quiz to proceed.',
].join(' ');

export const EXPERIENCE_RENDERING = [
  'Treat widgetOutline.experience as the visual brief. Make the actual subject the largest working area. Render its recognizable parts, depth, materials or boundaries at useful scale. A learner hiding the explanation must still see the planned distinction directly on that subject.',
  'For explore, maintain a coherent scene or workspace across edits. Manipulate the subject with continuous, local feedback where appropriate. Derive the view and all consequences from one state. Preserve spatial references as scale or focus changes. Presets are optional starting points.',
  'For guided, keep a stable frame of reference. Let the learner revisit layers or steps. Show the exact boundary, path, transformation or evidence in context, with a focused detail or aligned comparison when helpful. Never substitute a slide carousel, button color or a text panel.',
  'Use animation only for a real process. Support pause or inspection and reduced motion. Place controls near their effects, keep the subject visible while editing, and make the whole intended target operable by touch and keyboard. Prevent decorative children from stealing pointer hits. Keep labels clear across states. Keep explanations short and secondary.',
].join('\n');

type Fields = Record<string, unknown>;
const fields = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};
const entries = (value: unknown) => Array.isArray(value) ? value.map(fields) : [];
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const effects = new Set(['view', 'structure', 'process', 'path', 'construction', 'execution']);

/** A proposal is not proof of visual quality. Reject missing or contradictory
 * plans cheaply. Actual rendering and controls are checked independently. */
export function experienceGap(page: Fields): string | undefined {
  const widget = fields(page.widgetOutline);
  const plan = fields(widget.experience);
  if (widget.stateModel === 'finite-choices-v1' || isSingleSlotSelection(widget)) return '仅切换预先列出的结果';
  if (plan.mode !== 'explore' && plan.mode !== 'guided') return '未说明是动手探究还是引导观察';
  if (!effects.has(text(plan.effect)) || !text(plan.subject) || !text(plan.insight)) return '未说明主体上可直接观察的关系';
  const before = text(plan.before), after = text(plan.after);
  if (!before || !after || before.replace(/\s/g, '') === after.replace(/\s/g, '')) return '缺少可辨别的前后画面差异';
  const controls = [...entries(widget.controls), ...entries(widget.directManipulationTargets)]
    .filter(item => text(item.id) && !['reset', 'complete'].includes(text(item.type)));
  if (!controls.length || !entries(fields(page.interactionPlan).stages).some(stage =>
    text(stage.operation) && text(stage.feedback) && Array.isArray(stage.targetIds) && stage.targetIds.some(text))) {
    return '没有可执行的操作和对应反馈';
  }
  // A bounded set of steps can be a useful inspection of a stable object.
  // Do not accept a single preset selector as a constructive experiment.
  if (plan.mode === 'explore' && controls.every(c => !c.multiple && !c.editable
    && /^(select|radio|preset|tab|next|previous|step)$/i.test(text(c.type)))) return '只选择给定状态，未设计可探究的操作';
  return undefined;
}
