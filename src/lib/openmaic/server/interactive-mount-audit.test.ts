// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { chromium } from 'playwright-core';
import { auditNativeInteractivePage, createInteractiveMountVerifier, localInteractiveAsset } from './interactive-mount-audit';
import { findInteractiveRuntimeContractIssues } from '../generation/interactive-quality';
import type { GeneratedInteractiveContent } from '../types/generation';
import { INTERACTIVE_RUNTIME_VERSIONS } from '@/lib/browser/runtime-asset-versions';

const controls = '<button type="button" data-activity-reset>重置</button>'
  + '<button type="button" data-activity-complete>完成</button>';
const managed = (body: string): GeneratedInteractiveContent => ({
  executionPolicy: 'learner-paced-v1', activityLifecycle: 'player-managed-v1',
  initialVisibleTargetIds: ['station'],
  html: '<!doctype html><body><main id="station">观察</main>' + body + '</body>',
});
const dynamic = managed('<script>document.body.insertAdjacentHTML("beforeend",\'<input id="distance">' + controls + '\');</script>');
const targets = ['station', 'distance'];
const nativePage = (body: string): GeneratedInteractiveContent => ({
  executionPolicy: 'learner-paced-v1', activityLifecycle: 'openmaic-native-v1', widgetType: 'simulation',
  html: '<!doctype html><html><body>' + body + '</body></html>',
});

it('resolves only pinned local runtime assets in the isolated browser', () => {
  const root = 'https://interactive-check.invalid/api/openmaic/interactive-runtime/katex/';
  const version = INTERACTIVE_RUNTIME_VERSIONS.katex;
  expect(localInteractiveAsset(root + version + '/katex.min.js')).toMatch(/katex.min.js$/);
  const vendor = 'https://interactive-check.invalid/vendor/interactive/';
  expect(localInteractiveAsset(vendor + 'three@0.160.0/examples/jsm/controls/OrbitControls.js')).toMatch(/OrbitControls.js$/);
  for (const url of ['three@latest/build/three.module.js', 'katex@0.18.2/dist/other.js',
    'three@0.160.0/package.json', 'chart.js@4.4.8/dist/chart.umd.js/extra.js', 'three@0.160.0/build/%2fsecret.js']) {
    expect(localInteractiveAsset(vendor + url)).toBeUndefined();
  }
  for (const url of [root.replace('interactive-check.invalid', 'localhost') + version + '/katex.min.js',
    root + 'latest/katex.min.js', root + version + '/../../package.json', root + version + '/%2fsecret.js']) {
    expect(localInteractiveAsset(url)).toBeUndefined();
  }
});

it('separates an unavailable browser from a broken author script and preserves cancellation', async () => {
  const launch = vi.spyOn(chromium, 'launch').mockRejectedValue(new Error('private path'));
  try {
    const page = nativePage('<input type="range">');
    const result = await auditNativeInteractivePage(page);
    expect(result.status).toBe('unavailable');
    expect(JSON.stringify(result)).not.toContain('private path');
    expect(launch).toHaveBeenCalledWith(expect.objectContaining({ chromiumSandbox: true }));
    await expect(auditNativeInteractivePage(page, AbortSignal.abort(new Error('stopped')))).rejects.toThrow('stopped');
    expect(launch).toHaveBeenCalledOnce();
  } finally {
    launch.mockRestore();
  }
});

it('keeps ordinary pages, legacy lifecycles and invalid scripts out of the browser', async () => {
  const launch = vi.spyOn(chromium, 'launch').mockRejectedValue(new Error('browser unavailable'));
  try {
    const notes = vi.fn();
    const verify = createInteractiveMountVerifier(notes);
    expect(await verify(managed(controls), ['station'])).toBeUndefined();
    expect(await verify({ ...dynamic, activityLifecycle: undefined }, targets)).toBeUndefined();
    expect(await verify(managed('<script>const x = </script>'), targets)).toBeUndefined();
    expect(launch).not.toHaveBeenCalled();
    await verify(dynamic, targets);
    await verify(dynamic, targets);
    expect(launch).toHaveBeenCalledTimes(1);
    expect(notes).toHaveBeenCalledOnce();
  } finally {
    launch.mockRestore();
  }
});

