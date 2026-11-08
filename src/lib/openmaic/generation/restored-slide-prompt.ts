import { normalizePageDisplayGroups, pageDisplayGroupCatalog, projectPageDisplayGroups } from '@/lib/course-design/page-display-groups';
import { internAuthoringSourceCatalog } from './source-grounding';

export const LEGACY_RESTORED_SLIDE_PROMPT_VERSION = 'restored-native-prompt-v7-complete-display-groups';
export const ARCHIVED_REFERENCE_SLIDE_PROMPT_VERSION = 'restored-native-prompt-v8-adopted-display-references';
export const ARCHIVED_ANNOTATION_SLIDE_PROMPT_VERSION = 'restored-native-prompt-v9-adopted-diagram-annotations';
export const ARCHIVED_COMPLETE_DISPLAY_SLIDE_PROMPT_VERSION = 'restored-native-prompt-v10-complete-display-units-and-domain-segments';
export const ARCHIVED_INTERNED_SOURCE_SLIDE_PROMPT_VERSION = 'restored-native-prompt-v11-source-catalog-interning';
export const ARCHIVED_DOMAIN_PROFILE_SLIDE_PROMPT_VERSION = 'restored-native-prompt-v12-domain-profile-prompt-consistency';
export const ARCHIVED_VISUAL_PLAN_SLIDE_PROMPT_VERSION = 'restored-native-prompt-v13-adopted-visual-plan-and-single-display';
export const RESTORED_SLIDE_PROMPT_VERSION = 'restored-native-prompt-v14-whole-page-composition-and-visual-grounding';
export type NativeReferencePromptVersion = 'v8' | 'v9' | 'v10' | 'v11' | 'v12' | 'v13' | 'v14';

export function referenceSlidePromptVersion(version: NativeReferencePromptVersion = 'v13'): string {
  return version === 'v8' ? ARCHIVED_REFERENCE_SLIDE_PROMPT_VERSION : version === 'v9'
    ? ARCHIVED_ANNOTATION_SLIDE_PROMPT_VERSION : version === 'v10'
      ? ARCHIVED_COMPLETE_DISPLAY_SLIDE_PROMPT_VERSION : version === 'v11'
        ? ARCHIVED_INTERNED_SOURCE_SLIDE_PROMPT_VERSION : version === 'v12'
          ? ARCHIVED_DOMAIN_PROFILE_SLIDE_PROMPT_VERSION : version === 'v14'
            ? RESTORED_SLIDE_PROMPT_VERSION : ARCHIVED_VISUAL_PLAN_SLIDE_PROMPT_VERSION;
}

const AUTHORED_ANNOTATION_GUIDANCE = 'The planned annotation supplies explanatory evidence, not an obligation to repeat a full source paragraph inside the graph. Select a concise accurate annotation only if helpful, or display its needed meaning in nearby native text; include it explicitly as component.annotation and reserve measured space when selected.';
const ADOPTED_ANNOTATION_GUIDANCE = 'The planned annotation is optional adopted display evidence. If selected, copy its exact existing wording into component.annotation and reserve its measured space; do not create, shorten or paraphrase an annotation. An adopted catalog explanation may instead use its exact contentRef/paragraphRefs in a nearby native slot. Without a planned annotation, omit component.annotation; the graph retains every canonical node, edge and condition.';

const SOURCES_HEADING = '## Current adopted teaching sources and page responsibilities\n';
const SOURCES_SUFFIX = '\nSource passages and course metadata';
const KEY_POINTS_HEADING = '- **Key Points**:';
const VISUAL_INTENT_HEADING = '- **Visual Intent**:';
const REFERENCE_CATALOG_HEADING = 'Immutable adopted presentation-point catalog (references apply only to this page): ';
const REFERENCE_CATALOG_END = '\nRequired display-reference ids (';

