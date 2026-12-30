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
export const COHERENT_SOURCE_SLIDE_PROMPT_VERSION = 'restored-native-prompt-v15-selected-source-and-material-contracts';
export const OBSERVATION_LED_SLIDE_PROMPT_VERSION = 'restored-native-prompt-v16-observation-led-composition';
export const CONCRETE_ENTRY_SLIDE_PROMPT_VERSION = 'restored-native-prompt-v17-concrete-learning-entry';
export const SINGLE_COPY_SLIDE_PROMPT_VERSION = 'restored-native-prompt-v18-single-copy-and-measured-layout';
export type NativeReferencePromptVersion = 'v8' | 'v9' | 'v10' | 'v11' | 'v12' | 'v13' | 'v14' | 'v15' | 'v16' | 'v17' | 'v18';

export function usesSelectedSlideSources(version?: NativeReferencePromptVersion): boolean {
  return version === 'v15' || version === 'v16' || version === 'v17' || version === 'v18';
}

export function referenceSlidePromptVersion(version: NativeReferencePromptVersion = 'v13'): string {
  if (version === 'v18') return SINGLE_COPY_SLIDE_PROMPT_VERSION;
  return version === 'v8' ? ARCHIVED_REFERENCE_SLIDE_PROMPT_VERSION : version === 'v9'
    ? ARCHIVED_ANNOTATION_SLIDE_PROMPT_VERSION : version === 'v10'
      ? ARCHIVED_COMPLETE_DISPLAY_SLIDE_PROMPT_VERSION : version === 'v11'
        ? ARCHIVED_INTERNED_SOURCE_SLIDE_PROMPT_VERSION : version === 'v12'
          ? ARCHIVED_DOMAIN_PROFILE_SLIDE_PROMPT_VERSION : version === 'v17'
            ? CONCRETE_ENTRY_SLIDE_PROMPT_VERSION : version === 'v16'
            ? OBSERVATION_LED_SLIDE_PROMPT_VERSION : version === 'v15'
            ? COHERENT_SOURCE_SLIDE_PROMPT_VERSION : version === 'v14'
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

/** New first-pass presentation guidance; historical paid prompts keep their bytes. */
export const OBSERVATION_LED_COMPOSITION_GUIDANCE = `## Observation-led native composition
Slides are visual aids for understanding, not lecture scripts. Preserve this page's teaching duty while selecting a clear visual focus, concise visible evidence and a reading order students can follow immediately. The lecture owns extended reasoning and narrative transitions. Break long explanatory paragraphs into precise short points with selective emphasis; retain every necessary condition, quantity, negation and comparison subject. Never achieve brevity by deleting required evidence or shrinking text.
For an adopted case-introduction page, show the concrete scene, goal, already known state, current choice and necessary conditions in short aligned groups. Explain the state students need to judge, not every implementation detail of how that state was obtained: sensor inventories, internal processing and full mechanisms stay in the unchanged lecture unless the current page objective itself teaches them. Complete source material is factual support, not a per-sentence on-screen quota. Display the assigned textbook observation image when available, or the assigned generated illustration when planned. Do not crowd the case introduction with the later formal definition and complete mechanism. Do not invent a replacement image, source fact or a new page boundary at this layout stage.
A formal definition may use the textbook's standard wording, preserving its logical qualifiers and boundaries. Use one readable pale definition area with an adjacent explanation, adopted diagram or compact comparison to make its meaning visible; the subject title already identifies the concept, so do not repeat a redundant "正式定义" heading. Keep the definition and its interpretation distinguishable. A required source image must be paired with this page's core teaching points, necessary distinction or conclusion in a separate readable text region. The image may carry the complete relationship, but a teaching slide must not consist of the image alone. Select enough concise text to make the concept clear, without a fixed word count or point count; do not copy all image labels or the lecture. Source captions and figure numbers are internal resource identities, not visible teaching copy: do not add provenance headings such as "教材图" or "图5-1", reproduce the source caption, or announce that an image comes from the textbook. Preserve useful semantic explanations and teaching points. For a wide source image containing text or complex relationships, prioritize nearly the full available content width and arrange concise teaching points above or below it in separate measured regions. Do not shrink such an image into a sidebar to accommodate long prose, or squeeze its explanations into narrow columns that wrap one character per line. Keep the image complete and at its original aspect ratio without cropping or redrawing it; establish this readable composition in the first draft rather than relying on later rearrangement. A diagram should carry its actual objects and relationships; do not repeat its labels or narrate every arrow in another paragraph. Supporting points outside the image must come from this page's adopted core responsibilities and source qualifications; do not fill space with additional mechanisms or exclusive claims. Arrows and schematic paths alone do not establish universal ordering or exclusivity: claims such as "every time must", "all must first pass through" or "only" require explicit source support. A useful precise summary explains a source-supported distinct difficulty or boundary rather than duplicating the visual.
Organize related points into aligned visual groups with meaningful headings and whitespace; parallel explanations may use parallel columns, while sequential or comparative content follows its actual relationship rather than repeating the same label-row arrangement on every page. Use restrained pale content surfaces (#F1F5F9, #F8FAFC or #EFF6FF), subtle borders or separators when they help students identify a definition, evidence group or comparison. Backgrounds must enclose the complete measured text with balanced padding. The retained background and decorative-line examples are optional composition techniques, not instructions to put every text in a box or add a decorative bar to every group. Neither bare scattered paragraphs nor a compulsory card for every sentence is a good default. Use a case image with only necessary short conditions, a pale definition area with parallel explanations, or a true comparison table organized by subjects and shared dimensions as the content calls for; these are flexible compositions, not a fixed page count or case template. Keep navy titles and short labels, and regular-weight slate gray body text (#334155/#475569); use bold or accent color only for a short label or selected keywords, never an entire explanatory paragraph. Use slate gray for ordinary diagram-node and edge text, reserving navy for the current teaching focus and the page title; if a diagram component supports only one shared text color, choose gray rather than making every node blue. Keep one restrained emphasis color and consistent spacing. Preserve a clear title, focal visual and supporting facts without repetitive decorative left bars.
On a 1000 by 562.5 canvas, aim for 22–26px body text and 32px titles; short supporting text may use 20px, and compact exact table cells or diagram annotations may use 18px when needed. Keep the complete text region including native padding, line-height and wrapping inside its assigned group. Space and grouping, rather than more prose, should explain the layout.
Treat the entire measured diagram, table or image rectangle as an exclusive foreground region, including labels, annotations, arrowheads and any compiled expansion. Never place unrelated text or another foreground object inside that rectangle, even when it looks empty between nodes. Text must fit in a separate measured region beside or below the complete visual with a clear gutter. Only the visual's own labels or an enclosing background may share its region. If space is tight, recompose the visual and concise supporting groups together within the canvas; do not overlap them, truncate required content or rely on the host to move it later. Preserve every canonical node, edge, branch and independent sequence.`;

const CONCRETE_ENTRY_COMPOSITION_GUIDANCE = OBSERVATION_LED_COMPOSITION_GUIDANCE.replace(
  'For an adopted case-introduction page, show the concrete scene, goal, already known state, current choice and necessary conditions in short aligned groups.',
  'Preserve the adopted learning entry in coreVisibleResponsibilities.entryPoint: make its actual object and bridge, including the necessary current event, known state or unresolved question, visible through concise points and the assigned observation image. Concrete entry facts remain teaching duties even when their source passages also appear in sourceEvidenceGroups; they are not optional background. Do not replace the adopted event or problem with generic condition labels or a summary of a common structure. Entry kind labels, including direct-explanation, do not establish concreteness: preserve the actual adopted object and question rather than treating an abstract label as a concrete event. If the upstream plan has no concrete entry, do not invent a new story, event or image at this layout stage. For an adopted case-introduction page, show the concrete scene, goal, already known state, current choice and necessary conditions in short aligned groups.',
);

const DIAGRAM_BODY_SPACE_HEADING = '## Measured body space outside the reserved diagram';

/** Read only the host's typed allocation paragraph. Never infer geometry from
 * source prose, topic words, a guessed component size or a second rectangle. */
function reservedDiagramBodySpace(prompt: string): string {
  if (prompt.includes(`\n${DIAGRAM_BODY_SPACE_HEADING}\n`)) return prompt;
  const allocations = [...prompt.matchAll(/^Measured feasible diagram rectangles for complete node and edge labels, before an optional selected annotation: [^\r\n]*?\. HOST_RESERVED_DIAGRAM_RECTANGLE: (\{[^\r\n]*?\})\. Emit the planned diagram at exactly this measured rectangle\./gmu)];
  if (allocations.length !== 1 || (prompt.match(/HOST_RESERVED_DIAGRAM_RECTANGLE:/gu) ?? []).length !== 1) return prompt;
  let value: unknown;
  try { value = JSON.parse(allocations[0]![1]!); } catch { return prompt; }
  if (!record(value) || Object.keys(value).length !== 4
    || !['left', 'top', 'width', 'height'].every(key => typeof value[key] === 'number' && Number.isFinite(value[key]))) return prompt;
  const { left, top, width, height } = value as { left: number; top: number; width: number; height: number };
  if (left < 50 || top < 50 || width <= 0 || height <= 0 || left + width > 950 || top + height > 512.5) return prompt;
  const gutter = 24;
  const regions = [
    { position: 'left', left: 50, top, width: left - 50 - gutter, height: 512.5 - top },
    { position: 'right', left: left + width + gutter, top, width: 950 - left - width - gutter, height: 512.5 - top },
    { position: 'below', left: 50, top: top + height + gutter, width: 900, height: 512.5 - top - height - gutter },
  ].filter(region => region.width > 0 && region.height > 0)
    .map(region => ({ ...region, fitsOne20pxLineByHeight: region.height >= 50 }));
  return `${prompt}\n\n${DIAGRAM_BODY_SPACE_HEADING}\n${JSON.stringify({
    reservedDiagram: value, safeCanvas: { left: 50, right: 950, bottom: 512.5 },
    conservativeBodyTop: top, foregroundGutter: gutter, outsideRegions: regions,
    minimumOne20pxLineHeight: 50,
  })}\nThese are conservative geometry bounds for the measured component, not a template. The region above conservativeBodyTop remains reserved for the title and any unmeasured title spacing; do not treat it as free body space. A single 20px line already needs 50px height (1.5 line-height plus 20px native vertical padding); multi-line text needs its complete measured height and width. A region marked false cannot hold even one such line. If no region can hold the required explanation, do not place it over the diagram or claim that a shorter authored component height creates free space: the compiler uses the full HOST_RESERVED_DIAGRAM_RECTANGLE. Use the complete graph to communicate only meanings its actual nodes and edges express; do not repeat those labels outside it. The permitted whole-page native drawing alternative must preserve every real node, relation and condition and reserve its own complete measured region. Never omit an independent definition, condition or evidence duty to make a claimed fit.`;
}

const OPTIONAL_CATALOG = 'Optional source provenance catalog (not immutable display slots): ';

/** The native adapter and the page author both supply the same evidence. Only
 * drop canonical, byte-identical copies. The final JSON owns the catalog and
 * page duty. An edited slot, a title-only reference or an ambiguous marker
 * must survive exactly as supplied. */
function singleCopyPageEvidence(prompt: string): string {
  const heading = prompt.indexOf(SOURCES_HEADING);
  if (heading < 0 || heading !== prompt.lastIndexOf(SOURCES_HEADING)) return prompt;
  const start = heading + SOURCES_HEADING.length;
  const end = prompt.indexOf(SOURCES_SUFFIX, start);
  if (end < 0) return prompt;
  const original = prompt.slice(start, end);
  let data: unknown;
  try { data = JSON.parse(original); } catch { return prompt; }
  if (!record(data) || JSON.stringify(data) !== original || !record(data.pageContract)
    || !record(data.coreVisibleResponsibilities)) return prompt;
  const contract = data.pageContract;
  const duty = data.coreVisibleResponsibilities;
  if (JSON.stringify(contract.visibleResponsibilities) === JSON.stringify(duty)) {
    delete contract.visibleResponsibilities;
    if (contract.description === duty.description) delete contract.description;
    if (contract.teachingObjective === duty.teachingObjective) delete contract.teachingObjective;
    if (duty.entryPoint && JSON.stringify(data.entryPoint) === JSON.stringify(duty.entryPoint)) delete data.entryPoint;
  }

  let prefix = prompt.slice(0, heading);
  const catalog = data.sourceEvidenceCatalog;
  const marker = '\n' + OPTIONAL_CATALOG;
  const offset = prefix.indexOf(marker);
  if (Array.isArray(catalog) && catalog.length && offset >= 0 && prefix.lastIndexOf(marker) === offset
    && prefix.startsWith(marker + JSON.stringify(catalog) + '\n', offset)) {
    const next = prefix.indexOf('\n', offset + marker.length);
    prefix = prefix.slice(0, offset)
      + '\nUse sourceEvidenceCatalog below for factual lookup and optional quotations (not a per-item visible coverage list).'
      + prefix.slice(next);
  }
  return prefix + SOURCES_HEADING + JSON.stringify(data) + prompt.slice(end);
}

/** This stage renders a previously adopted title. Keep the rendering rule and
 * every native example. Align the examples with the measured 18px minimum
 * and distinguish decorative rectangle spans from actual stroke widths. */
function measuredSlideInstructions(system: string): string {
  const layout = system.indexOf('\n## Native layout and playback measurement\n');
  if (layout < 0) return system;
  const renderingRule = 'When rendering a supplied outline, use its `title` verbatim';
  const start = system.indexOf('## Instructional Slide Title Contract\n');
  const end = system.indexOf(renderingRule, start);
  if (start >= 0 && end > start && end < layout && system.indexOf('\n## ', start) > end) {
    system = system.slice(0, start) + '## Adopted slide title\n\n' + system.slice(end);
  }
  return system
    .replace('two lines at 16px with these defaults require 68px', 'two lines at 18px with these defaults require 74px')
    .replace('"cells":["first","second"]}],"fontSize":16', '"cells":["first","second"]}],"fontSize":18')
    .replace('16px or larger; only a short, non-essential source note may use 14-15px', '18px or larger')
    .replace('shrinking teaching text below 16px', 'shrinking teaching text below 18px')
    .replace('separate 18-20px slate text element', 'separate 20-24px slate text element')
    .replace(/### Rule 6: Decorative Lines\n[\s\S]*?(?=\n### Rule 7: Spacing Standards)/u, section =>
      section.replace('### Rule 6: Decorative Lines', '### Rule 6: Decorative rectangles (ShapeElement)')
        .replace(/^line\./gmu, 'shape.'))
    .replace(/^```json\n([\s\S]*?)\n```$/gmu, (example: string, json: string) => {
      try {
        JSON.parse(json);
        // Strip insignificant whitespace only, preserving string escapes,
        // numeric spellings, duplicate keys and the order of every field.
        return '```json\n' + json.replace(/"(?:[^"\\]|\\.)*"|\s+/gu, token => token.startsWith('"') ? token : '') + '\n```';
      } catch { return example; }
    });
}

/** Prepare only the explicitly versioned restored-native request. Callers
 * retain the original request as their output/time budget basis. */
export function prepareRestoredSlidePrompt(system: string, prompt: string): { system: string; prompt: string } {
  const headings = system.split('\n').map((line) => line.trimEnd());
  if (!headings.includes('## PPT_RESTORED_NATIVE_4615')
    || ![SINGLE_COPY_SLIDE_PROMPT_VERSION, CONCRETE_ENTRY_SLIDE_PROMPT_VERSION, OBSERVATION_LED_SLIDE_PROMPT_VERSION, COHERENT_SOURCE_SLIDE_PROMPT_VERSION, RESTORED_SLIDE_PROMPT_VERSION, ARCHIVED_VISUAL_PLAN_SLIDE_PROMPT_VERSION, ARCHIVED_DOMAIN_PROFILE_SLIDE_PROMPT_VERSION, ARCHIVED_INTERNED_SOURCE_SLIDE_PROMPT_VERSION, ARCHIVED_COMPLETE_DISPLAY_SLIDE_PROMPT_VERSION, ARCHIVED_ANNOTATION_SLIDE_PROMPT_VERSION, ARCHIVED_REFERENCE_SLIDE_PROMPT_VERSION, LEGACY_RESTORED_SLIDE_PROMPT_VERSION]
      .some((version) => headings.includes(`## ${version}`))) return { system, prompt };

  const singleCopy = headings.includes(`## ${SINGLE_COPY_SLIDE_PROMPT_VERSION}`);
  const concreteEntry = singleCopy || headings.includes(`## ${CONCRETE_ENTRY_SLIDE_PROMPT_VERSION}`);
  const observationLed = concreteEntry || headings.includes(`## ${OBSERVATION_LED_SLIDE_PROMPT_VERSION}`);
  const wholePage = observationLed || headings.includes(`## ${RESTORED_SLIDE_PROMPT_VERSION}`)
    || headings.includes(`## ${COHERENT_SOURCE_SLIDE_PROMPT_VERSION}`);
  const currentReference = headings.includes(`## ${ARCHIVED_VISUAL_PLAN_SLIDE_PROMPT_VERSION}`)
    || headings.includes(`## ${ARCHIVED_DOMAIN_PROFILE_SLIDE_PROMPT_VERSION}`)
    || headings.includes(`## ${ARCHIVED_INTERNED_SOURCE_SLIDE_PROMPT_VERSION}`)
    || headings.includes(`## ${ARCHIVED_COMPLETE_DISPLAY_SLIDE_PROMPT_VERSION}`)
    || headings.includes(`## ${ARCHIVED_ANNOTATION_SLIDE_PROMPT_VERSION}`);
  const deduplicated = currentReference || headings.includes(`## ${ARCHIVED_REFERENCE_SLIDE_PROMPT_VERSION}`)
    ? deduplicateAdoptedReferences(prompt) ?? deduplicatePagePoints(prompt) : deduplicatePagePoints(prompt);
  let preparedSystem = system.replace(
    observationLed
      ? /^## Text Height Lookup Table\r?\n[\s\S]*?(?=^### Rule 3: Element Alignment\r?$)/mu
      : /^## Text Height Lookup Table\r?\n[\s\S]*?(?=^## Output Format\r?$)/mu,
    observationLed ? `${MEASURED_LAYOUT_GUIDANCE}## Design Rules\n\n` : MEASURED_LAYOUT_GUIDANCE,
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
  if (observationLed) preparedSystem = preparedSystem.replace(
    'Body text, labels and table cells must be at least 16px',
    'Body text, labels and table cells must be at least 18px',
  ).replace('text.height = from lookup table, must be ≤ shape.height - 40',
    'text.height = complete measured text height including wrapping and native padding, must be ≤ shape.height - 40')
    .replace('- ✓ [text-height] All text heights are from the lookup table (NOT estimated values like 70, 80, 90)',
      '- ✓ [text-height] Every complete measured text region, including wrapping, line-height, paragraphs and native padding, fits its authored slot')
    .replace('- ✓ [text-width] All text elements pass width calculation: `char_count ≤ (width - 20) / font_size`',
      '- ✓ [text-width] Every text region reserves its actual wrapped width and height at the authored font; do not substitute character-count estimates for playback measurement')
    .replace('- Between paragraphs: 20-30px', '- Between separate semantic groups: 20-30px; paragraphs within one text box use the native paragraph spacing')
    .replace('| Subtitle     | 24-28px          |', '| Subtitle     | 20-24px          |')
    .replace('| Key points   | 18-20px          |', '| Key points   | 22-26px          |')
    .replace('| Body text    | 16-18px          |', '| Body text    | 22-26px          |')
    .replace('| Captions     | 14-16px          |', '| Captions     | 18-20px          |')
    .replace("Author one complete editable native teaching page directly from the original sources and this page's teaching responsibilities.",
      'Author one complete editable native teaching page that fulfills coreVisibleResponsibilities. Original sources support factual accuracy for that duty; they are not a requirement to display every source detail.')
    .replace('Accurately condense wording and merge related points while retaining every essential fact, quantity, qualification, comparison subject and real relationship.',
      'Select a concise summary or faithful visual representation of the current objective. For each displayed claim, retain its necessary quantities, qualifications, comparison subjects and real relationships; background mechanisms outside that objective remain in the unchanged lecture.')
    .replace('Display groups organize meaning; they do not freeze wording or prescribe text slots, box counts or a template.',
      'sourceEvidenceGroups preserve factual context and comparison ownership; coreVisibleResponsibilities determines what this page must make visible, without prescribing text slots, box counts or a template.')
    .replace('Preserve complete essential meanings, conditions, quantities, evidence and actual diagram topology, including every branch and independent sequence.',
      'Preserve the complete core meaning and the conditions, quantities and judgment evidence needed for the current visible duty. Any adopted diagram retains its actual topology, including every branch and independent sequence.')
    .replace('Compose the entire teaching page with literal rich text. Accurately condense or combine source points, preserving facts, quantities, conditions and real relationships.',
      'Compose the entire teaching page for coreVisibleResponsibilities with literal rich text and appropriate visuals. Select the evidence needed to fulfill that duty; source catalogs also contain background for narration. Any fact you display must preserve its necessary quantities, conditions and real relationships.')
    .replace('trace every supplied visible requirement to a legible element',
      'trace coreVisibleResponsibilities and their necessary judgment evidence to legible text or a faithful visual')
    .replace('- Preserve every supplied fact and qualification. You may explain or visually organize the provided description and key points, but do not introduce unsupported facts, figures, sources, or claims.',
      '- Fulfill the current page objective and coreVisibleResponsibilities. Select supporting source facts for that purpose; do not turn the complete source inventory into visible copy. Preserve every necessary qualification of the facts you display, and do not introduce unsupported facts, figures, sources, or claims.')
    .replace('教学事实、必要条件、观察说明、解释性图注及实际所教的教学法原则继续显示。',
      '本页核心教学事实及其必要条件、观察证据和解释性图注继续显示；来源背景与讲稿细节不因此变成额外上屏清单。');
  if (concreteEntry) preparedSystem = preparedSystem
    .replace(OBSERVATION_LED_COMPOSITION_GUIDANCE, CONCRETE_ENTRY_COMPOSITION_GUIDANCE)
    .replace('EntryPoint, sharedContext, taskConnection and learningBoundary establish scope and continuity, not extra visible copy.',
      'The adopted entryPoint in coreVisibleResponsibilities establishes a visible learning duty: preserve its actual object, current conditions and question through concise text or the assigned visual. sharedContext, taskConnection and learningBoundary establish scope and continuity, not additional source-copy quotas.');
  const compositionGuidance = concreteEntry ? CONCRETE_ENTRY_COMPOSITION_GUIDANCE : OBSERVATION_LED_COMPOSITION_GUIDANCE;
  if (observationLed && !preparedSystem.includes(compositionGuidance)) {
    preparedSystem += `\n\n${compositionGuidance}`;
  }
  const finalPrompt = (wholePage || headings.includes(`## ${ARCHIVED_VISUAL_PLAN_SLIDE_PROMPT_VERSION}`)
    || headings.includes(`## ${ARCHIVED_DOMAIN_PROFILE_SLIDE_PROMPT_VERSION}`)) && hasDirectedSegmentOwner(preparedPrompt)
    ? (interned ?? preparedPrompt).replace(/^RELATIONSHIP_GRAPHICAL_PRESENTATION_V3:[^\n]*$/mu, DOMAIN_SEGMENT_ADVICE)
    : interned ?? preparedPrompt;
  return {
    system: singleCopy ? measuredSlideInstructions(preparedSystem) : preparedSystem,
    prompt: observationLed ? reservedDiagramBodySpace((singleCopy ? singleCopyPageEvidence(finalPrompt) : finalPrompt)
      .replace(/^Optional source provenance catalog \(not immutable display slots\):/mu,
        'Source evidence catalog for factual lookup and optional quotations (not a per-item visible coverage list):')
      .replace(/^Optional source text measurement examples:/mu,
        'Optional measurement examples for unchanged source quotations (not instructions to display those passages):')) : finalPrompt,
  };
}
