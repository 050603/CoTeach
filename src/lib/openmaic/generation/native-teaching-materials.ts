import type { AuthoringContentItem, AuthoringContentRequirement, PageDisplayGroup } from '@openmaic/generation';
import { pageDisplayGroupCatalog, projectPageDisplayGroups } from '@/lib/course-design/page-display-groups';
import { decodeHTML } from 'entities';

type RecordValue = Record<string, unknown>;
const object = (value: unknown): value is RecordValue => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const references = (slot: RecordValue): string[] => [slot.contentRef,
  ...(Array.isArray(slot.paragraphRefs) ? slot.paragraphRefs : []),
  ...(Array.isArray(slot.sourceContentIds) ? slot.sourceContentIds : [])].filter((id): id is string => typeof id === 'string');

export interface ProtectedTeachingMaterials {
  content: AuthoringContentItem[];
  requirements: AuthoringContentRequirement[];
  protectedIds: Set<string>;
  comparisons: Array<{ ids: Set<string>; cells: Array<Array<{ contentRef: string } | { text: string }>> }>;
}

/** Only source38's explicitly adopted material subset is immutable. General
 * concept prose remains ordinary whole-page authoring content. */
export function protectedTeachingMaterials(groups: readonly PageDisplayGroup[], materialGroups: readonly PageDisplayGroup[]): ProtectedTeachingMaterials {
  const catalog = pageDisplayGroupCatalog(groups, true);
  const content = [...catalog.content], requirements: AuthoringContentRequirement[] = [];
  const comparisons: ProtectedTeachingMaterials['comparisons'] = [];
  const protectedIds = new Set<string>();
  for (const material of materialGroups) {
    const index = groups.findIndex((group) => JSON.stringify(group) === JSON.stringify(material));
    if (index < 0) continue;
    const refs = catalog.groups[index]!;
    const prefix = `display-group-${index + 1}`;
    if (refs.kind === 'statement') requirements.push({ id: prefix, alternatives: [[refs.contentRef]] });
    else if (refs.kind === 'labeled-rows') for (const row of refs.rows) {
      requirements.push({ id: row.rowRef, alternatives: [[row.rowRef], [row.labelRef, row.contentRef]] });
    } else {
      const id = `${prefix}-complete-comparison`;
      content.push({ id, text: projectPageDisplayGroups([material]).join('\n'), required: true });
      const fields = [...refs.subjectRefs, ...refs.rows.flatMap((row) => [row.dimensionRef, ...row.valueRefs])];
      requirements.push({ id, alternatives: [[id], fields] });
      comparisons.push({ ids: new Set([id, ...fields]), cells: [
        [{ text: '比较维度' }, ...refs.subjectRefs.map((contentRef) => ({ contentRef }))],
        ...refs.rows.map((row) => [row.dimensionRef, ...row.valueRefs].map((contentRef) => ({ contentRef }))),
      ] });
    }
  }
  for (const requirement of requirements) for (const ids of requirement.alternatives) for (const id of ids) protectedIds.add(id);
  return { content, requirements, protectedIds, comparisons };
}

/** Upgrade only explicitly identified material slots to exact native references
 * before the existing compiler measures them. No inference from similar prose.
 * Native tables retain their styling/placement but get canonical cell pairing. */
