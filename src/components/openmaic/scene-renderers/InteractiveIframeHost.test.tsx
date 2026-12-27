import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LearningActionContext } from '@/components/openmaic-bridge/learning-action-context';
import { InteractiveIframeHost } from './InteractiveIframeHost';
import { useInteractiveIframePool } from '@openmaic/lib/store/interactive-iframe-pool';
import { useSceneRuntimeErrors } from '@openmaic/lib/store/scene-runtime-errors';
import { useInteractionSyncStore } from '@openmaic/lib/store/interaction-sync';
import { useWidgetIframeStore } from '@openmaic/lib/store/widget-iframe';
import { PLAYBACK_ACTIVITY_COMPLETE_EVENT, PLAYBACK_ACTIVITY_RESET_EVENT } from '@openmaic/lib/playback/activity-events';

beforeEach(() => {
  useInteractiveIframePool.getState().reset();
  useSceneRuntimeErrors.getState().clearAll();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function activate(sceneId: string) {
  const pool = useInteractiveIframePool.getState();
  pool.mount(sceneId, { srcDoc: `<html><body>${sceneId}</body></html>` });
  pool.claim(sceneId, `owner-${sceneId}`);
  pool.setActive(sceneId);
  pool.setRect(sceneId, { left: 120, top: 70, width: 400, height: 200 });
}

describe('interactive iframe stable local host', () => {
  const nativePage = {
    html: '<main><button id="next">显示下一步</button></main>',
    activityLifecycle: 'openmaic-native-v1', executionPolicy: 'learner-paced-v1',
  } as const;

  it('keeps course navigation outside native widgets and reloads an isolated document on reset', () => {
    const record = vi.fn();
    const view = render(<LearningActionContext.Provider value={record}><InteractiveIframeHost /></LearningActionContext.Provider>);
    const pool = useInteractiveIframePool.getState();
    act(() => { activate('native'); pool.mount('native', nativePage); });
    const frame = view.container.querySelector('iframe')!;
    const revision = () => useInteractiveIframePool.getState().entries.native.documentRevision;
    const first = revision();
    const emit = (kind: string, documentRevision = first) => window.dispatchEvent(new MessageEvent('message', {
      source: frame.contentWindow, data: { __maicInteractive: true, kind, documentRevision },
    }));
    expect(frame.srcdoc).toContain(nativePage.html);
    act(() => { emit('activity-ready'); emit('activity-complete'); emit('activity-reset'); });
    expect(record).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole('button', { name: '完成探索' }));
    expect(record).toHaveBeenCalledExactlyOnceWith('interaction-result', 'native', { action: 'complete', source: 'iframe-runtime' });
    fireEvent.click(view.getByRole('button', { name: '重置探索' }));
    expect(record).toHaveBeenLastCalledWith('interaction-action', 'native', { action: 'reset', source: 'iframe-runtime' });
    expect(revision()).not.toBe(first);
    act(() => emit('activity-ready'));
    expect(useSceneRuntimeErrors.getState().ready.native).toBeUndefined();
    act(() => emit('activity-ready', revision()));
    expect(useInteractionSyncStore.getState().getState('native')).toEqual({ __maicNativeDocument: revision() });
    expect(view.getByRole('button', { name: '完成探索' })).toBeEnabled();
  });

  it('resets a projected native document once per teacher restart and keeps its latest capture', () => {
    const view = render(<InteractiveIframeHost readOnly />);
    act(() => { activate('mirror'); useInteractiveIframePool.getState().mount('mirror', nativePage); });
    expect(view.queryByRole('group', { name: '课堂探索' })).toBeNull();
    const frame = view.container.querySelector('iframe')!;
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    const revision = () => useInteractiveIframePool.getState().entries.mirror.documentRevision;
    const original = revision();
    const apply = (doc: string, value: string) => useWidgetIframeStore.getState().getSendMessage('mirror')!('apply-state', {
      __maicInteractive: true, kind: 'apply-state', state: { __maicNativeDocument: doc, n: { value } },
    });
    act(() => { apply('a', '1'); apply('a', '2'); });
    expect(revision()).toBe(original);
    act(() => apply('b', '3'));
    const restarted = revision();
    expect(restarted).not.toBe(original);
    act(() => apply('b', '4'));
    expect(revision()).toBe(restarted);
    post.mockClear();
    fireEvent.load(frame);
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ kind: 'apply-state', state: {
      __maicNativeDocument: 'b', n: { value: '4' },
    } }), '*');
  });

  it('replays only the latest projected interaction when a slow document finishes loading', () => {
    const { container } = render(<InteractiveIframeHost readOnly />);
    act(() => activate('projection'));
    const frame = container.querySelector('iframe')!;
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    const send = useWidgetIframeStore.getState().getSendMessage('projection')!;
    send('apply-state', { __maicInteractive: true, kind: 'apply-state', state: { value: 'old' } });
    const latest = { __maicInteractive: true, kind: 'apply-state', state: { value: 'latest' } };
    send('apply-state', latest);
    post.mockClear();
    fireEvent.load(frame);
    expect(post).toHaveBeenCalledWith({ type: 'apply-state', ...latest }, '*');
    expect(post.mock.calls.filter(([message]) => message.type === 'apply-state')).toHaveLength(1);

    act(() => useInteractiveIframePool.getState().mount('projection', { srcDoc: '<html><body>replacement</body></html>' }));
    post.mockClear();
    fireEvent.load(frame);
    expect(post.mock.calls.some(([message]) => message.type === 'apply-state')).toBe(false);
  });

  it('retains control actions and completion only from the active current document', () => {
    const record = vi.fn();
    const { container } = render(<LearningActionContext.Provider value={record}><InteractiveIframeHost /></LearningActionContext.Provider>);
    act(() => { activate('evidence'); useInteractiveIframePool.getState().mount('evidence', { html: '<button>Current document</button>' }); });
    const frame = container.querySelector('iframe')!;
    const revision = useInteractiveIframePool.getState().entries.evidence.documentRevision;
    const send = (documentRevision = revision, source = frame.contentWindow) => window.dispatchEvent(new MessageEvent('message', {
      source, data: { __maicInteractive: true, documentRevision, kind: 'learner-action', action: { event: 'change', control: 'count', textLength: 2 } },
    }));
    act(() => { send('stale'); send(revision, window); send(); });
    expect(record).toHaveBeenCalledExactlyOnceWith('interaction-action', 'evidence', expect.objectContaining({ action: 'change', control: 'count', textLength: 2, source: 'iframe-control' }));
    act(() => useInteractiveIframePool.setState({ activeSceneId: null }));
    act(() => send());
    expect(record).toHaveBeenCalledOnce();
  });

  it('retains source-keyed learner responses when forwarding completion to playback', () => {
    const completed = vi.fn();
    window.addEventListener(PLAYBACK_ACTIVITY_COMPLETE_EVENT, completed);
    const { container } = render(<InteractiveIframeHost />);
    act(() => activate('evidence'));
    const frame = container.querySelector('iframe')!;
    act(() => window.dispatchEvent(new MessageEvent('message', {
      source: frame.contentWindow, data: { __maicInteractive: true, kind: 'activity-complete', responses: { reason: '行动改变后续状态', steps: ['状态', '行动'] } },
    })));
    expect(completed).toHaveBeenCalledOnce();
    expect((completed.mock.calls[0][0] as CustomEvent).detail).toEqual({ sceneId: 'evidence', purpose: 'interaction', responses: { reason: '行动改变后续状态', steps: ['状态', '行动'] } });
    window.removeEventListener(PLAYBACK_ACTIVITY_COMPLETE_EVENT, completed);
  });
  it('binds readiness and errors to the current document when one scene is replaced', () => {
    const { container } = render(<InteractiveIframeHost />);
    act(() => {
      const pool = useInteractiveIframePool.getState();
      pool.mount('changing', { html: '<main>旧内容</main>' });
      pool.claim('changing', 'owner');
      pool.setActive('changing');
      pool.setRect('changing', { left: 0, top: 0, width: 400, height: 300 });
    });
    const frame = container.querySelector('iframe')!;
    const first = useInteractiveIframePool.getState().entries.changing.documentRevision;
    const emit = (documentRevision: string | undefined, kind = 'activity-ready') => window.dispatchEvent(new MessageEvent('message', {
      source: frame.contentWindow, data: { __maicInteractive: true, documentRevision, kind, message: 'old error' },
    }));
    act(() => emit(first));
    expect(useSceneRuntimeErrors.getState().ready.changing).toBe(true);
    act(() => {
      useInteractiveIframePool.getState().mount('changing', { html: '<main>新内容</main>' });
      // Deliberately deliver before React installs effects for the replacement.
      emit(first);
      emit(first, 'runtime-error');
    });
    const second = useInteractiveIframePool.getState().entries.changing.documentRevision;
    expect(second).not.toBe(first);
    expect(container.querySelector('iframe')).toBe(frame);
    expect(useSceneRuntimeErrors.getState().ready.changing).toBeUndefined();
    expect(useSceneRuntimeErrors.getState().errors.changing).toBeUndefined();
    act(() => emit(second));
    expect(useSceneRuntimeErrors.getState().ready.changing).toBe(true);
    act(() => useInteractiveIframePool.getState().mount('changing', { html: '<main>新内容</main>' }));
    expect(useInteractiveIframePool.getState().entries.changing.documentRevision).toBe(second);
    expect(useSceneRuntimeErrors.getState().ready.changing).toBe(true);
  });

  it('keeps projected documents visible without accepting pointer, focus, or activity mutations', () => {
    const completed = vi.fn();
    const reset = vi.fn();
    window.addEventListener(PLAYBACK_ACTIVITY_COMPLETE_EVENT, completed);
    window.addEventListener(PLAYBACK_ACTIVITY_RESET_EVENT, reset);
    useInteractionSyncStore.getState().clear('projection');
    const { container } = render(<InteractiveIframeHost readOnly />);
    act(() => activate('projection'));
    const frame = container.querySelector('iframe')!;
    expect(frame.style.visibility).toBe('visible');
    expect(frame.style.pointerEvents).toBe('none');
    expect(frame.tabIndex).toBe(-1);
    expect(frame.hasAttribute('inert')).toBe(true);
    act(() => {
      for (const kind of ['activity-ready', 'activity-complete', 'activity-reset', 'state-broadcast']) {
        window.dispatchEvent(new MessageEvent('message', {
          source: frame.contentWindow, data: { __maicInteractive: true, kind, state: { answer: 'local edit' } },
        }));
      }
    });
    expect(useSceneRuntimeErrors.getState().ready.projection).toBe(true);
    expect(completed).not.toHaveBeenCalled();
    expect(reset).not.toHaveBeenCalled();
    expect(useInteractionSyncStore.getState().getState('projection')).toBeNull();
    window.removeEventListener(PLAYBACK_ACTIVITY_COMPLETE_EVENT, completed);
    window.removeEventListener(PLAYBACK_ACTIVITY_RESET_EVENT, reset);
  });

  it('starts authored HTML only after the placeholder has a real viewport', () => {
    const { container } = render(<InteractiveIframeHost />);
    act(() => {
      const pool = useInteractiveIframePool.getState();
      pool.mount('first', { srcDoc: '<main>操作</main>' });
      pool.claim('first', 'owner');
      pool.setActive('first');
    });
    const frame = container.querySelector('iframe')!;
    expect(frame.hasAttribute('srcdoc')).toBe(false);
    act(() => useInteractiveIframePool.getState().setRect('first', { left: 0, top: 0, width: 400, height: 300 }));
    expect(container.querySelector('iframe')).toBe(frame);
    expect(frame.getAttribute('srcdoc')).toBe('<main>操作</main>');
    act(() => useInteractiveIframePool.getState().setRect('first', { left: 0, top: 0, width: 0, height: 0 }));
    expect(frame.getAttribute('srcdoc')).toBe('<main>操作</main>');
  });

  it('inherits the preview layer and preserves the iframe across scene returns and fullscreen changes', () => {
    const { container } = render(<div role="dialog" style={{ zIndex: 100 }}><InteractiveIframeHost /></div>);
    act(() => activate('first'));
    const frame = container.querySelector('iframe')!;
    expect(frame.closest('[role="dialog"]')).not.toBeNull();
    expect(frame.style.zIndex).toBe('1');
    act(() => {
      useInteractiveIframePool.getState().release('first', 'owner-first');
      activate('second');
    });
    expect(frame.style.visibility).toBe('hidden');
    act(() => activate('first'));
    act(() => document.dispatchEvent(new Event('fullscreenchange')));
    expect(container.querySelector('iframe')).toBe(frame);
    expect(frame.style.visibility).toBe('visible');
  });

  it('converts viewport measurements into a scaled dialog host coordinate space', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 100, top: 50, width: 600, height: 400, x: 100, y: 50, right: 700, bottom: 450, toJSON() {},
    });
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(800);
    const { container } = render(<div style={{ transform: 'scale(0.5)' }}><InteractiveIframeHost /></div>);
    act(() => activate('first'));
    const frame = container.querySelector('iframe')!;
    expect(frame.style.position).toBe('absolute');
    expect(frame.style.left).toBe('40px');
    expect(frame.style.top).toBe('40px');
    expect(frame.style.width).toBe('800px');
    expect(frame.style.height).toBe('400px');
  });

  it('fits only the visible current srcDoc and keeps its DOM across resizes', () => {
    const { container } = render(<InteractiveIframeHost />);
    const pool = useInteractiveIframePool.getState();
    act(() => {
      activate('fit');
      pool.mount('fit', { html: '<main>场景</main>' });
      pool.setRect('fit', { left: 0, top: 0, width: 1200, height: 720 });
    });
    const frame = container.querySelector('iframe')!;
    const revision = useInteractiveIframePool.getState().entries.fit.documentRevision;
    const emit = (documentRevision = revision, source = frame.contentWindow) =>
      window.dispatchEvent(new MessageEvent('message', {
        source, data: { __maicInteractive: true, kind: 'content-extent', documentRevision,
          viewportWidth: 1200, viewportHeight: 720, contentWidth: 1200, contentHeight: 800, scrollRemaining: 80 },
      }));
    act(() => { emit('stale'); emit(revision, window); });
    expect(frame.style.width).toBe('1200px');
    act(() => pool.release('fit', 'owner-fit'));
    act(() => emit());
    expect(frame.style.width).toBe('1200px');
    act(() => pool.claim('fit', 'owner-fit'));
    act(() => emit());
    expect(frame.style.transform).toBe('scale(0.9)');
    expect(frame.style.height).toBe('800px');
    act(() => pool.setRect('fit', { left: 0, top: 0, width: 390, height: 650 }));
    expect(container.querySelector('iframe')).toBe(frame);
    expect(frame.style.width).toBe('390px');
    expect(frame.style.transform).toBe('');
  });

  it('shows a scroll cue while content remains without granting control on a projection', () => {
    const { container, getByRole, rerender } = render(<InteractiveIframeHost />);
    act(() => {
      activate('phone');
      useInteractiveIframePool.getState().mount('phone', { html: '<main style="height:600px">长页面</main>' });
    });
    const frame = container.querySelector('iframe')!;
    const revision = useInteractiveIframePool.getState().entries.phone.documentRevision;
    const source = frame.contentWindow!;
    const post = vi.spyOn(source, 'postMessage');
    const emit = (scrollRemaining: number) => window.dispatchEvent(new MessageEvent('message', {
      source, data: { __maicInteractive: true, kind: 'content-extent', documentRevision: revision,
        viewportWidth: 400, viewportHeight: 200, contentWidth: 400, contentHeight: 600, scrollRemaining },
    }));
    act(() => emit(400));
    fireEvent.click(getByRole('button', { name: '下方还有内容' }));
    expect(post).toHaveBeenCalledWith({ __maicFitScrollBy: true, documentRevision: revision }, '*');
    act(() => emit(0));
    expect(container.querySelector('button')).toBeNull();
    act(() => emit(200));
    rerender(<InteractiveIframeHost readOnly />);
    expect(container.querySelector('button')).toBeNull();
    expect(frame.hasAttribute('inert')).toBe(true);
  });

  it('records authored readiness and runtime errors only from its own document', () => {
    const { container } = render(<InteractiveIframeHost />);
    act(() => activate('first'));
    const frame = container.querySelector('iframe')!;
    act(() => window.dispatchEvent(new MessageEvent('message', {
      source: frame.contentWindow, data: { __maicInteractive: true, kind: 'activity-ready' },
    })));
    expect(useSceneRuntimeErrors.getState().ready.first).toBe(true);
    act(() => window.dispatchEvent(new MessageEvent('message', {
      source: frame.contentWindow,
      data: { __maicInteractive: true, kind: 'runtime-error', errorKind: 'error', message: 'initialization failed' },
    })));
    expect(useSceneRuntimeErrors.getState().errors.first).toEqual(['[error] initialization failed']);
    act(() => window.dispatchEvent(new MessageEvent('message', {
      source: window, data: { __maicInteractive: true, kind: 'runtime-error', message: 'unrelated' },
    })));
    expect(useSceneRuntimeErrors.getState().errors.first).toHaveLength(1);
  });
});
