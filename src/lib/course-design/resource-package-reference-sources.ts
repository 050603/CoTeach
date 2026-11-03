import { createHash } from 'node:crypto';
import type { CourseResourcePackage, ResourcePackageFile, ResourcePackageRole, ResourcePackageSource } from '@/lib/resource-package/types';
import type { GenerationReferenceMaterial } from './generation-references';
import { indexGenerationReferenceDocument } from './reference-source-context';

type PackageSource = {
  packageId: string;
  packageRevision: number;
  documentId: string;
  documentRole: ResourcePackageRole | 'package';
  kind: 'original-document' | 'quoted-excerpt';
  locator?: string;
  archivePath?: string;
};
export type CoursePackageReferenceMaterial = GenerationReferenceMaterial & { packageSource: PackageSource; retrievalContext?: string };

// Current File metadata only stores identity/URL. Accept explicitly retained
// originalContent when supplied; never substitute a draft summary for it.
const originalContent = (file: ResourcePackageFile): string | undefined => {
  const value = (file as ResourcePackageFile & { originalContent?: unknown }).originalContent;
  return typeof value === 'string' && value.trim() ? value : undefined;
};

/** Original package documents or explicitly attributed quotations only. Draft
 * descriptions, subPoints, teachingContent and AI summaries are not originals.
 * This pure helper never fetches a URL or expands an archive during generation. */
export function coursePackageReferenceMaterials(pkg: CourseResourcePackage | undefined): CoursePackageReferenceMaterial[] {
  if (!pkg) return [];
  const result: CoursePackageReferenceMaterial[] = [];
  const completeRoles = new Set<ResourcePackageRole>();
  const seen = new Map<string, CoursePackageReferenceMaterial>();
  const append = (file: ResourcePackageFile, content: string, source: Omit<PackageSource, 'packageId' | 'packageRevision' | 'documentId'>,
    retrievalContext?: string) => {
    const identity = JSON.stringify({ packageId: pkg.id, revision: pkg.revision, documentId: file.id, ...source });
    const key = createHash('sha256').update(identity).update('\0').update(content).digest('hex');
    const existing = seen.get(key);
    if (existing) {
      existing.retrievalContext = [...new Set([existing.retrievalContext, retrievalContext].filter(Boolean))].join('\n') || undefined;
      return;
    }
    const id = `package-reference:${pkg.id}:${pkg.revision}:${key}`;
    // Locator remains source metadata, separate from the exact quoted wording.
    const fileName = [file.fileName, source.documentRole,
      source.archivePath, source.locator, source.kind === 'quoted-excerpt' ? '原文引文（非全文）' : undefined]
      .filter(Boolean).join(' · ');
    const material: CoursePackageReferenceMaterial = { id, fileName, mimeType: 'text/plain', content,
      sourceDocument: indexGenerationReferenceDocument(id, content),
      ...(retrievalContext ? { retrievalContext } : {}),
      packageSource: { packageId: pkg.id, packageRevision: pkg.revision, documentId: file.id, ...source } };
    result.push(material); seen.set(key, material);
  };
  for (const [role, file] of Object.entries(pkg.documents) as Array<[ResourcePackageRole, ResourcePackageFile]>) {
    const content = originalContent(file);
    if (!content) continue;
    append(file, content, { documentRole: role, kind: 'original-document' });
    completeRoles.add(role);
  }
  const packageOriginal = originalContent(pkg.source);
  if (packageOriginal && !Object.values(pkg.documents).some((file) => file.id === pkg.source.id && originalContent(file))) {
    append(pkg.source, packageOriginal, { documentRole: 'package', kind: 'original-document' });
  }
  const quotations: Array<{ source?: ResourcePackageSource; context?: string }> = [
    ...pkg.draft.knowledgePoints.flatMap((point) => [{ source: point.source, context: point.name },
      ...(point.children ?? []).map((child) => ({ source: child.source, context: `${point.name}\n${child.name}` }))]),
    ...Object.values(pkg.draft.sourceEvidence ?? {}).flat().map((source) => ({ source })),
    ...(pkg.draft.teachingSchedule ?? []).map((period) => ({ source: period.source, context: period.title })),
  ];
  for (const { source, context } of quotations) {
    if (!source?.quote?.trim()) continue;
    // The original document wins over a model-extracted quote, even if that
    // quotation cannot be located verbatim in the supplied full document.
    if (completeRoles.has(source.documentRole)) continue;
    const file = pkg.documents[source.documentRole] ?? pkg.source;
    append(file, source.quote, { documentRole: source.documentRole, kind: 'quoted-excerpt',
      locator: source.locator, ...(source.archivePath ? { archivePath: source.archivePath } : {}) },
    [context, source.locator].filter(Boolean).join('\n'));
  }
  return result;
}
