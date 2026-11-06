import { compileTeachingAnimationHtmlScene } from './html-scene';

const record = (value: unknown): Record<string, unknown> | undefined => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : undefined;
const groupedEffects = new Set(['appear', 'fade', 'pop', 'highlight', 'draw']);
// Match the executable resource's existing limits, including the expanded
// count. Grouping is only shorthand and cannot buy a larger action budget.
const maximumActions = 160;

/** Project an explicitly authored event once, without cross-table matching.
 * Keep invalid input, including its events field, intact so the outer compiler
 * can diagnose it rather than accept a partial projection. The ordinary beat
 * and visual-design parsers still own executable and evidence semantics.
 */
export function expandTeachingAnimationEvents(resource: Record<string, unknown>): Record<string, unknown> {
  if (!Object.hasOwn(resource, 'events')) return resource;
  // These are the current visual-design parser's moment/subject/text limits.
  const text = (value: unknown, limit: number): value is string => typeof value === 'string'
    && Boolean(value.trim()) && value.length <= limit;
  const events = resource.events, design = record(resource.visualDesign);
  if (!Array.isArray(events) || !events.length || events.length > 40 || Object.hasOwn(resource, 'beats') || !design
    || Object.hasOwn(design, 'moments') && (!Array.isArray(design.moments) || design.moments.length !== 0)
    || !Array.isArray(design.subjects) || !design.subjects.length || design.subjects.length > 80) return resource;
  const subjectIds = new Set<string>();
  for (const value of design.subjects) {
    const subject = record(value);
    if (!subject || !text(subject.id, 100) || subjectIds.has(subject.id)) return resource;
    subjectIds.add(subject.id);
  }
  const eventIds = new Set<string>(), beats: Record<string, unknown>[] = [], moments: Record<string, unknown>[] = [];
  for (const value of events) {
    const event = record(value), evidence = record(event?.evidence);
    if (!event || !text(event.id, 200) || eventIds.has(event.id) || !evidence
      || Object.keys(evidence).some((key) => !['subjectIds', 'observe', 'infer'].includes(key))
      || !Array.isArray(evidence.subjectIds) || !evidence.subjectIds.length || evidence.subjectIds.length > 80
      || !text(evidence.observe, 3000) || !text(evidence.infer, 3000)) return resource;
    const references = new Set<string>();
    for (const id of evidence.subjectIds) {
      if (!text(id, 300) || !subjectIds.has(id) || references.has(id)) return resource;
      references.add(id);
    }
    eventIds.add(event.id);
    // Omission explicitly chooses the same authored observation/justification
    // for the player's internal labels. Never replace a supplied invalid field.
    if (!Object.hasOwn(event, 'goal') && evidence.observe.length > 500) return resource;
    const beat: Record<string, unknown> = { ...event, ...(!Object.hasOwn(event, 'goal') ? { goal: evidence.observe } : {}),
      ...(!Object.hasOwn(event, 'explanation') ? { explanation: evidence.infer } : {}) };
    delete beat.evidence;
    beats.push(beat);
    moments.push({ beatId: event.id, subjectIds: [...references], observe: evidence.observe, infer: evidence.infer });
  }
  const expanded: Record<string, unknown> = { ...resource, beats, visualDesign: { ...design, moments } };
  delete expanded.events;
  return expanded;
}

/** An explicit current-event visibility set never inherits its predecessor.
 * Call after persistent stateChanges have become complete states. This only
 * projects author-owned visibility: it cannot decide which facts are temporary
 * or repair an operation that the author executes before its prerequisite.
 */
