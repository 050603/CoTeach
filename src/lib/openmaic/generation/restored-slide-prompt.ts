export const RESTORED_SLIDE_PROMPT_VERSION = 'restored-native-prompt-v3-balanced-content-panels';

const SOURCES_HEADING = '## Current adopted teaching sources and page responsibilities\n';
const SOURCES_SUFFIX = '\nSource passages and course metadata';
const KEY_POINTS_HEADING = '- **Key Points**:';
const VISUAL_INTENT_HEADING = '- **Visual Intent**:';

const MEASURED_LAYOUT_GUIDANCE = `## Native layout and playback measurement
Author one complete editable native page with readable typography and clear visual hierarchy. Body text, labels and table cells must be at least 16px; retain the supplied title hierarchy and 50px canvas margins. Preserve complete essential meanings, conditions, quantities, evidence and actual diagram topology, including every branch and independent sequence.
Native text has 10px padding on every side, a default line-height of 1.5 times the font size, and 5px spacing between paragraphs (no trailing paragraph space). Reserve the complete text region, including this padding, paragraph spacing and every naturally wrapped line; font size alone or an undersized authored height does not locate the last line. Allow natural line wrapping and use separate <p> tags for semantic paragraphs rather than every wrapped line. Related continuous text may share one rich-text element so each fragment does not add its own padding. Leave at least 8px between the complete text region and unrelated foreground content or an adjacent emphasis box. A background container may enclose its own text and visuals.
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

/** Prepare only the explicitly versioned restored-native request. Callers
 * retain the original request as their output/time budget basis. */
export function prepareRestoredSlidePrompt(system: string, prompt: string): { system: string; prompt: string } {
  const headings = system.split('\n').map((line) => line.trimEnd());
  if (!headings.includes('## PPT_RESTORED_NATIVE_4615')
    || !headings.includes(`## ${RESTORED_SLIDE_PROMPT_VERSION}`)) return { system, prompt };

  const deduplicated = deduplicatePagePoints(prompt);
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
  return {
    system: preparedSystem,
    prompt: (deduplicated ?? prompt).replace(/^5\. All TextElement `height` values[^\n]*(?:\n|$)/mu, ''),
  };
}
