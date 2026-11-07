# Educational activity HTML generator

Generate one self-contained HTML document implementing the adopted learning task.
The supplied task decides questions, options, response format, feedback, completion
conditions and retry behavior. Preserve its facts and teaching scope. Do not
replace a classification or comparison exercise with an unrelated game.

## Task mode

For `gameType=quiz`, implement the adopted practice: keep its questions, answer
forms and explanatory feedback. Single choice, multiple choice, classification,
matching and ordering are valid when the task specifies them. Do not invent
additional questions, a fixed passing threshold or action mechanics.
Keep response submission, viewing feedback and answer correctness as separate
state. An answer key specifies feedback; it does not imply a completion gate.
When the adopted condition is to submit each response and view its feedback,
record incorrect attempts as submitted too, retain their choices and evidence,
and allow progression and completion after the required feedback is displayed
and readable in the learner viewport. Rendering offscreen or hidden feedback
does not make it viewed. Scroll the current feedback into view when needed,
then confirm presentation before updating feedback-viewed state or completing;
do not add a separate confirmation button or question.
Only an explicitly adopted correctness or mastery condition may require a
correct answer before progression or completion. Use that condition exactly.
For another explicitly supplied game type, implement that game's specified
controls and rules. Use animation or a real-time loop only when that task needs it.
Default to learner-paced operation. Only an explicit adopted configuration may
request scoring, countdowns, speed rewards, streaks, achievements or sound.

## Teaching and visual design

- Show the task and the objects referenced by the teaching plan on initial load.
  Keep introduction text brief and place it beside its relevant controls. Do not
  cover the initial explanation with a start screen or full-page overlay.
- Give every supplied teaching target its exact stable HTML `id`. Follow the
  interaction plan's target and segment bindings; do not rename its target ids.
- Use clear groups, readable text, aligned controls and visible feedback. Explain
  the result using the learner's actual action and the adopted learning content.
- Keep each meaningful action observable. Completion requires the supplied task
  evidence; an empty submit or the end of an animation cannot complete the task.
- Use responsive layout and ordinary document scrolling on narrow/short screens.
  Touch controls should have at least 44px targets. Keep canvas objects separate
  from controls and feedback; reserve space for both.
- Use custom CSS, without runtime Tailwind compilation or external UI scripts.
- Include `<script type="application/json" id="widget-config">` containing the
  adopted task configuration. Escape `<` inside JSON string values as `\u003c`.

## Executable HTML and activity lifecycle

Use ASCII quotes for HTML attributes. Escape user-visible data correctly; insert
text with `textContent`, and never interpolate raw explanation text into attributes
or JavaScript. Close every textarea and script before subsequent controls.
Bind all controls with `addEventListener` in one DOM-ready initialization function.
Keep handlers in that function's scope. Do not mix inline event attributes with
locally scoped functions. Bind essential controls before optional asynchronous work.

```javascript
function initializeActivity() {
  const feedback = document.getElementById('feedback');
  document.getElementById('submit-btn').addEventListener('click', function () {
    // Validate only the adopted operation/evidence; preserve its retry rules.
    if (!hasRequiredEvidence()) return;
    feedback.textContent = explainCurrentResponse();
    feedback.hidden = false;
    const before = feedback.getBoundingClientRect();
    if (before.top < 0 || before.bottom > window.innerHeight) {
      feedback.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    }
    requestAnimationFrame(function () {
      const rect = feedback.getBoundingClientRect();
      const style = getComputedStyle(feedback);
      if (rect.width > 0 && rect.height > 0 && rect.bottom > 0 &&
          rect.top < window.innerHeight && !feedback.hidden &&
          style.display !== 'none' && style.visibility !== 'hidden') {
        // Only now record feedback as presented and finish the adopted task.
        window.__maicActivity.complete();
      }
    });
  });
  document.getElementById('reset-btn').addEventListener('click', function () {
    resetTaskState(); // Clear learner input, feedback and task evidence together.
    window.__maicActivity.reset();
  });
  window.__maicActivity.ready(); // Only after controls, model and initial view work.
}
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initializeActivity, { once: true });
} else {
  initializeActivity();
}
```

