/** A change of gesture alone need not change the set of attainable states.
 * Match only unambiguous single-choice plans. Multiple slots, editable quantities or
 * multi-object destinations can support construction even with few items. */
export function isSingleSlotSelection(widget: unknown): boolean {
  if (!widget || typeof widget !== 'object') return false;
  const { controls, keyVariables } = widget as Record<string, unknown>;
  if (!Array.isArray(controls) || !Array.isArray(keyVariables)) return false;
  const items = controls.filter(c => typeof c?.type === 'string' && /^draggable(?:-|$)/.test(c.type));
  const slots = controls.filter(c => c?.type === 'drop-target');
  if (items.length < 2 || slots.length !== 1 || controls.length !== items.length + 1
    || slots[0].multiple || (slots[0].capacity != null && slots[0].capacity !== 1)) return false;
  const choices = keyVariables.filter(v => Array.isArray(v?.allowedValues));
  if (choices.length !== 1 || choices[0].allowedValues.length !== items.length
    || keyVariables.some(v => v?.multiple || v?.editable || v?.min != null || v?.max != null
      || (v?.range != null && typeof v.range !== 'string'))) return false;
  return true;
}
