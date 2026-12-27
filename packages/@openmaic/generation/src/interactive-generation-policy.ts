import type { WidgetType } from './outline-types.js';
import { loadSnippet } from './prompts/loader.js';
import type { SnippetId } from './prompts/types.js';

// THU-MAIC/OpenMAIC, skills/agent-runtime/deep-interactive at this exact commit.
export const OPENMAIC_INTERACTIVE_COMMIT = 'c8f2e91a32a1df865f9ccae118e756501a384313';
export const OPENMAIC_INTERACTIVE_GENERATION_POLICY = 'openmaic-interactive-c8f2e91a';
// Keep the prior OpenMAIC skill byte-for-byte available to saved requests.
export const OPENMAIC_ADAPTIVE_INTERACTIVE_POLICY = 'openmaic-interactive-c8f2e91a-adaptive-v1';
export const OPENMAIC_AGENCY_INTERACTIVE_POLICY = 'openmaic-interactive-c8f2e91a-adaptive-v2';

export const OPENMAIC_COHERENCE_INTERACTIVE_POLICY = 'openmaic-interactive-c8f2e91a-adaptive-v3';

type AgencyPolicy = typeof OPENMAIC_AGENCY_INTERACTIVE_POLICY | typeof OPENMAIC_COHERENCE_INTERACTIVE_POLICY;
type AdaptivePolicy = typeof OPENMAIC_ADAPTIVE_INTERACTIVE_POLICY | AgencyPolicy;
export function isAgencyOpenMaicPolicy(value: unknown): value is AgencyPolicy {
  return value === OPENMAIC_AGENCY_INTERACTIVE_POLICY || value === OPENMAIC_COHERENCE_INTERACTIVE_POLICY;
}

export function isAdaptiveOpenMaicPolicy(value: unknown): value is AdaptivePolicy {
  return value === OPENMAIC_ADAPTIVE_INTERACTIVE_POLICY || isAgencyOpenMaicPolicy(value);
}

export function isOpenMaicInteractivePolicy(value: unknown): value is
  typeof OPENMAIC_INTERACTIVE_GENERATION_POLICY | AdaptivePolicy {
  return value === OPENMAIC_INTERACTIVE_GENERATION_POLICY || isAdaptiveOpenMaicPolicy(value);
}
export const OPENMAIC_INTERACTIVE_OUTLINE_CONSTRAINTS = {
  allowedTypes: ['slide', 'quiz', 'interactive'],
  firstSceneType: 'slide',
  typeMix: [{ type: 'interactive', minRatio: 0.6 }],
  allowedWidgetTypes: ['simulation', 'diagram', 'code', 'game', 'visualization3d'],
  requiredWidgetOutlineFields: ['concept'],
  noConsecutiveSameWidgetType: true,
} as const;

/** Explicit opt-in: historical outlines retain their exact authoring prompts. */
export const INTERACTIVE_GENERATION_POLICY = 'baseline-interactive-v2';
export const LEGACY_INTERACTIVE_GENERATION_POLICY = 'baseline-interactive-v1';
export type InteractiveGenerationPolicy = typeof INTERACTIVE_GENERATION_POLICY
  | typeof OPENMAIC_INTERACTIVE_GENERATION_POLICY
  | AdaptivePolicy
  | typeof LEGACY_INTERACTIVE_GENERATION_POLICY;

export function isInteractiveGenerationPolicy(value: unknown): value is InteractiveGenerationPolicy {
  return isOpenMaicInteractivePolicy(value)
    || value === INTERACTIVE_GENERATION_POLICY || value === LEGACY_INTERACTIVE_GENERATION_POLICY;
}

export const INTERACTIVE_GENERATION_BASELINE_COMMIT =
  'b133169d93f2471c52676bb281fd1790a203d571';

/**
 * The interaction-specific method comes from upstream interactive-outlines and
 * deep-interactive. Course ordering, slide authoring and quiz policy remain
 * the caller's responsibility; no extra planning call or scene quota is added.
 */