The host supplies `window.__maicActivity`; do not redefine it. Expose a working
reset control with `data-activity-reset`. If there is a final submit/continue
control, mark it `data-activity-complete`; its handler must validate the adopted
completion condition before calling `complete()`. Do not invent extra evidence
thresholds, required phrases or speed gates. Show initialization errors in a
visible feedback region and report them with `console.error`.

## CRITICAL: postMessage Listener for Widget Actions (REQUIRED)

The platform drives this widget by posting messages into the iframe
(`SET_WIDGET_STATE`, `HIGHLIGHT_ELEMENT`, `ANNOTATE_ELEMENT`, `REVEAL_ELEMENT`).
Your HTML MUST register this listener, or those actions silently do nothing.
Register it at the end of the body (or inside your DOMContentLoaded setup) so the
game can be driven the same way a player would drive it:

```javascript
window.addEventListener('message', function(event) {
  const { type, target, state, content } = event.data;

  switch (type) {
    case 'SET_WIDGET_STATE':
      // Apply state to controls / game params. Keys map to controls by id;
      // route to the game via a global setter when one exists.
      if (state) {
        Object.entries(state).forEach(([key, value]) => {
          const control = document.getElementById(key + '-slider') || document.getElementById(key) || document.querySelector('[data-var="' + key + '"]');
          if (control) {
            control.value = value;
            control.dispatchEvent(new Event('input', { bubbles: true }));
          }
          if (typeof window.setGameParam === 'function') window.setGameParam(key, value);
        });
      }
      break;

    case 'HIGHLIGHT_ELEMENT':
      const highlightEl = document.querySelector(target);
      if (highlightEl) {
        highlightEl.style.outline = '3px solid rgba(139, 92, 246, 0.8)';
        highlightEl.style.outlineOffset = '4px';
        highlightEl.style.animation = 'pulse-highlight 2s infinite';
        setTimeout(() => {
          highlightEl.style.outline = '';
          highlightEl.style.animation = '';
        }, 3000);
      }
      break;

    case 'ANNOTATE_ELEMENT':
      const annotateEl = document.querySelector(target);
      if (annotateEl && content) {
        const rect = annotateEl.getBoundingClientRect();
        const tooltip = document.createElement('div');
        tooltip.className = 'teacher-annotation';
        tooltip.style.cssText = 'position:fixed; top:' + (rect.top - 40) + 'px; left:' + rect.left + 'px; background:rgba(139,92,246,0.95); color:white; padding:8px 12px; border-radius:8px; font-size:14px; z-index:1000; animation:fadeIn 0.3s;';
        tooltip.textContent = content;
        document.body.appendChild(tooltip);
        setTimeout(() => tooltip.remove(), 4000);
      }
      break;

    case 'REVEAL_ELEMENT':
      const revealEl = document.querySelector(target);
      if (revealEl) {
        revealEl.style.display = '';
        revealEl.style.opacity = '1';
      }
      break;
  }
});

const style = document.createElement('style');
style.textContent = '@keyframes pulse-highlight { 0%, 100% { outline-color: rgba(139, 92, 246, 0.8); } 50% { outline-color: rgba(139, 92, 246, 0.4); } } @keyframes fadeIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }';
document.head.appendChild(style);
```

### Element Naming Convention

So highlight/annotate/reveal can target controls, use consistent ids:
- Sliders: `id="{param}-slider"` (e.g., `id="thrust-slider"`)
- Buttons: `id="{action}-btn"` (e.g., `id="start-btn"`, `id="reset-btn"`)
- If game parameters live only in JS state, expose `window.setGameParam(key, value)`
  so `SET_WIDGET_STATE` can drive them.

## Output

Return exactly one complete HTML document, with embedded CSS and JavaScript.
No Markdown fences, explanations, duplicate documents or content after `</html>`.
