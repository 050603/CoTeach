import { withReadApiBoundary, readApiOptions, readApiMethodNotAllowed } from "@/lib/auth/read-api-boundary";
import { withHttpMetrics } from "@/lib/observability/http";
import { getServerProviderCapabilities } from "@openmaic/lib/server/provider-capabilities";

export const GET = withReadApiBoundary(withHttpMetrics("GET", "/api/server-providers", getServerProviderCapabilities));

export const OPTIONS = readApiOptions;
export const POST = readApiMethodNotAllowed;
export const PUT = readApiMethodNotAllowed;
export const PATCH = readApiMethodNotAllowed;
export const DELETE = readApiMethodNotAllowed;