const MEASURED_LAYOUT_GUIDANCE = `## Native layout and playback measurement
Author one complete editable native page with readable typography and clear visual hierarchy. Body text, labels and table cells must be at least 16px; retain the supplied title hierarchy and 50px canvas margins. Preserve complete essential meanings, conditions, quantities, evidence and actual diagram topology, including every branch and independent sequence.
Native text has 10px padding on every side, a default line-height of 1.5 times the font size, and 5px spacing between paragraphs (no trailing paragraph space). Reserve the complete text region, including this padding, paragraph spacing and every naturally wrapped line; font size alone or an undersized authored height does not locate the last line. For example, two lines at 16px with these defaults require 68px before additional paragraph spacing. A short colored label should use one shape with its own rich text, or a background large enough for the entire measured text box; an independent background never grows just because the overlaid text grows. Allow natural line wrapping and use separate <p> tags for semantic paragraphs rather than every wrapped line. Related continuous text may share one rich-text element so each fragment does not add its own padding. Leave at least 8px between the complete text region and unrelated foreground content or an adjacent emphasis box. A background container may enclose its own text and visuals.
In this first-draft native design contract, TextElement vAlign defaults to "middle" within its own authored text box. Explicitly set vAlign to "top" for text anchored to the top of its slot, or "bottom" when needed; existing baseline edits retain their saved alignment defaults. Fit backgrounds for short labels, definitions and notes closely around their complete content with balanced top and bottom space; count the native text padding once. In a text-only colored or highlighted card, keep a related heading/body stack in one rich-text element where possible, size and position its text box symmetrically inside the background, and use vAlign "middle" so spare height is shared above and below the complete text block. Retain extra card height only when it serves alignment with neighboring cards or visuals. Keep the intended horizontal alignment and heading/body hierarchy. For a panel containing separate headings, diagrams or nodes, arrange the complete group with balanced outer space; keep headings attached to their content rather than centering each element independently. Preserve all required content and readable type when choosing between a compact background and a taller balanced card.
Place all elements correctly in this first response; do not rely on later host movement or repair. No repeated manual arithmetic or proof of geometric compliance is requested. Return one complete JSON response using the existing native element and optional local component contracts.

`;

const record = (value: unknown): value is Record<string, unknown> => Boolean(value)
  && typeof value === 'object' && !Array.isArray(value);

/** Deduplicate only an exactly matching joint page contract. Source passages,
 * relationship plans and the trailing confirmed lecture retain their contents. */
function deduplicatePagePoints(prompt: string): string | null {
  const headingStart = prompt.indexOf(SOURCES_HEADING);
  if (headingStart < 0 || prompt.lastIndexOf(SOURCES_HEADING) !== headingStart) return null;
  const jsonStart = headingStart + SOURCES_HEADING.length;
  const jsonEnd = prompt.indexOf(SOURCES_SUFFIX, jsonStart);
  if (jsonEnd < 0) return null;
  let data: unknown;
  try { data = JSON.parse(prompt.slice(jsonStart, jsonEnd)); }
  catch { return null; }
  if (!record(data) || !record(data.pageContract)) return null;
  const contract = data.pageContract;
  const points = contract.keyPoints;
  const responsibilities = data.displayResponsibilities;
  if (!Array.isArray(points) || !points.length || !Array.isArray(responsibilities)
    || points.length !== responsibilities.length) return null;
  const ids: string[] = [];
  for (const [index, point] of points.entries()) {
    const responsibility: unknown = responsibilities[index];
    if (typeof point !== 'string' || !record(responsibility) || responsibility.text !== point || responsibility.required !== true
      || typeof responsibility.id !== 'string' || !responsibility.id.trim()) return null;
    ids.push(responsibility.id);
  }
  if (new Set(ids).size !== ids.length) return null;

  const prelude = prompt.slice(0, headingStart);
  const keyPointsStart = prelude.indexOf(KEY_POINTS_HEADING);
  const visualStart = prelude.indexOf(VISUAL_INTENT_HEADING, keyPointsStart);
  if (keyPointsStart < 0 || visualStart < 0
    || prelude.lastIndexOf(KEY_POINTS_HEADING) !== keyPointsStart) return null;
  const listedPoints = prelude.slice(keyPointsStart + KEY_POINTS_HEADING.length, visualStart).trim();
  if (listedPoints !== points.map((point, index) => `${index + 1}. ${point}`).join('\n').trim()) return null;

  delete contract.keyPoints;
  contract.keyPointRefs = ids;
  return `${prelude.slice(0, keyPointsStart)}${KEY_POINTS_HEADING}\n`
    + '  Use the complete displayResponsibilities catalog below; pageContract.keyPointRefs preserves its order and source IDs.\n\n'
    + `${prelude.slice(visualStart)}${SOURCES_HEADING}${JSON.stringify(data)}${prompt.slice(jsonEnd)}`;
}

