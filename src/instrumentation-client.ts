import { installCampusGateway } from "@/lib/browser/campus-gateway";
import { browserAppUrl, campusGatewayPrefix } from "@/lib/browser/campus-path";
import { beginWorkspaceNavigation, installWorkspacePageTiming } from "@/lib/observability/workspace-page-timing";

// Webpack resolves lazy chunks independently of fetch (including editor and
// presentation bundles). Do not change its public path for normal deployments.
declare let __webpack_public_path__: string;
if (campusGatewayPrefix()) {
  if (typeof __webpack_public_path__ !== "undefined") __webpack_public_path__ = browserAppUrl("/_next/");
  installCampusGateway();
}

installWorkspacePageTiming();
export const onRouterTransitionStart = beginWorkspaceNavigation;
