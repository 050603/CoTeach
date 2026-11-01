import type { CodeLine } from '@openmaic/dsl';
import type { WbEditCodeAction } from '@openmaic/lib/types/action';

/** Shared line identity and edit semantics for playback and intermediate-state preflight. */
export function editWhiteboardCodeLines(previous: CodeLine[], action: WbEditCodeAction): CodeLine[] {
  let lines = [...previous];
  const content = action.content === undefined ? [] : action.content.split('\n');
  const newLines = (preservedIds: readonly string[] = []): CodeLine[] => content.map((text, index) => ({
    id: preservedIds[index] ?? `L_${action.id}_${index + 1}`,
    content: text,
  }));
  switch (action.operation) {
    case 'insert_after':
    case 'insert_before': {
      const index = lines.findIndex((line) => line.id === action.lineId);
      if (index < 0 || action.content === undefined) return previous;
      const inserted = newLines();
      if (inserted.some((line) => lines.some((existing) => existing.id === line.id))) return previous;
      lines.splice(index + (action.operation === 'insert_after' ? 1 : 0), 0, ...inserted);
      break;
    }
    case 'delete_lines':
    case 'replace_lines': {
      if (!action.lineIds?.length || action.lineIds.some((id) => !lines.some((line) => line.id === id)))
        return previous;
      const index = lines.findIndex((line) => line.id === action.lineIds![0]);
      const removed = new Set(action.lineIds);
      lines = lines.filter((line) => !removed.has(line.id));
      if (action.operation === 'replace_lines') {
        if (action.content === undefined) return previous;
        lines.splice(index, 0, ...newLines(action.lineIds));
      }
      break;
    }
  }
  return lines;
}