/** Native8 transmits the single exact catalog and typed structure references.
 * This runs only AFTER the caller allocates output/reasoning from the complete
 * uncompressed request. It never removes an unmatched source or display text. */
function deduplicateAdoptedReferences(prompt: string): string | null {
  const headingStart = prompt.indexOf(SOURCES_HEADING);
  const catalogStart = prompt.indexOf(REFERENCE_CATALOG_HEADING);
  if (headingStart < 0 || prompt.lastIndexOf(SOURCES_HEADING) !== headingStart
    || catalogStart < 0 || prompt.lastIndexOf(REFERENCE_CATALOG_HEADING) !== catalogStart) return null;
  const jsonStart = headingStart + SOURCES_HEADING.length;
  const jsonEnd = prompt.indexOf(SOURCES_SUFFIX, jsonStart);
  const catalogEnd = prompt.indexOf(REFERENCE_CATALOG_END, catalogStart + REFERENCE_CATALOG_HEADING.length);
  if (jsonEnd < 0 || catalogEnd < 0 || catalogEnd >= headingStart) return null;
  let data: unknown;
  let content: unknown;
  try {
    data = JSON.parse(prompt.slice(jsonStart, jsonEnd));
    content = JSON.parse(prompt.slice(catalogStart + REFERENCE_CATALOG_HEADING.length, catalogEnd));
  } catch { return null; }
  if (!record(data) || !record(data.pageContract)) return null;
  let groups;
  try { groups = normalizePageDisplayGroups(data.displayGroups); } catch { return null; }
  if (!groups) return null;
  const catalog = pageDisplayGroupCatalog(groups);
  if (JSON.stringify(catalog.content) !== JSON.stringify(content)
    || JSON.stringify(catalog.content) !== JSON.stringify(data.displayResponsibilities)
    || JSON.stringify(catalog.groups) !== JSON.stringify(data.displayGroupReferences)
    || JSON.stringify(catalog.groups) !== JSON.stringify(data.pageContract.displayGroupReferences)) return null;
  const prelude = prompt.slice(0, headingStart);
  const keyPointsStart = prelude.indexOf(KEY_POINTS_HEADING);
  const visualStart = prelude.indexOf(VISUAL_INTENT_HEADING, keyPointsStart);
  if (keyPointsStart < 0 || visualStart < 0 || prelude.lastIndexOf(KEY_POINTS_HEADING) !== keyPointsStart) return null;
  const points = projectPageDisplayGroups(groups);
  if (prelude.slice(keyPointsStart + KEY_POINTS_HEADING.length, visualStart).trim()
    !== points.map((point, index) => `${index + 1}. ${point}`).join('\n').trim()) return null;
  delete data.displayGroups;
  delete data.displayResponsibilities;
  data.displayResponsibilityRefs = catalog.content.map((item) => item.id);
  return `${prelude.slice(0, keyPointsStart)}${KEY_POINTS_HEADING}\n`
    + '  Use the exact adopted reference catalog below; displayGroupReferences preserves its semantic rows and comparison alignment.\n\n'
    + `${prelude.slice(visualStart)}${SOURCES_HEADING}${JSON.stringify(data)}${prompt.slice(jsonEnd)}`;
}

