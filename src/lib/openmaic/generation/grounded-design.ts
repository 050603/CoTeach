// Pin compiler behavior independently of creative direction. Both versions
// share the same planning and HTML prompts and require no extra model calls.
export const GROUNDED_SELECTION = 'verified-free-design-v1';

type Fields = Record<string, unknown>;
const object = (value: unknown): Fields | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : undefined;

/** Expand the spoken draft's single focus into the existing player protocol
 * before page compilation. Never discard explicitly authored extra targets. */
export function expandEntryFocus(page: Fields): Fields {
  const plan = object(page.interactionPlan);
  if (!plan || typeof plan.focusId !== 'string' || !plan.focusId.trim() || !Array.isArray(plan.stages)) return page;
  const { focusId, ...rest } = plan;
  const id = focusId.trim();
  const targets = (ids: unknown) => Array.isArray(ids) && ids.length ? ids : [id];
  return { ...page, interactionPlan: {
    ...rest,
    initialVisibleTargetIds: [...new Set([id, ...targets(plan.initialVisibleTargetIds)])],
    stages: plan.stages.map(value => {
      const stage = object(value);
      return stage ? { ...stage, targetIds: targets(stage.targetIds) } : value;
    }),
  } };
}

/** Only downgrade unequivocal disclosures. Unknown feedback, a subject
 * transformation or one real inspection stage preserves the proposal. */
export function onlyRevealsText(page: Fields) {
  const stages = object(page.interactionPlan)?.stages;
  return Array.isArray(stages) && stages.length > 0 && stages.every(value => {
    const stage = object(value);
    return typeof stage?.feedback === 'string' && typeof stage.operation === 'string'
      && /^(?:点击|点按|选择|切换|翻页|下一步|click\b|select\b|next\b)/iu.test(stage.operation.trim())
      && /^(?:(?:仅|只)?(?:显示|呈现|切换|展开|揭晓|弹出)(?:对应的?|相关的?|下一条|下一段)?(?:文字|说明|文本|释义|解释|答案|解析|提示语)|(?:show|display|reveal)s? (?:the )?(?:answer|explanation|text|definition))[。.！!]?$/iu.test(stage.feedback.trim());
  });
}
