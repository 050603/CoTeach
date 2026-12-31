import type { Prisma } from "@prisma/client";
import { prisma } from "./client";
import { decodePblTemplate, type PblTemplateDesign } from "@/lib/platform/pbl-template";
import { reusedCourseContent, withoutPrivatePackageContent } from "@/lib/resource-package/privacy";

const MAX_ENTRIES = 64;
const MAX_BYTES = 32 * 1024 * 1024;
type Entry = { design: PblTemplateDesign; bytes: number };
type DesignView = "full" | "student" | "reused";

// Cut the private source material before cloning a large published design
// for each student. Only the original design is cached; a reused classroom
// can share the version with its author's class, never the caller's view.
function designForView(design: PblTemplateDesign | null, view: DesignView) {
  if (!design || view === "full") return design;
  return { ...design, content: view === "reused"
    ? reusedCourseContent(design.content) : withoutPrivatePackageContent(design.content) };
}

/** Published snapshots are immutable. Drafts and transaction reads never join
 * this cache. Return independent objects because Course reducers may mutate
 * nested design fields. No permissions or student data are retained here.
 */
export function createClassroomDesignCache(maxEntries = MAX_ENTRIES, maxBytes = MAX_BYTES) {
  const entries = new Map<string, Entry>();
  const pending = new Map<string, Promise<PblTemplateDesign | null>>();
  let bytes = 0;
  return {
    async read(id: string, query: () => Promise<unknown>, view: DesignView = "full"): Promise<PblTemplateDesign | null> {
      const cached = entries.get(id);
      if (cached) {
        entries.delete(id); entries.set(id, cached);
        return structuredClone(designForView(cached.design, view));
      }
      let job = pending.get(id);
      if (!job) {
        if (pending.size >= maxEntries) return designForView(decodePblTemplate(await query()), view);
        job = (async () => {
          const design = decodePblTemplate(await query());
          // Slow reads can still warm the cache unless a replacement is
          // running or has won. An older completion cannot evict that winner.
          if (!design || entries.has(id) || (pending.has(id) && pending.get(id) !== job)) return design;
          const size = Buffer.byteLength(JSON.stringify(design));
          if (size <= maxBytes) {
            while (entries.size && (entries.size >= maxEntries || bytes + size > maxBytes)) {
              const oldest = entries.keys().next().value!;
              bytes -= entries.get(oldest)!.bytes; entries.delete(oldest);
            }
            entries.set(id, { design, bytes: size }); bytes += size;
          }
          return design;
        })();
        // A hung database read must not retain every future caller forever.
        const expiry = setTimeout(() => { if (pending.get(id) === job) pending.delete(id); }, 2_000);
        expiry.unref?.();
        pending.set(id, job);
        const settled = () => { clearTimeout(expiry); if (pending.get(id) === job) pending.delete(id); };
        void job.then(settled, settled);
      }
      const design = await job;
      return design ? structuredClone(designForView(design, view)) : null;
    },
    snapshot: () => ({ entries: entries.size, pending: pending.size, bytes }),
  };
}

declare global { var __openPblClassroomDesignCache: ReturnType<typeof createClassroomDesignCache> | undefined; }
const cache = globalThis.__openPblClassroomDesignCache ??= createClassroomDesignCache();
export const classroomDesignCacheSnapshot = cache.snapshot;

export async function readClassroomDesign(db: Prisma.TransactionClient,
  version: { id: string; status: string; snapshot?: unknown }, view: DesignView = "full"): Promise<PblTemplateDesign | null> {
  if ("snapshot" in version) return designForView(decodePblTemplate(version.snapshot), view);
  const query = async () => (await db.classroomTemplateVersion.findUnique({ where: { id: version.id }, select: { snapshot: true } }))?.snapshot;
  if (db !== prisma || version.status.toUpperCase() === "DRAFT") return designForView(decodePblTemplate(await query()), view);
  return cache.read(version.id, query, view);
}
