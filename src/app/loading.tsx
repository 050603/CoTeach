import { Loader2 } from "lucide-react";

export default function Loading() {
  return (
    <main className="grid min-h-screen place-items-center bg-[var(--pbl-bg)] text-[var(--pbl-text-muted)]">
      <p role="status" className="flex items-center gap-2 text-sm">
        <Loader2 aria-hidden="true" className="motion-safe:animate-spin" size={18} />
        正在加载页面…
      </p>
    </main>
  );
}
