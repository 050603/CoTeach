"use client";

import { saveStudentPlaybackBeforeExit } from "@/lib/browser/student-playback-exit";
import { useRouter } from "next/navigation";
import { LogOut } from "lucide-react";
import { useSession } from "@/lib/session/store";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui";

export function StudentLeaveButton({
  redirectTo = "/student",
  label = "离开课堂",
  className,
}: {
  redirectTo?: string;
  label?: string;
  className?: string;
}) {
  const router = useRouter();
  const { joinedCourseId } = useSession();

  function handleClick() {
    void saveStudentPlaybackBeforeExit();
    if (joinedCourseId) {
      void fetch(`/api/courses/${encodeURIComponent(joinedCourseId)}/presence`, {
        method: "DELETE",
        headers: { "X-OpenPBL-Role": "student" },
        keepalive: true,
      }).catch(() => undefined);
    }
    router.replace(redirectTo);
  }

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild><button
      aria-label={label}
      className={
        "inline-flex h-9 items-center gap-1.5 rounded-[6px] border border-[var(--pbl-border)] bg-[var(--pbl-surface)] px-3 text-sm font-semibold text-[var(--pbl-text-muted)] hover:bg-[var(--pbl-surface-soft)] " +
        (className ?? "")
      }
      type="button"
    >
      <LogOut aria-hidden="true" size={15} /><span>{label}</span>
      </button></AlertDialogTrigger>
      <AlertDialogContent><AlertDialogTitle>离开当前课堂？</AlertDialogTitle><AlertDialogDescription>离开后将返回课程目录，可从目录再次进入课堂。</AlertDialogDescription><AlertDialogFooter><AlertDialogCancel>继续学习</AlertDialogCancel><AlertDialogAction onClick={handleClick}>确认离开</AlertDialogAction></AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
  );
}