export function baselineInteractiveDesignGuidance(policy: InteractiveGenerationPolicy = INTERACTIVE_GENERATION_POLICY): string {
  if (isOpenMaicInteractivePolicy(policy)) {
    const skill = loadSnippet('openmaic-deep-interactive');
    if (policy === OPENMAIC_INTERACTIVE_GENERATION_POLICY) return skill;
    const start = skill.indexOf('## Choosing a widget type');
    if (start < 0) throw new Error('OpenMAIC deep-interactive skill is missing its widget section');
    if (isAgencyOpenMaicPolicy(policy)) {
      // Decide from what the learner needs to do, before choosing a renderer.
      return [
        '# Deep Interactive course design',
        'Start from the learner’s task. When they can investigate a question by making their own choices and observing the consequences, let them try it. Treat worked examples as starting points for exploration.',
        'A guided view can help interpret a discovery. If explanation alone serves the goal, a section can be entirely slides.',
        skill.slice(start),
      ].join('\n\n');
    }
    // Replace only the course-wide cadence. The native widget designers keep
    // their full choice of presentation, controls and rendering technology.
    return [
      '# Deep Interactive course design',
      'Choose the clearest medium for the learning goal. Prefer hands-on exploration when learners can try their own ideas and see the consequences. A guided view can help them interpret what they discovered.',
      'Keep related trials together. Give another interactive scene its own distinct learning purpose. When an illustration and explanation convey as much, use a slide. A section can be entirely slides.',
      skill.slice(start),
    ].join('\n\n');
  }
  return loadSnippet(policy === LEGACY_INTERACTIVE_GENERATION_POLICY
    ? 'baseline-interactive-design-v1' : 'baseline-interactive-design-v2');
}

const CONTENT_SNIPPETS = {
  simulation: 'baseline-interactive-simulation-v1',
  diagram: 'baseline-interactive-diagram-v1',
  code: 'baseline-interactive-code-v1',
  game: 'baseline-interactive-game-v1',
  visualization3d: 'baseline-interactive-visualization3d-v1',
} as const satisfies Partial<Record<WidgetType, SnippetId>>;

interface ContentPrompt {
  system: string;
  user: string;
}

const LEGACY_DECORATIVE_INTERACTION = `2. **No Decorative Interaction**: Every operation must help learners predict,
   apply, observe, compare, explain or revise the supplied content. Navigation,
   camera movement and disclosure alone do not establish task evidence.`;

const DIAGRAM_EXPLORATION = `2. **Task-grounded Structural Exploration**: Adopted node expansion, focus,
   path inspection or detail disclosure can be the meaningful operation when it
   exposes the supplied hierarchy, mechanism or relationships. Decorative page
   changes or clicks without relevant teaching content do not establish evidence.
   Follow the adopted task's evidence and completion condition; do not add a
   question, required submission or operation count.`;

const SPATIAL_EXPLORATION = `2. **Task-grounded Spatial Exploration**: Adopted orbit, zoom or view changes
   can be the meaningful operation when they reveal relevant shape, occlusion,
   orientation or spatial relationships. Decorative camera motion without
   relevant teaching content does not establish evidence. Follow the adopted
   task's evidence and completion condition; do not add a question, required
   submission or viewpoint count.`;

/**
 * Versioned content prompt construction. Reconcile the two legacy exploration
 * restrictions before adding the baseline method; unpinned callers continue to
 * use the original templates without passing through this function.
 */
