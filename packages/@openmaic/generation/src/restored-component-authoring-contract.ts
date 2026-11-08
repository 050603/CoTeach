import type { SceneOutline } from './outline-types.js';
import { adoptedContentContract } from './component-authoring-contract.js';
import type { AuthoringContentItem, AuthoringContentRequirement, AuthoringTextAllocation } from './authoring-content.js';
import { DIAGRAM_AUTHORING_CONTRACT, diagramOutputIds, projectExplicitBranchDiagram, type DiagramAllocation } from './diagram-compiler.js';

/** Native design contract restored from 4615a98d; current topology compilation remains authoritative. */
/** Keep the native slide authoring vocabulary; compile only local components. */
const PREVIOUS_RELATIONSHIP_ADVICE = '\nRELATIONSHIP_PRESENTATION_V1: The host preserves the exact graph and may compile it as numbered steps, common premises with condition/result rows, or a grouped relationship table when connectors cannot fit. An empty allocation list means no readable node-and-arrow layout was measured; reserve a broad readable relationship area for these alternatives instead of squeezing boxes or adding duplicate lines. If necessary the host uses multiple native frames on this same course page; do not add course pages, shrink text or omit any node, condition, edge label, return or independent group.';
const PREVIOUS_GRAPHICAL_ADVICE = '\nRELATIONSHIP_GRAPHICAL_PRESENTATION_V2: The host preserves the exact graph and readable graphical structure: distinct rounded node cards, routed directional arrows, relation-label channels and explicit condition branches. An empty allocation list means no readable original node-and-arrow layout was measured; reserve a broad relationship area for structured flow cards instead of converting the graph into a prose paragraph or adding duplicate native lines. The host may measure a compact 18px or 16px graph before changing its arrangement, never omit content or guess a scale. If necessary the host uses multiple graphical frames on this same course page; do not add course pages or omit any node, condition, edge label, return or independent group.';

const RELATIONSHIP_ADVICE = '\nRELATIONSHIP_GRAPHICAL_PRESENTATION_V3: The host preserves the exact graph as complete readable graphical structure: distinct rounded node cards, routed directional arrows, relation-label channels and explicit condition branches. The default is one complete static frame. Capacity must never introduce steps, hidden nodes or prose rows naming source, relation and target. Only presentationMode="teaching-steps" explicitly requests a teaching progression. Keep every node, condition, edge label, return and independent group. Fit the measured rectangle by selecting its orientation and page composition; a larger reserved region or planned page split is required when it does not fit.';
type RelationshipAdvice = boolean | 'v1' | 'v2';
type ReservedDiagramAllocation = { left: number; top: number; width: number; height: number };

