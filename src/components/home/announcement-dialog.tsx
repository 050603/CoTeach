"use client";

import { ArrowRight } from "lucide-react";
import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import styles from "./announcement-dialog.module.css";

interface AnnouncementDialogProps {
  title: string;
  description: string;
  decoration?: ReactNode;
  action?: { href: string; label: string };
  returnFocusRef?: RefObject<HTMLElement | null>;
}

export function AnnouncementDialog({ title, description, decoration, action, returnFocusRef }: AnnouncementDialogProps) {
  const [open, setOpen] = useState(true);

  useEffect(() => {
    function reopenOnRestore(event: PageTransitionEvent) {
      if (event.persisted) setOpen(true);
    }

    window.addEventListener("pageshow", reopenOnRestore);
    return () => window.removeEventListener("pageshow", reopenOnRestore);
  }, []);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        className={styles.dialog}
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          const target = returnFocusRef?.current;
          if (!target) return;
          event.preventDefault();
          target.focus({ preventScroll: true });
        }}
      >
        <DialogHeader className={styles.header}>
          <DialogTitle className={styles.title}>{title}</DialogTitle>
          <DialogDescription className={styles.description}>{description}</DialogDescription>
        </DialogHeader>
        <div className={styles.lower}>
          {decoration && <div className={styles.decoration} aria-hidden="true">{decoration}</div>}
          <DialogFooter className={styles.actions}>
            <DialogClose asChild>
              <Button variant="outline" className={styles.dismiss}>关闭公告</Button>
            </DialogClose>
            {action && (
              <a href={action.href} className={buttonVariants({ className: styles.action })} referrerPolicy="no-referrer">
                {action.label}<ArrowRight aria-hidden="true" />
              </a>
            )}
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