export function expandTeachingAnimationTransientStates(value: unknown): { resource: unknown; issues: string[] } {
  const raw = record(value);
  if (!raw) return { resource: value, issues: [] };
  const declared = Object.hasOwn(raw, 'transientNodeIds');
  const perBeat = Array.isArray(raw.beats) && raw.beats.some((value) => {
    const beat = record(value);
    return beat && Object.hasOwn(beat, 'transientStates');
  });
  const fail = (message: string) => ({ resource: value, issues: [`临时事件状态无法展开：${message}；已保留完整原资源，未推测教学语义`] });
  if (Object.hasOwn(raw, 'transientStates')) return fail('transientStates只能放在每个明确节拍中，不能作为资源级状态');
  if (!declared && !perBeat) return { resource: value, issues: [] };
  if (!declared) return fail('节拍包含transientStates，却未声明资源的transientNodeIds');
  if (!Array.isArray(raw.transientNodeIds) || raw.transientNodeIds.length > 160)
    return fail('transientNodeIds必须为最多160个真实data-node组成的数组');
  if (!Array.isArray(raw.beats) || !raw.beats.length || raw.beats.length > 40)
    return fail('必须提供1至40个完整教学节拍，不能通过临时状态扩大执行上限');
  const scene = compileTeachingAnimationHtmlScene(raw.scene);
  if (!scene) return fail('无法取得可执行场景的真实data-node目录');
  const nodes = new Set(scene.nodeIds), transient = new Set<string>();
  for (const id of raw.transientNodeIds) {
    if (typeof id !== 'string' || !id.trim() || id.length > 100 || !nodes.has(id) || transient.has(id))
      return fail('transientNodeIds包含空、不合规、不存在或重复的真实节点');
    transient.add(id);
  }
  const beats: Record<string, unknown>[] = [];
  for (const [index, value] of raw.beats.entries()) {
    const beat = record(value), label = `节拍“${typeof beat?.id === 'string' ? beat.id : index + 1}”`;
    if (!beat || !Object.hasOwn(beat, 'transientStates') || !Array.isArray(beat.transientStates) || beat.transientStates.length > 160)
      return fail(`${label}必须显式给出最多160项的完整transientStates数组，空集合请写[]`);
    if (!Array.isArray(beat.states) || beat.states.length > 160 || beat.stateChanges !== undefined)
      return fail(`${label}必须先取得完整持久states，不能跳过或覆盖stateChanges展开`);
    const persistent = new Set<string>();
    for (const value of beat.states) {
      const state = record(value), id = state?.nodeId;
      if (!state || typeof id !== 'string' || !nodes.has(id) || persistent.has(id))
        return fail(`${label}的持久states包含不合规、不存在或重复节点`);
      if (transient.has(id)) return fail(`${label}的节点“${id}”同时受持久states与transientNodeIds控制`);
      persistent.add(id);
    }
    const current = new Set<string>();
    for (const id of beat.transientStates) {
      if (typeof id !== 'string' || !transient.has(id) || current.has(id))
        return fail(`${label}的transientStates包含未声明、不合规或重复节点`);
      current.add(id);
    }
    if (beat.states.length + current.size > 160) return fail(`${label}合并后的完整states超过160个真实节点`);
    const expanded: Record<string, unknown> = { ...beat, states: [...beat.states, ...[...current].map((nodeId) => ({ nodeId }))] };
    delete expanded.transientStates;
    beats.push(expanded);
  }
  const expanded: Record<string, unknown> = { ...raw, beats };
  delete expanded.transientNodeIds;
  return { resource: expanded, issues: [] };
}

/** Expand only an author's explicit same-parameter, ordered target list.
 * Never infer targets, relationships, visibility or motion. The ordinary
 * resource parser still owns per-action parameters, channels and SVG checks.
 * An invalid group leaves the entire resource untouched for saved diagnostics.
 */
export function expandTeachingAnimationActionGroups(value: unknown): { resource: unknown; issues: string[] } {
  const raw = record(value);
  if (!raw || !Array.isArray(raw.beats)) return { resource: value, issues: [] };
  const hasGroup = (action: unknown) => {
    const entry = record(action);
    return Boolean(entry && Object.hasOwn(entry, 'nodeIds'));
  };
  const groupedBeats = raw.beats.filter((entry) => {
    const actions = record(entry)?.actions;
    return Array.isArray(actions) ? actions.some(hasGroup) : hasGroup(actions);
  });
  if (!groupedBeats.length) return { resource: value, issues: [] };
  const issues: string[] = [];
  if (raw.beats.length > 40) issues.push('动作分组所属资源超过40个完整教学节拍，不能通过分组扩展执行上限');
  const scene = compileTeachingAnimationHtmlScene(raw.scene);
  if (!scene) issues.push('动作分组无法取得可执行场景的真实data-node目录，原资源已保留');
  if (issues.length || !scene) return { resource: value, issues };
  const nodeIds = new Set(scene.nodeIds);
  const beats = raw.beats.map((entry, beatIndex) => {
    const beat = record(entry);
    if (!beat) return entry;
    const label = `节拍“${typeof beat.id === 'string' ? beat.id : beatIndex + 1}”`;
    if (!Array.isArray(beat.actions)) {
      if (hasGroup(beat.actions)) issues.push(`${label}的actions必须为动作数组，不能直接放置分组对象`);
      return entry;
    }
    if (!beat.actions.some(hasGroup)) return entry;
    const actions: unknown[] = [];
    for (const [actionIndex, action] of beat.actions.entries()) {
      const group = record(action);
      if (!group || !Object.hasOwn(group, 'nodeIds')) { actions.push(action); continue; }
      const position = `${label}第${actionIndex + 1}个动作分组`;
      if (Object.hasOwn(group, 'nodeId')) {
        issues.push(`${position}不能同时声明nodeId和nodeIds`); continue;
      }
      if (!Array.isArray(group.nodeIds) || !group.nodeIds.length || group.nodeIds.length > maximumActions) {
        issues.push(`${position}的nodeIds必须为包含1至${maximumActions}个真实节点的数组`); continue;
      }
      if (typeof group.effect !== 'string' || !groupedEffects.has(group.effect)) {
        issues.push(`${position}仅允许appear、fade、pop、highlight、draw；关系型动作必须逐项声明`); continue;
      }
      const targets = new Set<string>();
      let invalid = false;
      for (const nodeId of group.nodeIds) {
        if (typeof nodeId !== 'string' || !nodeId.trim() || nodeId.length > 100 || !nodeIds.has(nodeId)) {
          issues.push(`${position}引用了空、不合规或不存在的data-node`); invalid = true; break;
        }
        if (targets.has(nodeId)) {
          issues.push(`${position}的nodeIds包含重复节点“${nodeId}”`); invalid = true; break;
        }
        targets.add(nodeId);
      }
      if (invalid) continue;
      const { nodeIds: _nodeIds, ...parameters } = group;
      for (const nodeId of targets) actions.push({ ...parameters, nodeId });
    }
    if (actions.length > maximumActions) issues.push(`${label}展开后超过${maximumActions}个动作，不能通过分组扩展执行上限`);
    return { ...beat, actions };
  });
  return issues.length ? { resource: value, issues } : { resource: { ...raw, beats }, issues: [] };
}

