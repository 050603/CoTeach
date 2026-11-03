// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { emptyResourcePackageDraft, type CourseResourcePackage, type ResourcePackageFile } from '@/lib/resource-package/types';
import { coursePackageReferenceMaterials } from './resource-package-reference-sources';
import { selectGenerationReferenceSources } from './reference-source-context';

const fixture = (): CourseResourcePackage => ({ schemaVersion: 2, id: 'package', revision: 3,
  source: { id: 'archive', fileName: 'package.zip', url: '/private.zip' },
  documents: { knowledge: { id: 'knowledge', fileName: 'knowledge.md', url: '/private.md', format: 'markdown' } },
  draft: { ...emptyResourcePackageDraft(), knowledgePoints: [{ id: 'sample', name: '样本对照',
    description: 'AI生成的知识整理，不能冒充原文', subPoints: ['生成的提纲'],
    source: { documentRole: 'knowledge', locator: '第二节', archivePath: 'materials/knowledge.md',
      quote: '实验组20伏、对照组10伏。\n仅在温度保持一致时比较。\n不得直接推断因果。' } }] } });

describe('resource package original reference channel', () => {
  it('preserves full attributed quotations, stable identities and source locators without generated prose or URLs', () => {
    const pkg = fixture();
    const materials = coursePackageReferenceMaterials(pkg);
    expect(materials).toHaveLength(1);
    expect(materials[0]!.content).toBe(pkg.draft.knowledgePoints[0]!.source!.quote);
    expect(materials[0]!.packageSource).toEqual({ packageId: 'package', packageRevision: 3,
      documentId: 'knowledge', documentRole: 'knowledge', kind: 'quoted-excerpt',
      locator: '第二节', archivePath: 'materials/knowledge.md' });
    expect(materials[0]!.fileName).toContain('原文引文（非全文）');
    const saved = JSON.parse(JSON.stringify(materials));
    const ids = materials[0]!.sourceDocument!.blocks.map((block) => block.id);
    expect(selectGenerationReferenceSources(saved, { sourceBlockIds: ids }).blocks.map((block) => block.text).join('\n'))
      .toBe(materials[0]!.content);
    expect(coursePackageReferenceMaterials(JSON.parse(JSON.stringify(pkg)))).toEqual(materials);
    expect(JSON.stringify(materials)).not.toContain('/private');
    expect(JSON.stringify(materials)).not.toContain('AI生成的知识整理');
    expect(coursePackageReferenceMaterials({ ...pkg, revision: 4 })[0]!.id).not.toBe(materials[0]!.id);
  });

  it('never upgrades summaries or source-name lists to source text', () => {
    const pkg = fixture();
    delete pkg.draft.knowledgePoints[0]!.source;
    pkg.draft.teachingContent = '生成的教学内容';
    pkg.draft.knowledgePoints[0]!.sources = ['某某教材'];
    expect(coursePackageReferenceMaterials(pkg)).toEqual([]);
    expect(coursePackageReferenceMaterials(undefined)).toEqual([]);
  });

  it('retrieves a condition-only quotation by its confirmed knowledge ownership without inventing source wording', () => {
    const pkg = fixture();
    const materials = coursePackageReferenceMaterials(pkg);
    const selected = selectGenerationReferenceSources(materials, { queries: ['样本对照'] });
    expect(selected.blocks.map((block) => block.text).join('\n')).toBe(pkg.draft.knowledgePoints[0]!.source!.quote);
    expect(selected.blocks.every((block) => !block.text.includes('样本对照'))).toBe(true);
    expect(JSON.stringify(selected.blocks)).not.toContain('AI生成的知识整理');
  });

  it('deduplicates repeated citations and preserves distinct locations and child citations', () => {
    const pkg = fixture();
    const source = pkg.draft.knowledgePoints[0]!.source!;
    pkg.draft.sourceEvidence = { knowledge: [source] };
    pkg.draft.knowledgePoints[0]!.children = [{ id: 'child', name: '边界', description: '生成描述', source: { ...source, locator: '第三节' } }];
    const materials = coursePackageReferenceMaterials(pkg);
    expect(materials).toHaveLength(2);
    expect(new Set(materials.map((material) => material.id)).size).toBe(2);
  });

  it('prefers explicitly retained original documents over extracted quotation text', () => {
    const pkg = fixture();
    const original = '# 样本对照\n完整原文条件与案例。\n1. 完整第一项\n2. 完整第二项';
    (pkg.documents.knowledge as ResourcePackageFile & { originalContent: string }).originalContent = original;
    const materials = coursePackageReferenceMaterials(pkg);
    expect(materials).toHaveLength(1);
    expect(materials[0]!.content).toBe(original);
    expect(materials[0]!.packageSource.kind).toBe('original-document');
    expect(materials[0]!.content).not.toContain('实验组20伏');
  });

  it('keeps fallback archive provenance when the saved package contains only quoted source locations', () => {
    const pkg = fixture();
    pkg.documents = {};
    const material = coursePackageReferenceMaterials(pkg)[0]!;
    expect(material.packageSource.documentId).toBe('archive');
    expect(material.fileName).toContain('materials/knowledge.md');
    expect(material.content).toContain('仅在温度保持一致时比较');
  });
});
