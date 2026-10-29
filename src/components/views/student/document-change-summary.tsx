import type { DocumentChangeRecord } from '@/lib/ai-collaboration/document-change-history';
import { cn } from '@/lib/utils';

const operationLabels = {
  replace: '替换段落',
  delete: '删除段落',
  'insert-before': '在以下段落前插入',
  'insert-after': '在以下段落后插入',
  append: '在文档末尾追加',
  insert: '在光标位置插入',
  none: '仅供参考',
};

function ChangeText({ label, content, removed = false }: { label: string; content: string; removed?: boolean }) {
  const long = content.length > 180;
  return <div className={cn('min-w-0 rounded-md px-2 py-1.5', removed ? 'bg-rose-50 text-rose-950' : 'bg-stone-50 text-stone-700')}>
    <p className="text-[10px] font-medium text-stone-500">{label}</p>
    {long ? <details className="mt-0.5 text-xs leading-5">
      <summary className="cursor-pointer whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
        {content.slice(0, 180)}… <span className="text-[10px] text-stone-500">展开全文</span>
      </summary>
      <p className="mt-1 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{content}</p>
    </details> : <p className="mt-0.5 whitespace-pre-wrap break-words text-xs leading-5 [overflow-wrap:anywhere]">{content}</p>}
  </div>;
}

export function DocumentChangeSummary({ change }: { change: DocumentChangeRecord }) {
  const actions = change.actions.filter(action => action.operation !== 'none');
  const status = change.status === 'adopted'
    ? !actions.length ? '已审阅'
      : actions.every(action => ['append', 'insert', 'insert-before', 'insert-after'].includes(action.operation)) ? '已插入'
        : actions.every(action => action.operation === 'delete') ? '已删除' : '已应用'
    : { pending: '未确认', rejected: '已拒绝', revision: '已退回修改', undone: '已撤销', reference: '仅供参考' }[change.status];

  return <section aria-label="AI 修改记录" className="mt-2.5 min-w-0 border-t border-stone-200 pt-2.5" data-change-status={change.status}>
    <div className="flex flex-wrap items-start justify-between gap-1.5">
      <h3 className="min-w-0 flex-1 break-words text-xs font-semibold text-stone-800">{change.title}</h3>
      <span className={cn('shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium',
        change.status === 'adopted' ? 'bg-emerald-50 text-emerald-800' : 'bg-stone-100 text-stone-600')}>
        {status}
      </span>
    </div>
    <div className="mt-2 space-y-2.5">
      {actions.map((action, index) => <div className="min-w-0 space-y-1" key={index}>
        <p className="text-[11px] font-medium text-stone-600">{operationLabels[action.operation]}</p>
        {action.description && action.description !== change.title ? <p className="break-words text-xs text-stone-700">{action.description}</p> : null}
        {action.targetText ? <ChangeText content={action.targetText} label={action.operation === 'replace' || action.operation === 'delete' ? '原文' : '定位原文'} removed={action.operation === 'replace' || action.operation === 'delete'} /> : null}
        {action.content && action.operation !== 'delete' ? <ChangeText content={action.content} label="新内容" /> : null}
      </div>)}
      {!actions.length && change.content ? <ChangeText content={change.content} label="交付内容" /> : null}
    </div>
  </section>;
}
