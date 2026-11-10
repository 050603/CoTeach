import { createLearningEvent } from '@/lib/learning-analytics/telemetry';
import { enqueueLearningEvent, flushLearningEvents } from './learning-event-outbox';

type Scope = { courseId: string; studentId: string; stageKey: string };
export type StudentActionMetadata = Record<string, string | number | boolean | null>;

/** Supplement domain history with observable UI actions. Text bodies belong to
 * saved drafts/messages, not a second copy of every keystroke in analytics. */
export function observeClassroomActions(scope: Scope, onError: (error: unknown) => void): () => void {
  return observeStudentActions({
    record: (metadata) => enqueueLearningEvent(createLearningEvent('ui-action', { ...scope, metadata })),
    flush: () => flushLearningEvents(scope.courseId, scope.studentId),
  }, onError);
}

/** Both classroom and assessment pages supply their own authenticated transport. */
export function observeStudentActions(transport: { record: (metadata: StudentActionMetadata) => void; flush: () => Promise<void> }, onError: (error: unknown) => void): () => void {
  let stopped = false;
  const record = (metadata: StudentActionMetadata) => {
    try {
      transport.record(metadata);
    } catch (error) { onError(error); }
  };
  const flush = () => { void transport.flush().catch(onError); };
  const controlAction = (event: Event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const control = target.closest('button,a,input,select,textarea,form,[role="button"],[role="tab"],[role="checkbox"],[role="radio"],[role="slider"],[contenteditable="true"]');
    if (!control || control.closest('[data-learning-private]')) return;
    if (control instanceof HTMLInputElement && ['password', 'hidden'].includes(control.type)) return;
    const autocomplete = control.getAttribute('autocomplete') ?? '';
    if (/password|one-time-code|cc-/i.test(autocomplete)
      || /password|token|secret|credential|api.?key/i.test(`${control.id} ${control.getAttribute('name') ?? ''}`)) return;
    const editing = control instanceof HTMLTextAreaElement || control instanceof HTMLInputElement
      || control.getAttribute('contenteditable') === 'true';
    const metadata: Record<string, string | number | boolean | null> = {
      action: event.type, source: 'browser-ui', trusted: event.isTrusted,
      tag: control.tagName.toLowerCase(), role: control.getAttribute('role'),
      controlId: control.id.slice(0, 160), field: (control.getAttribute('name') ?? '').slice(0, 160),
    };
    const label = control.getAttribute('aria-label') || control.getAttribute('title')
      || (!editing ? control.textContent : '') || '';
    metadata.label = label.trim().slice(0, 160);
    if (control instanceof HTMLInputElement) {
      metadata.inputType = control.type;
      if (['checkbox', 'radio'].includes(control.type)) metadata.checked = control.checked;
      else if (control.type === 'range' || control.type === 'number') metadata.value = control.value.slice(0, 80);
      else if (control.type === 'file') metadata.fileCount = control.files?.length ?? 0;
      else metadata.characterCount = control.value.length;
    } else if (control instanceof HTMLTextAreaElement) metadata.characterCount = control.value.length;
    else if (control instanceof HTMLSelectElement) metadata.selectedIndices = [...control.selectedOptions].map(option => option.index).join(',');
    else if (control.getAttribute('contenteditable') === 'true') metadata.characterCount = control.textContent?.length ?? 0;
    if (control instanceof HTMLAnchorElement) {
      try { metadata.destinationPath = new URL(control.href, location.href).pathname; } catch { /* Invalid links still retain their action. */ }
    }
    record(metadata);
  };
  const mediaAction = (event: Event) => {
    if (!(event.target instanceof HTMLMediaElement)) return;
    record({ action: event.type, source: 'media-runtime', trusted: event.isTrusted,
      tag: event.target.tagName.toLowerCase(), positionSec: event.target.currentTime,
      playbackRate: event.target.playbackRate, paused: event.target.paused });
  };
  const visibility = () => { record({ action: 'visibility', visible: !document.hidden, source: 'browser-lifecycle' }); flush(); };
  const leave = () => {
    if (stopped) return;
    stopped = true;
    record({ action: 'page-leave', source: 'browser-lifecycle' });
    flush();
  };
  const show = (event: PageTransitionEvent) => {
    if (event.persisted) {
      stopped = false;
      record({ action: 'page-restore', source: 'browser-lifecycle' });
    }
    flush();
  };
  const controls = ['click', 'input', 'change', 'submit'] as const;
  const media = ['play', 'pause', 'seeked', 'ratechange', 'ended'] as const;
  for (const name of controls) document.addEventListener(name, controlAction, true);
  for (const name of media) document.addEventListener(name, mediaAction, true);
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', leave);
  window.addEventListener('online', flush);
  window.addEventListener('pageshow', show);
  const timer = window.setInterval(flush, 5_000);
  record({ action: 'page-enter', source: 'browser-lifecycle', visible: !document.hidden });
  flush();
  return () => {
    for (const name of controls) document.removeEventListener(name, controlAction, true);
    for (const name of media) document.removeEventListener(name, mediaAction, true);
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('pagehide', leave);
    window.removeEventListener('online', flush);
    window.removeEventListener('pageshow', show);
    window.clearInterval(timer);
    leave();
  };
}