export function restoredComponentAuthoringContract(outline: Pick<SceneOutline, 'visualIntent' | 'presentationTypography'>, diagramAllocations: DiagramAllocation[] = [], legacyRelationshipAdvice: RelationshipAdvice = false, reservedAllocation?: ReservedDiagramAllocation,
  authoringContent?: readonly AuthoringContentItem[], textAllocations?: readonly AuthoringTextAllocation[],
  requirements?: readonly AuthoringContentRequirement[], wholePageAuthoring = false): { system: string; user: string } {
  const contract = {
    system: `## Optional first-draft measured components
Keep the complete native slide design: editable elements, shapes, tables, charts, rich text emphasis, borders, accent bars, pictures and the authored page hierarchy. Return {"background":...,"elements":[...],"components":[...]}. Components are optional local helpers; do not replace the page with a flow layout or split it into continuation pages. Preserve a coherent teaching page, with concise visible evidence and deeper spoken reasoning in narration.
Use the original typography and content-specific composition from the slide design instructions. All visible text is measured with the playback font. Preserve semantic paragraph breaks; a short label must not leave a single Chinese character, including its punctuation, alone on a wrapped line. Allocate enough width and height at the chosen readable font size; do not omit meaning to fit.
Optional text component: {"kind":"textBox","id":"stable-id","left":60,"top":140,"width":360,"height":90,"text":"a concise statement","fontSize":18,"bold":false,"color":"#334155","role":"body|label|title"}. Height is an estimate; the compiler uses the measured height and checks it against nearby foreground content and the slide boundary. Do not assign a guessed hard maxHeight to fit text. Use native text elements for mixed emphasis, colors, or font sizes.
Optional aligned label component: {"kind":"labelGrid","id":"stable-id","left":60,"top":140,"width":880,"height":200,"rows":[{"header":"dimension","cells":["first","second"]}],"fontSize":16}. Native tables remain available and preferred for genuine tables.
Planned relationship component: {"type":"diagram","id":"stable-id","left":60,"top":140,"width":880,"height":330,"topology":"sequence|cycle|branch","nodes":[{"id":"a","label":"step"},{"id":"b","label":"next"}]}. ${reservedAllocation ? 'Its rectangle is fixed by HOST_RESERVED_DIAGRAM_RECTANGLE before page composition; optional accentColor/nodeFill/textColor belong to your page design;' : 'Its rectangle and optional accentColor/nodeFill/textColor belong to your page design;'} the compiler supplies the exact planned nodes and edges. The planned annotation supplies explanatory evidence, not an obligation to repeat a full source paragraph inside the graph. Select a concise accurate annotation only if helpful, or display its needed meaning in nearby native text; include it explicitly as component.annotation and reserve measured space when selected. Do not draw duplicate diagram nodes/connectors in native elements.
Explicit branch edges, feedback, and sequenceGroups preserve the authoritative topology; independent sequences never gain cross-process connectors.
Arrows, connecting lines, aligned pairs and visual correspondence assert a real teaching relationship. Do not force introductory examples into a one-to-one mapping with concepts, or invent a correspondence, hierarchy or causal link not established by the supplied teaching design. If examples are only an introduction, present them as shared context without misleading connectors.
Components compile inside their allocated rectangles in this same first response. Background surfaces may deliberately contain foreground elements. Keep unrelated foreground content outside each component allocation. Include each required media resource as a native image/video in the page where it supports observation.${outline.visualIntent?.diagram?.topology === 'graph' ? `\n${DIAGRAM_AUTHORING_CONTRACT}` : ''}`,
    user: outline.visualIntent?.diagram
      ? `Return native editable elements with exactly one local diagram component for this authoritative relationship: ${JSON.stringify(outline.visualIntent.diagram)}\nMeasured feasible diagram rectangles for complete node and edge labels, before an optional selected annotation: ${JSON.stringify(diagramAllocations)}${reservedAllocation ? `. HOST_RESERVED_DIAGRAM_RECTANGLE: ${JSON.stringify(reservedAllocation)}. Emit the planned diagram at exactly this measured rectangle. Compose the title and other foreground content outside it; the remaining native page layout and visual styling are yours.` : '. Choose one complete width/height pair or a rectangle at least as wide AND as high as one pair. A smaller arbitrary rectangle will not fit. You choose its left/top and the rest of the native page layout. Keep left >= 50, top >= 50, left+width <= 950 and top+height <= 512.5; reserve the page title and keep unrelated foreground content outside the chosen rectangle. The diagram is one local region, not the whole-page layout.'}`
        + (legacyRelationshipAdvice === true ? '' : legacyRelationshipAdvice === 'v1' ? PREVIOUS_RELATIONSHIP_ADVICE : legacyRelationshipAdvice === 'v2' ? PREVIOUS_GRAPHICAL_ADVICE : RELATIONSHIP_ADVICE)
      : 'Return native editable elements, with optional local text or label components only where helpful. Preserve the page composition and rich text styles.',
  };
  if (wholePageAuthoring) {
    const wholePage = {
    system: `${contract.system}\n\n## Whole-page source-grounded composition\nCompose the entire teaching page with literal rich text. Accurately condense or combine source points, preserving facts, quantities, conditions and real relationships. Choose visual groups and reading order from meaning; source IDs do not impose immutable wording, one box per item, or a reference-slot quota. Optional sourceContentIds on native text, shape.text and table cells may identify the sources of a paraphrase. Exact contentRef/paragraphRefs remain accepted for convenient unchanged quotations, but are not required. Use measured text dimensions as optional examples; measure the actual authored wording and font. Do not insert copied catalog paragraphs to satisfy missing reference coverage. Preserve the complete planned diagram and required media. The authoritative graph may be drawn once with native labeled shapes/text and correctly directed native lines, or once with the measured local diagram component. Never include both copies. The component's reserved rectangle applies when choosing that component; a complete native drawing belongs to your whole-page composition and must visibly retain every exact node, directed edge and relation label.${requirements?.length ? '\nOnly the explicitly protected teaching-material units below override the optional wording rule: render their complete objects, conditions, quantities and comparisons with contentRef/paragraphRefs or exact table-cell references. Their facts are compiled from the adopted material, not rewritten in this call. Reserve readable space for them; keep concept explanations and the rest of the composition flexible. No provenance or fictional-case notices belong on the page.' : ''}`,
    user: `${contract.user.replace('Return native editable elements with exactly one local diagram component for this authoritative relationship:', 'Return native editable elements with one complete native drawing or exactly one local diagram component for this authoritative relationship:')}${authoringContent?.length ? `\nOptional source provenance catalog (not immutable display slots): ${JSON.stringify(authoringContent)}${textAllocations?.length ? `\nOptional source text measurement examples: ${JSON.stringify(textAllocations)}` : ''}` : ''}${requirements?.length ? `\nProtected teaching-material units (each requires one complete alternative): ${JSON.stringify(requirements)}` : ''}`,
    };
    if (requirements?.length) {
      wholePage.system = wholePage.system
        .replace('source IDs do not impose immutable wording, one box per item, or a reference-slot quota.',
          'general concept source IDs do not impose immutable wording or a reference-slot quota; the explicitly protected teaching-material units retain exact facts without prescribing one box per item.')
        .replace('Optional sourceContentIds on native text, shape.text and table cells may identify the sources of a paraphrase. Exact contentRef/paragraphRefs remain accepted for convenient unchanged quotations, but are not required.',
          'Use exact contentRef/paragraphRefs or exact native table-cell references for protected teaching-material units. Other sourceContentIds remain optional provenance for paraphrased concept explanations.')
        .replace('Do not insert copied catalog paragraphs to satisfy missing reference coverage.',
          'Reserve readable space for all protected material units; the compiler may restore a missing exact unit in measured free space. Other catalog paragraphs need not be copied for coverage.');
      wholePage.user = wholePage.user.replace('Optional source provenance catalog (not immutable display slots):',
        'Display catalog (only explicitly protected teaching-material IDs require exact slots):');
    }
    return wholePage;
  }
  // Absence preserves the exact published native7 prompt. The new reference
  // contract extends actual native slots, without a whole-page layout grammar.
  return authoringContent?.length ? adoptedContentContract(contract, authoringContent, 'native',
    textAllocations, outline.presentationTypography, true, requirements) : contract;
}

