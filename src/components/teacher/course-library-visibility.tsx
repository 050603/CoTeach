"use client";

import { useState } from "react";
import { Globe2 } from "lucide-react";
import { Button } from "@/components/ui";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { teacherPlatformFetch } from "@/lib/platform/client";
import type { CourseLibraryVisibility as Visibility } from "@/lib/platform/course-library-types";
import { preparationThemeClassName } from "./preparation-shell";

export function CourseLibraryVisibility({ templateId, onVisibilityChange }: { templateId: string; onVisibilityChange?: () => void }) {
  const [settings, setSettings] = useState<Visibility | null>(null);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const endpoint = `/api/platform/templates/${encodeURIComponent(templateId)}/visibility`;

  async function request(change?: { open: boolean; versionId: string }) {
    setPending(true);
    setError("");
    try {
      const response = await teacherPlatformFetch(endpoint, change
        ? { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change) }
        : { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message ?? "课程开放设置暂不可用。");
      setSettings(data);
      if (change) onVisibilityChange?.();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "读取课程开放设置失败，请重试。");
    } finally {
      setPending(false);
    }
  }

  const shared = settings?.shared;
  const published = settings?.published;
  const canUpdate = shared && published && shared.id !== published.id;

  return <Dialog open={open} onOpenChange={(value) => {
    setOpen(value);
    if (value && !pending) { setSettings(null); void request(); }
  }}>
    <DialogTrigger asChild><Button className="min-h-11 whitespace-nowrap" variant="outline" type="button"><Globe2 size={17} aria-hidden/>课程开放</Button></DialogTrigger>
    <DialogContent className={`pbl-platform-theme ${preparationThemeClassName} pbl-platform-dialog bg-[var(--pbl-surface)]`}>
      <DialogHeader>
        <DialogTitle>课程开放</DialogTitle>
        <DialogDescription>开放后，教师可在全站课程库浏览这个版本，并将它加入自己的课程库用于授课。</DialogDescription>
      </DialogHeader>
      {error ? <p className="text-sm text-[var(--pbl-danger)]" role="alert">{error}</p> : null}
      {settings ? <div className="space-y-2 text-sm leading-6" role="status">
        {!settings.allowed ? <p>当前无法更改这门课程的开放状态。</p> : <>
          <p className="font-medium">{shared ? `已开放第 ${shared.number} 版` : "未在全站课程库开放"}</p>
          {!published ? <p>发布课程后即可开放。</p>
            : canUpdate ? <p>第 {published.number} 版已发布，可以更新开放版本。已加入的教师会保留原版本。</p>
              : shared ? <p>关闭后，已加入的教师仍可使用保存的版本。</p>
                : <p>当前可开放第 {published.number} 版。</p>}
        </>}
      </div> : pending ? <p className="text-sm" role="status">正在读取开放状态…</p> : null}
      <DialogFooter>
        {error ? <Button variant="outline" disabled={pending} onClick={() => void request()}>刷新状态</Button> : null}
        {settings?.allowed && shared ? <Button variant="outline" disabled={pending || Boolean(error)} onClick={() => void request({ open: false, versionId: shared.id })}>关闭开放</Button> : null}
        {settings?.allowed && published && (!shared || canUpdate) ? <Button disabled={pending || Boolean(error)} onClick={() => void request({ open: true, versionId: published.id })}>{canUpdate ? "更新开放版本" : "开放到全站课程库"}</Button> : null}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
