// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { verifyInteractiveDraft } from './interactive-runtime-repair';
import { auditInteractiveBrowser } from './interactive-browser-audit';
import type { GeneratedInteractiveContent } from '../types/generation';

const lesson = (script: string): GeneratedInteractiveContent => ({
  executionPolicy: 'learner-paced-v1', activityLifecycle: 'player-managed-v1',
  html: `<!doctype html><html><head></head><body>
    <input type="range" id="angle" value="20">
    <button type="button" data-activity-reset>重置</button>
    <button type="button" data-activity-complete>完成</button>
    <script>
      const angle = document.getElementById('angle');
      document.querySelector('[data-activity-reset]').onclick = () => { angle.value = 20; };
      ${script}
    </script></body></html>`,
});
const inspect = (script: string) => auditInteractiveBrowser(lesson(script), [
  { id: 'point', type: 'widget_highlight', target: '#angle' },
]);
const explore = (controls: string, script = '') => ({
  ...lesson(script), html: lesson(script).html.replace('<input type="range" id="angle" value="20">', controls)
    .replace('angle.value = 20;', 'if (angle) angle.value = "one";'),
});
const dropdown = '<select id="angle"><option value="one">Low</option><option disabled>Hidden</option>'
  + '<optgroup disabled><option>Skip</option></optgroup><option value="high">High</option></select>';
const readout = '<output id="reading">25%</output><svg><text y="20">25%</text></svg>';

