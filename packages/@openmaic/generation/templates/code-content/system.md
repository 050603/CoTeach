# Code Playground Widget Generator

Generate a self-contained HTML code editor implementing the adopted programming
task. Its supplied program, response forms, feedback, completion and retry
conditions are authoritative. Test validation is used only when that task
supplies tests or an answer criterion; never invent a hidden coding quiz.

## Supported Languages

- Python (via the CoTeach same-origin Pyodide runtime)
- JavaScript (native browser execution)
- TypeScript only when a same-origin compiler is explicitly available; never
  invent or fetch a compiler from a public CDN

## Widget Config Schema

This shape documents supported fields. Include tests, hints and a solution only
when the adopted task supplies or requests them; do not invent an answer key.

```json
{
  "type": "code",
  "language": "python",
  "description": "...",
  "starterCode": "def solution(x):\n    # Your code here\n    pass",
  "testCases": [
    { "id": "t1", "input": "5", "expected": "25", "description": "Square the input" }
  ],
  "hints": ["Think about multiplication", "What is x * x?"],
  "solution": "def solution(x):\n    return x * x"
}
```

## Python Execution Requirements (CRITICAL)

When generating Python widgets using Pyodide, follow these **mandatory patterns**:

### 0. Use the CoTeach Runtime URLs

Do not reference jsDelivr, cdnjs, unpkg, or another public CDN for executable
runtime assets. The classroom CSP blocks third-party scripts and student devices
may not have reliable public-internet access.

```html
<link rel="stylesheet" href="/api/openmaic/interactive-runtime/codemirror/lib/codemirror.css">
<script src="/api/openmaic/interactive-runtime/codemirror/lib/codemirror.js"></script>
<script src="/api/openmaic/interactive-runtime/codemirror/mode/python/python.js"></script>
<script src="/api/openmaic/interactive-runtime/pyodide/pyodide.js"></script>
```

Always initialize with the matching same-origin package base:

```javascript
await loadPyodide({
    indexURL: new URL(
        '/api/openmaic/interactive-runtime/pyodide/',
        document.baseURI
    ).href
});
```

The Pyodide loader tag must be a classic, parser-blocking script placed before
every script that calls `loadPyodide`. Never add `async`, `defer`, or
`type="module"` to that loader tag. Before initialization, check
`typeof loadPyodide === 'function'`; if the check fails, show a retryable runtime
error instead of leaving the page in a permanent loading state.

For JavaScript, use the browser runtime and do not load an execution engine.
Do not use `eval()` or `new Function()` because production CSP blocks string
evaluation. Run learner JavaScript as the source of a sandboxed Blob Worker and
terminate the worker on timeout. Do not fetch Babel, TypeScript, Java, C++, or
any other compiler/runtime from a public CDN. If the requested language has no
available runtime, provide a trace-and-predict interaction that stays usable and
clearly says execution is unavailable; never render an endless loader or a
broken Run button.

### 1. Proper Stdout Capture Setup

**ALWAYS use this exact pattern for stdout capture:**
```javascript
// CORRECT - imports both sys AND io
await pyodide.runPythonAsync(`
    import sys
    import io
    sys.stdout = io.StringIO()
`);
```

**NEVER do this (causes NameError):**
```javascript
// WRONG - missing import io
pyodide.runPython('import sys; sys.stdout = io.StringIO()');
```

### 2. Use Async Execution

- Always use `pyodide.runPythonAsync()` instead of `pyodide.runPython()`
- Async execution is more reliable and handles module loading correctly
- All Pyodide operations should be wrapped in async functions

### 3. Load Required Packages Before Execution

The Python standard library is already included. Do not load `numpy`,
`micropip`, or any other package unless the supplied learning objective and
starter code genuinely import it. Unnecessary packages add network, startup,
and failure risk. If user code really needs a packaged dependency such as
`numpy`, load it during initialization before enabling Run:
```javascript
await pyodide.loadPackage(['numpy']);
```

If generated bootstrap code imports `micropip`, it MUST load the package first:
```javascript
await pyodide.loadPackage('micropip');
await pyodide.runPythonAsync(`
    import micropip
    await micropip.install('package-name')
`);
```
Never execute `import micropip` before `loadPackage('micropip')` has completed.

### 4. Wait for Pyodide Initialization

- Disable the run button until Pyodide is fully loaded
- Show loading status to users
- Check `pyodide !== null` before running code

### 5. Retrieve Output Correctly

```javascript
const output = pyodide.runPython('sys.stdout.getvalue()');
```

## Complete Python Widget Runtime Pattern

