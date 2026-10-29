"use client";

import { useRef, useState } from "react";
import { Check, CircleAlert, FileSearch, Info, ShieldCheck } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

export function DocumentContentMonitorStatus({ notice }: { notice: string | null }) {
  const [open, setOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const restoringFocus = useRef(false);
  // The editor's global popover theme must not give the click panel a
  // different border, radius or shadow from the hover panel.
  const panelClassName = "z-[80] w-[min(22rem,calc(100vw-2rem))] overflow-y-auto rounded-2xl! border! border-slate-200/80! bg-white p-0 text-left text-[13px] leading-6 text-wrap text-slate-600 shadow-xl! shadow-slate-900/10! [&>svg]:hidden";
  const description = <div>
    <div className="flex items-center gap-3 border-b border-teal-100 bg-teal-50/70 px-5 py-4">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-teal-100 text-teal-700">
        <ShieldCheck aria-hidden="true" size={21} />
      </span>
      <p className="text-sm font-semibold text-slate-900">AI 协作检查已开启</p>
    </div>
    <div className="space-y-4 px-5 py-4">
      <div className="flex items-start gap-2.5">
        <FileSearch aria-hidden="true" size={17} className="mt-0.5 shrink-0 text-slate-400" />
        <div className="min-w-0">
          <p className="font-medium text-slate-800">检查范围</p>
          <p className="mt-1">检查较长的外部粘贴内容。<span className="inline-block whitespace-nowrap">系统 AI 内容与正常模板可豁免。</span></p>
        </div>
      </div>
      <div className="flex items-start gap-2.5">
        <Info aria-hidden="true" size={17} className="mt-0.5 shrink-0 text-teal-600" />
        <div className="min-w-0">
          <p className="font-medium text-slate-800">如何理解提醒</p>
          <p className="mt-1">提醒需人工核实，<span className="inline-block whitespace-nowrap text-slate-800">不代表内容由 AI 生成。</span></p>
        </div>
      </div>
      {notice && <div className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2.5 text-amber-800" role="status">
        <CircleAlert aria-hidden="true" size={16} className="mt-1 shrink-0" />
        <p className="min-w-0 [overflow-wrap:anywhere]">{notice}</p>
      </div>}
    </div>
    <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-slate-100 bg-slate-50 px-5 py-3 text-xs text-slate-600">
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap"><Check aria-hidden="true" size={14} className="text-teal-600" />不自动扣分</span>
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap"><Check aria-hidden="true" size={14} className="text-teal-600" />不影响编辑和提交</span>
    </div>
  </div>;

  return (
    <TooltipProvider delayDuration={200}>
      <Popover open={open} onOpenChange={setOpen}>
        <Tooltip open={!open && hovered} onOpenChange={setHovered}>
          <PopoverTrigger asChild>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="AI 协作检查已开启，查看说明"
                onFocus={event => {
                  // Closing the click panel restores keyboard focus, without
                  // immediately opening a second layer over the toolbar.
                  if (restoringFocus.current) event.preventDefault();
                }}
                className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-full border border-teal-200/70 bg-teal-50/70 px-3 text-xs font-medium text-teal-800 transition-colors hover:border-teal-300 hover:bg-teal-100/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600"
              >
                <ShieldCheck aria-hidden="true" size={16} />
                <span className="hidden sm:inline">AI 协作检查</span>
              </button>
            </TooltipTrigger>
          </PopoverTrigger>
          <TooltipContent side="bottom" align="end" sideOffset={8} collisionPadding={16} className={`${panelClassName} max-h-[var(--radix-tooltip-content-available-height)]`}>
            {description}
          </TooltipContent>
        </Tooltip>
        <PopoverContent align="end" sideOffset={8} collisionPadding={16} aria-label="AI 协作检查说明" onCloseAutoFocus={() => {
          setHovered(false);
          restoringFocus.current = true;
          queueMicrotask(() => { restoringFocus.current = false; });
        }} className={`${panelClassName} max-h-[var(--radix-popover-content-available-height)]`}>
          {description}
        </PopoverContent>
      </Popover>
    </TooltipProvider>
  );
}