describe.runIf(process.env.OPENPBL_INTERACTIVE_BROWSER_TEST === '1')('isolated interactive browser', () => {
  it('flags empty pointer targets even when a different input works, without rejecting other SVG controls', async () => {
    const inspectShape = (shapes: string) => auditInteractiveBrowser(explore(
      '<input type="range" id="angle" value="20"><svg width="240" height="100">' + shapes + '</svg>',
    ), [], undefined, true, true);
    const button = '<path role="button" tabindex="0"';
    const broken = await inspectShape(button + '/>');
    expect(broken).toMatchObject({ status: 'checked', errors: [], ready: true });
    expect(broken.diagnostics?.join(' ')).toContain('缺少点击区域');
    const valid = await inspectShape(button + ' d="M10 20 H90" stroke="green"/>' +
      button + ' aria-disabled="true"/>' + button + ' style="display:none"/>' +
      '<g role="button" tabindex="0"><circle cx="10" cy="10" r="5"/></g>');
    expect(valid.status).toBe('checked');
    expect(valid.diagnostics?.join(' ') ?? '').not.toContain('缺少点击区域');
  }, 20_000);

  it('separates phone label loss and projection overlap from runtime failures', async () => {
    const diagram = '<style>@media(max-width:500px){svg text{display:none}}</style>'
      + '<svg width="280" height="140"><text x="15" y="40">North</text>'
      + '<text x="18" y="41">South</text><text x="170" y="90">West</text></svg>';
    const content = explore(dropdown + diagram);
    const patch = () => { throw Error('diagnostics should not purchase a patch'); };
    const notes: string[] = [];
    expect(await verifyInteractiveDraft({ content, outline: { id: 'coordinates', type: 'interactive',
      title: 'Positions', description: 'Observe', keyPoints: [], order: 1, widgetType: 'simulation' },
      actions: [], diagnostic: message => notes.push(message), patch })).toBe(content);
    expect(notes.join(' ')).toContain('投影尺寸下图中有文字范围重叠');
    expect(notes.join(' ')).toContain('窄屏下图中标注全部隐藏');
  }, 15000);
  it('accepts a transparent pointer surface over its own SVG mark but never over unrelated or absent paint', async () => {
    const pad = '<rect width="100" height="100" fill="transparent" pointer-events="all"/>';
    const mark = '<path d="M0 50H100" stroke="blue" stroke-width="10"/>';
    const check = (inside: string, outside = '') => auditInteractiveBrowser({
      ...explore(dropdown + '<svg width="100" height="100"><g id="art" role="button" tabindex="0">'
        + inside + '</g>' + outside + '</svg>'), initialVisibleTargetIds: ['art'],
    }, []);
    expect(await check(mark + pad)).toMatchObject({ status: 'checked', ready: true, errors: [] });
    for (const result of [await check(pad), await check(mark + pad, pad), await check('<g opacity="0">' + mark + '</g>' + pad)]) {
      expect(result.ready).toBe(false);
      expect(result.errors.join(' ')).toContain('missing, hidden or covered: art');
    }
  }, 30000);
  it('distinguishes a visible illustration from a clickable target and restores authored hit testing', async () => {
    const shape = '<circle style="pointer-events:none;fill:navy" cx="50" cy="50" r="38"/>';
    const cover = '<rect fill="white" width="100" height="100"/>';
    const check = (inside: string, outside = '', role = 'img') => auditInteractiveBrowser({
      ...explore(dropdown + '<svg width="100" height="100"><g id="mark" role="' + role + '">'
        + inside + '</g>' + outside + '</svg>', `
        angle.onchange = function () {
          if (document.querySelector('#mark circle').getAttribute('style') !== 'pointer-events:none;fill:navy')
            throw Error('The probe changed the original style');
        };`),
      initialVisibleTargetIds: ['mark'],
    }, []);
    expect(await check(shape)).toMatchObject({ ready: true, operated: true, reset: true, errors: [] });
    for (const result of [await check(shape, cover), await check(shape, '', 'button'),
      await check('<g opacity="0">' + shape + '</g>'), await check(shape.replace('navy', 'transparent'))]) {
      expect(result.ready).toBe(false);
      expect(result.errors.join(' ')).toContain('missing, hidden or covered: mark');
    }
  }, 30000);

  it('checks labelled crossings after transformations without flagging arbitrary points or older drafts', async () => {
    const graph = '<svg width="300" height="180" viewBox="0 0 150 90"><g transform="translate(10 5)">'
      + '<line x1="5" y1="40" x2="135" y2="40" stroke="blue"/>'
      + '<path d="M70 5 L70 75" stroke="red"/><g aria-label="两条直线的交点"><circle cx="70" cy="40" r="3"/></g>'
      + '<circle cx="35" cy="15" r="2"/></g></svg>';
    const correct = explore(dropdown + graph);
    const broken = explore(dropdown + graph,
      "angle.onchange = () => document.querySelector('circle').setAttribute('cx', angle.value === 'high' ? '82' : '70')");
    const inspect = (page: GeneratedInteractiveContent, current = true) => auditInteractiveBrowser(page, [], undefined, true, current);
    expect((await inspect(correct)).diagnostics?.join(' ') ?? '').not.toContain('交点');
    const result = await inspect(broken);
    expect(result).toMatchObject({ status: 'checked', operated: true, errors: [] });
    expect(result.diagnostics?.join(' ')).toContain('交点可能偏离');
    expect((await inspect(broken, false)).diagnostics?.join(' ') ?? '').not.toContain('交点');
  }, 30000);
  it('observes the actual player reset signal after a learner operation', async () => {
    expect(await inspect('')).toMatchObject({ status: 'checked', errors: [], ready: true, actions: 1, operated: true, reset: true });
  }, 15000);
  it.each([
    ['initialization', 'throw Error("initialization")'],
    ['rejected promise', 'Promise.reject(Error("rejected promise"))'],
    ['action failure', 'addEventListener("message", e => { if (e.data.type === "HIGHLIGHT_ELEMENT") throw Error("action failure"); })'],
    ['operation failure', 'angle.oninput = () => { throw Error("operation failure"); }'],
  ])('catches %s inside the sandbox', async (detail, script) => {
    const result = await inspect(script);
    expect(result.status).toBe('checked');
    expect(result.errors.join(' ')).toContain(detail);
  }, 15000);
  it('accepts one exact script correction after the same control runs successfully', async () => {
    const content = lesson('function paint() { angle.title = angle.value; } angle.oninput = () => draw();');
    const checked = await verifyInteractiveDraft({
      content, outline: { id: 'demo', type: 'interactive', title: 'Angle', description: 'Observe', keyPoints: [], order: 1, widgetType: 'simulation' },
      actions: [], diagnostic: () => {},
      patch: async () => JSON.stringify({ oldText: 'draw();', newText: 'paint();' }),
    });
    expect(checked.html).toBe(content.html.replace('draw();', 'paint();'));
  }, 20000);
  it('classifies a missing runtime as unverified', async () => {
    const result = await inspect('const dependency = document.createElement("script"); dependency.src = "/unavailable.js"; document.head.append(dependency);');
    expect(result.status).toBe('unavailable');
  }, 15000);
  it('observes a real select change before reset and distinguishes stale SVG readings from script failures', async () => {
    const result = await auditInteractiveBrowser(explore(dropdown + readout, `
      angle.onchange = () => {
        if (angle.value !== 'high') throw Error('unavailable option');
        document.querySelector('output').textContent = 'sensitive content 65%';
      };`), []);
    expect(result).toMatchObject({ status: 'checked', errors: [], operated: true, reset: true,
      observedChange: true, staleGraphic: true, resetMismatch: true,
      diagnostics: [expect.stringContaining('图中数字标签'), expect.stringContaining('重置后')] });
    expect(JSON.stringify(result)).not.toContain('sensitive content');
  }, 15000);
  it('allows a delayed diagram update without another learner action', async () => {
    const result = await auditInteractiveBrowser(explore(dropdown + readout, `
      let count = 0;
      document.querySelector('[data-activity-reset]').addEventListener('click', () => {
        document.querySelector('text').textContent = '25%';
        document.querySelector('output').textContent = 'Initial setting restored: 25%';
      });
      angle.onchange = () => {
        if (++count > 1) throw Error('repeated operation');
        document.querySelector('output').textContent = '65%';
        setTimeout(() => { document.querySelector('text').textContent = '65%'; }, 160);
      };`), []);
    expect(result).toMatchObject({ status: 'checked', errors: [], operated: true, graphicChanged: true, reset: true });
    expect(result.diagnostics).toBeUndefined();
  }, 15000);
  it('reports a diagram stuck on the operated reading even when reset restores the control', async () => {
    const result = await auditInteractiveBrowser(explore(dropdown + readout, `
      angle.onchange = () => { document.querySelector('text').textContent = '65%'; };`), []);
    expect(result).toMatchObject({ errors: [], operated: true, graphicChanged: true, reset: true,
      diagnostics: [expect.stringContaining('重置后')] });
  }, 15000);
  it('does not infer an invalid lesson from an unchanged reading or an unmeasured bitmap', async () => {
    const unchanged = await auditInteractiveBrowser(explore(dropdown + readout), []);
    expect(unchanged).toMatchObject({ status: 'checked', errors: [], observedChange: false, diagnostics: [expect.any(String)] });
    const canvas = await auditInteractiveBrowser(explore(dropdown + '<canvas></canvas>'), []);
    expect(canvas).toMatchObject({ status: 'checked', errors: [], operated: true, reset: true });
    expect(canvas.observedChange).toBeUndefined();
    expect(canvas.diagnostics).toBeUndefined();
  }, 15000);
  it('passes over assessments, code and completion controls without invoking them', async () => {
    const form = '<form>' + dropdown + '</form><fieldset data-question="test"><input type="checkbox"></fieldset>'
      + '<button data-check="q" type="button" aria-pressed="false">Check</button>';
    for (const sample of [explore(form), { ...explore(dropdown), widgetType: 'code' as const }]) {
      expect(await auditInteractiveBrowser(sample, [])).toMatchObject({ status: 'checked', errors: [], operated: false, reset: true });
    }
  }, 15000);
  it('will not route initial-view failures to a script author', async () => {
    const result = await auditInteractiveBrowser({ ...lesson(''), initialVisibleTargetIds: ['missing'] }, []);
    expect(result).toMatchObject({ status: 'checked', ready: false, scriptPatchEligible: false });
    expect(result.errors.join(' ')).toContain('hidden or covered');
  }, 15000);
  it('audits only the live side of an initial/current table with a duplicated binding', async () => {
    const row = (label: string) => `<tr><th scope="row">${label}</th><td><span data-maic-bind="reading">25%</span></td></tr>`;
    const controls = dropdown + '<output id="reading">25%</output><table><tbody>' + row('Initial') + row('Current') + '</tbody></table>';
    const result = await auditInteractiveBrowser(explore(controls,
      `angle.onchange = () => { document.querySelector('output').textContent = '65%'; };`), []);
    expect(result).toMatchObject({ status: 'checked', errors: [], operated: true, reset: true });
  }, 15000);
  it('verifies declared mirrors through both input and reset without leaking their text', async () => {
    const controls = dropdown + '<output id="reading">25%</output><svg><text y="20">'
      + '<tspan data-maic-bind="reading">25%</tspan></text></svg>';
    const update = `angle.onchange = () => { document.querySelector('output').textContent = '65%'; };`;
    const result = await auditInteractiveBrowser(explore(controls, update), []);
    expect(result).toMatchObject({ status: 'checked', errors: [], operated: true, graphicChanged: true });
    // Simulate a page preventing observer delivery, leaving a stale mirror only after reset.
    const broken = await auditInteractiveBrowser(explore(controls, `
      window.MutationObserver = class { observe() {} };
      document.querySelector('[data-activity-reset]').addEventListener('click', () => {
        document.querySelector('output').textContent = 'secret reading';
      });`), []);
    expect(broken).toMatchObject({ status: 'checked', errors: ['Observable binding mismatch'], bindingMismatch: true,
      scriptPatchEligible: false, reset: true });
    expect(JSON.stringify(broken)).not.toContain('secret reading');
  }, 20000);
});