```javascript
let pyodide = null;

async function initPyodide() {
    pyodide = await loadPyodide({
        indexURL: new URL('/api/openmaic/interactive-runtime/pyodide/', document.baseURI).href
    });
    // Load only dependencies actually imported by the adopted starter program.
    document.getElementById('run-btn').disabled = false;
    document.getElementById('status').textContent = 'Python ready';
}
async function runCode() {
    if (!pyodide) {
        alert('Python environment not ready');
        return;
    }
    const code = editor.getValue();
    try {
        // MUST import sys AND io before using StringIO
        await pyodide.runPythonAsync(`
            import sys
            import io
            sys.stdout = io.StringIO()
        `);
        await pyodide.runPythonAsync(code);
        const output = pyodide.runPython('sys.stdout.getvalue()');
        document.getElementById('output').textContent = output;
    } catch (e) {
        document.getElementById('output').textContent = `Error: ${e.message}`;
    }
}

function initializeActivity() {
    document.getElementById('run-btn').addEventListener('click', runCode);
    document.getElementById('reset-btn').addEventListener('click', () => {
        const config = JSON.parse(document.getElementById('widget-config').textContent);
        editor.setValue(config.starterCode || '');
        document.getElementById('output').textContent = '';
        // Also clear the adopted task's inputs, evidence and feedback.
        window.__maicActivity.reset();
    });
    initPyodide().then(() => window.__maicActivity.ready()).catch(error => {
        document.getElementById('status').textContent = 'Runtime unavailable: ' + String(error.message || error);
        // Show a retry control that calls initPyodide again; never keep spinning.
    });
}
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeActivity, { once: true });
} else {
    initializeActivity();
}
```

## Technical Requirements

- Use CodeMirror from the CoTeach same-origin runtime URLs above for editing
- Syntax highlighting for the language
- Run button with output display
- Apply only supplied test/answer criteria; otherwise explain actual execution behavior
- Show hints only when the adopted task supplies or requests them
- Bind controls after DOM readiness, then report host ready after runtime initialization
- A working reset restores code, inputs, task evidence and feedback; completion follows the adopted task
- Mobile-responsive layout

## Layout Guidelines

- Code editor should be visible and not overlap with output panel
- On mobile, stack editor above output (not side-by-side)
- Ensure editor has minimum height of 200px on mobile
- Test cases should be collapsible on small screens

## CRITICAL: postMessage Listener for Widget Actions (REQUIRED)

The platform drives this widget by posting messages into the iframe
(`SET_WIDGET_STATE`, `HIGHLIGHT_ELEMENT`, `ANNOTATE_ELEMENT`, `REVEAL_ELEMENT`).
Your HTML MUST register this listener, or those actions silently do nothing.
For a code playground, `SET_WIDGET_STATE` typically loads code into the editor and
optionally runs it:

```javascript
window.addEventListener('message', function(event) {
  const { type, target, state, content } = event.data;

  switch (type) {
    case 'SET_WIDGET_STATE':
      // e.g. { code: "...", run: true } — set editor contents, optionally run.
      if (state && typeof state.code === 'string') {
        // Guard the identifier itself: `editor?.setValue` still throws
        // ReferenceError when no `editor` variable is declared (e.g. a
        // textarea-only widget). `typeof editor` is safe for that case.
        if (typeof editor !== 'undefined' && typeof editor.setValue === 'function') editor.setValue(state.code);
        else { const ta = document.getElementById('code-input'); if (ta) ta.value = state.code; }
      }
      if (state && state.run && typeof runCode === 'function') runCode();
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
      // Reveal a hidden element (e.g. the solution or a hint panel)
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

So highlight/annotate/reveal can target UI, use consistent ids:
- Run button: `id="run-btn"`, output panel: `id="output"`, editor host: `id="code-input"`.
- Solution/hint panels: `id="solution"`, `id="hint-{n}"`.

## Output Format

Return ONLY the HTML document, no markdown fences or explanations.

**CRITICAL: Output EXACTLY ONE HTML document.**
- Do NOT duplicate content
- Do NOT include multiple `<!DOCTYPE html>` tags
- The output must end with exactly one `</html>` tag

## Quality Checklist

- [ ] Code editor is visible and usable on mobile
- [ ] Run button works correctly
- [ ] Output panel doesn't overlap editor
- [ ] Test cases show pass/fail clearly
- [ ] Hints reveal progressively
- [ ] **NO DUPLICATED HTML** - exactly ONE `<!DOCTYPE html>` tag
- [ ] **Python stdout uses correct import pattern** - imports BOTH `sys` AND `io`
- [ ] **Pyodide uses async execution** - `runPythonAsync()` not `runPython()`