function internOriginalSourceCatalog(prompt: string): string | null {
  const start = prompt.indexOf(SOURCES_HEADING);
  if (start < 0 || prompt.lastIndexOf(SOURCES_HEADING) !== start) return null;
  const jsonStart = start + SOURCES_HEADING.length, end = prompt.indexOf(SOURCES_SUFFIX, jsonStart);
  if (end < 0) return null;
  let data: unknown;
  try { data = JSON.parse(prompt.slice(jsonStart, end)); } catch { return null; }
  if (!record(data) || !record(data.originalTeachingSources)) return null;
  const catalog = internAuthoringSourceCatalog(data.originalTeachingSources.catalog);
  if (!catalog) return null;
  data.originalTeachingSources = { ...data.originalTeachingSources, catalog };
  return `${prompt.slice(0, jsonStart)}${JSON.stringify(data)}${prompt.slice(end)}`;
}

/** Inspect only the host-authored visual plan, never words in source passages
 * or descriptions. Topic mentions and card connectors do not adopt a profile. */
function hasDirectedSegmentOwner(prompt: string): boolean {
  const start = prompt.indexOf(VISUAL_INTENT_HEADING);
  if (start < 0 || prompt.lastIndexOf(VISUAL_INTENT_HEADING) !== start) return false;
  const end = prompt.indexOf('- **Required Resource Placements**:', start + VISUAL_INTENT_HEADING.length);
  if (end < 0) return false;
  let visual: unknown;
  try { visual = JSON.parse(prompt.slice(start + VISUAL_INTENT_HEADING.length, end).trim()); }
  catch { return false; }
  return record(visual) && record(visual.diagram) && visual.diagram.rendering === 'directed-segment';
}

const DOMAIN_SEGMENT_ADVICE = 'RELATIONSHIP_DOMAIN_SEGMENT_PRESENTATION_V1: The explicit directed-segment owner is a native domain drawing of its adopted endpoint objects and directed edge. Render point/surface endpoint marks with their complete labels and one visible straight arrow in the adopted direction. Keep the full arrow shaft, marker clearance and relation-label channel. Rounded relationship-node cards and card-navigation connectors do not implement this owner. Preserve every endpoint identity, label, direction and adopted condition in one complete static frame at the measured rectangle. If it cannot fit, retain the complete plan and its actual diagnostic; do not hide fields, change topology or invent steps.';

const ADOPTED_VISUAL_PLAN_GUIDANCE = 'Follow this page\'s already adopted visual plan when composing one complete editable native page. The upstream plan has selected the diagram, comparison table, observation image or ordinary text; this layout call does not reselect its teaching representation, infer new connections or turn prose proximity into an arrow. Preserve the adopted academic title and explanation level: a concept mechanism remains a general mechanism, while a case diagram remains tied to its established scenario. Do not replace the adopted mechanism with a newly invented example or rewrite a formal title as a vague slogan. When a diagram is adopted, make its complete canonical objects and relationships the primary observation area, with necessary adopted conditions and quantities placed close to the objects they qualify. Give the adopted definition or core proposition, explanatory diagram, difficulty and judgment boundaries their appropriate visible weight; shared terminology does not make their distinct teaching duties redundant. Align shared comparison dimensions under their actual subjects; use a real table when the adopted plan calls for one. Display each complete adopted prose unit once through exact reference slots, choosing one complete row alternative and combining compatible paragraphs where readable. Keep every adopted field and the complete canonical diagram; graphical labels do not excuse an unmatched prose duty. Do not add duplicate summaries, copies of diagram labels or a prose retelling of every arrow beyond those existing adopted duties. Teaching completeness preserves distinct meanings, conditions and boundaries; it does not require repeating the same sentence across cards, tables and captions. Let the separately authored lecture explain reasoning, transitions and causal steps. Leave useful whitespace instead of filling it with narration, source paragraphs or invented conclusions. Preserve readable typography and clear visual hierarchy.';