export function bindProtectedTeachingMaterialSlots(value: unknown, plan: ProtectedTeachingMaterials,
  diagnose?: (message: string) => void): unknown {
  const raw = structuredClone(value);
  const catalogIds = new Set(plan.content.map(({ id }) => id));
  const catalog = new Map(plan.content.map(({ id, text }) => [id, text]));
  const visibleText = (value: string) => decodeHTML(value.replace(/<[^>]*>/gu, '')).replace(/\s+/gu, ' ').trim();
  const completeUnitIds = new Set(plan.requirements.flatMap(({ alternatives }) => alternatives[0]!));
  const bind = (slot: unknown) => {
    if (!object(slot)) return;
    delete slot.preserveExactLiteral;
    if (!references(slot).length) {
      const literal = typeof slot.content === 'string' ? slot.content : typeof slot.text === 'string' ? slot.text : undefined;
      const exact = literal === undefined ? [] : [...completeUnitIds].filter((id) => visibleText(catalog.get(id)!) === visibleText(literal));
      if (exact.length === 1) { slot.contentRef = exact[0]; slot.preserveExactLiteral = true; }
    }
    const refs = references(slot);
    if (!refs.some((id) => plan.protectedIds.has(id))) return;
    delete slot.contentRef;
    slot.paragraphRefs = [...new Set(refs.filter((id) => catalogIds.has(id)))];
  };
  const element = (slot: unknown) => {
    if (!object(slot)) return;
    if (slot.type === 'text') bind(slot);
    else if (slot.type === 'shape') bind(slot.text);
    else if (slot.type === 'table' && Array.isArray(slot.data)) {
      const oldRows = slot.data, cells = oldRows.flat().filter(object);
      cells.forEach((cell) => { delete cell.preserveExactLiteral; });
      // A literal table proves adoption only as one complete correctly paired
      // comparison. Matching isolated numbers, IDs or scattered words cannot
      // establish which subject owns a value. The neutral corner label stays.
      const exactTables = plan.comparisons.filter((group) => oldRows.length === group.cells.length
        && oldRows.every((row, rowIndex) => Array.isArray(row) && row.length === group.cells[rowIndex]!.length
          && row.every((cell, columnIndex) => {
            if (!object(cell) || typeof cell.text !== 'string') return false;
            const expected = group.cells[rowIndex]![columnIndex]!;
            return 'contentRef' in expected ? visibleText(cell.text) === visibleText(catalog.get(expected.contentRef)!)
              : Boolean(visibleText(cell.text));
          })));
      if (exactTables.length === 1) for (const [rowIndex, row] of oldRows.entries()) {
        for (const [columnIndex, cell] of (row as unknown[]).entries()) {
          const expected = exactTables[0]!.cells[rowIndex]![columnIndex]!;
          if (object(cell) && !references(cell).length && 'contentRef' in expected) {
            cell.contentRef = expected.contentRef;
            cell.preserveExactLiteral = true;
          }
        }
      }
      const refs = cells.flatMap(references);
      const matches = plan.comparisons.filter((group) => refs.some((id) => group.ids.has(id)));
      const oneCompleteOwner = matches.length === 1 && oldRows.every((row, rowIndex) => Array.isArray(row)
        && row.length === matches[0]!.cells[0]!.length && row.every((cell, columnIndex) => {
          if (!object(cell)) return false;
          const ids = references(cell);
          return rowIndex === 0 && columnIndex === 0 && !ids.length
            || ids.length > 0 && ids.every((id) => matches[0]!.ids.has(id));
        }));
      if (oneCompleteOwner) {
        const group = matches[0]!;
        slot.data = group.cells.map((row, rowIndex) => row.map((reference, columnIndex) => {
          const prior = Array.isArray(oldRows[rowIndex]) ? oldRows[rowIndex][columnIndex] : undefined;
          const style = object(prior) && object(prior.style) ? prior.style : object(cells[0]?.style) ? cells[0].style : { fontsize: '18px' };
          const corner = rowIndex === 0 && columnIndex === 0 && object(prior) && typeof prior.text === 'string'
            ? { text: prior.text } : reference;
          const exactLiteral = object(prior) && prior.preserveExactLiteral === true && typeof prior.text === 'string'
            ? { text: prior.text, preserveExactLiteral: true } : {};
          return { id: `${String(slot.id)}-material-${rowIndex}-${columnIndex}`, text: '', rowspan: 1, colspan: 1, style, ...corner, ...exactLiteral };
        }));
        const columns = group.cells[0]!.length;
        if (!Array.isArray(slot.colWidths) || slot.colWidths.length !== columns) slot.colWidths = Array(columns).fill(1 / columns);
      } else if (matches.length) {
        // A mixed table owns unrelated valid content too. Keep its rows and
        // labels; do not mistake scattered material fields for a complete
        // canonical comparison. Exact complete comparison is recovered by the
        // existing measured missing-unit path, without a second model call.
        diagnose?.(`Protected teaching material: mixed table ${String(slot.id)} retained its unrelated cells; complete comparison pairing requires its own measured exact unit`);
        for (const cell of cells) {
          const ids = references(cell);
          if (!ids.some((id) => matches.some((group) => group.ids.has(id)))) { bind(cell); continue; }
          cell.text = [...new Set(ids)].flatMap((id) => catalog.has(id) ? [catalog.get(id)!] : []).join('\n')
            .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\n', '<br>');
          delete cell.contentRef;
          delete cell.paragraphRefs;
          delete cell.sourceContentIds;
        }
      } else for (const cell of cells) bind(cell);
    }
  };
  if (object(raw)) {
    if (Array.isArray(raw.elements)) raw.elements.forEach(element);
    if (Array.isArray(raw.components)) for (const component of raw.components) {
      if (!object(component)) continue;
      if (component.kind === 'textBox') bind(component);
      else if (component.kind === 'labelGrid' && Array.isArray(component.rows)) for (const row of component.rows) {
        if (!object(row)) continue;
        bind(row.header);
        if (Array.isArray(row.cells)) row.cells.forEach(bind);
      } else element(component);
    }
  }
  return raw;
}
