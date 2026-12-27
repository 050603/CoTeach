'use client';

import { useLearningActionRecorder } from '@/components/openmaic-bridge/learning-action-context';
import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { ChevronDown, RotateCcw } from 'lucide-react';
import { useInteractiveFit } from '@openmaic/lib/interactive/use-interactive-fit';
import { useWidgetIframeStore } from '@openmaic/lib/store/widget-iframe';
import {
  useInteractiveIframePool,
  type IframePoolEntry,
} from '@openmaic/lib/store/interactive-iframe-pool';
import { useSceneRuntimeErrors } from '@openmaic/lib/store/scene-runtime-errors';
import { useInteractionSyncStore } from '@openmaic/lib/store/interaction-sync';
import {
  dispatchPlaybackActivityComplete,
  dispatchPlaybackActivityReset,
} from '@openmaic/lib/playback/activity-events';

/**
 * Stable host for interactive scene iframes (#619).
 *
 * Mounted once at the `Stage` root — outside the mode-swap / scene subtree that
 * unmounts and remounts — so the iframe elements it renders survive Pro mode
 * toggles, scene switches, and any PlaybackChromeRoot remount. The in-tree
 * `InteractiveRenderer` is only a placeholder that registers content and reports
 * the on-screen rect; the actual iframes stay in this stable local host and
 * are positioned relative to it, including scaled dialog previews.
 *
 * The host stays inside its Stage, inheriting the preview/dialog stacking
 * context. Fullscreen uses that same Stage root so the iframe never needs to
 * be reparented (which would discard its document). A low z-index keeps it under Radix dialogs (e.g. the scene-switch confirm)
 * while still covering the canvas box during interactive playback AND Pro-mode
 * editing — the editor agent fixes interactive HTML, so the teacher must see the
 * live page while editing. Visibility is driven by the placeholder's ownership
 * (gone → hidden, never unmounted), so the document is preserved for a
 * zero-reload return.
 */
