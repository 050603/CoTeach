import "next/dist/server/node-environment-baseline";
import { NextRequest } from "next/server";
import { AfterRunner } from "next/dist/server/after/run-with-after";
import { createWorkStore } from "next/dist/server/async-storage/work-store";
import { createRequestStoreForAPI } from "next/dist/server/async-storage/request-store";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";

/** Exercise the installed Next request/after lifecycle when calling a route from
 * the CLI. In particular, a successful commit must not become a synthetic 503
 * merely because after() has no request scope. Drain callbacks before teardown. */
export async function runRouteRequest(request: Request, route: (request: Request) => Promise<Response>) {
  const runner = new AfterRunner();
  const url = new URL(request.url);
  const store = createWorkStore({
    page: `${url.pathname}/route`, buildId: "disposable-classroom-verification", deploymentId: "", previouslyRevalidatedTags: [],
    renderOpts: { cacheLifeProfiles: {}, staticPageGenerationTimeout: 60, cacheComponents: false,
      validationLevel: "warning", experimental: {}, isBuildTimePrerendering: false, isDraftMode: false,
      waitUntil: runner.context.waitUntil, onClose: runner.context.onClose, onAfterTaskError: runner.context.onTaskError },
  });
  const nextRequest = new NextRequest(request);
  const requestStore = createRequestStoreForAPI(nextRequest, url, { tags: [], expirationsByCacheKind: new Map() }, undefined, undefined, undefined);
  return workAsyncStorage.run(store, () => workUnitAsyncStorage.run(requestStore, async () => {
    try { return await route(nextRequest); }
    finally { await runner.executeAfter(); }
  }));
}

export async function settleConcurrent<T extends readonly unknown[] | []>(operations: T): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }> {
  const results = await Promise.allSettled(operations);
  const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
  if (failures.length) throw new AggregateError(failures.map(result => result.reason), `${failures.length} concurrent operations failed after every operation settled`);
  return results.map(result => (result as PromiseFulfilledResult<unknown>).value) as { -readonly [K in keyof T]: Awaited<T[K]> };
}
