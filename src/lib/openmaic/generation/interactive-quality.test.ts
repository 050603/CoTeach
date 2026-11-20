import { describe, expect, it } from 'vitest';
import { auditInteractiveHtml, findInteractiveRuntimeContractIssues } from './interactive-quality';
import { forwardedActivitySignals, inspectInteractiveLifecycle } from './interactive-lifecycle-contract';

it('accepts player-owned exploration controls while keeping the authored lifecycle contract for other pages', () => {
  const html = '<button type="button" data-activity-reset>重置</button>'
    + '<div id="length-control"><input type="range"></div>'
    + '<button type="button" data-activity-complete>完成探索</button>';
  const options = { activityLifecycle: 'player-managed-v1' as const, requireReady: true, requiredTargetIds: ['length-control'] };
  expect(findInteractiveRuntimeContractIssues(html, options)).toEqual([]);
  expect(findInteractiveRuntimeContractIssues(html, { requireReady: true })).toContain('missing activity ready signal');
  expect(findInteractiveRuntimeContractIssues(html.replace('data-activity-complete', 'data-activity-complete disabled'), options)).toHaveLength(1);
  expect(findInteractiveRuntimeContractIssues(html + '<button type="button" data-activity-reset>其他按钮</button>', options)).toHaveLength(1);
  expect(findInteractiveRuntimeContractIssues(html.replace('id="length-control"', ''), options)).toContain('missing teaching target: length-control');
  expect(findInteractiveRuntimeContractIssues(html + '<script>const unfinished = </script>', options)[0]).toMatch(/invalid executable JavaScript/);
});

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

