import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TeachingAnimationResource } from './types';
import { TEACHING_ANIMATION_REFERENCE_STAGE_SIZES } from './capabilities';
const mocks = vi.hoisted(() => ({ evaluate: vi.fn(), goto: vi.fn(), launch: vi.fn(), close: vi.fn(), pageClose: vi.fn(), frame: vi.fn(), resource: vi.fn(), refresh: vi.fn(), capacity: vi.fn(), screenshot: vi.fn(), bounds: vi.fn() }));
vi.mock('../generation/slide-browser', () => ({ launchSlideBrowser: mocks.launch }));
vi.mock('@/lib/course-generation/scheduling-controller', () => ({ withGenerationResource: mocks.resource,
  refreshGenerationScheduling: mocks.refresh, generationCapacitySnapshot: mocks.capacity }));
import { auditTeachingAnimationInBrowser, canReuseTeachingAnimationBrowserAudit, closeTeachingAnimationAuditBrowser,
  captureTeachingAnimationFinalFrame, configureTeachingAnimationAuditPool, teachingAnimationAuditFramePlan, teachingAnimationAuditPoolSnapshot, teachingAnimationAuditUrl } from './browser-audit';
const resource: TeachingAnimationResource = { kind: 'teaching-animation', version: 2, actionPolicy: 'authored-v1', id: 'example', title: '实际关系', question: '为何变化',
  rationale: '需要过程', visualIdea: '逐步解释', sourceBasis: ['教材依据'], manuscriptFingerprint: 'saved', width: 1280, height: 720, layers: [],
  scene: { html: '<p data-node="condition">实际条件</p>', css: 'p{font-size:32px}' },
  beats: [{ id: 'first', goal: '条件', explanation: '原依据', durationMs: 1000, speechId: 'speech', speechAnchor: { quote: '实际条件' },
    poses: [], states: [{ nodeId: 'condition' }] }], exit: { speechId: 'speech', speechAnchor: { quote: '返回' } } };
