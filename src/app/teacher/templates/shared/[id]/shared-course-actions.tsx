"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowRight, Plus } from "lucide-react";
import { Button } from "@/components/ui";
import { buttonVariants } from "@/components/ui/button";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { preparationThemeClassName } from "@/components/teacher/preparation-shell";
import { sharedCourseHref } from "@/lib/courses/preparation-navigation";
import { teacherPlatformFetch } from "@/lib/platform/client";

export function SharedCourseActions({ templateId, versionId, scope, added, ownerHref }: {
  templateId: string;
  versionId: string;
  scope: "mine" | "site";
  added: boolean;
  ownerHref?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState("");

  async function updateLibrary(remove: boolean) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await teacherPlatformFetch(`/api/platform/templates/${encodeURIComponent(templateId)}/library`, {
        method: remove ? "DELETE" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.message ?? "课程库更新失败，请重试。");
      }
      setConfirmRemove(false);
      router.replace(remove ? "/teacher/templates" : sharedCourseHref(templateId, "mine"));
      router.refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "课程库更新失败，请重试。");
    } finally {
      setBusy(false);
    }
  }

  return <div className="space-y-3">
    <div className="flex flex-wrap gap-2">
      {ownerHref ? <Link className={buttonVariants({ variant: "outline", className: "min-h-11" })} href={ownerHref}>管理课程</Link>
        : scope === "mine" ? <>
          <Link className={buttonVariants({ className: "min-h-11" })} href={`/teacher/teach/${encodeURIComponent(templateId)}/setup?library=1`}>安排到教学班<ArrowRight size={17} aria-hidden/></Link>
          <AlertDialog open={confirmRemove} onOpenChange={(open) => { if (!busy) setConfirmRemove(open); }}>
            <AlertDialogTrigger asChild><Button className="min-h-11" variant="outline" onClick={() => setError("")}>从我的课程库移除</Button></AlertDialogTrigger>
            <AlertDialogContent className={`pbl-platform-theme ${preparationThemeClassName} pbl-platform-dialog`}>
              <AlertDialogHeader>
                <AlertDialogTitle>从我的课程库移除这门课程？</AlertDialogTitle>
                <AlertDialogDescription>已安排的课堂及学生记录会继续保留。</AlertDialogDescription>
              </AlertDialogHeader>
              {error ? <p role="alert" className="text-sm text-[var(--pbl-danger)]">{error}</p> : null}
              <AlertDialogFooter>
                <Button variant="outline" disabled={busy} onClick={() => setConfirmRemove(false)}>取消</Button>
                <Button loading={busy} onClick={() => void updateLibrary(true)}>移除课程</Button>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </> : added ? <Link className={buttonVariants({ className: "min-h-11" })} href={sharedCourseHref(templateId, "mine")}>查看已加入的版本<ArrowRight size={17} aria-hidden/></Link>
          : <Button className="min-h-11" loading={busy} onClick={() => void updateLibrary(false)}><Plus size={17} aria-hidden/>加入我的课程库</Button>}
    </div>
    {!confirmRemove && error ? <p role="alert" className="text-sm text-[var(--pbl-danger)]">{error}</p> : null}
  </div>;
}
