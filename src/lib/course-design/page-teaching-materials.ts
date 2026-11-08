import type { PageDisplayGroup } from '@openmaic/generation';
import type { TeachingBlueprint } from '@/lib/session/types';
import { normalizePageDisplayGroups, projectPageDisplayGroups, recoverPageDisplayGroups } from './page-display-groups';

type RecordValue = Record<string, unknown>;
type Origin = 'source' | 'adapted' | 'fictional';
type Material = { id: string; origin: Origin; sourceRefs: string[]; displayGroups: PageDisplayGroup[] };

export interface PageTeachingMaterialOptions {
  diagnose: (message: string) => void;
  /** Exact original passages actually sent in this request, keyed by accepted source ID. */
  sourceTexts: ReadonlyMap<string, string>;
}

const record = (value: unknown): RecordValue | undefined => value !== null && typeof value === 'object'
  && !Array.isArray(value) ? value as RecordValue : undefined;
const ids = (value: unknown): string[] => Array.isArray(value)
  ? [...new Set(value.filter((id): id is string => typeof id === 'string' && Boolean(id.trim())).map((id) => id.trim()))] : [];
const canonical = (value: unknown): string => JSON.stringify(value, (_key, item) => record(item)
  ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
// Only layout whitespace and terminal sentence punctuation can differ. Whole
// sentences, not a bag of words or a substring, preserve subjects and conditions.
const factText = (value: string): string => value
  .replace(/(?<=[\p{Script=Han}，。；、：！？])\s+(?=[\p{Script=Han}，。；、：！？])/gu, '')
  .replace(/\s+/gu, ' ').trim().replace(/[。！？!?]+$/u, '');
function hasOriginalFacts(material: Material, sourceTexts: ReadonlyMap<string, string>): boolean {
  const originals = material.sourceRefs.flatMap((id) => {
    const original = sourceTexts.get(id);
    return original ? [original, ...original.split(/(?<=[。！？!?])/u)].map(factText).filter(Boolean) : [];
  });
  return projectPageDisplayGroups(material.displayGroups).every((fact) => originals.includes(factText(fact)));
}

/** Pure source38 compilation: adopted material is visible on the same page as
 * its analysis. Invalid identities remain diagnostic; never rewrite speech or
 * invent material. The persisted original response retains all raw declarations. */
export function normalizePageTeachingMaterials(page: RecordValue, options: PageTeachingMaterialOptions): RecordValue {
  const { diagnose, sourceTexts } = options;
  if (page.teachingMaterials === undefined && (!Array.isArray(page.segments)
    || !page.segments.some((segment) => record(segment)?.materialIds !== undefined))) return page;
  if (page.teachingMaterials !== undefined && !Array.isArray(page.teachingMaterials)) {
    diagnose('teachingMaterials 不是数组；保留讲稿与原始声明，不补造可见材料');
  }
  const materials = new Map<string, Material>();
  const declarations = new Map<string, string>();
  const conflicts = new Set<string>();
  for (const value of Array.isArray(page.teachingMaterials) ? page.teachingMaterials : []) {
    const raw = record(value), id = typeof raw?.id === 'string' ? raw.id.trim() : '';
    if (!raw || !id) { diagnose('教学材料缺少有效 ID；保留原稿，不补造引用'); continue; }
    const declaration = canonical(raw);
    if (declarations.has(id) && declarations.get(id) !== declaration) {
      conflicts.add(id);
      materials.delete(id);
      diagnose(`教学材料 ${id} 重复且内容冲突；不选择任一版本，不补造可见材料`);
      continue;
    }
    declarations.set(id, declaration);
    if (conflicts.has(id) || materials.has(id)) continue;
    let displayGroups: PageDisplayGroup[] | undefined;
    try { displayGroups = normalizePageDisplayGroups(raw.displayGroups); } catch { /* Diagnostic below. */ }
    if (!displayGroups?.length) {
      diagnose(`教学材料 ${id} 缺少有效 displayGroups；保留讲稿，不从讲稿反造材料`);
      continue;
    }
    let origin: Origin = raw.origin === 'source' || raw.origin === 'fictional' ? raw.origin : 'adapted';
    if (!['source', 'adapted', 'fictional'].includes(String(raw.origin))) {
      diagnose(`教学材料 ${id} 来源性质未明确；仅在后台按 adapted 保留，不向学生添加标签`);
    }
    const material: Material = { id, origin, sourceRefs: ids(raw.sourceRefs), displayGroups };
    if (origin === 'source' && !hasOriginalFacts(material, sourceTexts)) {
      origin = 'adapted';
      diagnose(`教学材料 ${id} 的完整可见事实无法在所引原文逐句核对；内部归为 adapted，保留文字与真实来源引用`);
    }
    materials.set(id, { ...material, origin });
  }
  const adopted = new Map<string, Material>();
  const teachingMaterials = Array.isArray(page.teachingMaterials) ? page.teachingMaterials.map((value) => {
    const raw = record(value), id = typeof raw?.id === 'string' ? raw.id.trim() : '';
    return materials.has(id) ? { ...raw, ...materials.get(id)! } : value;
  }) : page.teachingMaterials;
  const segments = Array.isArray(page.segments) ? page.segments.map((value) => {
    const segment = record(value);
    if (!segment || segment.materialIds === undefined) return value;
    if (!Array.isArray(segment.materialIds)) diagnose(`段落 ${String(segment.id ?? '')} 的 materialIds 不是数组；保留讲稿，不推断材料引用`);
    const selected: Material[] = [];
    for (const id of ids(segment.materialIds)) {
      const material = materials.get(id);
      if (!material) { diagnose(`段落 ${String(segment.id ?? '')} 引用本页未提供或冲突的教学材料 ${id}；保留讲稿，不补造材料`); continue; }
      adopted.set(id, material);
      selected.push(material);
    }
    const constructed = selected.filter(({ origin }) => origin !== 'source');
    const caseOrigin = segment.caseOrigin === 'fictional' || constructed.length && selected.every(({ origin }) => origin === 'fictional')
      ? 'fictional' : constructed.length ? 'adapted' : segment.caseOrigin;
    return { ...segment, materialRefs: selected.map(({ id }) => id),
      ...(caseOrigin !== undefined ? { caseOrigin } : {}),
      sourceRefs: [...new Set([...ids(segment.sourceRefs), ...selected.flatMap(({ sourceRefs }) => sourceRefs)])] };
  }) : page.segments;
  if (!adopted.size) return { ...page, teachingMaterials, segments };
  const recovered = page.displayGroups === undefined || Array.isArray(page.displayGroups) && !page.displayGroups.length
    ? { groups: [] as PageDisplayGroup[], diagnostics: [] } : recoverPageDisplayGroups(page.displayGroups);
  recovered.diagnostics.forEach(diagnose);
  const displayGroups = [...(recovered.groups ?? [])];
  const seen = new Set(displayGroups.map(canonical));
  const teachingMaterialDisplayGroups: PageDisplayGroup[] = [];
  const materialSeen = new Set<string>();
  for (const material of adopted.values()) for (const group of material.displayGroups) {
    const key = canonical(group);
    if (!materialSeen.has(key)) { materialSeen.add(key); teachingMaterialDisplayGroups.push(group); }
    if (!seen.has(key)) { seen.add(key); displayGroups.push(group); }
  }
  return { ...page, teachingMaterials, segments, displayGroups, teachingMaterialDisplayGroups };
}

/** Teacher edits preserve only exact surviving material duties from the saved
 * page. A new phrase at the old position never inherits its source protection. */
export function reconcileReviewedTeachingMaterials(blueprint: TeachingBlueprint, saved: TeachingBlueprint): TeachingBlueprint {
  const diagnostics = [...(blueprint.qualityDiagnostics ?? [])];
  const sections = blueprint.sections.map(section => {
    const savedSection = saved.sections.find(candidate => candidate.id === section.id);
    return { ...section, pages: section.pages.map(page => {
      const previous = savedSection?.pages.find(candidate => candidate.id === page.id)?.teachingMaterialDisplayGroups ?? [];
      const groups = page.displayGroups ?? [];
      const retained = previous.flatMap(material => {
        const matching = groups.find(group => canonical(group) === canonical(material));
        return matching ? [structuredClone(matching)] : [];
      });
      if (retained.length < previous.length) diagnostics.push(`页面“${page.title}”的 ${previous.length - retained.length} 组教学材料已修改或删除，原材料保护已失效；保留教师修改，不沿用旧来源身份。`);
      const next = { ...page };
      if (retained.length) next.teachingMaterialDisplayGroups = retained;
      else delete next.teachingMaterialDisplayGroups;
      if (page.teachingBrief?.teachingPlan?.teachingMaterialDisplayGroups) {
        const teachingPlan = { ...page.teachingBrief.teachingPlan };
        if (retained.length) teachingPlan.teachingMaterialDisplayGroups = structuredClone(retained);
        else delete teachingPlan.teachingMaterialDisplayGroups;
        next.teachingBrief = { ...page.teachingBrief, teachingPlan };
      }
      return next;
    }) };
  });
  return { ...blueprint, sections,
    ...(diagnostics.length ? { qualityDiagnostics: [...new Set(diagnostics)] } : {}) };
}
