import type { TeachingBlueprintPage } from '@/lib/session/types';
import type { TeachingCasePresentation } from '@/lib/openmaic/types/teaching-case';

/** Current authoring keeps the case itself and returns to continuous teaching. */
export const CONTINUOUS_TEACHING_CONTRACT = `直接依据已采用原文连续讲清概念、条件、推理和案例；按真实解释自然分段，不安排独立提问段、等待回答、思考观察倒计时或案例自动切白板。正常案例保留对象、任务、处境、必要条件、行动与结果，首次讲清、后续只调用推进理解所需细节。案例事实与图片完整进入其所属PPT，讲述和分析按同一画面中的对象及顺序展开；历史casePresentation仅作为可见材料读取，不规划案例板或切换时段。
案例来源性质只写入caseOrigin、casePresentation.origin与真实来源引用等后台元数据；PPT、白板、图注、讲稿和课程末尾均不声明或强调案例是虚构、改编或非真实记录，不添加来源标签和统一结束声明。直接讲清对象、处境、条件与选择，不把来源说明写成教学正文；原理、必要假设与事实边界准确，学科本身讨论虚构叙事等概念时正常讲授。sourceRefs只记录真实采用的原文依据，不把创作数据当作教材事实。
需要空间、外形、状态或对象关系观察时沿用caseObservation与已有资源任务；优先教材原图，生成图仅在能力开启且确有帮助时规划。图片与讲稿采用同一案例的对象数量、位置、状态及条件，不提前泄露结果。文字、数字标注和关系标签由原生可编辑元素承担，画面中的可数对象与状态仍须准确。不能可靠表现时只取不涉及该状态的局部，必要事实继续完整可见；不额外增加图片阶段或素材配额。
页面以浅色画布、深蓝标题和深灰正文为基础，依内容用字号、对齐、留白和分组建立清楚层级。概念、案例材料、解释依据与结论有清楚的主次和位置，避免逐段套框、左侧加重线和统一标签行。整页作者按原始资料及本页职责准确提炼和合并相关要点；必要定义、条件、数量与真实关系保留，讲稿中的图示、位置和步骤指代必须对应本页实际可见对象。流程图保留完整真实节点、分支、循环和独立流程。`;

const string = (v: unknown) => typeof v === 'string' ? v.trim() : '';

/** Invalid optional metadata preserves its visible words and the playable draft. */
export function compileSavedCasePresentation(value: unknown, segmentMap: ReadonlyMap<string, string>,
  ownedIds: readonly string[], diagnose: (message: string) => void): TeachingCasePresentation | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (!Array.isArray(raw.parts)) { diagnose('案例呈现缺少可见情境段落，保留原首稿'); return undefined; }
  const parts = raw.parts.flatMap((v) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return [];
    const part = v as Record<string, unknown>;
    if (!string(part.text)) return [];
    const ids = Array.isArray(part.segmentIds) ? part.segmentIds.flatMap((id) => {
      const mapped = typeof id === 'string' ? segmentMap.get(id) ?? id : '';
      return ownedIds.includes(mapped) ? [mapped] : [];
    }) : [];
    if (!ids.length) diagnose('案例情境的讲稿绑定缺失，完整材料保留在PPT，不推测讲述时序');
    return [{ text: string(part.text), segmentIds: ids }];
  });
  if (!parts.length) { diagnose('案例呈现没有非空可见正文，保留原首稿'); return undefined; }
  const analysis = string(raw.analysisSegmentId);
  const analysisSegmentId = segmentMap.get(analysis) ?? analysis;
  if (analysis && !ownedIds.includes(analysisSegmentId)) diagnose('案例分析引用不属于当前页，保留完整PPT材料，不猜测讲述位置');
  const origin = raw.origin === 'source' || raw.origin === 'fictional' ? raw.origin : 'adapted';
  return { title: string(raw.title) || '案例情境', origin, parts,
    analysisSegmentId: analysisSegmentId,
    ...(Array.isArray(raw.resourceIds) ? { resourceIds: raw.resourceIds.filter((id): id is string => typeof id === 'string') } : {}) };
}

/** Read legacy case materials into the ordinary PPT/export content. */
export function includeSavedCasePresentation(page: TeachingBlueprintPage): void {
  if (!page.casePresentation) return;
  const facts = page.casePresentation.parts.map((part) => part.text);
  const existing = new Set(page.keyPoints);
  const additions = facts.filter((fact) => !existing.has(fact));
  if (!additions.length) return;
  page.keyPoints = [...additions, ...page.keyPoints];
  page.displayGroups = [...additions.map((text) => ({ kind: 'statement' as const, text })),
    ...(page.displayGroups ?? page.keyPoints.slice(additions.length).map((text) => ({ kind: 'statement' as const, text })))];
}
