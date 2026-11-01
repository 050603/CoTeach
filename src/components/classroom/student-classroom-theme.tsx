"use client";

import { useEffect, type ReactNode } from "react";
import { Moon, Sun } from "lucide-react";
import { ThemeProvider, useOptionalTheme, useTheme } from "@openmaic/lib/hooks/use-theme";

function ClassroomThemeScope({ children }: { children: ReactNode }) {
  const { resolvedTheme } = useTheme();
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.studentClassroomTheme = resolvedTheme;
    return () => { delete root.dataset.studentClassroomTheme; };
  }, [resolvedTheme]);
  return children;
}

export function StudentClassroomThemeProvider({ children }: { children: ReactNode }) {
  return <ThemeProvider><ClassroomThemeScope>{children}</ClassroomThemeScope></ThemeProvider>;
}

export function StudentClassroomThemeToggle() {
  const theme = useOptionalTheme();
  if (!theme) return null;
  const dark = theme.resolvedTheme === "dark";
  const label = dark ? "切换到浅色模式" : "切换到深色模式";
  const Icon = dark ? Sun : Moon;
  return <button
    aria-label={label}
    aria-pressed={dark}
    className="grid h-11 w-11 shrink-0 place-items-center rounded-[var(--radius-sm)] border border-transparent text-[var(--pbl-text-muted)] transition hover:border-[var(--pbl-border)] hover:bg-[var(--pbl-surface-soft)]"
    onClick={() => theme.setTheme(dark ? "light" : "dark")}
    title={label}
    type="button"
  ><Icon aria-hidden size={18} strokeWidth={1.8} /></button>;
}
