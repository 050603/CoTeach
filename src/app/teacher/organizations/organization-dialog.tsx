"use client";

import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { PrimaryButton } from "@/components/ui";
import { teacherLibraryThemeClassName } from "@/components/teacher/library-heading";

export function OrganizationDialog({ title, description, children, submitLabel, onClose, onSave }: {
  title: string; description?: string; children?: ReactNode; submitLabel: string;
  onClose: () => void; onSave: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const returningFocus = useRef<HTMLElement | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await onSave();
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法完成组织操作，请重试。");
    } finally {
      setBusy(false);
    }
  }

  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
    <DialogContent
      className={`pbl-platform-theme ${teacherLibraryThemeClassName} pbl-platform-dialog`}
      {...(!description ? { "aria-describedby": undefined } : {})}
      onOpenAutoFocus={() => { returningFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }}
      onCloseAutoFocus={(event) => { event.preventDefault(); returningFocus.current?.focus(); }}
    >
      <DialogTitle className="break-words pr-7 text-xl leading-snug">{title}</DialogTitle>
      {description && <DialogDescription>{description}</DialogDescription>}
      <form className="grid gap-4" onSubmit={submit}>
        {children && <fieldset className="grid min-w-0 gap-4" disabled={busy}>{children}</fieldset>}
        {error && <p role="alert" className="text-sm text-[var(--pbl-danger)]">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button className="pbl-dialog-secondary" type="button" onClick={onClose} disabled={busy}>取消</button>
          <PrimaryButton className="min-h-11" type="submit" disabled={busy}>{busy ? "正在保存…" : submitLabel}</PrimaryButton>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}
