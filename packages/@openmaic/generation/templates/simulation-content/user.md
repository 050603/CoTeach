Create a self-contained interactive HTML simulation for: {{conceptName}}

## Concept Overview
{{conceptOverview}}

## Key Points
{{keyPoints}}

## Adopted task and configuration
{{adoptedTask}}

{{#if interactionPlan}}
## Adopted visible targets and operation phases
{{interactionPlan}}
{{/if}}

## Variables and design context
{{variables}}
{{designIdea}}

## Knowledge Teaching

1. **Objective Alignment**: Implement the adopted task, conditions, model, response forms, feedback and completion evidence. Preserve the supplied facts and assumptions; state a model limitation when needed instead of inventing a fact or judgement rule.
2. **No Decorative Interaction**: Each control must help the learner predict, manipulate, observe, explain or revise a relationship that belongs to this task. Do not add sliders, presets, game mechanics or independent exercises merely because a simulation template can provide them.
3. **Teaching Loop**: Keep the adopted initial objects visible. Let the learner perform the requested operations and observe their actual consequences; explain the relationship using this evidence. Preserve a baseline or comparison when the adopted task requests it, without inventing an extra run requirement.
4. **Explanatory Feedback**: Compute feedback from the same quantities, units and before/after values displayed to the learner. For a requested direction of change, compare those actual values: positive is increase, negative is decrease, equality is unchanged. A small observed change is still a change. Use a tolerance or rounding-based equivalence only when the adopted task explicitly defines it; do not silently add a threshold. When comparing proportions, compare proportions rather than raw counts if totals differ. Distinguish the observed result from its mechanism explanation.
5. **Readable Evidence**: Label controls, states, axes and observations in the course language with the adopted units. Keep the earlier and current observations available for comparison. Do not replace a requested observation record with a decorative animation.
6. **Exploration Evidence**: Keep the operation trace and learner responses required by the task, so feedback and completion refer to what they actually did. Completion requires that evidence, not merely elapsed time or the end of an animation. Avoid invented character counts, fixed phrases or arbitrary numbers of states/runs.
7. **Assessment Boundary**: This is not a quiz unless the adopted task explicitly includes a question/check; use no score or additional pass/fail gate by default. Preserve every explicitly adopted question, response format and correctness condition. Independent understanding tests remain in the separate section quiz.

## Structure and responsive layout

- Return one complete HTML document with an embedded `<script type="application/json" id="widget-config">` containing the adopted configuration.
- Choose Canvas, SVG or semantic DOM according to the observation task. Choose sliders, selectors or buttons according to the adopted variables; retain their actual ranges, initial values and units.
- Keep every supplied teaching target id on a real initial HTML element. Build dynamic controls inside these stable targets; do not cover them with a start overlay.
- Keep controls, observations and feedback in distinct readable regions. Use ordinary page scrolling on narrow or short screens, with at least 44px touch targets. A control panel must not overlap its visualization.
- Resize graphical content with its actual container. Preserve meaningful labels and control reachability at desktop, low-height and mobile sizes.

## Executable controls and Activity Completion Protocol

- Bind controls with `addEventListener` after the DOM is available, in the same scope as their handlers. Use legal ASCII attribute quotes and `textContent` or properly escaped strings for visible task data.
- Call `window.__maicActivity.ready()` only after the initial view, model and event handlers work.
- Call `window.__maicActivity.complete()` after meaningful exploration or operation evidence from the adopted task is present and its current operation feedback is displayed and readable in the learner viewport. Render that feedback first; if outside the viewport, use scrollIntoView to bring it into view and confirm it is presented before marking feedback viewed or completing. Initial, hidden or still offscreen feedback is not viewed. Do not add a separate confirmation button, question or completion requirement. Add `data-activity-complete` to a final completion control when present. Do not signal completion for an empty submit, initial load or decorative interaction.
- Distinguish the narrated current-run restoration from a full-activity clear: “重置本轮/恢复起始状态” restores that run and retains previously submitted comparison conditions, observations and responses without calling the host reset API. A separately labeled “清空全部记录” clears all inputs, records, feedback and completion evidence and calls `window.__maicActivity.reset()`; only this full clear is marked `data-activity-reset`.
- Support start/pause/resume only if the adopted simulation needs them. The appropriate reset scope remains available after completion; restoring the current run does not silently start it or erase comparison evidence.
- Preserve the classroom-to-widget message protocol from the system instructions. Do not redefine the host lifecycle API.

## Language
{{#if pblContext}}
{{pblContext}}
{{/if}}
{{languageDirective}}

Return only the complete HTML document.
