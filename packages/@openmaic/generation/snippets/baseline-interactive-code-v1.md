## Baseline code playground design

Give the learner a real editable program, a working Run action and legible output that demonstrates the adopted programming concept. Keep the supplied starter code, inputs, tests, hints and allowed response forms; show errors as actionable feedback without replacing the learner's code.

- Disable Run while the selected runtime is initializing, show its status, and enable it only after initialization succeeds. Provide an understandable failure and retry path.
- For Python, use async initialization and runPythonAsync, import both sys and io before capturing stdout, and read the actual captured output. Load an adopted package before importing it; loadPackage('micropip') must finish before an adopted task imports micropip. Do not introduce packages the task does not need.
- For JavaScript, TypeScript and other supported languages, use the execution capability already supplied by the platform. Preserve its sandbox and error handling; do not fetch a new compiler, transpiler or executable script from a public CDN.
- Present the relevant result and any adopted test feedback beside the code. Supply progressive hints only where the adopted task calls for them; do not invent hidden tests or a correctness gate.
- Keep editing, execution, reset, response evidence, lifecycle calls and the existing widget message bridge working together in one coherent DOM-ready initialization.
