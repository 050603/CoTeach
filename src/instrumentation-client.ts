import { beginWorkspaceNavigation, installWorkspacePageTiming } from "@/lib/observability/workspace-page-timing";

installWorkspacePageTiming();
export const onRouterTransitionStart = beginWorkspaceNavigation;
