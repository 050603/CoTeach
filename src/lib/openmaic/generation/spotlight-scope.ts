/** Fresh requests opt in. Saved authoring requests retain their original prompt and bindings. */
export const SPOTLIGHT_SCOPE_VERSION = 'spotlight-scope-v1';
export type SpotlightScopeVersion = typeof SPOTLIGHT_SCOPE_VERSION;

export function precisePassageRule(rule: string) {
  return rule.replaceAll(
    'use selector.quote only when that exact word or phrase is itself the teaching target.',
    'use selector.quote for the complete visible passage being explained inside a larger text element.',
  );
}

export function withPreciseSpotlightScope(system: string) {
  return precisePassageRule(system) + '\n\nSPOTLIGHT_SCOPE_V1: Choose the smallest complete evidence for the current explanation. An editable text element can contain several independent facts, instructions or examples. When discussing only one, copy its complete visible sentence or labeled line into target.selector.quote (with its condition, negation, value or result); the speechAnchor.quote independently locates the saved spoken phrase. If the next explanation moves to a different point in that same element, change the selector at that spoken transition. For example, when explaining only the lookup cost in a block containing recall, recognition and lookup cost, frame the full lookup-cost line. Retain the whole block for an explanation that actually concerns all of it. For tables choose the cell for a single value and the row when comparing its columns. In a comparison across separate elements select only the participants needed together at that point. For consecutive observations, give each its own anchored target. Keep overview images, diagram paths and formula relations intact when the whole is the referent.';
}
