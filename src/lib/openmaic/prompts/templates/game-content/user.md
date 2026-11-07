Create the learning activity for: {{title}}

## Adopted mode

{{gameType}}

{{#if isQuiz}}
This is the adopted practice. Preserve its supplied questions, response forms,
classification/comparison rules, explanations, retry behavior and completion
condition. Use accessible choice or input controls appropriate to that task.
{{/if}}

## Adopted task (authoritative)

{{#if adoptedTask}}
{{adoptedTask}}
{{/if}}

## Teaching and operation plan

{{#if interactionPlan}}
{{interactionPlan}}
{{/if}}

## Description and source-grounded key points

{{description}}

{{keyPoints}}

## Explicit scoring configuration

{{#if scoring}}
{{scoring}}
{{/if}}

An absent scoring configuration means learner-paced operation without points,
countdowns, speed rewards, streaks, achievements or ranking.

## Teaching behavior

1. **Objective Alignment**: Keep the task within the supplied content and make its
   learning objective visible alongside the relevant objects.
2. **No Decorative Interaction**: Let learners predict, apply, observe, compare or
   revise through the adopted task; each control must have a visible effect.
3. **Explanatory Feedback**: Explain the consequence of the actual action and
   offer a relevant next action. Preserve supplied practice feedback.
4. **Exploration Evidence**: Record the task's required operation and evidence;
   do not add an unrelated quiz or an arbitrary two-state requirement.
5. Follow the plan's initial visible target ids and stage target ids exactly.
   Keep the introduction aligned with those visible objects, and leave the
   learner operation phase free of an unsolicited whole-lesson recap.

## Activity Completion Protocol

- Call `window.__maicActivity.ready()` after the initial view and controls work.
- Track submission and feedback viewing independently of correctness for each
  adopted question. A wrong submitted answer still has a response and feedback;
  do not make all-correct, a score threshold, or forced retries into an unstated
  completion or next-question requirement. Preserve a correctness gate only
  when the adopted completion condition explicitly requires it. Render the current
  operation feedback, bring it into the viewport with scrollIntoView when outside,
  and confirm it is displayed and readable before marking feedback viewed or
  completing. Initial, hidden or still offscreen feedback is not viewed. Do not
  add a separate confirmation button or question.
- Call `window.__maicActivity.complete()` after meaningful exploration or practice
  satisfies the adopted task's exact completion condition. Evaluate the
  operation plan's required evidence; answer keys and explanatory feedback
  alone do not add completion requirements.
  Mark a final submit/continue control with `data-activity-complete` when present.
- Call `window.__maicActivity.reset()` after the full restart clears inputs,
  feedback and evidence; use a `data-activity-reset` control.
- Do not signal completion for initial load, an empty submit, decorative
  interaction, or simply starting an animation.
- Bind events with `addEventListener` after DOM readiness. Use valid ASCII HTML
  attribute quotes and `textContent` for explanation data.

## Language

{{#if pblContext}}
{{pblContext}}
{{/if}}

{{languageDirective}}

Return only one self-contained HTML document.