export function buildBaselineInteractiveContentPrompt(
  widgetType: WidgetType,
  prompt: ContentPrompt,
  policy: InteractiveGenerationPolicy = INTERACTIVE_GENERATION_POLICY,
  playerManagedNavigation = false,
): ContentPrompt {
  if (widgetType === 'procedural-skill') return prompt;
  let { system, user } = prompt;

  if (widgetType === 'diagram') {
    system = system.replace(
      '2. **Complete adopted graph visible** on load. Only an explicitly adopted teaching progression may reveal structure in steps; all initial teaching targets must remain visible',
      '2. **Adopted initial visibility**: Show a meaningful initial structure and all initial teaching targets on load. Preserve the complete adopted graph; reveal or expand other nodes through the adopted structural exploration or teaching progression',
    );
    user = user.replace(LEGACY_DECORATIVE_INTERACTION, DIAGRAM_EXPLORATION).replace(
      `Show the Complete adopted structure visible on load, including all initial
teaching targets. Only an explicit adopted teaching progression permits step
controls. Preserve real nodes, relations, directions, conditions and independent
branches; inspect secondary detail only where it serves the actual task.`,
      `Show the adopted initial structure and every initial teaching target on load.
Preserve every adopted node, relation, direction, condition and independent
branch in the diagram. Follow the adopted task's node expansion, focus, path
inspection or progressive reveal; material outside the initial view remains
reachable through those controls. When no such exploration is adopted, show the
complete structure. Keep stage targets visible during their bound narration.`,
    ).replace(
      `Do not turn the diagram into a slide deck with only 下一步/上一步, next/previous,
reveal, or 查看详情/view-details controls; navigation alone is not an operation.`,
      `Adopted expansion, path inspection and detail disclosure must expose the real
diagram relationships. Do not replace that exploration with decorative slide
flips or controls that reveal no relevant teaching content. Retain the adopted
evidence and completion condition without adding another exercise.`,
    );
  } else if (widgetType === 'visualization3d') {
    user = user.replace(LEGACY_DECORATIVE_INTERACTION, SPATIAL_EXPLORATION);
  }

  if (policy === LEGACY_INTERACTIVE_GENERATION_POLICY) {
    return { system: `${system}\n\n${loadSnippet(CONTENT_SNIPPETS[widgetType])}`, user };
  }

  if (widgetType === 'diagram') {
    // Keep the example, the action bridge and the authored target IDs under
    // one convention. Historical contracts keep their original templates.
    system = system
      .replaceAll('id="node-n1"', 'id="n1"')
      .replaceAll('id="node-{id}"', 'id="{id}"')
      .replace(`// Apply state keyed by node id. Use the same convention as REVEAL_ELEMENT:
      // each diagram node is \`id="{id}"\` (matching the JSON node ids).`,
      '// Apply state using the exact adopted DOM id, matching the JSON node id.')
      .replace("document.getElementById('node-' + key) || document.querySelector('[data-node=\"' + key + '\"]')",
        'document.getElementById(key)')
      .replace('### Element Naming Convention\n\nSo highlight/annotate/reveal can target nodes, give each node a stable id:',
        `### Element Naming Convention

Use each supplied teaching target ID verbatim as the unique id of the actual control, readout or SVG group. Use the same ID in the markup, render code and action listener. Declare the elements for initialVisibleTargetIds directly in the HTML or SVG markup. When data or viewport size changes, update their attributes and children without replacing the target elements. Render the real controls and content before signaling ready; every initial target must be visible and usable then.

Use stable IDs for other diagram elements too:`)
      .replace('- Edge labels: `id="edge-{from}-{to}"` if they need to be targeted.',
        '- Use `id="edge-{from}-{to}"` only for edge labels without a supplied teaching target ID.');
  } else if (widgetType === 'visualization3d') {
    system = system.replace(
      'Use stable semantic IDs for every important control and result. Prefer `id="{variable}-slider"` for parameter inputs, `id="{action}-btn"` for actions, `id="node-{id}"` for diagram nodes, `id="output"` for code output, and `id="code-input"` for a code textarea/editor fallback.',
      'Use each supplied teaching target ID verbatim on its actual DOM control, visual object or result, including when re-rendering. Declare initial targets in the page markup. Use descriptive IDs such as `id="speed-slider"` or `id="reset-camera"` only for controls outside the teaching plan.',
    ).replace("\n          || document.getElementById('node-' + key)", '');
  }

  // The new role replaces the old response/evidence contract rather than
  // leaving an assessment prompt above a contradictory exploration addendum.
  system = system.replace(/^(# [^\n]+\n\n)[\s\S]*?(?=\n## )/,
    '$1Generate a working concept exploration. Preserve the supplied facts, model, controls and observable relationships. Teach through manipulation and immediate explanations; knowledge assessment belongs to the separate section quiz.\n');
  user = replaceSection(user, widgetType === 'simulation' ? 'Knowledge Teaching' : 'Teaching behavior',
    loadSnippet('baseline-interactive-exploration-v2'));
  user = replaceSection(user, widgetType === 'simulation'
    ? 'Executable controls and Activity Completion Protocol' : 'Activity Completion Protocol',
    playerManagedNavigation && widgetType === 'simulation' ? '' : EXPLORATION_LIFECYCLE);
  user = user.replace('## Adopted task (authoritative)', '## Exploration source configuration')
    .replace('## Adopted task and configuration', '## Exploration source configuration')
    .replace('## Teaching and operation plan', '## Visible targets and exploration plan')
    .replace('## Adopted visible targets and operation phases', '## Visible targets and exploration plan');

  if (widgetType === 'simulation') {
    system = system.replace(
      '- **A current-run reset returns simulated variables to the adopted starting state while retaining submitted results from other comparison conditions.** A full-activity clear is a separate control that clears all records and lifecycle completion, with a distinct label such as “清空全部记录”.',
      '- A reset restores the model and controls to their initial values, clears optional comparison snapshots and resets the host activity. Comparison snapshots, when useful, are automatic or optional; they are not required submissions.',
    ).replace('retain submitted observations from other conditions needed for comparison.',
      'keep any optional comparison snapshots useful for understanding the relationship.')
      .replace('Restore all current-run variables for a run reset; clear all evidence only for the separately labeled full-activity clear',
        'Restore model variables and controls, clear optional snapshots, and signal activity reset')
      .replace('Current-run restoration preserves prior comparison records; full-activity clearing removes all records and signals lifecycle reset',
        'Reset restores the exploration and signals lifecycle reset; comparison snapshots remain optional')
      .replace('**Visible animation: Objects visibly move/rotate when simulation runs**',
        '**Visible response: The actual model or readouts change when controls change**')
      .replace('**Animation is OBVIOUS, not subtle - user can tell simulation is running**',
        '**Only time-evolving models need an animation loop and run/pause controls**');
  } else if (widgetType === 'diagram') {
    user = user.replace('Retain the adopted\nevidence and completion condition without adding another exercise.',
      'Explain the currently inspected relationship immediately. The learner\nchooses when to finish exploring without an evidence or answer gate.');
  } else if (widgetType === 'code') {
    system = replaceSection(system, 'Widget Config Schema', `## Widget Config Schema

Embed the adopted language, starterCode, inputs and concept in widget-config.
This is an editable explanatory playground: display real output, errors and
useful variable traces. Do not add testCases, answer keys, hidden tests or a
pass/fail panel to this concept exploration.`)
      .replace('- Apply only supplied test/answer criteria; otherwise explain actual execution behavior',
        '- Explain the actual execution behavior and current output; assessment remains in the section quiz')
      .replace('- A working reset restores code, inputs, task evidence and feedback; completion follows the adopted task',
        '- A working reset restores code, inputs and output; the learner chooses when to finish exploring')
      .replace('- Test cases should be collapsible on small screens',
        '- Keep output and explanatory traces readable on small screens')
      .replace('- [ ] Test cases show pass/fail clearly',
        '- [ ] Actual output and errors are visible without a pass/fail gate');
    user = replaceSection(user, 'Supplied test cases and hints', '');
    user = replaceSection(user, 'Code behavior', `## Code behavior

Keep a real editable program and supported Run/output path. Let the learner
change code or inputs freely, inspect actual output and relevant variable
traces, and see an explanation of the current execution. Preserve the supplied
sandbox, local runtime, initialization and error recovery. Do not turn program
output into an answer to submit or require passing tests before continuing.`);
  } else if (widgetType === 'game') {
    user = replaceSection(user, 'Adopted mode', `## Exploration mechanism

Use the supplied knowledge rules and playable controls. A source gameType=quiz
or copied exercise configuration does not authorize a quiz here: use its facts
for immediate explanations and leave answer collection to the section quiz.`);
    system = replaceSection(system, 'Task mode', `## Task mode

Implement the supplied playable mechanism and knowledge rules. Manipulation,
placement or strategy changes the visible model immediately; explain the
current consequences and constraints beside it. A modeled constraint violation
is a useful state to explain, not an incorrect answer or completion failure.
Knowledge questions, answer forms and mastery checks belong to the section quiz.`);
    system = replaceSection(system, 'Teaching and visual design', `## Teaching and visual design

Give the playable model the main visual area, with reachable controls and
short live explanations. Keep the source facts, quantities and limits accurate.
Use automatic comparisons only when they help understanding. Do not add scores,
rankings, timers or a question/submit panel. Keep controls usable after finishing.`);
    system = replaceSection(system, 'Executable HTML and activity lifecycle', EXPLORATION_LIFECYCLE);
    user = replaceSection(user, 'Explicit scoring configuration', '');
  }

  return { system, user };
}

/** Replace exactly one heading and its body, keeping surrounding model/runtime
 * instructions intact. Historical prompts never pass through these changes. */
function replaceSection(markdown: string, heading: string, replacement: string): string {
  const marker = `## ${heading}\n`;
  const start = markdown.indexOf(marker);
  if (start < 0) throw new Error(`Missing interactive prompt section: ${heading}`);
  const next = markdown.indexOf('\n## ', start + marker.length);
  return markdown.slice(0, start) + (replacement ? `${replacement.trim()}\n\n` : '')
    + (next < 0 ? '' : markdown.slice(next + 1));
}

const EXPLORATION_LIFECYCLE = `## Exploration controls and classroom lifecycle

- Initialize the model and bind working controls after DOM readiness. Call
  window.__maicActivity.ready() when the initial view and required runtime work.
  Use the host API when present; do not redefine it. Standalone HTML must also
  work when the host is absent.
- Keep a small neutral “完成探索” or “继续课程” control, separate from the main
  exploration controls. Its click calls window.__maicActivity.complete() and
  may include actual current state in responses. Mark it data-activity-complete.
  It is learner-controlled navigation, not a submission, correctness judgement
  or proof of mastery. Leave it enabled without requiring an answer, explanation,
  saved record, minimum operation count, visited views or elapsed time. Never
  finish automatically on load, the first manipulation or an animation ending.
- Render explanations immediately as the state changes, before any completion
  click. Keep the model and controls usable after completion so manual-navigation
  classrooms can continue exploring.
- Provide a working “重置探索” control marked data-activity-reset. Restore the
  model and controls, clear optional comparison snapshots and call
  window.__maicActivity.reset(). Do not require two reset controls or a records
  form when the exploration does not need them.
- Preserve the existing message listener using event.data.type and
  target/state/content, stable teaching target ids and local runtime paths.
  For every supplied teaching target ID, put that exact ID on the real DOM
  element and preserve it on re-render. Naming examples for other controls
  do not add prefixes or suffixes to a supplied ID.
  Real interaction events remain process evidence; do not fabricate student
  answers, scores or a judgement that the learner has understood.`;