/** Check the current structural contract before recognizing the former
 * single-root rejection. Invalid edges, disconnected graphs and cycles must
 * never acquire a compatible request through this local compiler migration. */
function hadRejectedBranchRoots(outline: Pick<SceneOutline, 'visualIntent'>): boolean {
  const diagram = outline.visualIntent?.diagram;
  if (diagram?.topology !== 'branch' || !Array.isArray(diagram.edges)) return false;
  try {
    diagramOutputIds(diagram, 'legacy-unmeasured-branch');
    return diagram.nodes.filter((node) => !diagram.edges!.some((edge) => edge.to === node.id)).length > 1;
  } catch { return false; }
}

/** Reconstruct the exact pre-fix request, never a relaxed source key.
 * An explicit multi-source branch or a sequence mislabeled over an explicit
 * branch previously had no measurable allocations. Its saved response still
 * belongs to that complete old prompt.
 * Only the derived rectangle advice is restored; callers must match the full
 * saved request hash, model and outline before reusing any response. */
export function previousUnmeasuredDiagramPrompt(outline: Pick<SceneOutline, 'visualIntent'>, prompt: string): string | null {
  const diagram = outline.visualIntent?.diagram;
  if (!diagram || projectExplicitBranchDiagram(diagram) === diagram && !hadRejectedBranchRoots(outline)) return null;
  const prefix = `Return native editable elements with exactly one local diagram component for this authoritative relationship: ${JSON.stringify(diagram)}\nMeasured feasible diagram rectangles for complete node and edge labels, before an optional selected annotation: `;
  const start = prompt.indexOf(prefix);
  if (start < 0 || prompt.indexOf(prefix, start + prefix.length) >= 0) return null;
  const end = prompt.indexOf('. Choose one complete width/height pair', start + prefix.length);
  if (end < 0) return null;
  let allocations: unknown;
  try { allocations = JSON.parse(prompt.slice(start + prefix.length, end)); }
  catch { return null; }
  if (!Array.isArray(allocations) || !allocations.length) return null;
  const current = restoredComponentAuthoringContract(outline, allocations).user;
  if (prompt.slice(start, start + current.length) !== current) return null;
  return prompt.slice(0, start) + restoredComponentAuthoringContract(outline).user
    + prompt.slice(start + current.length);
}

