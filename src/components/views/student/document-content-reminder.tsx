'use client';

import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ClipboardList, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useBodyScrollLock } from '@/hooks/use-body-scroll-lock';
import type { ContentMonitorEvent, ContentMonitorSource } from '@/lib/project-practice/content-monitor-contract';

export function DocumentContentReminder({ event, onUndo, onExplain }: {
  event: ContentMonitorEvent;
  onUndo: () => Promise<void>;
  onExplain: (source: ContentMonitorSource, explanation: string) => Promise<void>;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const [source, setSource] = useState<ContentMonitorSource | ''>('');
  const [explanation, setExplanation] = useState('');
  const [action, setAction] = useState<'undo' | 'explain' | null>(null);
  const [error, setError] = useState<string | null>(null);

  useBodyScrollLock(true);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previousFocus = document.activeElement;
    const workspace = dialog.closest('main');
    // The native modal and its backdrop stay above sticky editor tools and portal layers.
    dialog.showModal();
    headingRef.current?.focus({ preventScroll: true });
    return () => {
      dialog.close();
      if (document.activeElement === document.body || dialog.contains(document.activeElement)) {
        const target = previousFocus instanceof HTMLElement && previousFocus !== document.body && previousFocus.isConnected
          ? previousFocus : workspace?.querySelector<HTMLElement>('[data-slate-editor="true"][contenteditable="true"]');
        target?.focus({ preventScroll: true });
      }
    };
  }, []);

  const canExplain = Boolean(source) && (source !== 'other' || Boolean(explanation.trim()));
  const busy = action !== null;
  async function resolve(nextAction: 'undo' | 'explain') {
    if (busy) return;
    setAction(nextAction);
    setError(null);
    try {
      if (nextAction === 'undo') await onUndo();
      else if (source && canExplain) await onExplain(source, explanation.trim());
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '操作尚未完成，请重试。');
    } finally {
      setAction(null);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      className="pbl-classroom-light fixed inset-0 m-auto w-[min(28rem,calc(100%-2rem))] max-w-none overflow-hidden rounded-2xl border border-stone-200 bg-white p-0 text-stone-900 shadow-xl backdrop:bg-stone-950/45"
      onCancel={cancel => cancel.preventDefault()}
    >
      <div className="flex max-h-[calc(100dvh-2rem)] flex-col">
        <div className="min-h-0 overflow-y-auto overscroll-contain px-5 pt-5 pb-4 sm:px-6 sm:pt-6">
          <header className="flex items-center gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-[var(--pbl-student-soft)] text-[var(--pbl-student)]">
              <ClipboardList aria-hidden="true" size={20} />
            </span>
            <h2 id={titleId} ref={headingRef} tabIndex={-1} className="min-w-0 flex-1 text-xl leading-snug font-semibold outline-none">核对粘贴来源</h2>
          </header>
          <p id={descriptionId} className="mt-3 text-sm leading-6 text-stone-600">撤销粘贴会撤回这条提醒。要保留正文，请说明来源供教师核实。此提醒不自动扣分。</p>
          <details className="group mt-4 rounded-lg bg-stone-50 text-sm">
            <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-lg px-3 font-medium text-stone-700 focus-visible:outline-2 focus-visible:outline-[var(--pbl-student)]">
              查看粘贴片段与任务要求
              <ChevronDown aria-hidden="true" size={16} className="shrink-0 group-open:rotate-180" />
            </summary>
            <div className="space-y-3 border-t border-stone-200 px-3 py-3 leading-6 [overflow-wrap:anywhere]">
              <div>
                <h3 className="font-semibold">粘贴片段</h3>
                <blockquote className="mt-1 whitespace-pre-wrap border-l-2 border-[var(--pbl-student-border)] pl-3 text-stone-700">{event.excerpt}</blockquote>
              </div>
              <div>
                <h3 className="font-semibold">任务要求</h3>
                <blockquote className="mt-1 whitespace-pre-wrap border-l-2 border-stone-300 pl-3 text-stone-700">{event.requirementQuote}</blockquote>
              </div>
              <div>
                <h3 className="font-semibold">提醒原因</h3>
                <p className="text-stone-700">{event.reason}</p>
              </div>
            </div>
          </details>
          <label className="mt-4 grid gap-1.5 text-sm">
            <span className="font-medium">内容来源</span>
            <select className="h-11 w-full rounded-lg border border-stone-300 bg-white px-3" value={source} disabled={busy} onChange={change => setSource(change.target.value as ContentMonitorSource | '')}>
              <option value="">请选择来源</option>
              <option value="own-draft">自己的草稿</option>
              <option value="template">模板</option>
              <option value="quotation">引用资料</option>
              <option value="ai-assisted">AI 辅助</option>
              <option value="other">其他来源</option>
            </select>
          </label>
          {source && <label className="mt-3 grid gap-1.5 text-sm">
            <span className="font-medium">{source === 'other' ? '补充说明' : '补充说明（可选）'}</span>
            <textarea className="min-h-20 w-full resize-y rounded-lg border border-stone-300 bg-white px-3 py-2" maxLength={2000} required={source === 'other'} placeholder="例如资料出处或 AI 的用途" value={explanation} disabled={busy} onChange={change => setExplanation(change.target.value)} />
          </label>}
          {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
        </div>
        <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-stone-200 px-5 py-3 sm:px-6">
          <Button type="button" variant="outline" className="min-h-11" disabled={busy} loading={action === 'undo'} onClick={() => void resolve('undo')}>
            {action === 'undo' ? '撤销中…' : <><Undo2 aria-hidden="true" />撤销本次粘贴</>}
          </Button>
          <Button
            type="button" className="min-h-11 bg-[var(--pbl-student)] text-white hover:bg-[var(--pbl-student-hover)]"
            disabled={busy || !canExplain} loading={action === 'explain'} onClick={() => void resolve('explain')}
          >
            {action === 'explain' ? '保存中…' : '保存说明并继续'}
          </Button>
        </footer>
      </div>
    </dialog>
  );
}