describe('lexically bound activity API calls', () => {
  const calls = `api.ready(); api.complete({responses: {reason: '学生依据'}}); api.reset();`;
  const signals = (source: string) => inspectInteractiveLifecycle(`<script>${source}</script>`).signals;

  it('retains real host calls when standalone defaults leave the injected API intact', () => {
    const defaults = `window.__maicActivity = window.__maicActivity || {};
      if (typeof window.__maicActivity.ready !== 'function') { window.__maicActivity.ready = function(){}; }
      if (typeof window.__maicActivity.complete !== 'function') { window.__maicActivity.complete = function(){}; }
      if (typeof window.__maicActivity.reset !== 'function') { window.__maicActivity.reset = function(){}; }`;
    const calls = 'window.__maicActivity.ready(); window.__maicActivity.complete(); window.__maicActivity.reset();';
    expect(signals(defaults + calls)).toEqual(new Set(['ready', 'complete', 'reset']));
    expect(signals(defaults)).toEqual(new Set());
    for (const invalid of [
      defaults.replace('window.__maicActivity || {}', '{}'),
      defaults.replace("typeof window.__maicActivity.complete !== 'function'", "typeof window.__maicActivity.complete === 'function'"),
      defaults.replace('window.__maicActivity.ready = function(){}', 'window.__maicActivity.complete = function(){}'),
      defaults + 'window.__maicActivity.complete = function(){};',
      'delete window.__maicActivity;' + defaults,
      defaults + 'eval("window.__maicActivity = {}")',
    ]) expect(signals(invalid + calls)).toEqual(new Set());
    expect(signals(`function initialize(window) { ${defaults}${calls} }`)).toEqual(new Set());
  });

  it('recognizes an alias initialized with guarded defaults for the three host methods', () => {
    const defaults = `var api = window.__maicActivity = window.__maicActivity || {};
      ['ready', 'complete', 'reset'].forEach(function (key) {
        if (typeof api[key] !== 'function') { api[key] = function () {}; }
      });`;
    expect(signals(`(function () { ${defaults}${calls} }());`)).toEqual(new Set(['ready', 'complete', 'reset']));
    expect(signals(defaults)).toEqual(new Set());
    for (const invalid of [
      defaults.replace('window.__maicActivity || {}', 'window.otherActivity || {}'),
      defaults.replace("typeof api[key] !== 'function'", "typeof api['ready'] !== 'function'"),
      defaults.replace('api[key] = function () {}', "api['complete'] = function () {}"),
      defaults.replace("'ready', 'complete', 'reset'", "'ready', 'complete', unknown"),
      defaults.replace('function () {}', "function () { console.log('fake'); }"),
      defaults + 'api.complete = function () {};',
      defaults + 'api = other;',
      defaults + 'eval("api.complete = other")',
    ]) expect(signals(invalid + calls)).toEqual(new Set());
    expect(signals(`${defaults} api.complete = other; window.__maicActivity.complete();`)).toEqual(new Set());
  });

  it('recognizes authored calls after guarded defaults through a single lexical alias', () => {
    const initialize = 'var api = window.__maicActivity = window.__maicActivity || {};';
    const defaults = `if (typeof api.ready !== 'function') { api.ready = function () {}; }
      if (typeof api['complete'] !== 'function') { api.complete = () => {}; }
      if (typeof api.reset !== 'function') api.reset = function () {};`;

    for (const source of [
      initialize,
      'if (!window.__maicActivity) { window.__maicActivity = {}; } const api = window.__maicActivity;',
      'const api = (window.__maicActivity ||= {});',
      'const api = (window.__maicActivity ??= {});',
    ]) expect(signals(source + defaults + calls)).toEqual(new Set(['ready', 'complete', 'reset']));
    expect(signals(initialize + defaults)).toEqual(new Set());
    for (const unsafe of [
      defaults.replace('typeof api.ready', 'typeof other.ready'),
      defaults.replace('typeof api.ready', 'typeof api.reset'),
      defaults.replace('api.ready = function () {};', 'api.ready = function () { alterState(); };'),
      defaults + 'api.ready = () => {};',
    ]) expect(signals(initialize + unsafe + calls)).toEqual(new Set());
  });

  it.each(['const', 'let', 'var'])('recognizes an unchanged %s host binding captured by DOM callbacks', keyword => {
    const source = `function initialize() {
      try {
        ${keyword} api = window.__maicActivity;
        window.setGameParam = function () {};
        submit.addEventListener('click', function () {
          if (api && typeof api.complete === 'function') api.complete({responses: {reason: '可育'}});
        });
        reset.addEventListener('click', () => { if (api && typeof api.reset === 'function') api.reset(); });
        if (api && typeof api.ready === 'function') api.ready();
      } catch (error) { showVisibleError(error); }
    }
    document.addEventListener('DOMContentLoaded', initialize);`;
    expect(signals(source)).toEqual(new Set(['complete', 'reset', 'ready']));
    expect(findInteractiveRuntimeContractIssues(`<script>${source}</script>`, { requireReady: true })).toEqual([]);
  });

  it('resolves var in its function and let in its block, including captured callbacks', () => {
    expect(signals(`function start() {
      try { var api = window.__maicActivity; } catch (error) { report(error); }
      button.addEventListener('click', () => { ${calls} });
    }`)).toEqual(new Set(['ready', 'complete', 'reset']));
    expect(signals(`{ let api = window.__maicActivity; const run = () => { ${calls} }; }`))
      .toEqual(new Set(['ready', 'complete', 'reset']));
    expect(signals(`{ let api = window.__maicActivity; } ${calls}`)).toEqual(new Set());
  });

  it('keeps independent bindings separate instead of rejecting every reused identifier', () => {
    expect(signals(`function one() { const api = window.__maicActivity; api.ready(); }
      function two() { const api = window.__maicActivity; api.complete(); api.reset(); }
      function unrelated(api) { api.other(); }`)).toEqual(new Set(['ready', 'complete', 'reset']));
    expect(signals(`const api = window.__maicActivity;
      function unrelated(api) { api = other; }
      ${calls}`)).toEqual(new Set(['ready', 'complete', 'reset']));
  });

  it('resolves unchanged alias chains while rejecting cycles and mutations of their source', () => {
    expect(signals(`const activity = window['__maicActivity']; const api = activity; ${calls}`))
      .toEqual(new Set(['ready', 'complete', 'reset']));
    expect(signals(`let activity = window.__maicActivity; const api = activity; activity = other; ${calls}`))
      .toEqual(new Set());
    expect(signals(`const activity = api; const api = activity; ${calls}`)).toEqual(new Set());
  });

  it('resolves pure lexical host getters captured by lifecycle callbacks', () => {
    const source = `function getApi() { return window.__maicActivity || null; }
      function initialize() {
        function finish(responses) { var api = getApi(); if (api) api.complete({responses}); }
        reset.addEventListener('click', function () { var api = getApi(); if (api) api.reset(); });
        var apiReady = getApi(); if (apiReady) apiReady.ready();
      }`;
    expect(signals(source)).toEqual(new Set(['complete', 'reset', 'ready']));
    expect(findInteractiveRuntimeContractIssues(`<script>${source}</script>`, { requireReady: true })).toEqual([]);
    expect(signals(`function getApi() { return window.__maicActivity || null; }
      getApi().ready(); getApi().complete({responses: {reason: '学生依据'}}); getApi().reset();`))
      .toEqual(new Set(['ready', 'complete', 'reset']));
    expect(signals(`const getApi = function () { return window.__maicActivity; }; const api = getApi(); ${calls}`))
      .toEqual(new Set(['ready', 'complete', 'reset']));
    for (const hostExpression of ['window.__maicActivity', 'window.__maicActivity || null', 'window.__maicActivity ?? null']) {
      expect(signals(`const api = ${hostExpression}; ${calls}`)).toEqual(new Set(['ready', 'complete', 'reset']));
      expect(signals(`const getApi = () => ${hostExpression}; const api = getApi(); ${calls}`))
        .toEqual(new Set(['ready', 'complete', 'reset']));
    }
  });

  it.each([
    ['wrong getter host', 'function getApi() { return window.otherActivity || null; }'],
    ['side-effecting arrow expression', 'const getApi = () => (showMessage(), window.__maicActivity);'],
    ['arrow false fallback', 'const getApi = () => window.__maicActivity ?? other;'],
    ['arrow shadowed host', 'function run(window) { const getApi = () => window.__maicActivity; }'],
    ['side-effecting getter', 'function getApi() { showMessage(); return window.__maicActivity || null; }'],
    ['different fallback', 'function getApi() { return window.__maicActivity || otherActivity; }'],
    ['conditional getter', 'function getApi() { return condition ? window.__maicActivity : otherActivity; }'],
    ['async getter', 'async function getApi() { return window.__maicActivity; }'],
    ['generator getter', 'function* getApi() { return window.__maicActivity; }'],
    ['parameterized getter', 'function getApi(window) { return window.__maicActivity; }'],
    ['reassigned getter', 'function getApi() { return window.__maicActivity; } getApi = other;'],
    ['duplicate getter', 'function getApi() { return window.__maicActivity; } function getApi() { return other; }'],
  ])('does not attribute %s to the host', (_name, getter) => {
    expect(signals(`${getter} const api = getApi(); ${calls}`)).toEqual(new Set());
  });

  it('keeps getter and host shadowing, aliases, and executable HTML boundaries strict', () => {
    const getter = 'function getApi() { return window.__maicActivity || null; }';
    for (const source of [
      `${getter} function run(getApi) { const api = getApi(); ${calls} }`,
      `function run(window) { ${getter} const api = getApi(); ${calls} }`,
      `${getter} const api = getApi(other); ${calls}`,
      `${getter} let api = getApi(); api = other; ${calls}`,
      `${getter} const api = getApi(); api.complete = other; ${calls}`,
      `${getter} const api = getApi(); window.__maicActivity = other; ${calls}`,
      `${getter} const api = getApi(); function mutate() { getApi = other; } ${calls}`,
      `${getter} function run() { const api = getApi(); ${calls} var getApi; }`,
    ]) expect(signals(source)).toEqual(new Set());
    expect(inspectInteractiveLifecycle(`<textarea><script>${getter} const api = getApi(); ${calls}</script></textarea>`).signals).toEqual(new Set());
    expect(signals(`const quoted = ${JSON.stringify(`${getter} const api = getApi(); ${calls}`)};`)).toEqual(new Set());
  });

  it.each([
    ['other host', `const api = window.otherActivity; ${calls}`],
    ['shadowed host', `function run(window) { const api = window.__maicActivity; ${calls} }`],
    ['later host declaration', `function run() { const api = window.__maicActivity; ${calls} var window; }`],
    ['shadowed alias parameter', `const api = window.__maicActivity; function run(api) { ${calls} }`],
    ['shadowed block binding', `const api = window.__maicActivity; { const api = other; ${calls} }`],
    ['shadowed catch binding', `const api = window.__maicActivity; try {} catch(api) { ${calls} }`],
    ['shadowed loop binding', `const api = window.__maicActivity; for(const api of objects) { ${calls} }`],
    ['shadowed named class', `const api = window.__maicActivity; const c = class api { run() { ${calls} } };`],
    ['reassigned alias', `let api = window.__maicActivity; api = other; ${calls}`],
    ['reassigned from callback', `let api = window.__maicActivity; function change() { api = other; } ${calls}`],
    ['destructuring reassignment', `let api = window.__maicActivity; ({api} = other); ${calls}`],
    ['loop reassignment', `let api = window.__maicActivity; for(api of objects) {} ${calls}`],
    ['overwritten method', `const api = window.__maicActivity; api.complete = replacement; ${calls}`],
    ['host overwritten', `const api = window.__maicActivity; window.__maicActivity = other; ${calls}`],
    ['duplicate var declaration', `var api = window.__maicActivity; var api = other; ${calls}`],
    ['dynamic method', `const api = window.__maicActivity; api[method]();`],
    ['quoted calls', `const example = ${JSON.stringify(`const api = window.__maicActivity; ${calls}`)};`],
  ])('does not attribute %s to the activity host', (_name, source) => {
    expect(signals(source)).toEqual(new Set());
  });

  it('uses the executable DOM tree for aliases and retains direct-call compatibility', () => {
    expect(inspectInteractiveLifecycle(`<textarea><script>const api = window.__maicActivity; ${calls}</script></textarea>`).signals).toEqual(new Set());
    expect(inspectInteractiveLifecycle(`<textarea placeholder="说明”><script>const api = window.__maicActivity; ${calls}</script>`).signals).toEqual(new Set());
    expect(signals(`const executeStudentCode = new Function('return 1'); window.__maicActivity.complete();`))
      .toEqual(new Set(['complete']));
    expect(signals(`function run(window) { window.__maicActivity.complete(); }`)).toEqual(new Set());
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

  it('accepts a guarded standalone default followed by real ready, complete and reset calls', () => {
    const fallback = `window.__maicActivity = window.__maicActivity || {
      ready: function () {}, complete: function () {}, reset: function () {}
    };`;
    const wrapper = `function callHost(method, payload) {
      var api = window.__maicActivity;
      if (api && typeof api[method] === 'function') {
        try { api[method](payload); } catch (error) {}
      }
    }
    callHost('ready');
    button.addEventListener('click', () => callHost('complete', {responses: collectResponses()}));
    reset.addEventListener('click', () => callHost('reset'));`;
    const page = (script: string) => html(`(function () { 'use strict'; ${script} }());`);
    expect(forwardedActivitySignals(page(fallback + wrapper))).toEqual(new Set(['ready', 'complete', 'reset']));
    expect(findInteractiveRuntimeContractIssues(page(fallback + wrapper), { requireReady: true })).toEqual([]);
    expect(forwardedActivitySignals(page(fallback))).toEqual(new Set());
    for (const mutation of [
      fallback.replace('window.__maicActivity ||', 'otherActivity ||'),
      fallback.replace('complete: function () {}', 'complete: function () { reportFakeAnswer(); }'),
      fallback + 'window.__maicActivity.reset = () => {};',
      fallback + 'const activity = window.__maicActivity; activity.reset = () => {};',
      fallback + 'delete window.__maicActivity;',
      fallback + 'eval("window.__maicActivity = {}");',
    ]) expect(forwardedActivitySignals(page(mutation + wrapper))).toEqual(new Set());
    expect(forwardedActivitySignals(html(`(function (window) { ${fallback}${wrapper} })(unrelatedWindow);`))).toEqual(new Set());
  });

  it('accepts literal calls through the same guarded host forwarder', () => {
    const source = html(`${forwarder}
      function finishTask() { safeActivity('complete'); }
      function restartTask() { safeActivity('reset'); }`);
    expect(forwardedActivitySignals(source)).toEqual(new Set(['complete', 'reset']));
    expect(findInteractiveRuntimeContractIssues(source)).toEqual([]);
    expect(auditInteractiveHtml(source, 'procedural-skill').passed).toBe(true);
  });

  it('accepts error logging in a guarded lifecycle forwarder without inventing calls', () => {
    const source = `<script>function notifyHost(method) {
      if (window.__maicActivity && typeof window.__maicActivity[method] === 'function') {
        try { window.__maicActivity[method](); }
        catch (error) { console.error('宿主接口调用失败：' + method, error); }
      }
    }
    notifyHost('ready'); notifyHost('complete'); notifyHost('reset');</script>`;
    expect(findInteractiveRuntimeContractIssues(source, { requireReady: true })).toEqual([]);
    expect(forwardedActivitySignals(source)).toEqual(new Set(['ready', 'complete', 'reset']));
    const visibleError = source.replace("console.error('宿主接口调用失败：' + method, error)", "showError('接口失败', error)");
    expect(forwardedActivitySignals(visibleError)).toEqual(new Set(['ready', 'complete', 'reset']));
  });

  it.each(['const', 'let', 'var'])('recognizes a statically unchanged %s API alias with error fallback', (keyword) => {
    const source = `function notify(method) {
      ${keyword} api = window.__maicActivity;
      if (api && typeof api[method] === 'function') {
        try { api[method](); } catch (error) { console.error('调用失败：' + method, error); }
      } else { console.warn('当前不可用：' + method); }
    }
    notify('ready'); notify('complete'); notify('reset');`;
    expect(forwardedActivitySignals(html(source))).toEqual(new Set(['ready', 'complete', 'reset']));
    for (const unsafe of [
      source.replace('window.__maicActivity;', 'window.otherActivity;'),
      source.replace('api[method]();', 'api = window.otherActivity; api[method]();'),
    ]) expect(forwardedActivitySignals(html(unsafe))).toEqual(new Set());
  });

  it('recognizes the normal payload dispatch independently from visible error handling', () => {
    const source = `function callApi(name, arg) {
      var api = window.__maicActivity;
      if (api && typeof api[name] === 'function') {
        try { api[name](arg); }
        catch (err) {
          console.error('调用活动接口失败：' + name, err);
          setFeedback('活动接口调用失败，请刷新页面重试。', 'warn');
        }
      } else { showUnavailable(name); }
    }
    callApi('ready'); callApi('complete', {responses: {reason: '学生依据'}}); callApi('reset');`;
    expect(findInteractiveRuntimeContractIssues(html(source), { requireReady: true })).toEqual([]);
    for (const invalid of [
      source.replace('api[name](arg);', "console.error('not dispatched');").replace("console.error('调用活动接口失败：' + name, err);", 'api[name](arg);'),
      source.replace('api[name](arg);', "console.error('not dispatched');").replace('showUnavailable(name);', 'api[name](arg);'),
      source.replace("setFeedback('活动接口调用失败，请刷新页面重试。', 'warn');", 'arg = modelAnswer;'),
      source.replace("setFeedback('活动接口调用失败，请刷新页面重试。', 'warn');", "name = 'other';"),
      source.replace('showUnavailable(name);', 'api = otherApi;'),
      source.replace('showUnavailable(name);', 'api.complete = otherHandler;'),
      source.replace('showUnavailable(name);', 'window.__maicActivity = otherApi;'),
      source.replace('catch (err)', 'catch (arg)'),
    ]) expect(forwardedActivitySignals(html(invalid))).toEqual(new Set());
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
    expect(findInteractiveRuntimeContractIssues(html(source))).toContain('missing activity completion signal');
    expect(findInteractiveRuntimeContractIssues(html(source))).toContain('missing activity reset signal');
  });

  it('recognizes pure payload forwarding without accepting computed or transformed dispatch', () => {
    const source = `function send(method, payload) {
      const api = window.__maicActivity;
      if (api && typeof api[method] === 'function') { api[method](payload); }
    }
    send('ready'); send('complete', {responses: {reason: '实际学生输入'}}); send('reset');`;
    expect(forwardedActivitySignals(html(source))).toEqual(new Set(['ready', 'complete', 'reset']));
    for (const unsafe of [
      source.replace('api[method](payload)', 'api[method](transform(payload))'),
      source.replace('api[method](payload)', 'api[getMethod(method)](payload)'),
      source.replace('api[method](payload)', "payload = '模型答案'; api[method](payload)"),
    ]) expect(forwardedActivitySignals(html(unsafe))).toEqual(new Set());
  });

  it('recognizes optional payload branches only when both paths forward the same host method', () => {
    const source = `function signal(name, payload) {
      const api = window.__maicActivity;
      if (api && typeof api[name] === 'function') {
        if (payload) api[name](payload);
        else api[name]();
      } else { console.error('活动接口不可用'); }
    }
    signal('ready'); signal('complete', {responses: {r1: '学生原文'}}); signal('reset');`;
    expect(findInteractiveRuntimeContractIssues(html(source), { requireReady: true })).toEqual([]);
    for (const invalid of [
      source.replace('else api[name]();', 'else showMessage();'),
      source.replace('else api[name]();', 'else api[computeName(name)]();'),
      source.replace('api[name](payload)', 'api[name](transform(payload))'),
      source.replace('else api[name]();', 'else api[name](modelAnswer);'),
    ]) expect(forwardedActivitySignals(html(invalid))).toEqual(new Set());
  });

  it('recognizes an unavailable guard that returns before the normal payload dispatch', () => {
    const source = `function callHost(method, payload) {
      const api = window.__maicActivity;
      if (!api || typeof api[method] !== 'function') {
        const status = document.getElementById('status');
        if (status) status.textContent = '活动接口尚未连接';
        return;
      }
      try {
        if (payload === undefined) api[method]();
        else api[method](payload);
      } catch (error) { showVisibleError(error); }
    }
    callHost('ready'); callHost('complete', {responses: {reason: '实际依据'}}); callHost('reset');`;
    expect(findInteractiveRuntimeContractIssues(html(source), { requireReady: true })).toEqual([]);
    for (const invalid of [
      source.replace('window.__maicActivity;', 'window.otherActivity;'),
      source.replace('typeof api[method]', 'typeof otherApi[method]'),
      source.replace('api[method](payload)', 'api[getMethod(method)](payload)'),
      source.replace('api[method](payload)', 'api[method](transform(payload))'),
      source.replace('return;', 'if (status) return;'),
      source.replace('if (payload === undefined) api[method]();\n        else api[method](payload);', 'showMessage();').replace('showVisibleError(error);', 'api[method](payload);'),
      source.replace('showVisibleError(error);', 'payload = modelAnswer;'),
      source.replace('catch (error)', 'catch (method)'),
      source.replace('showVisibleError(error);', 'api = otherApi;'),
    ]) expect(forwardedActivitySignals(html(invalid))).toEqual(new Set());
  });

  it('does not treat data scripts or external scripts as executable wrappers', () => {
    const source = `${forwarder} safeActivity('complete'); safeActivity('reset');`;
    expect(forwardedActivitySignals(`<script type="application/json">${source}</script>`)).toEqual(new Set());
    expect(forwardedActivitySignals(`<script src="ignored.js">${source}</script>`)).toEqual(new Set());
  });

  it.each([
    ['type="text/javascript1.5"', true],
    ['type="text/ecmascript"', true],
    ['type="application/x-javascript"', true],
    ['language="JavaScript"', true],
    ['type="module"', true],
    ['type="text/javascript; charset=utf-8"', false],
    ['language="VBScript"', false],
    ['nomodule', false],
  ] as const)('uses the player browser’s executable script types for %s', (attributes, executable) => {
    const html = `<script ${attributes}>
      window.__maicActivity.ready(); window.__maicActivity.complete(); window.__maicActivity.reset();
    </script>`;
    expect(inspectInteractiveLifecycle(html).signals).toEqual(new Set(executable ? ['ready', 'complete', 'reset'] : []));
  });

  it('rejects a script swallowed by an unclosed textarea attribute', () => {
    const broken = `<textarea id="reason" placeholder="说明原因”></textarea>
      <button id="submit-btn">提交</button>
      <script>window.__maicActivity.complete(); window.__maicActivity.reset();</script>`;
    const issues = findInteractiveRuntimeContractIssues(broken, { requiredTargetIds: ['submit-btn'] });
    expect(issues).toContain('missing activity completion signal');
    expect(issues).toContain('missing activity reset signal');
    expect(issues).toContain('missing teaching target: submit-btn');
    const corrected = broken.replace('原因”', '原因"');
    expect(findInteractiveRuntimeContractIssues(corrected, { requiredTargetIds: ['submit-btn'] })).toEqual([]);
  });

  it.each([
    '<!-- <script>window.__maicActivity.complete();window.__maicActivity.reset()</script> -->',
    '<textarea><script>window.__maicActivity.complete();window.__maicActivity.reset()</script></textarea>',
    '<template><script>window.__maicActivity.complete();window.__maicActivity.reset()</script></template>',
    '<script type="application/json">"window.__maicActivity.complete();window.__maicActivity.reset()"</script>',
    '<script>const documentation="window.__maicActivity.complete();window.__maicActivity.reset()";</script>',
  ])('does not accept lifecycle text in inert content: %s', source => {
    expect(findInteractiveRuntimeContractIssues(source)).toEqual([
      'missing activity completion signal', 'missing activity reset signal',
    ]);
  });

  it('reports executable syntax errors independently from missing lifecycle', () => {
    const issues = findInteractiveRuntimeContractIssues('<script>window.__maicActivity.complete(); let broken = ; window.__maicActivity.reset();</script>');
    expect(issues.some(issue => issue.startsWith('invalid executable JavaScript:'))).toBe(true);
    expect(issues).toContain('missing activity completion signal');
  });

  it('checks planned DOM targets and authored readiness only when requested', () => {
    const source = '<section id="experiment"></section><script>window.__maicActivity.ready();window.__maicActivity.complete();window.__maicActivity.reset();</script>';
    expect(findInteractiveRuntimeContractIssues(source, { requireReady: true, requiredTargetIds: ['experiment'] })).toEqual([]);
    expect(findInteractiveRuntimeContractIssues(source, { requiredTargetIds: ['missing'] })).toEqual(['missing teaching target: missing']);
    expect(findInteractiveRuntimeContractIssues(source.replace('window.__maicActivity.ready();', ''), { requireReady: true })).toEqual(['missing activity ready signal']);
  });
});