const WHOLE_PAGE_GUIDANCE = 'Author one complete editable native teaching page directly from the original sources and this page\'s teaching responsibilities. Accurately condense wording and merge related points while retaining every essential fact, quantity, qualification, comparison subject and real relationship. Display groups organize meaning; they do not freeze wording or prescribe text slots, box counts or a template. Use literal rich text with selective emphasis; sourceContentIds are optional provenance. Establish a clear reading order with a navy title, dark body text, aligned groups and useful whitespace on a light canvas. Distinguish the core concept, example evidence, explanatory relationship and conclusion through hierarchy and placement; avoid repeated padded cards, heavy left bars or identical label rows. Preserve every planned diagram node, edge, branch, return and condition, and include required observation images where the lecture uses them. A reference to a figure or position in the lecture must have a corresponding visible object in this page. Let the lecture supply deeper reasoning and transitions without substituting for the essential visible evidence. Do not add duplicate summaries or unsupported relationships.';

/** Prepare only the explicitly versioned restored-native request. Callers
 * retain the original request as their output/time budget basis. */
export function prepareRestoredSlidePrompt(system: string, prompt: string): { system: string; prompt: string } {
  const headings = system.split('\n').map((line) => line.trimEnd());
  if (!headings.includes('## PPT_RESTORED_NATIVE_4615')
    || ![RESTORED_SLIDE_PROMPT_VERSION, ARCHIVED_VISUAL_PLAN_SLIDE_PROMPT_VERSION, ARCHIVED_DOMAIN_PROFILE_SLIDE_PROMPT_VERSION, ARCHIVED_INTERNED_SOURCE_SLIDE_PROMPT_VERSION, ARCHIVED_COMPLETE_DISPLAY_SLIDE_PROMPT_VERSION, ARCHIVED_ANNOTATION_SLIDE_PROMPT_VERSION, ARCHIVED_REFERENCE_SLIDE_PROMPT_VERSION, LEGACY_RESTORED_SLIDE_PROMPT_VERSION]
      .some((version) => headings.includes(`## ${version}`))) return { system, prompt };

  const wholePage = headings.includes(`## ${RESTORED_SLIDE_PROMPT_VERSION}`);
  const currentReference = headings.includes(`## ${ARCHIVED_VISUAL_PLAN_SLIDE_PROMPT_VERSION}`)
    || headings.includes(`## ${ARCHIVED_DOMAIN_PROFILE_SLIDE_PROMPT_VERSION}`)
    || headings.includes(`## ${ARCHIVED_INTERNED_SOURCE_SLIDE_PROMPT_VERSION}`)
    || headings.includes(`## ${ARCHIVED_COMPLETE_DISPLAY_SLIDE_PROMPT_VERSION}`)
    || headings.includes(`## ${ARCHIVED_ANNOTATION_SLIDE_PROMPT_VERSION}`);
  const deduplicated = currentReference || headings.includes(`## ${ARCHIVED_REFERENCE_SLIDE_PROMPT_VERSION}`)
    ? deduplicateAdoptedReferences(prompt) ?? deduplicatePagePoints(prompt) : deduplicatePagePoints(prompt);
  let preparedSystem = system.replace(
    /^## Text Height Lookup Table\r?\n[\s\S]*?(?=^## Output Format\r?$)/mu,
    MEASURED_LAYOUT_GUIDANCE,
  ).replace('**Must use value from Height Lookup Table**', 'Reserve the complete text region including padding, line-height, paragraphs and wrapping')
    .replace('- For multiple lines, use separate `<p>` tags (one per line)',
      '- Use separate `<p>` tags for semantic paragraphs; natural wrapped lines remain in the same paragraph')
    .replace('Required pre-output structure check for an ordinary lecture page:', 'For an ordinary lecture page:')
    .replace('Required pre-output semantic-fit check:', 'Visible teaching relationships:')
    .replace('Required projection-legibility check:', 'Projection legibility:');
  if (deduplicated !== null) preparedSystem = preparedSystem.replace(
    'its keyPoints establish the visible meaning', 'displayResponsibilities establish the visible meaning',
  );
  if (currentReference) preparedSystem = preparedSystem.replace(AUTHORED_ANNOTATION_GUIDANCE, ADOPTED_ANNOTATION_GUIDANCE);
  if (wholePage || headings.includes(`## ${ARCHIVED_VISUAL_PLAN_SLIDE_PROMPT_VERSION}`)
    || headings.includes(`## ${ARCHIVED_DOMAIN_PROFILE_SLIDE_PROMPT_VERSION}`)
    || headings.includes(`## ${ARCHIVED_INTERNED_SOURCE_SLIDE_PROMPT_VERSION}`)
    || headings.includes(`## ${ARCHIVED_COMPLETE_DISPLAY_SLIDE_PROMPT_VERSION}`)) preparedSystem = preparedSystem.replace(
    /^Explicit branch edges, feedback, and sequenceGroups preserve the authoritative topology; independent sequences never gain cross-process connectors\.$/mu,
    'Explicit branch edges, feedback, and sequenceGroups preserve the authoritative topology; independent sequences never gain cross-process connectors. An explicitly adopted rendering:"directed-segment" is a domain drawing of its two real endpoint objects and one real directed edge, using point/surface marks rather than relationship cards. The host compiles that same native diagram owner; text describing how to draw it, a card-navigation connector or a later page cannot replace this visible drawing. Never infer this profile from topic words or invent additional endpoint objects.',
  );
  const preparedPrompt = (deduplicated ?? prompt).replace(/^5\. All TextElement `height` values[^\n]*(?:\n|$)/mu, '');
  const interned = wholePage || headings.includes(`## ${ARCHIVED_VISUAL_PLAN_SLIDE_PROMPT_VERSION}`)
    || headings.includes(`## ${ARCHIVED_DOMAIN_PROFILE_SLIDE_PROMPT_VERSION}`)
    || headings.includes(`## ${ARCHIVED_INTERNED_SOURCE_SLIDE_PROMPT_VERSION}`) ? internOriginalSourceCatalog(preparedPrompt) : null;
  if (interned !== null) preparedSystem = preparedSystem.replace(
    'Original passages establish facts, quantities, negation, necessary conditions and real relationships.',
    'Original passages establish facts, quantities, negation, necessary conditions and real relationships. Resolve catalog passageRefs and sourceLocationRef through originalTeachingSources.catalog.passages and sourceLocations; textRef still resolves through its texts dictionary. These lossless references retain every passage, evidence identity and source location.',
  );
  if (wholePage || headings.includes(`## ${ARCHIVED_VISUAL_PLAN_SLIDE_PROMPT_VERSION}`)) preparedSystem = preparedSystem.replace(
    'Author one complete editable native page with readable typography and clear visual hierarchy.',
    wholePage ? WHOLE_PAGE_GUIDANCE : ADOPTED_VISUAL_PLAN_GUIDANCE,
  );
  return {
    system: preparedSystem,
    prompt: (wholePage || headings.includes(`## ${ARCHIVED_VISUAL_PLAN_SLIDE_PROMPT_VERSION}`)
      || headings.includes(`## ${ARCHIVED_DOMAIN_PROFILE_SLIDE_PROMPT_VERSION}`)) && hasDirectedSegmentOwner(preparedPrompt)
      ? (interned ?? preparedPrompt).replace(/^RELATIONSHIP_GRAPHICAL_PRESENTATION_V3:[^\n]*$/mu, DOMAIN_SEGMENT_ADVICE)
      : interned ?? preparedPrompt,
  };
}