export function InteractiveIframeHost({ readOnly = false }: { readOnly?: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const entries = useInteractiveIframePool((s) => s.entries);
  const activeSceneId = useInteractiveIframePool((s) => s.activeSceneId);
  const reset = useInteractiveIframePool((s) => s.reset);
  const setActiveScene = useWidgetIframeStore((s) => s.setActiveScene);

  // Keep the messaging store's active scene in lock-step (its legacy fallback
  // path resolves the current widget by active scene when no id is passed).
  useEffect(() => {
    setActiveScene(activeSceneId);
  }, [activeSceneId, setActiveScene]);

  // The host is mounted once per classroom (inside Stage). When it unmounts —
  // e.g. on classroom switch — drop the pool so a new classroom doesn't briefly
  // render the previous one's stale iframes.
  useEffect(() => reset, [reset]);

  return (
    <div ref={hostRef} data-interactive-iframe-host style={{ position: 'absolute', inset: 0, zIndex: 1, pointerEvents: 'none', overflow: 'clip' }}>
      {Object.entries(entries).map(([sceneId, entry]) => (
        <PooledIframe
          key={sceneId}
          sceneId={sceneId}
          entry={entry}
          visible={entry.owner !== null && sceneId === activeSceneId}
          readOnly={readOnly}
          hostRef={hostRef}
        />
      ))}
    </div>
  );
}

interface PooledIframeProps {
  readonly sceneId: string;
  readonly entry: IframePoolEntry;
  readonly visible: boolean;
  readonly readOnly: boolean;
  readonly hostRef: RefObject<HTMLDivElement | null>;
}

/**
 * One persisted iframe. Stays mounted as long as its pool entry exists (only
 * evicted by LRU), so its document is preserved across scene/mode changes.
 * `srcDoc` / `src` come straight from the entry and only change when the
 * content changes — that is the single intended reload path.
 *
 * Security: the sandbox intentionally omits `allow-same-origin`.
 * Combining `allow-scripts` with `allow-same-origin` on a srcDoc iframe
 * effectively negates sandbox protections — the embedded document is treated
 * as same-origin with the parent and can access cookies, localStorage, and
 * the parent DOM. Since the HTML may originate from LLM output or imported
 * classroom JSON, keeping the iframe in a unique (null) origin prevents
 * any embedded script from reaching the host application's state.
 * postMessage communication (the only parent↔iframe channel used here)
 * works correctly with a null origin because the host sends with
 * targetOrigin='*'.
 */
function PooledIframe({ sceneId, entry, visible, readOnly, hostRef }: PooledIframeProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const recordLearningAction = useLearningActionRecorder();
  const [documentSource, setDocumentSource] = useState<Pick<IframePoolEntry, 'srcDoc' | 'src'>>({});
  const registerIframe = useWidgetIframeStore((s) => s.registerIframe);
  const pendingInteraction = useRef<{ source: Pick<IframePoolEntry, 'srcDoc' | 'src' | 'documentRevision'>; payload: Record<string, unknown> } | null>(null);
  const ready = useSceneRuntimeErrors((s) => s.ready[sceneId]);
  const failed = useSceneRuntimeErrors((s) => Boolean(s.errors[sceneId]?.length));
  const rect = entry.rect;
  const hasGeometry = rect !== null && rect.width > 0 && rect.height > 0;

  const shown = visible && hasGeometry;
  const host = hostRef.current;
  const hostRect = host?.getBoundingClientRect();
  const scaleX = host && host.offsetWidth && hostRect ? hostRect.width / host.offsetWidth : 1;
  const scaleY = host && host.offsetHeight && hostRect ? hostRect.height / host.offsetHeight : 1;
  const width = (rect?.width ?? 0) / (scaleX || 1);
  const slotHeight = (rect?.height ?? 0) / (scaleY || 1);
  // Navigation lives outside the generated document. Never cover a lab
  // instrument or intercept the widget's own steps, reset or Run button.
  const toolbar = entry.nativeHtml && !readOnly && slotHeight >= 96 ? 48 : 0;
  const height = slotHeight - toolbar;
  const left = ((rect?.left ?? 0) - (hostRect?.left ?? 0)) / (scaleX || 1);
  const top = ((rect?.top ?? 0) - (hostRect?.top ?? 0)) / (scaleY || 1);
  const { key, scale, moreBelow, reportExtent } = useInteractiveFit(entry.documentRevision, width, height, rect?.width ?? 0);

  // Reconfirm after a scene switch or resize, including a retained iframe
  // whose dimensions have not changed since it was last shown.
  useEffect(() => {
    if (shown && entry.documentRevision) {
      iframeRef.current?.contentWindow?.postMessage({ __maicFitReportRequest: true, documentRevision: entry.documentRevision }, '*');
    }
  }, [shown, entry.documentRevision, key]);

  // Wait for a real viewport before first initialization. A later zero-sized
  // slot must not remove srcDoc and destroy a retained scene's document.
  useEffect(() => {
    if (!hasGeometry) return;
    setDocumentSource(current => current.srcDoc === entry.srcDoc && current.src === entry.src
      ? current : { srcDoc: entry.srcDoc, src: entry.src });
  }, [hasGeometry, entry.srcDoc, entry.src]);

  // Register the postMessage callback for this scene (moved here from the
  // placeholder, since the iframe now lives in the host). Stable per scene:
  // the callback reads contentWindow lazily at send time.
  useEffect(() => {
    const send = (type: string, payload: Record<string, unknown>) => {
      if (type === 'apply-state') {
        const pool = useInteractiveIframePool.getState();
        let source = pool.entries[sceneId];
        const previous = pendingInteraction.current;
        const revision = (payload.state as Record<string, unknown> | undefined)?.__maicNativeDocument;
        // A teacher can reset private state (e.g. timers or a canvas) that
        // cannot be represented by form values. Send the document generation
        // alongside every capture, so coalescing cannot discard the reset.
        if (source?.nativeHtml && previous?.source.documentRevision === source.documentRevision
          && typeof revision === 'string' && revision !== (previous?.payload.state as Record<string, unknown> | undefined)?.__maicNativeDocument) {
          pool.restartNative(sceneId);
          source = useInteractiveIframePool.getState().entries[sceneId];
          pendingInteraction.current = { source, payload };
          return;
        }
        if (source) pendingInteraction.current = { source, payload };
      }
      iframeRef.current?.contentWindow?.postMessage({ type, ...payload }, '*');
    };
    registerIframe(sceneId, send);
    return () => registerIframe(sceneId, null);
  }, [sceneId, registerIframe]);

  // Capture runtime errors the iframe's error shim posts out (see iframe.ts), so
  // the editor agent can diagnose a blank/broken page. Matched to THIS iframe by
  // event.source (sandboxed null-origin iframes still postMessage to the parent).
  //
  // The errors that matter most (a JSON.parse that aborts setup) fire while srcDoc
  // parses — possibly BEFORE this passive effect subscribes. The shim buffers every
  // error and re-emits it on request, so after subscribing we ask for a replay to
  // recover anything posted pre-subscription. Re-subscribed per document version
  // (entry.srcDoc) so each fresh page gets its own replay request; addError dedups
  // the live + replayed copies. iframeRef is read lazily, so the handler is stable.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== iframeRef.current?.contentWindow) return;
      const d = e.data as
        | { __maicInteractive?: boolean; documentRevision?: string; kind?: string; errorKind?: string; message?: unknown; state?: unknown; responses?: unknown; action?: unknown }
        | undefined;
      if (!d || d.__maicInteractive !== true) return;
      // A srcDoc navigation keeps the same WindowProxy. Read current pool
      // identity instead of this effect's closure, so a late old ready/error
      // cannot be attributed to its replacement during React's effect turn.
      const current = useInteractiveIframePool.getState().entries[sceneId];
      if (!current || (current.documentRevision && d.documentRevision !== current.documentRevision)) return;
      if (d.kind === 'content-extent') {
        if (visible && current.srcDoc && current.documentRevision) reportExtent(d);
        return;
      }
      if (d.kind === 'activity-ready') {
        useSceneRuntimeErrors.getState().markReady(sceneId);
        if (current.nativeHtml && visible && !readOnly) {
          const sync = useInteractionSyncStore.getState();
          if (sync.getState(sceneId)?.__maicNativeDocument !== current.documentRevision) {
            sync.broadcast(sceneId, { __maicNativeDocument: current.documentRevision });
          }
        }
        return;
      }
      if (current.nativeHtml && (d.kind === 'activity-complete' || d.kind === 'activity-reset')) return;
      if (d.kind === 'activity-complete' && visible && !readOnly) {
        const responses = d.responses && typeof d.responses === 'object' && !Array.isArray(d.responses)
          ? d.responses as Record<string, unknown> : undefined;
        recordLearningAction?.('interaction-result', sceneId, { action: 'complete', source: 'iframe-runtime', ...(responses ? { responses: JSON.stringify(responses).slice(0, 24000), responsesTruncated: JSON.stringify(responses).length > 24000, responsesLength: JSON.stringify(responses).length } : {}) });
        dispatchPlaybackActivityComplete({ sceneId, purpose: 'interaction', ...(responses ? { responses } : {}) });
        return;
      }
      if (d.kind === 'activity-reset' && visible && !readOnly) {
        recordLearningAction?.('interaction-action', sceneId, { action: 'reset', source: 'iframe-runtime' });
        dispatchPlaybackActivityReset({ sceneId, purpose: 'interaction' });
        return;
      }
      if (d.kind === 'learner-action' && visible && !readOnly && d.action && typeof d.action === 'object') {
        const action = d.action as Record<string, unknown>;
        if (['click', 'change'].includes(String(action.event)) && typeof action.control === 'string') {
          recordLearningAction?.('interaction-action', sceneId, { action: String(action.event), control: action.control.slice(0, 160),
            source: 'iframe-control', ...(typeof action.inputType === 'string' ? { inputType: action.inputType.slice(0, 32) } : {}),
            ...(typeof action.checked === 'boolean' ? { checked: action.checked } : {}),
            ...(typeof action.textLength === 'number' && Number.isFinite(action.textLength) ? { textLength: Math.max(0, action.textLength) } : {}) });
        }
        return;
      }
      if (d.kind === 'runtime-error') {
        const kind = typeof d.errorKind === 'string' ? d.errorKind : 'error';
        const msg = typeof d.message === 'string' ? d.message : String(d.message ?? '');
        useSceneRuntimeErrors.getState().addError(sceneId, `[${kind}] ${msg}`);
        return;
      }
      // Forward interaction state broadcasts to the sync store. The teacher's
      // TeacherStageResources subscribes to the active scene's entry here and
      // mirrors it into TeacherResourceProjection.interactionState so student
      // devices can replay it. Only the active scene broadcasts — passive
      // (hidden) iframes still fire load-time broadcasts, which we ignore by
      // checking `visible` so a backgrounded keep-alive iframe doesn't clobber
      // the foreground scene's state.
      if (d.kind === 'state-broadcast' && visible && !readOnly && d.state && typeof d.state === 'object') {
        useInteractionSyncStore.getState().broadcast(sceneId, current.nativeHtml
          ? { ...d.state, __maicNativeDocument: current.documentRevision } : d.state as Record<string, unknown>);
      }
    };
    window.addEventListener('message', onMessage);
    iframeRef.current?.contentWindow?.postMessage({ __maicErrorReplayRequest: true, __maicActivityStatusRequest: true }, '*');
    return () => window.removeEventListener('message', onMessage);
  }, [sceneId, entry.srcDoc, visible, readOnly, recordLearningAction, reportExtent]);

  // A content change reloads the iframe; drop the previous render's errors so the
  // captured set reflects the CURRENT page (e.g. after the agent applies a fix).
  useEffect(() => {
    useSceneRuntimeErrors.getState().clearScene(sceneId);
  }, [sceneId, entry.srcDoc]);

  const style: CSSProperties = {
    position: 'absolute',
    left,
    top,
    width: width / scale,
    height: height / scale,
    transform: scale < 1 ? `scale(${scale})` : undefined,
    transformOrigin: 'top left',
    border: 0,
    borderRadius: '0.5rem', // matches the canvas box's rounded-lg
    overflow: 'hidden',
    zIndex: 1,
    // visibility (not display) — display:none can drop the document on re-show.
    visibility: shown ? 'visible' : 'hidden',
    pointerEvents: shown && !readOnly ? 'auto' : 'none',
  };

  return (
    <>
      <iframe
        ref={iframeRef}
        srcDoc={documentSource.srcDoc}
        src={documentSource.srcDoc ? undefined : documentSource.src}
        style={style}
        title="互动学习页面"
        tabIndex={readOnly ? -1 : undefined}
        inert={readOnly}
        onLoad={() => {
          const target = iframeRef.current?.contentWindow;
          target?.postMessage({ __maicErrorReplayRequest: true, __maicActivityStatusRequest: true }, '*');
          const pending = pendingInteraction.current;
          const current = useInteractiveIframePool.getState().entries[sceneId];
          // A state sent before the document's listener existed must survive a
          // slow load, while a replacement document must not inherit old state.
          if (pending && current && pending.source.srcDoc === current.srcDoc && pending.source.src === current.src
            && pending.source.documentRevision === current.documentRevision) {
            target?.postMessage({ type: 'apply-state', ...pending.payload }, '*');
          }
        }}
        sandbox="allow-scripts allow-forms allow-popups"
      />
      {shown && toolbar > 0 && (
        <div
          role="group"
          aria-label="课堂探索"
          className="absolute z-[2] flex items-center justify-end gap-1 border-t border-[var(--pbl-border)] bg-[var(--pbl-surface)] px-1 text-sm"
          style={{ pointerEvents: 'auto', left, top: top + height, width, height: toolbar }}
        >
          {moreBelow && width >= 180 && (
            <button type="button" aria-label="下方还有内容"
              className="mr-auto inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg px-1 text-[var(--pbl-text)] hover:bg-[var(--pbl-bg)]"
              onClick={() => iframeRef.current?.contentWindow?.postMessage({ __maicFitScrollBy: true, documentRevision: entry.documentRevision }, '*')}>
              <ChevronDown size={16} aria-hidden />{width >= 300 && '下方还有内容'}
            </button>
          )}
          <button type="button" aria-label="重置探索"
            className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg px-2 text-[var(--pbl-text)] hover:bg-[var(--pbl-bg)]"
            onClick={() => {
              useInteractiveIframePool.getState().restartNative(sceneId);
              recordLearningAction?.('interaction-action', sceneId, { action: 'reset', source: 'iframe-runtime' });
              dispatchPlaybackActivityReset({ sceneId, purpose: 'interaction' });
            }}>
            <RotateCcw size={15} aria-hidden />{width >= 230 && '重置探索'}
          </button>
          <button type="button" disabled={!ready}
            className="inline-flex min-h-11 items-center justify-center whitespace-nowrap rounded-lg bg-[var(--pbl-teacher)] px-3 font-semibold text-white hover:brightness-95 disabled:opacity-60"
            onClick={() => {
              recordLearningAction?.('interaction-result', sceneId, { action: 'complete', source: 'iframe-runtime' });
              dispatchPlaybackActivityComplete({ sceneId, purpose: 'interaction' });
            }}>
            {ready ? '完成探索' : failed ? '加载异常' : '加载中'}
          </button>
        </div>
      )}
      {shown && !toolbar && !readOnly && moreBelow && width >= 160 && height >= 96 && (
        <button
          type="button"
          className="absolute z-[2] inline-flex min-h-11 items-center justify-center rounded-full px-2 text-sm focus-visible:outline-2"
          style={{ pointerEvents: 'auto', left: left + width / 2, top: top + height - 4, transform: 'translate(-50%, -100%)' }}
          onClick={() => iframeRef.current?.contentWindow?.postMessage({ __maicFitScrollBy: true, documentRevision: entry.documentRevision }, '*')}
        >
          <span className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-white/95 px-3 py-1 text-slate-700 shadow-sm">
            <ChevronDown size={16} aria-hidden />下方还有内容
          </span>
        </button>
      )}
    </>
  );
}