/** A compiler improvement may add feasible rectangles after the original
 * preferred choices. Reconstruct only exact published contracts containing a
 * nonempty prefix of those still-supported choices. This does not relax the
 * source, model, system, other prompt text or saved provider request identity.
 * The caller must compile and inspect the original response with today's
 * compiler; this helper never declares a draft valid. */
export function previousMeasuredDiagramPrefixPrompts(outline: Pick<SceneOutline, 'visualIntent'>, prompt: string): string[] {
  const diagram = outline.visualIntent?.diagram;
  if (!diagram) return [];
  const prefix = `Return native editable elements with exactly one local diagram component for this authoritative relationship: ${JSON.stringify(diagram)}\nMeasured feasible diagram rectangles for complete node and edge labels, before an optional selected annotation: `;
  const start = prompt.indexOf(prefix);
  if (start < 0 || prompt.indexOf(prefix, start + prefix.length) >= 0) return [];
  const end = prompt.indexOf('. Choose one complete width/height pair', start + prefix.length);
  if (end < 0) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(prompt.slice(start + prefix.length, end)); } catch { return []; }
  if (!Array.isArray(parsed) || parsed.length < 2 || parsed.length > 8 || !parsed.every(value =>
    value && typeof value === 'object' && Object.keys(value).length === 2
    && Number.isFinite(value.width) && value.width > 0 && Number.isFinite(value.height) && value.height > 0)) return [];
  const allocations: DiagramAllocation[] = parsed;
  if (new Set(allocations.map(value => JSON.stringify(value))).size !== allocations.length) return [];
  const current = restoredComponentAuthoringContract(outline, allocations).user;
  if (prompt.slice(start, start + current.length) !== current) return [];
  return Array.from({ length: allocations.length - 1 }, (_, index) =>
    prompt.slice(0, start) + restoredComponentAuthoringContract(outline, allocations.slice(0, allocations.length - index - 1)).user
      + prompt.slice(start + current.length));
}

/** Read the exact published typed paragraph, retaining every surrounding byte.
 * This is deliberately not a prompt normalizer: unrecognized instructions,
 * extra allocation keys and duplicate contract paragraphs are rejected. */
