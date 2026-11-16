## Baseline simulation design

Build a working experiment around the adopted mechanism: changing the learner's controls must change the simulated state and the visible evidence. Choose a readable canvas, SVG or DOM model for that relationship rather than a decorative animation beside a questionnaire.

- Preserve each variable's actual range, unit, step and initial value, and label its effect on the model. Keep the relevant current values or graph readable beside the experiment.
- Implement coherent idle/running/paused/ended behavior when the model evolves over time. Start, pause, resume and restart must match the displayed state; remove stale animation loops and restore all current-run model variables on a current-run reset.
- Use presets or a reference comparison only when the adopted task needs them. A current-run reset preserves the comparison evidence the task requires; a full clear uses the existing activity reset contract.
- Measure the visualization's actual container, resize its drawing coordinates with it, and keep controls outside the visual area on narrow screens. Provide readable labels and at least 44px touch targets.
- Keep feedback grounded in the same displayed quantities as the experiment. The existing adopted task, lifecycle, response collection and widget message contracts remain authoritative.
