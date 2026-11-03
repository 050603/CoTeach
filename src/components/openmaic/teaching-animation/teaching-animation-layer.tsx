'use client';

import { ChevronDown, Minimize2 } from 'lucide-react';
import { TeachingAnimationPlayer } from './teaching-animation-player';
import { presentedTeachingAnimation, useTeachingAnimationStore } from '@openmaic/lib/store/teaching-animation';

/** The familiar board is only the presentation surface. It never receives
 * generated elements, images or resource-internal drawing commands. */
export function TeachingAnimationLayer({ scope }: { scope: string }) {
  const cursor = useTeachingAnimationStore((state) => state.scope === scope ? presentedTeachingAnimation(state) : null);
  const history = useTeachingAnimationStore((state) => state.history);
  const reviewId = useTeachingAnimationStore((state) => state.scope === scope ? state.reviewId : null);
  const live = useTeachingAnimationStore((state) => state.scope === scope ? state.live : null);
  if (!cursor) return null;
  const entries = history.filter((entry) => entry.scope === scope);
  const selected = reviewId ?? entries.find((entry) => entry.cursor.resource.id === cursor.resource.id)?.id ?? '';
  return <section className="absolute inset-0 pointer-events-auto flex min-h-0 flex-col overflow-hidden bg-white dark:bg-slate-950"
    data-teaching-animation-layer={reviewId ? 'review' : 'live'} data-animation-resource-id={cursor.resource.id}
    aria-label={cursor.resource.title} onClick={(event) => event.stopPropagation()}>
    <header className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-slate-100 pl-14 pr-3 dark:border-slate-800">
      <span className="min-w-0 truncate text-sm font-semibold text-slate-700 dark:text-slate-200">{cursor.resource.title}</span>
      <div className="flex shrink-0 items-center gap-2">
        {entries.length > 0 && <div className="relative">
          <select aria-label="教学动画回看" value={selected}
            className="max-w-48 appearance-none rounded-md bg-slate-50 py-1.5 pl-2 pr-6 text-xs text-slate-600 dark:bg-slate-900 dark:text-slate-300"
            onChange={(event) => useTeachingAnimationStore.getState().review(event.target.value)}>
            {entries.map((entry) => <option value={entry.id} key={entry.id}>{entry.cursor.resource.title}</option>)}
          </select><ChevronDown className="pointer-events-none absolute right-1.5 top-2 h-3 w-3 text-slate-400" />
        </div>}
        {reviewId && live && <button type="button" className="px-2 py-1 text-xs font-medium text-indigo-600"
          onClick={() => useTeachingAnimationStore.getState().returnToLive()}>回到讲解</button>}
        <button type="button" aria-label="收起教学动画" className="inline-flex h-9 w-9 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          onClick={() => useTeachingAnimationStore.getState().dismiss()}><Minimize2 className="h-4 w-4" /></button>
      </div>
    </header>
    <div className="relative min-h-0 flex-1 overflow-hidden"><TeachingAnimationPlayer {...cursor} /></div>
  </section>;
}