describe.runIf(process.env.OPENPBL_INTERACTIVE_BROWSER_TEST === '1')('interactive mount confirmation', () => {
  it('exercises the native player with a real keyboard, content response and no legacy lifecycle', async () => {
    const content = nativePage('<input type="range" min="1" max="6" value="2"><output>2</output>'
      + '<svg><circle cx="10" cy="10" r="2"/></svg><script type="application/json" data-maic-observation>{}</script>'
      + '<script>document.querySelector("input").oninput = e => { if (!e.isTrusted) return;'
      + 'document.querySelector("output").value = e.target.value;document.querySelector("circle").setAttribute("r",e.target.value);'
      + 'document.querySelector("[data-maic-observation]").textContent=JSON.stringify({x:e.target.value})}</script>');
    expect(await auditNativeInteractivePage(content)).toMatchObject({ status: 'observed', warnings: [],
      probes: [{ control: 'range', changed: ['graphic', 'readout', 'observation'] }] });
  }, 10_000);

  it('samples actual bitmap changes, ignores the input thumb and reports a second control exception privately', async () => {
    const content = nativePage('<input type="checkbox"><input type="number" value="3"><canvas></canvas>'
      + '<script>const [a,b]=document.querySelectorAll("input");a.oninput=()=>document.querySelector("canvas").getContext("2d").fillRect(0,0,55,55);'
      + 'b.oninput=()=>{throw Error("private example")}</script>');
    const result = await auditNativeInteractivePage(content);
    expect(result).toMatchObject({ status: 'runtime-error', probes: [
      { control: 'checkbox', changed: ['graphic'] }, { control: 'number', changed: [] },
    ] });
    expect(JSON.stringify(result)).not.toContain('private example');
    expect(await auditNativeInteractivePage(nativePage('<input type="range">'))).toMatchObject({
      status: 'unchanged', probes: [{ control: 'range', changed: [] }],
    });
  }, 15_000);

  it('does not invent actions for a drawing, a form or a guided explanation', async () => {
    expect(await auditNativeInteractivePage(nativePage('<form><button>提交</button></form><canvas></canvas>')))
      .toMatchObject({ status: 'not-probed', probes: [], warnings: [] });
    const guided = nativePage('<button onclick="document.querySelector(\'output\').value=2">继续</button><output>1</output>');
    expect(await auditNativeInteractivePage({ ...guided, widgetType: 'diagram' })).toMatchObject({
      status: 'observed', probes: [{ control: 'button', changed: ['readout'] }], warnings: [],
    });
  }, 15_000);

  it('does not confuse autonomous animations, startup faults or missing assets with a control response', async () => {
    const running = nativePage('<input type="range"><output>0</output><script>let i=0;setInterval(()=>document.querySelector("output").value=++i,10)</script>');
    expect((await auditNativeInteractivePage(running)).status).toBe('unchanged');
    const fault = await auditNativeInteractivePage(nativePage('<script>throw Error("private example")</script>'));
    expect(fault.status).toBe('runtime-error');
    expect((await auditNativeInteractivePage(nativePage('<script src="/vendor/interactive/three@latest/build/three.js"></script>'))).status)
      .toBe('unavailable');
  }, 20_000);

  it('binds dynamic controls once and rejects receipts for edited markup, different targets and legacy pages', async () => {
    const notes = vi.fn();
    const verify = createInteractiveMountVerifier(notes);
    const mounted = await verify(dynamic, targets);
    expect(mounted).toBeDefined();
    expect(await verify({ ...dynamic }, [...targets])).toBe(mounted);
    const contract = { activityLifecycle: dynamic.activityLifecycle, requiredTargetIds: targets, mounted };
    expect(findInteractiveRuntimeContractIssues(dynamic.html, contract)).toEqual([]);
    expect(findInteractiveRuntimeContractIssues(dynamic.html + ' ', contract)).toContain('missing teaching target: distance');
    expect(findInteractiveRuntimeContractIssues(dynamic.html, { ...contract, requiredTargetIds: ['elsewhere'] }))
      .toContain('missing teaching target: elsewhere');
    expect(findInteractiveRuntimeContractIssues(dynamic.html, { ...contract, activityLifecycle: undefined }))
      .toContain('missing activity completion signal');
    expect(notes).not.toHaveBeenCalled();
  }, 12_000);
});