function publishedMeasuredDiagramPrompt(outline: Pick<SceneOutline, 'visualIntent'>, prompt: string, allowEmpty = false): {
  before: string; after: string; allocations: DiagramAllocation[]; legacyAdvice: RelationshipAdvice;
  reservedAllocation?: ReservedDiagramAllocation;
} | null {
  const diagram = outline.visualIntent?.diagram;
  if (!diagram) return null;
  const prefix = `Return native editable elements with exactly one local diagram component for this authoritative relationship: ${JSON.stringify(diagram)}\nMeasured feasible diagram rectangles for complete node and edge labels, before an optional selected annotation: `;
  const start = prompt.indexOf(prefix);
  if (start < 0 || prompt.indexOf(prefix, start + prefix.length) >= 0) return null;
  const reservedMarker = '. HOST_RESERVED_DIAGRAM_RECTANGLE: ';
  const reservedStart = prompt.indexOf(reservedMarker, start + prefix.length);
  const freeStart = prompt.indexOf('. Choose one complete width/height pair', start + prefix.length);
  const end = reservedStart >= 0 && (freeStart < 0 || reservedStart < freeStart) ? reservedStart : freeStart;
  if (end < 0) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(prompt.slice(start + prefix.length, end)); } catch { return null; }
  if (!Array.isArray(parsed) || (!allowEmpty && !parsed.length) || parsed.length > 8 || !parsed.every(value =>
    value && typeof value === 'object' && Object.keys(value).length === 2
    && Number.isFinite(value.width) && value.width > 0 && Number.isFinite(value.height) && value.height > 0)) return null;
  const allocations: DiagramAllocation[] = parsed;
  if (new Set(allocations.map(value => JSON.stringify(value))).size !== allocations.length) return null;
  let reservedAllocation: ReservedDiagramAllocation | undefined;
  if (end === reservedStart) {
    const reservedEnd = prompt.indexOf('. Emit the planned diagram at exactly this measured rectangle.', end + reservedMarker.length);
    if (reservedEnd < 0 || prompt.indexOf(reservedMarker, reservedStart + reservedMarker.length) >= 0) return null;
    let reserved: unknown;
    try { reserved = JSON.parse(prompt.slice(end + reservedMarker.length, reservedEnd)); } catch { return null; }
    if (!reserved || typeof reserved !== 'object' || Array.isArray(reserved)
      || Object.keys(reserved).length !== 4
      || !['left', 'top', 'width', 'height'].every(key => key in reserved
        && typeof (reserved as Record<string, unknown>)[key] === 'number'
        && Number.isFinite((reserved as Record<string, unknown>)[key]))) return null;
    const rectangle = reserved as ReservedDiagramAllocation;
    if (rectangle.left < 50 || rectangle.top < 50 || rectangle.width <= 0 || rectangle.height <= 0
      || rectangle.left + rectangle.width > 950 || rectangle.top + rectangle.height > 512.5
      || !allocations.some(pair => pair.width === rectangle.width && pair.height === rectangle.height)) return null;
    reservedAllocation = rectangle;
  }
  for (const legacyAdvice of [false, 'v2', 'v1', true] as const) {
    const contract = restoredComponentAuthoringContract(outline, allocations, legacyAdvice, reservedAllocation).user;
    if (prompt.slice(start, start + contract.length) !== contract) continue;
    return { before: prompt.slice(0, start), after: prompt.slice(start + contract.length), allocations, legacyAdvice, reservedAllocation };
  }
  return null;
}

/** A stored request may recommend larger rectangles than today's compiler.
 * Recognize it only from its original complete published contract. Every old
 * choice must still satisfy a current feasible pair. A stored exact empty
 * advice paragraph is also recognizable, never inferred from missing data.
 * Actual returned geometry
 * still has to pass current compilation and browser checks. The caller must
 * independently match the original request hash, source, system and model. */
export function isPreviousMeasuredDiagramPrompt(outline: Pick<SceneOutline, 'visualIntent'>,
  currentPrompt: string, previousPrompt: string): boolean {
  if (currentPrompt === previousPrompt) return false;
  const current = publishedMeasuredDiagramPrompt(outline, currentPrompt, true);
  const previous = publishedMeasuredDiagramPrompt(outline, previousPrompt, true);
  return Boolean(current && previous && current.before === previous.before && current.after === previous.after
    && Boolean(current.reservedAllocation) === Boolean(previous.reservedAllocation)
    && previous.allocations.every(old => current.allocations.some(now => old.width >= now.width && old.height >= now.height)));
}

/** Reconstruct only the typed allocation paragraph inside an unprepared
 * request. Callers must also compare the complete prepared provider prompt
 * and original request fingerprint; this function alone grants no reuse. */
export function restorePublishedMeasuredDiagramPrompt(outline: Pick<SceneOutline, 'visualIntent'>,
  currentPrompt: string, savedProviderPrompt: string): string | null {
  const current = publishedMeasuredDiagramPrompt(outline, currentPrompt, true);
  const saved = publishedMeasuredDiagramPrompt(outline, savedProviderPrompt, true);
  if (!current || !saved || Boolean(current.reservedAllocation) !== Boolean(saved.reservedAllocation)
    || !saved.allocations.every(old =>
    current.allocations.some(now => old.width >= now.width && old.height >= now.height))) return null;
  return current.before + restoredComponentAuthoringContract(outline, saved.allocations, saved.legacyAdvice, saved.reservedAllocation).user + current.after;
}
