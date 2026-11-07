Create an interactive diagram for: {{title}}

## Diagram Type

{{diagramType}}

## Adopted description and key points

{{description}}

{{keyPoints}}

{{#if hasNodeCount}}
## Node Count Constraint

- Maximum node count: {{nodeCount}}
- When no prescribed node list is provided, do not exceed this limit.
- A prescribed node list remains authoritative.
{{/if}}

{{#if hasPrescribedNodes}}
## Prescribed Nodes

{{prescribedNodes}}

Preserve every supplied node exactly once, including its id, label, icon and
details. Derive hierarchy edges from parentId when present; do not invent edges
between independent components.
{{/if}}

## Adopted task (authoritative)

{{#if adoptedTask}}
{{adoptedTask}}
{{/if}}

## Teaching and operation plan

{{#if interactionPlan}}
{{interactionPlan}}
{{/if}}

## Teaching behavior

1. **Objective Alignment**: Implement the adopted task's actual objects, facts,
   questions, allowed answer forms, feedback, retry behavior and completion
   condition. The adopted task decides these requirements.
2. **No Decorative Interaction**: Every operation must help learners predict,
   apply, observe, compare, explain or revise the supplied content. Navigation,
   camera movement and disclosure alone do not establish task evidence.
3. **Explanatory Feedback**: Show a visible consequence of the learner's actual
   operation, using only evidence and values the interface really displays.
   Implement supplied classification, matching, ordering, quiz or explanation
   responses when the adopted task requests them; do not invent an extra quiz.
4. **Exploration Evidence**: Retain the task's required evidence. Do not add a
   minimum number of attempts, paths, runs or viewpoints, an explanation
   submission, or a closing comparison/summary unless the task requires it.
5. Default to learner-paced operation with no score, timer, speed reward,
   streak, achievement or ranking. Only explicit adopted configuration may add
   these mechanisms or supplied answer criteria. An open exploration stays open:
   do not replace its operation with fixed answers, a hidden arrangement or
   required phrases.
6. Keep the plan's initial visible target ids and stage target ids exact and
   visible during their bound narration. Do not cover them with a start screen.

## Activity Completion Protocol

- Bind controls with `addEventListener` in one DOM-ready initialization function.
  If `document.readyState === 'loading'`, register it with
  `document.addEventListener('DOMContentLoaded', initializeActivity, { once: true })`;
  otherwise initialize immediately. Do not mix inline handlers with local scope.
- Call `window.__maicActivity.ready()` only after the initial objects, controls
  and required runtime work. The host supplies this API; do not redefine it.
- Call `window.__maicActivity.complete()` only when the adopted task evidence
  and visible feedback satisfy its completion condition. Meaningful exploration
  follows that condition, without an invented attempt count. Mark a final
  submit/continue control with `data-activity-complete` when present.
- Call `window.__maicActivity.reset()` after a full reset clears learner inputs,
  evidence and feedback and restores the adopted initial state. Provide a
  working reset control with `data-activity-reset`.
- Do not signal completion for initial load, empty submission, a decorative
  click or the end of an animation. A single operation may complete a task when
  its supplied criterion is actually met.
- Use ASCII attribute quotes, escape embedded JSON and use `textContent` for
  learner-visible text. Keep initialization errors visible and retryable.

## Diagram behavior

Show the Complete adopted structure visible on load, including all initial
teaching targets. Only an explicit adopted teaching progression permits step
controls. Preserve real nodes, relations, directions, conditions and independent
branches; inspect secondary detail only where it serves the actual task.
Use SVG geometry with visible arrow tips, node clearance and labels beside their
lines. Keep labels readable and allow scrolling or a collapsible detail panel on
small screens. Matching, sorting or reconstruction is appropriate only when the
adopted task supplies that exercise; do not add a hidden canonical arrangement.
Do not turn the diagram into a slide deck with only 下一步/上一步, next/previous,
reveal, or 查看详情/view-details controls; navigation alone is not an operation.

Embed the adopted config in
`<script type="application/json" id="widget-config">`.

## Course Language

{{#if pblContext}}
{{pblContext}}
{{/if}}

{{languageDirective}}

Return only one complete, self-contained HTML document.