beforeEach(() => {
  vi.useFakeTimers(); configureTeachingAnimationAuditPool({ concurrency: 1 });
  mocks.refresh.mockReset().mockResolvedValue(undefined);
  mocks.capacity.mockReset().mockReturnValue({ pools: { browser: { limit: 1 } } });
  mocks.resource.mockReset().mockImplementation(async (_kind, work) => work());
  mocks.frame.mockReset().mockReturnValue({ issues: [], visibleNodeIds: ['condition'], svgPaint: { status: 'checked', primitives: [] }, layoutMeasurement: 'player-receipt' });
  mocks.evaluate.mockReset().mockImplementation((_fn, input) => input ? Promise.resolve({ environment: 'env', complete: true,
    frames: input.frames.map(() => mocks.frame()) }) : Promise.resolve('env'));
  mocks.goto.mockReset().mockResolvedValue(undefined);
  mocks.screenshot.mockReset().mockResolvedValue(Buffer.from('png'));
  mocks.bounds.mockReset().mockResolvedValue({ x: 0, y: 0, width: 1280, height: 720 });
  mocks.close.mockReset().mockResolvedValue(undefined); mocks.pageClose.mockReset().mockResolvedValue(undefined);
  mocks.launch.mockReset().mockResolvedValue({ newPage: async () => ({ route: vi.fn(), goto: mocks.goto,
    waitForFunction: vi.fn(), evaluate: mocks.evaluate, isClosed: () => false, close: mocks.pageClose,
    locator: vi.fn(() => ({ boundingBox: mocks.bounds, screenshot: mocks.screenshot })) }), isConnected: () => true, close: mocks.close });
});
afterEach(async () => { await closeTeachingAnimationAuditBrowser(); vi.useRealTimers(); vi.unstubAllEnvs(); });
describe('real-player audit orchestration', () => {
  it('uploads once for all unchanged frames and classroom sizes, reusing only a complete exact receipt', async () => {
    const first = await auditTeachingAnimationInBrowser(resource);
    expect(first).toMatchObject({ status: 'checked', method: 'teaching-animation-player-chromium-v2', issues: [], framesChecked: 6,
      svgPaint: { status: 'checked', framesChecked: 6 }, layoutMeasurements: { playerReceipt: 6, fresh: 0 }, receipt: { complete: true } });
    expect(mocks.evaluate).toHaveBeenCalledTimes(2);
    expect(mocks.resource).toHaveBeenCalledExactlyOnceWith('browser', expect.any(Function), { signal: undefined });
    expect(mocks.refresh.mock.invocationCallOrder[0]).toBeLessThan(mocks.resource.mock.invocationCallOrder[0]!);
    const uploaded = mocks.evaluate.mock.calls[1][1]; expect(uploaded.resource).toBe(resource);
    for (const stage of TEACHING_ANIMATION_REFERENCE_STAGE_SIZES)
      expect(uploaded.frames).toEqual(expect.arrayContaining([expect.objectContaining(stage)]));
    expect(await auditTeachingAnimationInBrowser(structuredClone(resource))).toEqual(first);
    expect(mocks.evaluate).toHaveBeenCalledTimes(3);
    await auditTeachingAnimationInBrowser({ ...resource, scene: { ...resource.scene!, css: 'p{font-size:40px}' } });
    expect(mocks.evaluate).toHaveBeenCalledTimes(5);
    await closeTeachingAnimationAuditBrowser(); await auditTeachingAnimationInBrowser(resource);
    expect(mocks.evaluate).toHaveBeenCalledTimes(7);
  });
  it('keeps actual motion subdivisions instead of reusing a static-frame verdict', async () => {
    const moving: TeachingAnimationResource = { ...resource, actionPolicy: undefined, beats: [{ ...resource.beats[0], states: [{ nodeId: 'condition', rotate: 90 }] }] };
    expect(teachingAnimationAuditFramePlan(moving)).toHaveLength(75);
    const audit = await auditTeachingAnimationInBrowser(moving);
    expect(audit.framesChecked).toBe(75); expect(mocks.evaluate).toHaveBeenCalledTimes(2);
  });
  it('retains concrete geometry and never-visible-object findings', async () => {
    mocks.frame.mockReturnValue({ issues: ['实际文字重叠'], visibleNodeIds: [], svgPaint: { status: 'checked', primitives: [] } });
    const result = await auditTeachingAnimationInBrowser(resource);
    expect(result.status).toBe('checked'); expect(result.issues).toHaveLength(6);
    expect(result.issues.join()).toContain('始终不可见'); expect(result.issues.join()).toContain('实际文字重叠');
  });
  it('keeps incomplete paint capability diagnostic without issuing or caching a complete receipt', async () => {
    mocks.frame.mockReturnValue({ issues: [], visibleNodeIds: ['condition'] });
    const result = await auditTeachingAnimationInBrowser(resource);
    expect(result.status).toBe('checked'); expect(result.svgPaint?.status).toBe('unavailable'); expect(result.receipt).toBeUndefined();
    expect(result.issues.join()).toContain('不能视为视觉质量已通过');
    await auditTeachingAnimationInBrowser(resource); expect(mocks.evaluate).toHaveBeenCalledTimes(4);
  });
  it('does not turn unavailable Chromium into passed geometry or cache its absence', async () => {
    mocks.goto.mockRejectedValueOnce(new Error('browser unavailable'));
    expect(await auditTeachingAnimationInBrowser(resource)).toMatchObject({ status: 'unavailable', framesChecked: 0, reason: 'browser unavailable' });
    expect((await auditTeachingAnimationInBrowser(resource)).status).toBe('checked');
  });
  it('keeps a missing stylesheet explicitly unavailable and closes only the failed session', async () => {
    mocks.frame.mockReturnValueOnce({ issues: [], visibleNodeIds: [], error: 'Teaching animation player or local stylesheet unavailable' });
    expect(await auditTeachingAnimationInBrowser(resource)).toMatchObject({ status: 'unavailable', framesChecked: 0,
      issues: [], reason: 'Teaching animation player or local stylesheet unavailable' });
    expect(mocks.pageClose).toHaveBeenCalledOnce(); expect(mocks.close).not.toHaveBeenCalled();
    expect((await auditTeachingAnimationInBrowser(resource)).status).toBe('checked');
  });
  it('bounds an unresponsive batch and releases its browser page', async () => {
    mocks.evaluate.mockImplementationOnce(() => Promise.resolve('env')).mockImplementationOnce(() => new Promise(() => {}));
    const pending = auditTeachingAnimationInBrowser(resource); await vi.advanceTimersByTimeAsync(10_001);
    expect(await pending).toMatchObject({ status: 'unavailable', framesChecked: 0, reason: 'Teaching animation batch audit timed out' });
    expect(mocks.pageClose).toHaveBeenCalledOnce();
  });
  it('does not cache partial evidence or accept a receipt with changed renderer, font, viewport or sampling identity', async () => {
    const audit = await auditTeachingAnimationInBrowser(resource); const env = audit.receipt!.environmentFingerprint;
    expect(canReuseTeachingAnimationBrowserAudit(resource, audit, env)).toBe(true);
    expect(canReuseTeachingAnimationBrowserAudit(resource, audit, 'changed-fonts')).toBe(false);
    for (const key of ['rendererVersion', 'viewportFingerprint', 'samplingFingerprint'] as const) {
      expect(canReuseTeachingAnimationBrowserAudit(resource, { ...audit, receipt: { ...audit.receipt!, [key]: 'old' } }, env)).toBe(false);
    }
    expect(canReuseTeachingAnimationBrowserAudit(resource, { ...audit, framesChecked: 1 }, env)).toBe(false);
    expect(canReuseTeachingAnimationBrowserAudit(resource, { ...audit, svgPaint: { ...audit.svgPaint!, framesChecked: 1 } }, env)).toBe(false);
    expect(canReuseTeachingAnimationBrowserAudit(resource, { ...audit, layoutMeasurements: undefined }, env)).toBe(false);
    expect(canReuseTeachingAnimationBrowserAudit({ ...resource, manuscriptFingerprint: 'new' }, audit, env)).toBe(false);
    mocks.evaluate.mockImplementationOnce(() => Promise.resolve('new-env')).mockImplementationOnce(() => Promise.resolve({
      complete: false, environment: 'new-env', frames: [] }));
    expect(await auditTeachingAnimationInBrowser(resource)).toMatchObject({ status: 'unavailable', reason: expect.stringContaining('incomplete') });
  });
  it('preserves cancellation instead of starting queued work', async () => {
    await expect(auditTeachingAnimationInBrowser(resource, { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
    expect(mocks.launch).not.toHaveBeenCalled();
    expect(mocks.resource).not.toHaveBeenCalled();
  });
  it('leaves a paused unified browser pool queued without acquiring a local page and preserves cancellation', async () => {
    mocks.capacity.mockReturnValue({ pools: { browser: { limit: 0 } } });
    mocks.resource.mockImplementation((_kind, _work, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }));
    const controller = new AbortController();
    const pending = auditTeachingAnimationInBrowser(resource, { signal: controller.signal });
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(1);
    expect(teachingAnimationAuditPoolSnapshot()).toEqual({ target: 1, inFlight: 0, waiting: 0 });
    expect(mocks.launch).not.toHaveBeenCalled(); controller.abort(); await rejected;
  });
  it('cancels an active batch promptly, isolates its page and allows queued work to continue', async () => {
    mocks.evaluate.mockImplementation((_fn, input) => !input ? Promise.resolve('env') : input.resource.id === resource.id
      ? new Promise(() => {}) : Promise.resolve({ environment: 'env', complete: true, frames: input.frames.map(() => mocks.frame()) }));
    const controller = new AbortController();
    const first = auditTeachingAnimationInBrowser(resource, { signal: controller.signal });
    const rejected = expect(first).rejects.toMatchObject({ name: 'AbortError' });
    const next = auditTeachingAnimationInBrowser({ ...resource, id: 'next' });
    await vi.advanceTimersByTimeAsync(1); expect(teachingAnimationAuditPoolSnapshot().waiting).toBe(1);
    controller.abort(); await rejected;
    expect((await next).status).toBe('checked'); expect(mocks.pageClose).toHaveBeenCalledOnce();
    expect(teachingAnimationAuditPoolSnapshot()).toEqual({ target: 1, inFlight: 0, waiting: 0 });
  });
  it('allows two independent sessions, then applies a lower limit only to future work', async () => {
    mocks.capacity.mockReturnValue({ pools: { browser: { limit: 2 } } });
    configureTeachingAnimationAuditPool({ concurrency: 9 }); expect(teachingAnimationAuditPoolSnapshot().target).toBe(2);
    const pendingBatches: Array<() => void> = [];
    mocks.evaluate.mockImplementation((_fn, input) => input ? new Promise((resolve) => pendingBatches.push(() => resolve({
      environment: 'env', complete: true, frames: input.frames.map(() => mocks.frame()) }))) : Promise.resolve('env'));
    const first = auditTeachingAnimationInBrowser(resource);
    const second = auditTeachingAnimationInBrowser({ ...resource, id: 'second' });
    await vi.advanceTimersByTimeAsync(1); expect(pendingBatches).toHaveLength(2);
    configureTeachingAnimationAuditPool({ concurrency: 1 });
    mocks.capacity.mockReturnValue({ pools: { browser: { limit: 1 } } });
    const controller = new AbortController(); const third = auditTeachingAnimationInBrowser({ ...resource, id: 'third' }, { signal: controller.signal });
    const rejected = expect(third).rejects.toMatchObject({ name: 'AbortError' }); controller.abort(); await rejected;
    expect(teachingAnimationAuditPoolSnapshot()).toEqual({ target: 1, inFlight: 2, waiting: 0 });
    pendingBatches.forEach((done) => done()); await Promise.all([first, second]);
    expect(teachingAnimationAuditPoolSnapshot()).toEqual({ target: 1, inFlight: 0, waiting: 0 });
  });
  it('only opens a loopback audit origin', () => {
    vi.stubEnv('OPENPBL_ANIMATION_AUDIT_URL', 'https://external.example/audit'); expect(() => teachingAnimationAuditUrl()).toThrow('loopback');
    vi.stubEnv('OPENPBL_ANIMATION_AUDIT_URL', 'http://127.0.0.1:3388/internal/teaching-animation-audit'); expect(teachingAnimationAuditUrl()).toContain('127.0.0.1:3388');
  });
  it('captures the last completed player frame without expanding historical hidden states or reusing an audit shortcut', async () => {
    const final = { ...resource.beats[0], id: 'final', durationMs: 1700,
      states: [{ nodeId: 'condition', visible: false }, { nodeId: 'conclusion' }] };
    const animation = { ...resource, beats: [...resource.beats, final] };
    mocks.evaluate.mockResolvedValue(mocks.frame());
    const before = structuredClone(animation);
    expect(await captureTeachingAnimationFinalFrame(animation)).toEqual(Buffer.from('png'));
    expect(mocks.evaluate).toHaveBeenCalledExactlyOnceWith(expect.any(Function), {
      resource: animation, beatIndex: 1, progress: 1, eventDurationMs: 1700, width: 1280, height: 720,
    });
    expect(mocks.screenshot).toHaveBeenCalledWith({ type: 'png', animations: 'disabled', scale: 'css', timeout: 10_000 });
    expect(mocks.resource).toHaveBeenCalledExactlyOnceWith('browser', expect.any(Function), { signal: undefined });
    expect(animation).toEqual(before);
    expect(teachingAnimationAuditPoolSnapshot()).toEqual({ target: 1, inFlight: 0, waiting: 0 });
  });
  it('fails a static capture on missing readiness or mismatched bounds rather than supplying a blank image', async () => {
    mocks.evaluate.mockResolvedValueOnce({ error: 'local stylesheet unavailable' });
    await expect(captureTeachingAnimationFinalFrame(resource)).rejects.toThrow('local stylesheet unavailable');
    expect(mocks.screenshot).not.toHaveBeenCalled(); expect(mocks.pageClose).toHaveBeenCalledOnce();
    mocks.evaluate.mockResolvedValue(mocks.frame());
    mocks.bounds.mockResolvedValueOnce({ width: 1000, height: 720 });
    await expect(captureTeachingAnimationFinalFrame(resource)).rejects.toThrow('尺寸不匹配');
    expect(mocks.screenshot).not.toHaveBeenCalled();
    mocks.evaluate.mockResolvedValueOnce({ issues: [], visibleNodeIds: [] });
    await expect(captureTeachingAnimationFinalFrame(resource)).rejects.toThrow('没有可见教学内容');
    expect(mocks.screenshot).not.toHaveBeenCalled();
  });
  it('bounds and cancels static capture work while releasing its exclusive page', async () => {
    mocks.evaluate.mockImplementation(() => new Promise(() => {}));
    const pending = captureTeachingAnimationFinalFrame(resource);
    const rejected = expect(pending).rejects.toThrow('捕获超时');
    await vi.advanceTimersByTimeAsync(10_001); await rejected;
    const controller = new AbortController();
    const active = captureTeachingAnimationFinalFrame(resource, { signal: controller.signal });
    const canceled = expect(active).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(1); controller.abort(); await canceled;
    expect(mocks.pageClose).toHaveBeenCalledTimes(2);
    expect(teachingAnimationAuditPoolSnapshot()).toEqual({ target: 1, inFlight: 0, waiting: 0 });
  });
});
