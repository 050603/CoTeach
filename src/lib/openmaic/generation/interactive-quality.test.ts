import { describe, expect, it } from 'vitest';
import { auditInteractiveHtml, findInteractiveRuntimeContractIssues } from './interactive-quality';
import { forwardedActivitySignals } from './interactive-lifecycle-contract';

describe('interactive HTML quality audit', () => {
  it('rejects a clickable information page without a learning activity contract', () => {
    const result = auditInteractiveHtml(`
      <html><body>
        <article id="details">知识介绍</article>
        <button onclick="showDetails()">查看详情</button>
        <button onclick="next()">下一步</button>
      </body></html>
    `, 'diagram');

    expect(result.passed).toBe(false);
    expect(result.reasons).toContain('missing meaningful activity completion signal');
    expect(result.reasons).toContain(
      'only next/detail-style controls without learner manipulation or exploration state',
    );
  });

  it('accepts an activity that tracks exploration and reports completion and reset', () => {
    const result = auditInteractiveHtml(`
      <html><body>
        <input id="mass-slider" type="range" min="1" max="10" />
        <button id="reset">重置实验</button>
        <script>
          const observations = new Set();
          massSlider.addEventListener('input', compareOutcome);
          function finishComparison() { window.__maicActivity.complete(); }
          function resetExperiment() { observations.clear(); window.__maicActivity.reset(); }
        </script>
      </body></html>
    `, 'simulation');

    expect(result).toEqual({ passed: true, reasons: [] });
  });

  it('requires player lifecycle signals for procedural skills while leaving agency checks to their task contract', () => {
    expect(auditInteractiveHtml('<html></html>', 'procedural-skill')).toEqual({
      passed: false,
      reasons: [
        'missing meaningful activity completion signal',
        'missing full activity reset signal',
      ],
    });
    expect(auditInteractiveHtml(`
      <button>下一步</button>
      <script>
        function finishTask() { window.__maicActivity.complete(); }
        function restartTask() { window.__maicActivity.reset(); }
      </script>
    `, 'procedural-skill')).toEqual({ passed: true, reasons: [] });
  });
});

describe('static activity lifecycle forwarding', () => {
  const forwarder = `function safeActivity(fn) {
    try {
      if (window.__maicActivity && typeof window.__maicActivity[fn] === 'function') {
        window.__maicActivity[fn]();
      }
    } catch (e) {}
  }`;
  const html = (source: string) => `<script>${source}</script>`;

  it('accepts literal calls through the same guarded host forwarder', () => {
    const source = html(`${forwarder}
      function finishTask() { safeActivity('complete'); }
      function restartTask() { safeActivity('reset'); }`);
    expect(forwardedActivitySignals(source)).toEqual(new Set(['complete', 'reset']));
    expect(findInteractiveRuntimeContractIssues(source)).toEqual([]);
    expect(auditInteractiveHtml(source, 'procedural-skill').passed).toBe(true);
  });

  it.each([
    ['unused wrapper', forwarder],
    ['dynamic dispatch', `${forwarder} safeActivity(getAction());`],
    ['different object', `${forwarder.replaceAll('window.__maicActivity', 'window.otherActivity')} safeActivity('complete'); safeActivity('reset');`],
    ['unrelated condition', `${forwarder.replace('window.__maicActivity &&', 'false &&')} safeActivity('complete'); safeActivity('reset');`],
    ['wrapper reassigned', `${forwarder} safeActivity = () => {}; safeActivity('complete'); safeActivity('reset');`],
    ['shadowed host', `${forwarder} function run(window) { safeActivity('complete'); safeActivity('reset'); }`],
    ['shadowed wrapper', `${forwarder} function run(safeActivity) { safeActivity('complete'); safeActivity('reset'); }`],
    ['host overwritten', `${forwarder} window.__maicActivity = {}; safeActivity('complete'); safeActivity('reset');`],
    ['quoted code', `${forwarder} const example = "safeActivity('complete'); safeActivity('reset');";`],
    ['malformed code', `${forwarder} safeActivity('complete'); {`],
  ])('does not invent lifecycle calls for %s', (_label, source) => {
    expect(forwardedActivitySignals(html(source))).toEqual(new Set());
    expect(findInteractiveRuntimeContractIssues(html(source))).toHaveLength(2);
  });

  it('does not treat data scripts or external scripts as executable wrappers', () => {
    const source = `${forwarder} safeActivity('complete'); safeActivity('reset');`;
    expect(forwardedActivitySignals(`<script type="application/json">${source}</script>`)).toEqual(new Set());
    expect(forwardedActivitySignals(`<script src="ignored.js">${source}</script>`)).toEqual(new Set());
  });
});
