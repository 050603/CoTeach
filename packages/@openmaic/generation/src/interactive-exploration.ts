import type { SceneOutline, WidgetType } from './outline-types.js';
import { loadSnippet } from './prompts/loader.js';
import { resolveWidgetDesignIdea } from './widget-outline-format.js';

/** Display state, shared action scope and isolated styles adapted from
 * THU-MAIC/OpenMAIC 2a703cc, b941eb8 and eea56ba. The host owns the
 * lifecycle for synchronous explorations only when the caller opts in. */
export const INTERACTIVE_V3_UPSTREAM_COMMIT = 'e381647b94f6cca53a8b7dafba4dc1537900df04';
export type ExplorationWidget = Exclude<WidgetType, 'procedural-skill'>;

export function supportsPlayerManagedExploration(widget: WidgetType | undefined): boolean {
  return widget === 'simulation' || widget === 'diagram' || widget === 'game';
}

const PLAYER_LIFECYCLE = `## Player-managed exploration
The player checks readiness after load and handles both navigation events. Initialize the model, render the initial view and bind controls synchronously on DOM readiness. Do not call or redefine window.__maicActivity. Do not write a completion handler. The reset click handler must restore the real model and render synchronously. Do not cancel either native click.`;

const WIDGET_LIFECYCLE = `## Widget-managed exploration
Use the host API when present without redefining it. Call window.__maicActivity.ready() once only after the required runtime, initial model, visible controls and listeners actually work. The learner's completion click calls window.__maicActivity.complete(). The reset handler restores state and renders before calling window.__maicActivity.reset(). Keep standalone operation usable when the host is absent. Surface actual initialization errors and a local recovery action, never a permanent loading overlay or false readiness.`;

const TYPES: Record<ExplorationWidget, string> = {
  simulation: `## Simulation
Use a real model implemented in SVG, Canvas or the DOM. Connect the adopted inputs to actual geometry, measured readouts and a short causal explanation. Preserve reference positions, scales, variable ranges, units and model limits. For motion, compute from elapsed time and a single animation loop. Use run/pause only if time is part of the model. Reset must cancel any previous run and restore the true starting state.`,
  diagram: `## Interactive diagram
Use semantic SVG. Preserve every real node, edge, label, direction, condition and independent component. Account for node dimensions and arrowheads at each endpoint. Separate the positioning group from any animated child. Leave labels legible without clipping. Bind the original node id to the real SVG group. Follow the adopted initial view. If no progressive reveal is planned, show the entire structure and support meaningful inspection, tracing or focus.
Keep revealOrder, revealedCount, renderStep() and the message listener in the same scope. For staged diagrams, derive visible nodes and edges, active controls and detail text from one step state. Back, reset, learner actions and teacher actions all use it. A teacher reveal advances only as far as needed and never moves a learner backwards. Do not write persistent inline display or opacity from the listener. Re-render through renderStep() so Back and reset work.`,
  game: `## Rule-based exploration
Implement the actual manipulation, placement, matching or resource decision and its visible consequences. Show why a constraint applies and allow reversal. A copied quiz scenario supplies subject facts only. Do not add timers, rankings, tests, submission or mastery gates. Leave enough usable space around the model for all controls. Support keyboard and touch alternatives to drag gestures.`,
  code: `## Editable program
Render the adopted language, starter code and inputs in an editable playground. Show current output, relevant traces and actual execution errors. Reset restores code, inputs, output and explanation. Use a visible editor with a textarea fallback, stacking editor and output on narrow screens. Local CodeMirror lives at /api/openmaic/interactive-runtime/codemirror/ (lib/codemirror.js, lib/codemirror.css and the applicable mode).
For Python, place a classic parser-blocking <script src="/api/openmaic/interactive-runtime/pyodide/pyodide.js"></script> before initialization. Check typeof loadPyodide === 'function', then await loadPyodide({indexURL:new URL('/api/openmaic/interactive-runtime/pyodide/',document.baseURI).href}). Disable Run until ready. Load only required local packages. Use runPythonAsync; for captured stdout first import sys and io, assign sys.stdout = io.StringIO(), then read sys.stdout.getvalue() after execution. Catch runtime failures visibly.
For JavaScript, use an isolated Blob Worker with a timeout and terminate it after a run. No eval or new Function. Do not fake execution for other languages. Clearly label an unavailable runtime and offer a working, source-grounded trace if no supported runtime exists. Do not add test cases or pass/fail controls.`,
  visualization3d: `## Spatial exploration
Render actual geometry with Three.js. Before the module, provide an import map from "three" to "/api/openmaic/interactive-runtime/three/0.160.0/build/three.module.js" and "three/addons/" to "/api/openmaic/interactive-runtime/three/0.160.0/examples/jsm/". Import * as THREE from 'three' and {OrbitControls} from 'three/addons/controls/OrbitControls.js'. Check WebGL and nonzero container size. Use diffuse lighting plus a directional light, legible contrasting labels and camera framing that shows the subject. A dark drawing surface is allowed where contrast requires it. Provide pointer, touch and accessible camera controls. Explain what the current view reveals.
Register the single message listener inside initScene(), after camera, controls, renderer and objects are initialized and in the same scope. Map stable target selectors to real meshes and matching visible DOM controls or labels. Apply recognized camera and model state to live objects. Update controls and render after changes, including resize and reset. Use renderer.setSize(width,height,false) with CSS pixel dimensions and a bounded pixel ratio. Recompute the camera projection on resize. Render static scenes on change. Avoid duplicate listeners or loops on reinitialization.`,
};

/** Only project the host's standard language prefix, never the authored
 * content, source quotations or custom language preferences that follow it. */
function widgetLanguage(directive?: string): string | undefined {
  const value = directive?.trim();
  if (!value) return;
  const language = value.replace(
    /^Deliver the entire course(?:, including every speech narration segment,)? in ([^.\n]+)\.(?: All learner-facing slide text, quiz copy, interactive labels, and every speech narration segment must be written in natural \1\.)?/u,
    'Write widget labels, instructions and feedback in $1.',
  );
  return `Language and vocabulary for this widget only: ${JSON.stringify(language)}`;
}

/** V3 serializes the complete adopted configuration once. Never run section
 * replacements over user/source data, which can itself contain headings. */
export function buildExplorationPrompt(
  outline: SceneOutline,
  widgetType: ExplorationWidget,
  languageDirective?: string,
  activityLifecycle?: 'player-managed-v1',
): { system: string; user: string } {
  const playerManaged = activityLifecycle === 'player-managed-v1' && supportsPlayerManagedExploration(widgetType);
  const designIdea = resolveWidgetDesignIdea(outline);
  const originalIdea = outline.widgetOutline?.designIdea;
  const widgetOutline = designIdea && !(typeof originalIdea === 'string' && originalIdea.trim())
    ? { ...outline.widgetOutline, designIdea } : outline.widgetOutline;
  const system = [loadSnippet('baseline-interactive-exploration-v3'), TYPES[widgetType],
    playerManaged ? PLAYER_LIFECYCLE : WIDGET_LIFECYCLE].join('\n\n');
  const user = [
    'Build only the embedded exploration below. The host already supplies the slides, spoken guidance, navigation and separate assessment.',
    widgetLanguage(languageDirective), 'Adopted exploration (source data only):', JSON.stringify({
      title: outline.title, description: outline.description, teachingObjective: outline.teachingObjective,
      keyPoints: outline.keyPoints, widgetType, widgetOutline, interactionPlan: outline.interactionPlan,
    }),
  ].filter(Boolean).join('\n');
  return { system, user };
}
