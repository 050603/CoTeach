// Runs inside the sandbox. Always pass the actual teaching surface through
// the player's normal size, ancestor visibility and obstruction checks.
export const editorTeachingTargetBridge = String.raw`
  function editorTeachingTarget(el) {
    if (!el || el.hidden || el.closest('[inert]')) return el;
    if (el.tagName === 'TEXTAREA' && el.style.display === 'none' && !el.disabled) {
      var wrapper = el.nextElementSibling;
      var editor = wrapper && wrapper.CodeMirror;
      if (typeof window.CodeMirror === 'function' && editor instanceof window.CodeMirror
        && typeof editor.getTextArea === 'function' && editor.getTextArea() === el
        && editor.getWrapperElement() === wrapper && wrapper.contains(editor.getInputField())) {
        return wrapper;
      }
    }
    // An empty live list collapses to zero before the first operation.
    // Reserve one line in the list itself only when the authored empty-state
    // feedback is already visible. Never stand in for a missing target.
    if (el.matches('ol[aria-live="polite"]:empty,ul[aria-live="polite"]:empty')) {
      var box = el.getBoundingClientRect(), css = window.getComputedStyle(el);
      var hint = el.previousElementSibling;
      var automatic = el.computedStyleMap && el.computedStyleMap().get('height');
      var visibility = { opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true };
      if (box.width > 0 && box.height === 0 && css.display === 'block'
        && automatic && automatic.value === 'auto' && css.maxHeight !== '0px'
        && el.checkVisibility && el.checkVisibility(visibility)
        && hint && hint.matches('[data-maic-feedback]') && hint.textContent.trim()
        && hint.checkVisibility(visibility) && availableInitialTarget(hint, hint.getBoundingClientRect())) {
        el.style.minBlockSize = '1lh';
      }
    }
    return el;
  }
`;