describe.runIf(process.env.OPENPBL_INTERACTIVE_BROWSER_TEST === '1')('visible reset and state replay', () => {
  const next = '<button id="advance" type="button">下一步</button>';
  const stepPage = (script: string) => explore(dropdown.replace('id="angle"', 'id="angle" data-sync') + next
    + '<output id="count">0</output><svg><g style="display:none"><path d="M0 4H80" stroke="blue"/></g></svg>', `
      const group = document.querySelector('g'), out = document.querySelector('output');
      let n = 0;
      function paint() { out.textContent = n; group.style.display = n > 1 ? 'inline' : 'none'; }
      document.getElementById('advance').onclick = () => { n++; paint(); window.__maicSync.changed(); };
      document.querySelector('[data-activity-reset]').addEventListener('click', () => { n = 0; out.textContent = n; });
      ${script}`);
  it('detects a leftover segment after two steps and a broadcast missing the step count', async () => {
    const result = await auditInteractiveBrowser(stepPage(''), []);
    expect(result).toMatchObject({ status: 'checked', errors: [], operated: true, reset: true,
      resetMismatch: true, syncReplay: 'mismatch' });
    expect(result.diagnostics).toEqual([expect.stringContaining('重置后仍有'), expect.stringContaining('回放实际广播')]);
  }, 15000);
  it('replays the adapter snapshot after a genuine reset without another learner action or exposing its data', async () => {
    const result = await auditInteractiveBrowser(stepPage(`
      document.querySelector('[data-activity-reset]').addEventListener('click', paint);
      window.__maicSync.register({
        capture() { return { n, selected: angle.value, privateNote: 'do not log this' }; },
        restore(state) { n = state.n; angle.value = state.selected; paint(); }
      });
    `), []);
    expect(result).toMatchObject({ status: 'checked', errors: [], reset: true, syncReplay: 'restored' });
    expect(result.diagnostics).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('do not log this');
  }, 15000);
  it('checks a continuous control but ignores animated paint, time, container decoration and reset notices', async () => {
    const result = await auditInteractiveBrowser(explore(
      '<input type="range" id="angle" data-sync value="20"><output>20</output><time>0</time>'
      + '<div id="decoration"><svg><circle r="5" cx="8" cy="8"/></svg></div>', `
      let tick = 0; setInterval(() => { document.querySelector('time').textContent = ++tick; }, 20);
      function change() {
        document.querySelector('output').textContent = angle.value;
        document.querySelector('svg').classList.add('visited');
        document.querySelector('circle').animate([{opacity:0},{opacity:1}], {duration:500,iterations:Infinity});
      }
      angle.oninput = change;
      document.querySelector('[data-activity-reset]').onclick = () => {
        angle.value = 20; change(); document.querySelector('#decoration').append('Reset complete');
      };`), []);
    expect(result).toMatchObject({ status: 'checked', errors: [], reset: true, syncReplay: 'restored' });
    expect(result.diagnostics).toBeUndefined();
  }, 15000);
  it('does not accept empty snapshot data from a button-only exploration', async () => {
    const result = await auditInteractiveBrowser(explore(next + '<output>0</output>', `
      const out = document.querySelector('output');
      document.getElementById('advance').onclick = () => { out.textContent = Number(out.textContent) + 1; window.__maicSync.changed(); };
      document.querySelector('[data-activity-reset]').onclick = () => { out.textContent = '0'; };
      window.__maicSync.register({ capture(){return {}}, restore(){} });`), []);
    expect(result).toMatchObject({ status: 'checked', errors: [], operated: true, reset: true, syncReplay: 'missing' });
  }, 15000);
  it('checks a synced pressed button without invoking adjacent code or assessment buttons', async () => {
    const result = await auditInteractiveBrowser(explore(
      '<button type="button" id="mode" data-sync aria-pressed="false">模式</button>'
      + '<button type="button" data-run>下一步</button><div data-assessment>' + next + '</div>', `
      const mode = document.getElementById('mode');
      mode.onclick = () => mode.setAttribute('aria-pressed','true');
      document.querySelector('[data-activity-reset]').onclick = () => mode.setAttribute('aria-pressed','false');
      document.querySelectorAll('[data-run],#advance').forEach(b => { b.onclick = () => { throw Error('forbidden'); }; });`), []);
    expect(result).toMatchObject({ errors: [], operated: true, reset: true, syncReplay: 'restored' });
    expect(result.diagnostics).toBeUndefined();
  }, 15000);
});

