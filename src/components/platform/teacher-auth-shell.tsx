import type { ReactNode } from "react";
import { AuthShell } from "./auth-shell";

export function TeacherAuthShell({
  children,
  description,
  mode,
  showModeSwitch,
  title,
}: {
  children: ReactNode;
  description?: string;
  mode?: "login" | "register";
  showModeSwitch?: boolean;
  title: string;
}) {
  return (
    <AuthShell description={description} mode={mode} role="teacher" showModeSwitch={showModeSwitch} title={title}>
      {children}
    </AuthShell>
  );
}