/** Only an explicit subtree withdrawal owns its controlled descendants.
 * Ordinary hide retains its exact existing meaning; no parent is shown and
 * no teaching timing is inferred. Keep all other fields for the normal state
 * validator, including unknown fields that must remain a real diagnostic.
 */
export function expandTeachingAnimationSubtreeHides(value: unknown): { resource: unknown; issues: string[] } {
  const raw = record(value);
  if (!raw || !Array.isArray(raw.beats)) return { resource: value, issues: [] };
  const changesFor = (beat: unknown) => record(record(beat)?.stateChanges);
  if (!raw.beats.some((beat) => {
    const changes = changesFor(beat);
    return changes && Object.hasOwn(changes, 'hideSubtrees');
  })) return { resource: value, issues: [] };
  const scene = compileTeachingAnimationHtmlScene(raw.scene);
  if (!scene) return { resource: value, issues: ['显式子树收起无法取得可执行场景的真实data-node层级，原资源已保留'] };
  const nodes = new Set(scene.nodeIds), issues: string[] = [];
  const beats = raw.beats.map((entry, index) => {
    const beat = record(entry), changes = changesFor(entry);
    if (!beat || !changes || !Object.hasOwn(changes, 'hideSubtrees')) return entry;
    const label = `节拍“${typeof beat.id === 'string' ? beat.id : index + 1}”`;
    const roots = changes.hideSubtrees;
    if (!Array.isArray(roots) || roots.length > 160) {
      issues.push(`${label}的hideSubtrees必须为最多160个真实data-node根节点组成的数组`); return entry;
    }
    const seenRoots = new Set<string>();
    for (const root of roots) {
      if (typeof root !== 'string' || !root.trim() || root.length > 100 || !nodes.has(root)) {
        issues.push(`${label}的hideSubtrees包含空、不合规或不存在的data-node根节点`); return entry;
      }
      if (seenRoots.has(root)) {
        issues.push(`${label}的hideSubtrees包含重复根节点“${root}”`); return entry;
      }
      seenRoots.add(root);
    }
    const lists: Record<'show' | 'hide', string[]> = { show: [], hide: [] };
    for (const key of ['show', 'hide'] as const) {
      if (!Object.hasOwn(changes, key)) continue;
      const list = changes[key];
      if (!Array.isArray(list) || list.length > 160) {
        issues.push(`${label}的${key}必须为真实data-node数组，子树收起不能改写非法原字段`); return entry;
      }
      const ids = new Set<string>();
      for (const id of list) {
        if (typeof id !== 'string' || !nodes.has(id) || ids.has(id)) {
          issues.push(`${label}的${key}包含不存在、不合规或重复节点，子树收起不能掩盖原诊断`); return entry;
        }
        ids.add(id); lists[key].push(id);
      }
    }
    const hidden = new Set(lists.hide);
    for (const root of seenRoots) {
      hidden.add(root);
      for (const child of scene.nodeDescendants[root]) hidden.add(child);
    }
    const conflict = lists.show.find((id) => hidden.has(id));
    if (conflict) {
      issues.push(`${label}的显式子树收起与show节点“${conflict}”冲突，原资源已保留`); return entry;
    }
    const expanded: Record<string, unknown> = { ...changes, hide: [...hidden] };
    delete expanded.hideSubtrees;
    return { ...beat, stateChanges: expanded };
  });
  return issues.length ? { resource: value, issues } : { resource: { ...raw, beats }, issues: [] };
}