describe.runIf(process.env.OPENPBL_INTERACTIVE_BROWSER_TEST === '1')('learner control evidence', () => {
  const review = (page: GeneratedInteractiveContent) => auditInteractiveBrowser(page, [], undefined, true);
  const inspectFigure = (page: GeneratedInteractiveContent) => auditInteractiveBrowser(page, [], undefined, true, true);
  const figure = '<svg width="300" height="180"><rect x="10" y="20" width="220" height="120"/>'
    + '<g id="part"><circle cx="80" cy="80" r="35" fill="gold"/></g><text x="120" y="60">A</text></svg>';
  const group = [0, 1, 2].map(i => '<button type="button" aria-pressed="false">' + i + '</button>').join('');
  const exclusive = `const keys = [...document.querySelectorAll('[aria-pressed]')];
    for (const button of keys) button.onclick = () => keys.forEach(el => el.setAttribute('aria-pressed', String(el === button)));
    document.querySelector('[data-activity-reset]').onclick = () => keys.forEach(el => el.setAttribute('aria-pressed', 'false'));`;
  it('distinguishes a guided layer or viewpoint from a text sequence beside a static illustration', async () => {
    const step = '<button type="button" id="advance">下一步</button>';
    const guided = explore(step + figure, `
      document.querySelector('#advance').onclick = () => {
        const part = document.querySelector('#part');
        part.style.display = part.style.display === 'none' ? '' : 'none';
      };`);
    expect((await review(guided)).agencyConcern).toBe('steps');
    const layer = await inspectFigure(guided);
    expect(layer).toMatchObject({ status: 'checked', errors: [], reset: true, operated: true, observedChange: true });
    expect(layer.agencyConcern).toBeUndefined();
    expect(layer.diagnostics).toBeUndefined();
    const moved = await inspectFigure(explore(dropdown + figure, `
      angle.onchange = () => document.querySelector('#part').setAttribute('transform', 'translate(70,0)');`));
    expect(moved.status).toBe('checked');
    expect(moved.agencyConcern).toBeUndefined();
    const caption = await inspectFigure(explore(step + figure.replace('</svg>',
      '<circle r="9" fill="none" id="unpainted" /></svg>') + '<output></output>', `
      document.querySelector('#advance').onclick = () => {
        document.querySelector('text').textContent += 'A';
        document.querySelector('#unpainted').setAttribute('r', '20');
        document.querySelector('output').textContent += 'private-caption';
        document.querySelector('svg').classList.toggle('visited');
      };`));
    expect(caption).toMatchObject({ status: 'checked', errors: [], agencyConcern: 'steps' });
    expect(JSON.stringify(caption)).not.toContain('private-caption');
  }, 30000);
  it('accepts an on-figure focus change and still reviews an in-place readout or tiny icon', async () => {
    const controls = group.replace('aria-pressed="false"', 'aria-pressed="true"');
    const focus = await inspectFigure(explore(controls + figure, exclusive + `
      keys[1].addEventListener('click', () => document.querySelector('#part').style.opacity = '0.3');`));
    expect(focus.status).toBe('checked');
    expect(focus.agencyConcern).toBeUndefined();
    const label = await inspectFigure(explore(controls + figure
      + '<svg width="24" height="24"><path d="M0,0 L10,8"/></svg>', exclusive + `
      keys[1].addEventListener('click', () => {
        document.querySelector('text').textContent = '45';
        document.querySelector('path').setAttribute('d', 'M0,4 L16,20');
      });`));
    expect(label).toMatchObject({ status: 'checked', errors: [], agencyConcern: 'exclusive' });
  }, 20000);
  it('uses only safe tab probes after the runtime verdict to distinguish an illustrated tab from text', async () => {
    const tabs = '<div role="tablist"><button type="button" role="tab" aria-selected="true" aria-controls="one">A</button>'
      + '<button type="button" role="tab" aria-selected="false" aria-controls="two">B</button></div>'
      + '<div id="one">1</div><div id="two" hidden>2</div>';
    const mounted = explore(tabs + figure, `
      document.querySelector('[aria-selected=false]').onclick = () => document.querySelector('circle').setAttribute('r','50');`);
    const guided = await inspectFigure(mounted);
    expect(guided).toMatchObject({ status: 'checked', errors: [], reset: true });
    expect(guided.agencyConcern).toBeUndefined();
    const staticDiagram = await inspectFigure(explore(tabs + figure));
    expect(staticDiagram).toMatchObject({ status: 'checked', errors: [], agencyConcern: 'tabs' });
    const forbidden = await inspectFigure(explore(tabs.replace('aria-selected="false"', 'data-run aria-selected="false"') + figure));
    expect(forbidden).toMatchObject({ status: 'checked', errors: [], operated: false });
    expect(forbidden.agencyConcern).toBeUndefined();
  }, 25000);
  it('flags a working preset or a step-only sequence for review without changing the playable draft', async () => {
    const content = explore(dropdown + '<p>before</p>',
      'angle.onchange = () => document.querySelector("p").textContent = "confidential lesson detail"');
    const notes: string[] = [];
    expect(await verifyInteractiveDraft({
      content, outline: { id: 'lesson', type: 'interactive', title: 'Example', description: '', keyPoints: [], order: 1 },
      actions: [], learnerAgency: true, diagnostic: message => notes.push(message),
      patch: () => { throw Error('should not buy a repair'); },
    })).toBe(content);
    expect(notes.join(' ')).toContain('自主探索需复核');
    expect(notes.join(' ')).not.toContain('confidential');
    expect((await auditInteractiveBrowser(content, [])).agencyConcern).toBeUndefined();
    const step = explore('<button type="button" id="next">Next step</button><p>0</p>',
      'document.getElementById("next").onclick = () => document.querySelector("p").textContent += ".";');
    expect(await review(step)).toMatchObject({ status: 'checked', errors: [], agencyConcern: 'steps' });
  }, 20000);
  it('confirms replacement on a second selection without mistaking independent toggles for a preset group', async () => {
    const diagnostic = await review(explore(group
      + '<style>svg{filter:drop-shadow(0 0 1px blue)}</style><svg><g tabindex="0" role="img"></g></svg>', exclusive));
    expect(diagnostic).toMatchObject({ status: 'checked', errors: [], reset: true, agencyConcern: 'exclusive' });
    const combination = await review(explore(group, exclusive.replace(
      "keys.forEach(el => el.setAttribute('aria-pressed', String(el === button)))", "button.setAttribute('aria-pressed', 'true')")));
    expect(combination.status).toBe('checked');
    expect(combination.agencyConcern).toBeUndefined();
    const tabs = '<div role="tablist"><button role="tab" aria-selected="true" aria-controls="one">A</button>'
      + '<button role="tab" aria-selected="false" aria-controls="two">B</button></div><div id="one">1</div><div id="two" hidden>2</div>';
    expect(await review(explore(tabs))).toMatchObject({ status: 'checked', errors: [], agencyConcern: 'tabs' });
    const hotspots = tabs.replaceAll('role="tab" aria-selected', 'aria-expanded');
    expect(await review(explore(hotspots))).toMatchObject({ status: 'checked', errors: [], agencyConcern: 'tabs' });
    const hiddenTool = await review(explore(hotspots.replace('hidden>2', 'hidden><input type="range">')));
    expect(hiddenTool.status).toBe('checked');
    expect(hiddenTool.agencyConcern).toBeUndefined();
  }, 20000);
  it('abstains when other inputs, editable or direct manipulation surfaces are available', async () => {
    for (const page of [lesson(''), explore(dropdown + dropdown.replace('angle', 'other')),
      explore(dropdown + '<canvas></canvas>'), explore(dropdown + '<textarea>Example</textarea>'),
      explore(dropdown + '<svg><circle r="9" /></svg>', 'document.addEventListener("pointermove", () => {});'),
      explore(dropdown + '<input hidden id="knob" type="range">',
        'angle.onchange = () => document.getElementById("knob").hidden = false;'),
      { ...explore(dropdown), widgetType: 'code' as const }]) {
      const result = await review(page);
      expect(result.status).toBe('checked');
      expect(result.agencyConcern).toBeUndefined();
    }
  }, 40000);
});
