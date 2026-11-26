"use client";

import { useEffect } from "react";
import { scheduleWorkspaceVisibility, type PageOutcome, type WorkspacePage } from "@/lib/observability/workspace-page-timing";

export function useWorkspacePageTiming(page: WorkspacePage, outcome: PageOutcome | null, serverData = false) {
  useEffect(() => {
    if (outcome) return scheduleWorkspaceVisibility(page, outcome, serverData);
  }, [page, outcome, serverData]);
}
