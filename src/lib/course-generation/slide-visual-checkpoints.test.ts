import { describe, expect, it, vi } from 'vitest';
import type { SceneOutline } from '@/lib/openmaic/types/generation';
import { SLIDE_VISUAL_AUTHORING_VERSION, SLIDE_VISUAL_LAYOUT_VERSION, SLIDE_VISUAL_PROJECTION_OPERATION } from '@/lib/openmaic/generation/slide-visual-projection';
import { NATIVE_LECTURE_AUTHORING_VERSION, NATIVE_LECTURE_OPERATION } from '@/lib/openmaic/generation/slide-native-authoring';
import { fingerprintGenerationValue, fingerprintSceneOutline, restoreSceneCheckpoint, restoreSceneStageCheckpoint } from './page-checkpoints';
import { fingerprintStageAuthoringInput, restoreAuthoringResponse } from './authoring-checkpoints';
import { legacySlideVisualContentFingerprint, previousSlideVisualContentFingerprints, previousSlideVisualRequestFingerprints, previousStoredSlideVisualRequestFingerprints, slideVisualContentFingerprint, slideVisualRequestFingerprint, SLIDE_VISUAL_STRATEGY_VERSION, relationshipLayoutContentFingerprint } from './slide-visual-checkpoints';
import { restoredComponentAuthoringContract } from '../../../packages/@openmaic/generation/src/restored-component-authoring-contract';
import { RESTORED_SLIDE_OPERATION } from '@/lib/openmaic/generation/restored-slide-authoring';
import { ARCHIVED_COMPLETE_DISPLAY_SLIDE_PROMPT_VERSION, ARCHIVED_DOMAIN_PROFILE_SLIDE_PROMPT_VERSION, ARCHIVED_INTERNED_SOURCE_SLIDE_PROMPT_VERSION, ARCHIVED_REFERENCE_SLIDE_PROMPT_VERSION, ARCHIVED_VISUAL_PLAN_SLIDE_PROMPT_VERSION, RESTORED_SLIDE_PROMPT_VERSION } from '@/lib/openmaic/generation/restored-slide-prompt';
import { prepareRestoredSlidePrompt } from '@/lib/openmaic/generation/restored-slide-prompt';

const page: SceneOutline = { id: 'page', type: 'slide', title: '支架撤除', description: '', keyPoints: [], order: 0,
  audience: 'student', generationPurpose: 'knowledge-teaching', teachingBrief: {
    schemaVersion: 1, explanation: '', examples: [], conditions: [], evidence: [], assessmentFocus: '',
    teachingPlan: { purpose: '', priorKnowledge: '', newContent: '', learnerQuestion: '', reasoningSteps: [],
      takeaway: '', visibleContent: [], presentationContent: ['独立解决问题后逐步撤除支架'], narrationFocus: [] },
  } };

describe('PPT-only visual checkpoint identities', () => {
  it('recovers a saved draft after fonts return without relaxing the original content or attachment identity', () => {
    const system = `## ${RESTORED_SLIDE_OPERATION}`;
    const catalog = 'Optional source provenance catalog (not immutable display slots): [{"id":"fact","text":"保留原文"}]';
    const measured = 'Optional source text measurement examples: [{"contentRef":"fact","width":480,"height":92,"fontSize":24}]';
    const protectedUnits = 'Protected teaching-material units (each requires one complete alternative): [{"id":"unit"}]';
    const original = [catalog, protectedUnits].join('\n');
    const current = [catalog, measured, protectedUnits].join('\n');
    const attachments = [{ id: 'figure', src: '/source.png' }];
    const oldKey = slideVisualRequestFingerprint('page-source', system, original, attachments);
    const restore = (prompt: string, images = attachments) =>
      previousSlideVisualRequestFingerprints(page, 'page-source', system, prompt, images);
    expect(restore(current)).toEqual([oldKey]);
    expect(restore(current, [])).not.toContain(oldKey);
    expect(restore(current.replace('保留原文', '新的原文'))).not.toContain(oldKey);
    expect(restore(current.replace(protectedUnits, ''))).not.toContain(oldKey);
    expect(restore(current.replace('480', 'null'))).toEqual([]);
    expect(restore(current.replace(measured, measured + '\n' + measured))).toEqual([]);
    expect(restore(original)).toEqual([]);
  });
  it('isolates whole-page native14 requests while retaining exact native13 saved identities', () => {
    const outline: SceneOutline = { ...page, displayGroups: [{ kind: 'statement', text: '当前行动改变后续状态。' }] };
    const historical = slideVisualContentFingerprint(outline, 'same-source', 'references-v1', 'v13');
    const current = slideVisualContentFingerprint(outline, 'same-source', 'references-v1', 'v14');
    expect(current).not.toBe(historical);
    expect(historical).toBe(slideVisualContentFingerprint(outline, 'same-source', 'references-v1'));
    expect(current).toBe(fingerprintGenerationValue({ pageInputFingerprint: 'same-source',
      slideVisualStrategyVersion: SLIDE_VISUAL_STRATEGY_VERSION, adoptedDisplayText: 'references-v1',
      nativePromptVersion: RESTORED_SLIDE_PROMPT_VERSION }));
  });
  it('reads the paid native13 host-reserved response by its complete old key without another model call', async () => {
    const outline: SceneOutline = { ...page, visualIntent: { representation: 'native-diagram', observationGoal: '双方共同影响结果',
      diagram: { topology: 'graph', nodes: [{ id: 'a', label: '主体甲' }, { id: 'b', label: '主体乙' }, { id: 'c', label: '共同结果' }],
        edges: [{ from: 'a', to: 'b', label: '相互影响' }, { from: 'b', to: 'a', label: '相互影响' },
          { from: 'a', to: 'c', label: '共同作用' }, { from: 'b', to: 'c', label: '共同作用' }] } } };
    const system = `## ${RESTORED_SLIDE_OPERATION}\n## ${ARCHIVED_VISUAL_PLAN_SLIDE_PROMPT_VERSION}\n## Text Height Lookup Table\nold table\n## Output Format\noriginal schema`;
    const wrap = (height: number) => `original evidence\n5. All TextElement \`height\` values must be selected from the quick reference table in the system prompt\n${restoredComponentAuthoringContract(outline,
      [{ width: 900, height: 200 }, { width: 700, height: height - 40 }, { width: 600, height }, { width: 440, height }],
      false, { left: 510, top: 126, width: 440, height }).user}\noriginal narration`;
    const original = wrap(360), current = wrap(320), images = [{ id: 'adopted-image', src: '/original.png' }];
    const oldRequest = slideVisualRequestFingerprint('source', system, original, images);
    const saved = { schemaVersion: 1 as const, pageKey: outline.id, stage: 'content' as const,
      outlineFingerprint: fingerprintSceneOutline(outline), modelFingerprint: 'model',
      inputFingerprint: fingerprintStageAuthoringInput(outline, 'content', oldRequest),
      source: 'scene-content', complete: true as const, text: 'original paid native response',
      systemCharacters: system.length, promptCharacters: original.length, ...prepareRestoredSlidePrompt(system, original) };
    const before = structuredClone(saved);
    const candidates = (patch: Partial<typeof saved> = {}, source = 'source', sys = system, prompt = current,
      attachments = images, model = 'model', candidate = outline) => previousStoredSlideVisualRequestFingerprints(
      candidate, source, model, sys, prompt, [{ ...saved, ...patch }], attachments);
    expect(candidates()).toEqual([oldRequest]);
    const provider = vi.fn(async () => 'new model response');
    const currentRequest = slideVisualRequestFingerprint('source', system, current, images);
    let restored: string | null = null;
    for (const fingerprint of [currentRequest, ...candidates()]) {
      restored = restoreAuthoringResponse({ outline, stage: 'content', modelFingerprint: 'model',
        inputFingerprint: fingerprintStageAuthoringInput(outline, 'content', fingerprint), checkpoint: saved });
      if (restored !== null) break;
    }
    const result = restored ?? await provider();
    expect(result).toBe(saved.text);
    expect(provider).not.toHaveBeenCalled();
    expect(saved).toEqual(before);
    expect(candidates({}, 'changed-source')).toEqual([]);
    expect(candidates({}, 'source', system + 'changed')).toEqual([]);
    expect(candidates({}, 'source', system, current + 'changed narration')).toEqual([]);
    expect(candidates({}, 'source', system, current, [{ ...images[0]!, src: '/changed.png' }])).toEqual([]);
    expect(candidates({}, 'source', system, current, images, 'changed-model')).toEqual([]);
    expect(candidates({}, 'source', system, current, images, 'model', { ...outline, keyPoints: ['changed teaching scope'] })).toEqual([]);
    expect(candidates({ inputFingerprint: 'unissued-key' })).toEqual([]);
    // Even geometrically valid altered metadata is not an issued request.
    expect(candidates({ prompt: saved.prompt.replace('"left":510,"top":126', '"left":500,"top":126') })).toEqual([]);
    expect(candidates({ prompt: saved.prompt.replace('"left":510,"top":126,"width":440,"height":360',
      '"left":510,"top":126,"width":440,"height":350') })).toEqual([]);
  });

  it('separates native13 unfinished requests while retaining exact native12 content and response guards', () => {
    const outline: SceneOutline = { ...page, displayGroups: [{ kind: 'statement', text: '当前行动改变后续状态。' }] };
    const original = slideVisualContentFingerprint(outline, 'same-source', 'references-v1', 'v12');
    const current = slideVisualContentFingerprint(outline, 'same-source', 'references-v1', 'v13');
    expect(original).toBe(fingerprintGenerationValue({ pageInputFingerprint: 'same-source', slideVisualStrategyVersion: SLIDE_VISUAL_STRATEGY_VERSION,
      adoptedDisplayText: 'references-v1', nativePromptVersion: ARCHIVED_DOMAIN_PROFILE_SLIDE_PROMPT_VERSION }));
    expect(current).not.toBe(original);
    const checkpoint = { schemaVersion: 1 as const, pageKey: outline.id, stage: 'content' as const,
      outlineFingerprint: fingerprintSceneOutline(outline), modelFingerprint: 'original-model', inputFingerprint: original,
      payload: { content: { elements: ['accepted-native12-content'] } } };
    expect(restoreSceneStageCheckpoint({ outline, stage: 'content', modelFingerprint: 'original-model', inputFingerprint: original, checkpoint })).toBe(checkpoint.payload);
    expect(restoreSceneStageCheckpoint({ outline, stage: 'content', modelFingerprint: 'original-model', inputFingerprint: current, checkpoint })).toBeNull();
    const originalSystem = `## ${RESTORED_SLIDE_OPERATION}\n## ${ARCHIVED_DOMAIN_PROFILE_SLIDE_PROMPT_VERSION}`;
    const currentSystem = originalSystem.replace(ARCHIVED_DOMAIN_PROFILE_SLIDE_PROMPT_VERSION, ARCHIVED_VISUAL_PLAN_SLIDE_PROMPT_VERSION);
    const rawFingerprint = fingerprintStageAuthoringInput(outline, 'content', slideVisualRequestFingerprint(original, originalSystem, 'unchanged original sources'));
    const raw = { schemaVersion: 1 as const, pageKey: outline.id, stage: 'content' as const,
      outlineFingerprint: fingerprintSceneOutline(outline), modelFingerprint: 'original-model', inputFingerprint: rawFingerprint,
      source: 'scene-content', text: 'paid native12 response', complete: true as const,
      systemCharacters: originalSystem.length, promptCharacters: 'unchanged original sources'.length };
    expect(restoreAuthoringResponse({ outline, stage: 'content', modelFingerprint: 'original-model', inputFingerprint: rawFingerprint, checkpoint: raw })).toBe(raw.text);
    const newFingerprint = fingerprintStageAuthoringInput(outline, 'content', slideVisualRequestFingerprint(current, currentSystem, 'unchanged original sources'));
    expect(restoreAuthoringResponse({ outline, stage: 'content', modelFingerprint: 'original-model', inputFingerprint: newFingerprint, checkpoint: raw })).toBeNull();
  });

  it('keeps literal identities exact and separates adopted display references only where groups exist', () => {
    const original = fingerprintGenerationValue({ pageInputFingerprint: 'source', slideVisualStrategyVersion: SLIDE_VISUAL_STRATEGY_VERSION });
    expect(slideVisualContentFingerprint(page, 'source')).toBe(original);
    expect(slideVisualContentFingerprint(page, 'source', 'legacy-prose-v1')).toBe(original);
    expect(slideVisualContentFingerprint(page, 'source', 'references-v1')).toBe(original);
    const grouped = { ...page, displayGroups: [{ kind: 'statement', text: '当前行动改变后续状态。' }] } satisfies SceneOutline;
    expect(slideVisualContentFingerprint(grouped, 'source', 'legacy-prose-v1')).toBe(original);
    expect(slideVisualContentFingerprint(grouped, 'source', 'references-v1')).toBe(fingerprintGenerationValue({
      pageInputFingerprint: 'source', slideVisualStrategyVersion: SLIDE_VISUAL_STRATEGY_VERSION,
      adoptedDisplayText: 'references-v1', nativePromptVersion: ARCHIVED_VISUAL_PLAN_SLIDE_PROMPT_VERSION,
    }));
    expect(slideVisualContentFingerprint(grouped, 'source', 'references-v1', 'v8')).toBe(fingerprintGenerationValue({
      pageInputFingerprint: 'source', slideVisualStrategyVersion: SLIDE_VISUAL_STRATEGY_VERSION,
      adoptedDisplayText: 'references-v1', nativePromptVersion: ARCHIVED_REFERENCE_SLIDE_PROMPT_VERSION,
    }));
    expect(slideVisualContentFingerprint(grouped, 'source', 'references-v1', 'v8'))
      .not.toBe(slideVisualContentFingerprint(grouped, 'source', 'references-v1', 'v9'));
    expect(slideVisualContentFingerprint(grouped, 'source', 'references-v1', 'v10')).toBe(fingerprintGenerationValue({
      pageInputFingerprint: 'source', slideVisualStrategyVersion: SLIDE_VISUAL_STRATEGY_VERSION,
      adoptedDisplayText: 'references-v1', nativePromptVersion: ARCHIVED_COMPLETE_DISPLAY_SLIDE_PROMPT_VERSION,
    }));
    expect(slideVisualContentFingerprint(grouped, 'source', 'references-v1', 'v10'))
      .not.toBe(slideVisualContentFingerprint(grouped, 'source', 'references-v1', 'v11'));
    expect(slideVisualContentFingerprint(grouped, 'source', 'references-v1', 'v11')).toBe(fingerprintGenerationValue({
      pageInputFingerprint: 'source', slideVisualStrategyVersion: SLIDE_VISUAL_STRATEGY_VERSION,
      adoptedDisplayText: 'references-v1', nativePromptVersion: ARCHIVED_INTERNED_SOURCE_SLIDE_PROMPT_VERSION,
    }));
    expect(slideVisualContentFingerprint(grouped, 'source', 'references-v1', 'v11'))
      .not.toBe(slideVisualContentFingerprint(grouped, 'source', 'references-v1', 'v12'));
    const briefOnly = { ...page, teachingBrief: { ...page.teachingBrief!, teachingPlan: {
      ...page.teachingBrief!.teachingPlan!, displayGroups: grouped.displayGroups,
    } } };
    expect(slideVisualContentFingerprint(briefOnly, 'source', 'references-v1'))
      .toBe(slideVisualContentFingerprint(grouped, 'source', 'references-v1'));
  });
  it('gives only valid native13 diagram-only empty catalogs their own unfinished identity', () => {
    const original = slideVisualContentFingerprint(page, 'source', 'legacy-prose-v1');
    const outline: SceneOutline = { ...page, displayGroups: [], visualIntent: {
      representation: 'native-diagram', observationGoal: '观察状态判断与行动的关系',
      diagram: { topology: 'graph', nodes: [{ id: 'read', label: '读取当前状态' }, { id: 'check', label: '检查条件' }],
        edges: [{ from: 'read', to: 'check', label: '比较' }] },
    } };
    const current = slideVisualContentFingerprint(outline, 'source', 'references-v1', 'v13');
    expect(current).toBe(fingerprintGenerationValue({ pageInputFingerprint: 'source', slideVisualStrategyVersion: SLIDE_VISUAL_STRATEGY_VERSION,
      adoptedDisplayText: 'references-v1', nativePromptVersion: ARCHIVED_VISUAL_PLAN_SLIDE_PROMPT_VERSION }));
    expect(slideVisualContentFingerprint(outline, 'source', 'references-v1')).toBe(current);
    expect(slideVisualContentFingerprint(outline, 'source', 'references-v1', 'v12')).toBe(original);
    expect(slideVisualContentFingerprint(outline, 'source', 'legacy-prose-v1', 'v13')).toBe(original);
    const undefinedCatalog = { ...outline };
    delete undefinedCatalog.displayGroups;
    expect(slideVisualContentFingerprint(undefinedCatalog, 'source', 'references-v1', 'v13')).toBe(original);
    expect(slideVisualContentFingerprint({ ...outline, visualIntent: undefined }, 'source', 'references-v1', 'v13')).toBe(original);
    const invalid = { ...outline, visualIntent: { ...outline.visualIntent!, diagram: { ...outline.visualIntent!.diagram!, nodes: [] } } };
    expect(slideVisualContentFingerprint(invalid, 'source', 'references-v1', 'v13')).toBe(original);
    const briefCatalog: SceneOutline = { ...undefinedCatalog, teachingBrief: { ...page.teachingBrief!, teachingPlan: {
      ...page.teachingBrief!.teachingPlan!, displayGroups: [],
    } } };
    expect(slideVisualContentFingerprint(briefCatalog, 'source', 'references-v1', 'v13')).toBe(current);
  });
  it('versions only compiled relationship content while replaying the exact pre-alternative paid response', () => {
    const outline: SceneOutline = { ...page, visualIntent: { representation: 'native-diagram', observationGoal: '保留顺序',
      diagram: { topology: 'graph', nodes: [{ id: 'a', label: '观察' }, { id: 'b', label: '结论' }], edges: [{ from: 'a', to: 'b' }] } } };
    const authoring = slideVisualContentFingerprint(outline, 'page-source');
    expect(relationshipLayoutContentFingerprint(outline, authoring)).not.toBe(authoring);
    expect(relationshipLayoutContentFingerprint(page, authoring)).toBe(authoring);
    const system = `native source\n## ${RESTORED_SLIDE_OPERATION}`;
    const oldPrompt = `source\n${restoredComponentAuthoringContract(outline, [], true).user}\nunchanged narration`;
    const currentPrompt = `source\n${restoredComponentAuthoringContract(outline, []).user}\nunchanged narration`;
    const request = slideVisualRequestFingerprint(authoring, system, oldPrompt);
    const saved = { pageKey: outline.id, stage: 'content' as const, outlineFingerprint: fingerprintSceneOutline(outline),
      modelFingerprint: 'model', inputFingerprint: fingerprintStageAuthoringInput(outline, 'content', request),
      source: 'scene-content', system, prompt: oldPrompt, complete: true as const };
    expect(previousStoredSlideVisualRequestFingerprints(outline, authoring, 'model', system, currentPrompt, [saved])).toEqual([request]);
    expect(previousStoredSlideVisualRequestFingerprints(outline, authoring, 'other-model', system, currentPrompt, [saved])).toEqual([]);
  });
  it('replays a stored complete empty-allocation graph contract only with every original request guard intact', () => {
    const outline: SceneOutline = { ...page, visualIntent: { representation: 'native-diagram', observationGoal: '真实分支',
      diagram: { topology: 'graph', nodes: [{ id: 'a', label: '检查分母' }, { id: 'b', label: '计算' }], edges: [{ from: 'a', to: 'b' }] } } };
    const system = `original native system\n## ${RESTORED_SLIDE_OPERATION}`;
    const wrap = (choices: Array<{ width: number; height: number }>) => `complete original source\n${restoredComponentAuthoringContract(outline, choices).user}\nexact saved manuscript`;
    const original = wrap([]), current = wrap([{ width: 880, height: 250 }]);
    const images = [{ id: 'source-image', src: '/same.png' }];
    const oldRequest = slideVisualRequestFingerprint('source', system, original, images);
    const metadata = { pageKey: outline.id, stage: 'content' as const, outlineFingerprint: fingerprintSceneOutline(outline),
      modelFingerprint: 'model', inputFingerprint: fingerprintStageAuthoringInput(outline, 'content', oldRequest),
      source: 'scene-content', system, prompt: original, complete: true as const };
    expect(previousSlideVisualRequestFingerprints(outline, 'source', system, current, images)).toEqual([]);
    expect(previousStoredSlideVisualRequestFingerprints(outline, 'source', 'model', system, current, [], images)).toEqual([]);
    expect(previousStoredSlideVisualRequestFingerprints(outline, 'source', 'model', system, current, [metadata], images)).toEqual([oldRequest]);
    for (const changed of [
      previousStoredSlideVisualRequestFingerprints(outline, 'changed-source', 'model', system, current, [metadata], images),
      previousStoredSlideVisualRequestFingerprints(outline, 'source', 'changed-model', system, current, [metadata], images),
      previousStoredSlideVisualRequestFingerprints(outline, 'source', 'model', system + 'changed', current, [metadata], images),
      previousStoredSlideVisualRequestFingerprints(outline, 'source', 'model', system, current + 'changed manuscript', [metadata], images),
      previousStoredSlideVisualRequestFingerprints(outline, 'source', 'model', system, current, [metadata], [{ ...images[0]!, src: '/changed.png' }]),
      previousStoredSlideVisualRequestFingerprints(outline, 'source', 'model', system, current, [{ ...metadata, inputFingerprint: 'unissued-key' }], images),
    ]) expect(changed).toEqual([]);
  });
  it('matches actual prepared provider metadata against the original unprepared request identity', () => {
    const outline: SceneOutline = { ...page, visualIntent: { representation: 'native-diagram', observationGoal: '状态关系',
      diagram: { topology: 'graph', nodes: [{ id: 'a', label: '读取状态' }, { id: 'b', label: '判断状态' }], edges: [{ from: 'a', to: 'b' }] } } };
    const system = `## ${RESTORED_SLIDE_OPERATION}\n## ${ARCHIVED_VISUAL_PLAN_SLIDE_PROMPT_VERSION}\n## Text Height Lookup Table\nold height table\n## Output Format\noriginal schema`;
    const wrap = (height: number) => `complete source\n5. All TextElement \`height\` values must be selected from the quick reference table in the system prompt\n${restoredComponentAuthoringContract(outline, [{ width: 900, height }]).user}\nfull manuscript`;
    const oldPrompt = wrap(240), current = wrap(160), provider = prepareRestoredSlidePrompt(system, oldPrompt);
    expect(provider.system).not.toBe(system); expect(provider.prompt).not.toBe(oldPrompt);
    const oldRequest = slideVisualRequestFingerprint('source', system, oldPrompt);
    const saved = { pageKey: outline.id, stage: 'content' as const, outlineFingerprint: fingerprintSceneOutline(outline),
      modelFingerprint: 'model', inputFingerprint: fingerprintStageAuthoringInput(outline, 'content', oldRequest),
      source: 'scene-content', ...provider, complete: true as const };
    expect(previousStoredSlideVisualRequestFingerprints(outline, 'source', 'model', system, current, [saved])).toEqual([oldRequest]);
    const normalizedKey = fingerprintStageAuthoringInput(outline, 'content', slideVisualRequestFingerprint('source', provider.system, provider.prompt));
    expect(normalizedKey).not.toBe(saved.inputFingerprint);
    expect(previousStoredSlideVisualRequestFingerprints(outline, 'source', 'model', system, current,
      [{ ...saved, inputFingerprint: normalizedKey }])).toEqual([]);
    expect(previousStoredSlideVisualRequestFingerprints(outline, 'source', 'model', system, current,
      [{ ...saved, prompt: saved.prompt + 'changed source' }])).toEqual([]);
  });
  it('reads the exact stored larger-rectangle request without relaxing model, source, images or other instructions', () => {
    const outline: SceneOutline = { ...page, visualIntent: { representation: 'native-diagram', observationGoal: '状态关系',
      diagram: { topology: 'graph', nodes: [{ id: 'a', label: '读取状态' }, { id: 'b', label: '判断状态' }], edges: [{ from: 'a', to: 'b' }] } } };
    const system = `original native system\n## ${RESTORED_SLIDE_OPERATION}`;
    const wrap = (choices: Array<{ width: number; height: number }>) => `all original source\n${restoredComponentAuthoringContract(outline, choices).user}\nexact adopted manuscript`;
    const original = wrap([{ width: 900, height: 240 }, { width: 700, height: 240 }, { width: 600, height: 280 }]);
    const current = wrap([{ width: 900, height: 160 }, { width: 700, height: 160 }, { width: 600, height: 200 }, { width: 440, height: 280 }]);
    const images = [{ id: 'actual-source', src: '/source.png' }];
    const oldRequest = slideVisualRequestFingerprint('source', system, original, images);
    const metadata = { pageKey: outline.id, stage: 'content' as const, outlineFingerprint: fingerprintSceneOutline(outline),
      modelFingerprint: 'model', inputFingerprint: fingerprintStageAuthoringInput(outline, 'content', oldRequest),
      source: 'slide-visual-native', system, prompt: original, complete: true as const };
    const before = structuredClone(metadata);
    const candidates = (patch: Partial<typeof metadata> = {}, source = 'source', img = images, model = 'model', prompt = current, sys = system, page = outline) =>
      previousStoredSlideVisualRequestFingerprints(page, source, model, sys, prompt, [{ ...metadata, ...patch }], img);
    expect(candidates()).toEqual([oldRequest]);
    expect(metadata).toEqual(before);
    expect(candidates({}, 'changed-source')).toEqual([]);
    expect(candidates({}, 'source', [{ ...images[0]!, src: '/changed.png' }])).toEqual([]);
    expect(candidates({}, 'source', images, 'changed-model')).toEqual([]);
    expect(candidates({}, 'source', images, 'model', current + 'changed narration')).toEqual([]);
    expect(candidates({}, 'source', images, 'model', current, system + 'changed system')).toEqual([]);
    expect(candidates({}, 'source', images, 'model', current, system, { ...outline, keyPoints: ['changed responsibility'] })).toEqual([]);
    for (const patch of [{ pageKey: 'another-page' }, { modelFingerprint: 'another-model' }, { outlineFingerprint: 'another-source' },
      { inputFingerprint: 'another-request' }, { source: 'scene-actions' }, { prompt: original + 'changed body' }]) expect(candidates(patch)).toEqual([]);
    expect(candidates({ source: 'scene-content' })).toEqual([oldRequest]);
    const ignored = Array.from({ length: 16 }, () => ({ ...metadata, inputFingerprint: 'no-match' }));
    expect(previousStoredSlideVisualRequestFingerprints(outline, 'source', 'model', system, current, [...ignored, metadata], images)).toEqual([]);
  });
  it('replays an exact historical feasible prefix under its original response identity', () => {
    const outline: SceneOutline = { ...page, visualIntent: { representation: 'native-diagram', observationGoal: '状态关系',
      diagram: { topology: 'graph', nodes: [{ id: 'a', label: '读取状态' }, { id: 'b', label: '判断状态' }], edges: [{ from: 'a', to: 'b' }] } } };
    const system = `original native system\n## ${RESTORED_SLIDE_OPERATION}`;
    const wrap = (choices: Array<{ width: number; height: number }>) => `all original source\n${restoredComponentAuthoringContract(outline, choices).user}\nexact adopted manuscript`;
    const original = wrap([{ width: 900, height: 360 }]);
    const current = wrap([{ width: 900, height: 360 }, { width: 700, height: 360 }, { width: 600, height: 360 }]);
    const images = [{ id: 'actual-source', src: '/source.png' }];
    const oldFingerprint = slideVisualRequestFingerprint('source', system, original, images);
    const checkpoint = { schemaVersion: 1 as const, pageKey: outline.id, stage: 'content' as const,
      outlineFingerprint: fingerprintSceneOutline(outline), modelFingerprint: 'model',
      inputFingerprint: fingerprintStageAuthoringInput(outline, 'content', oldFingerprint),
      source: 'scene-content', text: 'complete original native response', complete: true, systemCharacters: system.length, promptCharacters: original.length };
    const before = structuredClone(checkpoint);
    const restore = (candidate: SceneOutline, source: string, sys: string, prompt: string, img = images, model = 'model') =>
      previousSlideVisualRequestFingerprints(candidate, source, sys, prompt, img).map(fingerprint =>
        restoreAuthoringResponse({ outline: candidate, stage: 'content', modelFingerprint: model,
          inputFingerprint: fingerprintStageAuthoringInput(candidate, 'content', fingerprint), checkpoint })).filter(Boolean);
    expect(restore(outline, 'source', system, current)).toEqual(['complete original native response']);
    expect(checkpoint).toEqual(before);
    expect(checkpoint.inputFingerprint).not.toBe(fingerprintStageAuthoringInput(outline, 'content', slideVisualRequestFingerprint('source', system, current, images)));
    expect(restore(outline, 'changed source', system, current)).toEqual([]);
    expect(restore(outline, 'source', system + 'changed', current)).toEqual([]);
    expect(restore(outline, 'source', system, current + 'changed manuscript')).toEqual([]);
    expect(restore(outline, 'source', system, current, images, 'changed model')).toEqual([]);
    expect(restore(outline, 'source', system, current, [{ ...images[0]!, src: '/changed.png' }])).toEqual([]);
    expect(restore({ ...outline, keyPoints: ['changed scope'] }, 'source', system, current)).toEqual([]);
    expect(restore(outline, 'source', system, wrap([{ width: 800, height: 360 }, { width: 700, height: 360 }]))).toEqual([]);
  });
  it('isolates optimized unfinished requests while keeping accepted content identity stable', () => {
    const contentInput = slideVisualContentFingerprint(page, 'unchanged-source');
    const legacy = `native instructions\n## ${RESTORED_SLIDE_OPERATION}`;
    const optimized = `${legacy}\n## ${ARCHIVED_VISUAL_PLAN_SLIDE_PROMPT_VERSION}`;
    expect(slideVisualRequestFingerprint(contentInput, optimized, 'same-source-and-narration'))
      .not.toBe(slideVisualRequestFingerprint(contentInput, legacy, 'same-source-and-narration'));
    expect(slideVisualContentFingerprint(page, 'unchanged-source')).toBe(contentInput);
  });
  it.each([
    ['mislabeled sequence', { topology: 'sequence' as const,
      nodes: [{ id: 'wet', label: '湿布' }, { id: 'dry', label: '变干' }, { id: 'vapor', label: '水蒸气' }],
      edges: [{ from: 'wet', to: 'dry', label: '观察' }, { from: 'wet', to: 'vapor', label: '解释' }] }],
    ['converging branch', { topology: 'branch' as const,
      nodes: [{ id: 'top', label: '物体上端' }, { id: 'bottom', label: '物体下端' }, { id: 'hole', label: '小孔' },
        { id: 'screen-bottom', label: '屏的下部' }, { id: 'screen-top', label: '屏的上部' }],
      edges: [{ from: 'top', to: 'hole' }, { from: 'bottom', to: 'hole' },
        { from: 'hole', to: 'screen-bottom' }, { from: 'hole', to: 'screen-top' }] }],
  ])('replays only the exact old unmeasurable %s request while retaining every source and model guard', (_name, diagram) => {
    const outline: SceneOutline = { ...page, visualIntent: { representation: 'native-diagram', observationGoal: '两条真实关系', diagram } };
    const system = `native instructions\n## ${RESTORED_SLIDE_OPERATION}`;
    const wrap = (advice: string) => `unchanged original sources\n${advice}\nunchanged adopted narration`;
    const previous = wrap(restoredComponentAuthoringContract(outline).user);
    const current = wrap(restoredComponentAuthoringContract(outline, [{ width: 590, height: 250 }]).user);
    const images = [{ id: 'original-figure', src: '/unchanged-image' }];
    const savedRequest = slideVisualRequestFingerprint('source-context', system, previous, images);
    expect(slideVisualRequestFingerprint('source-context', system, current, images)).not.toBe(savedRequest);
    expect(previousSlideVisualRequestFingerprints(outline, 'source-context', system, current, images)).toEqual([savedRequest]);
    const saved = { schemaVersion: 1 as const, pageKey: outline.id, stage: 'content' as const,
      outlineFingerprint: fingerprintSceneOutline(outline), modelFingerprint: 'original-model',
      inputFingerprint: fingerprintStageAuthoringInput(outline, 'content', savedRequest),
      source: 'scene-content', text: 'original raw', complete: true, systemCharacters: system.length, promptCharacters: previous.length };
    const restore = (candidate: SceneOutline, content: string, sys: string, prompt: string,
      attachments = images, modelFingerprint = 'original-model') => previousSlideVisualRequestFingerprints(candidate, content, sys, prompt, attachments)
      .map((fingerprint) => restoreAuthoringResponse({ outline: candidate, stage: 'content', modelFingerprint,
        inputFingerprint: fingerprintStageAuthoringInput(candidate, 'content', fingerprint), checkpoint: saved })).filter(Boolean);
    expect(restore(outline, 'source-context', system, current)).toEqual(['original raw']);
    expect(restore(outline, 'changed-context', system, current)).toEqual([]);
    expect(restore(outline, 'source-context', system + 'changed policy', current)).toEqual([]);
    expect(restore(outline, 'source-context', system, current + 'changed narration')).toEqual([]);
    expect(restore(outline, 'source-context', system, current, [{ ...images[0]!, src: '/changed-image' }])).toEqual([]);
    expect(restore(outline, 'source-context', system, current, images, 'changed-model')).toEqual([]);
    expect(restore({ ...outline, keyPoints: ['changed teaching scope'] }, 'source-context', system, current)).toEqual([]);
    expect(previousSlideVisualRequestFingerprints(outline, 'source-context', 'legacy protocol', current)).toEqual([]);
    expect(previousSlideVisualRequestFingerprints(outline, 'source-context', system, previous)).toEqual([]);
  });
  it('changes only the unfinished content identity and keeps original outlines usable for narration', () => {
    const saved = structuredClone(page);
    const visual = slideVisualContentFingerprint(page, 'original-input');
    expect(visual).not.toBe('original-input');
    expect(page).toEqual(saved);
    expect(restoreSceneStageCheckpoint({ outline: page, stage: 'narration', modelFingerprint: 'model',
      inputFingerprint: 'original-input', checkpoint: { schemaVersion: 1, pageKey: page.id, stage: 'narration',
        outlineFingerprint: fingerprintSceneOutline(page), modelFingerprint: 'model', inputFingerprint: 'original-input',
        payload: { teachingNarration: ['完整讲稿'] } } })).toEqual({ teachingNarration: ['完整讲稿'] });
  });
  it('versions restored native PPT authoring independently of the saved display-item contract', () => {
    const restored = { ...page, teachingBrief: undefined };
    expect(slideVisualContentFingerprint(restored, 'adopted-source')).toBe(fingerprintGenerationValue({
      pageInputFingerprint: 'adopted-source', slideVisualStrategyVersion: SLIDE_VISUAL_STRATEGY_VERSION,
    }));
    expect(previousSlideVisualContentFingerprints(restored, 'adopted-source')).toEqual([]);
    expect(slideVisualContentFingerprint(restored, 'changed-source')).not.toBe(slideVisualContentFingerprint(restored, 'adopted-source'));
  });
  it('keeps completed page content, speech and media under the unchanged page identity on ordinary resume', () => {
    const speech = { id: 'saved-speech', type: 'speech' as const, text: '完整且连贯的授课讲稿。', audioUrl: '/saved.wav' };
    const scene = { id: 'saved-scene', type: 'slide' as const, title: page.title, stageId: 'old-stage', order: 0,
      content: { type: 'slide' as const, canvas: { id: 'saved-canvas', viewportSize: 1000, viewportRatio: 0.5625,
        theme: { backgroundColor: '#fff', themeColors: ['#2563eb'], fontColor: '#333', fontName: 'Arial' },
        elements: [{ id: 'saved-image', type: 'image' as const,
        src: '/saved-textbook.png', left: 50, top: 50, width: 300, height: 300, rotate: 0, fixedRatio: true }] } },
      actions: [speech], createdAt: 1, updatedAt: 1 };
    const saved = { pageKey: page.id, outlineFingerprint: fingerprintSceneOutline(page),
      modelFingerprint: 'model', inputFingerprint: 'original-input', scene };
    const restored = restoreSceneCheckpoint(page, saved, 'current-stage', 'model', 'original-input');
    expect(slideVisualContentFingerprint(page, 'original-input')).not.toBe('original-input');
    expect(restored?.content).toEqual(scene.content);
    expect(restored?.actions).toEqual([speech]);
    expect(restoreSceneCheckpoint(page, saved, 'current-stage', 'model', 'different-request')).toBeNull();
  });
  it('never replays another source catalog or a legacy native response as the single visual draft', () => {
    const projection = slideVisualRequestFingerprint('content', SLIDE_VISUAL_PROJECTION_OPERATION, 'source');
    const legacy = slideVisualRequestFingerprint('content', 'native components', 'source');
    const nativeLecture = slideVisualRequestFingerprint('content', NATIVE_LECTURE_OPERATION, 'source');
    expect(nativeLecture).not.toBe(projection);
    expect(nativeLecture).not.toBe(legacy);
    expect(projection).not.toBe(legacy);
    expect(projection).not.toBe(slideVisualRequestFingerprint('content', SLIDE_VISUAL_PROJECTION_OPERATION, 'changed adopted sources'));
    expect(projection).toBe(slideVisualRequestFingerprint('content', SLIDE_VISUAL_PROJECTION_OPERATION, 'source'));
  });
  it('reconstructs the previous completed visual-stage key without sharing raw response identity', () => {
    const legacy = legacySlideVisualContentFingerprint(page, 'original-input');
    expect(legacy).toBe(fingerprintGenerationValue({ pageInputFingerprint: 'original-input',
      slideVisualLayoutVersion: SLIDE_VISUAL_LAYOUT_VERSION }));
    const current = slideVisualContentFingerprint(page, 'original-input');
    expect(current).not.toBe(legacy);
    expect(slideVisualRequestFingerprint(current, SLIDE_VISUAL_PROJECTION_OPERATION, 'source'))
      .not.toBe(slideVisualRequestFingerprint(legacy, SLIDE_VISUAL_PROJECTION_OPERATION, 'source'));
  });
  it('isolates changed vision attachments even when the source catalog and text prompt stay the same', () => {
    const identity = (images?: readonly { id: string; src: string }[]) => slideVisualRequestFingerprint('same-content',
      NATIVE_LECTURE_OPERATION, 'same-prompt', images);
    const image = (src: string) => [{ id: 'image-1', src }];
    expect(identity()).toBe(identity([]));
    expect(identity(image('data:image/png;base64,original'))).toBe(identity(image('data:image/png;base64,original')));
    expect(identity(image('data:image/png;base64,original'))).not.toBe(identity(image('data:image/png;base64,replaced')));
    expect(identity([{ id: 'first', src: 'a' }, { id: 'second', src: 'b' }]))
      .not.toBe(identity([{ id: 'second', src: 'b' }, { id: 'first', src: 'a' }]));
    expect(identity(image('data:image/png;base64,original'))).not.toBe(identity());
  });
  it('retains the prior v2 completed authoring identity while isolating the new exact request', () => {
    const previous = previousSlideVisualContentFingerprints(page, 'same-source-input');
    expect(previous).toEqual([fingerprintGenerationValue({ pageInputFingerprint: 'same-source-input',
      slideVisualLayoutVersion: SLIDE_VISUAL_LAYOUT_VERSION,
      slideVisualAuthoringVersion: SLIDE_VISUAL_AUTHORING_VERSION }),
    fingerprintGenerationValue({ pageInputFingerprint: 'same-source-input',
      slideVisualLayoutVersion: SLIDE_VISUAL_LAYOUT_VERSION,
      slideVisualAuthoringVersion: 'ppt-visual-authoring-v10-sentence-and-process-design' }),
    fingerprintGenerationValue({ pageInputFingerprint: 'same-source-input',
      slideVisualLayoutVersion: SLIDE_VISUAL_LAYOUT_VERSION,
      slideVisualAuthoringVersion: 'ppt-visual-authoring-v5-unique-bound-goals-and-facts-only-cases' }),
    fingerprintGenerationValue({ pageInputFingerprint: 'same-source-input',
      slideVisualLayoutVersion: SLIDE_VISUAL_LAYOUT_VERSION,
      slideVisualAuthoringVersion: 'ppt-visual-authoring-v4-complete-case-elements-and-canonical-basis' }),
    fingerprintGenerationValue({ pageInputFingerprint: 'same-source-input',
      slideVisualLayoutVersion: SLIDE_VISUAL_LAYOUT_VERSION,
      slideVisualAuthoringVersion: 'ppt-visual-authoring-v3-owned-explanation-and-claim-correspondences' }),
    fingerprintGenerationValue({ pageInputFingerprint: 'same-source-input',
      slideVisualLayoutVersion: SLIDE_VISUAL_LAYOUT_VERSION,
      slideVisualAuthoringVersion: 'ppt-visual-authoring-v2-mapping-and-optional-emphasis' }),
    legacySlideVisualContentFingerprint(page, 'same-source-input'),
    fingerprintGenerationValue({ pageInputFingerprint: 'same-source-input', nativeLectureAuthoringVersion: NATIVE_LECTURE_AUTHORING_VERSION }),
    fingerprintGenerationValue({ pageInputFingerprint: 'same-source-input', nativeLectureAuthoringVersion: 'native-lecture-composition-v4-source-fact-sets-and-measured-paragraphs' }),
    fingerprintGenerationValue({ pageInputFingerprint: 'same-source-input', nativeLectureAuthoringVersion: 'native-lecture-composition-v1' })]);
    const current = slideVisualContentFingerprint(page, 'same-source-input');
    expect(previous).not.toContain(current);
    for (const fingerprint of previous) expect(slideVisualRequestFingerprint(fingerprint, SLIDE_VISUAL_PROJECTION_OPERATION, 'same-draft'))
      .not.toBe(slideVisualRequestFingerprint(current, SLIDE_VISUAL_PROJECTION_OPERATION, 'same-draft'));
    expect(previousSlideVisualContentFingerprints(page, 'changed-source-input')).not.toEqual(previous);
  });
  it('reuses a source-valid completed native v1 page without replaying its old raw response', () => {
    const old = fingerprintGenerationValue({ pageInputFingerprint: 'same-source',
      nativeLectureAuthoringVersion: 'native-lecture-composition-v1' });
    const current = slideVisualContentFingerprint(page, 'same-source');
    expect(previousSlideVisualContentFingerprints(page, 'same-source')).toContain(old);
    expect(current).not.toBe(old);
    expect(slideVisualRequestFingerprint(old, NATIVE_LECTURE_OPERATION, 'old hierarchy-free request'))
      .not.toBe(slideVisualRequestFingerprint(current, NATIVE_LECTURE_OPERATION, 'source membership contract'));
    expect(previousSlideVisualContentFingerprints(page, 'changed-source')).not.toContain(old);
  });
  it.each([NATIVE_LECTURE_AUTHORING_VERSION,
    'native-lecture-composition-v4-source-fact-sets-and-measured-paragraphs'])('restores completed %s content under exact guards while rejecting its raw response for restored authoring', (nativeLectureAuthoringVersion) => {
    const previous = fingerprintGenerationValue({ pageInputFingerprint: 'same-source',
      nativeLectureAuthoringVersion });
    const current = slideVisualContentFingerprint(page, 'same-source');
    expect(previousSlideVisualContentFingerprints(page, 'same-source')).toContain(previous);
    expect(previousSlideVisualContentFingerprints(page, 'changed-source')).not.toContain(previous);
    const checkpoint = { schemaVersion: 1 as const, pageKey: page.id, stage: 'content' as const,
      outlineFingerprint: fingerprintSceneOutline(page), modelFingerprint: 'original-model',
      inputFingerprint: previous, payload: { content: { elements: ['accepted-native-elements'] } } };
    expect(restoreSceneStageCheckpoint({ outline: page, stage: 'content', modelFingerprint: 'original-model',
      inputFingerprint: previous, checkpoint })).toBe(checkpoint.payload);
    expect(restoreSceneStageCheckpoint({ outline: page, stage: 'content', modelFingerprint: 'changed-model',
      inputFingerprint: previous, checkpoint })).toBeNull();
    expect(restoreSceneStageCheckpoint({ outline: { ...page, keyPoints: ['changed source responsibility'] }, stage: 'content',
      modelFingerprint: 'original-model', inputFingerprint: previous, checkpoint })).toBeNull();

    const oldRequest = fingerprintStageAuthoringInput(page, 'content', slideVisualRequestFingerprint(previous,
      NATIVE_LECTURE_OPERATION, 'same exact prompt'));
    const currentRequest = fingerprintStageAuthoringInput(page, 'content', slideVisualRequestFingerprint(current,
      NATIVE_LECTURE_OPERATION, 'same exact prompt'));
    const raw = { ...checkpoint, contractVersion: 'course-first-pass-v1', inputFingerprint: oldRequest,
      source: 'scene-content', text: 'saved display-items raw response', complete: true, systemCharacters: 1, promptCharacters: 1 };
    expect(restoreAuthoringResponse({ outline: page, stage: 'content', modelFingerprint: 'original-model',
      inputFingerprint: oldRequest, checkpoint: raw })).toBe(raw.text);
    expect(restoreAuthoringResponse({ outline: page, stage: 'content', modelFingerprint: 'original-model',
      inputFingerprint: currentRequest, checkpoint: raw })).toBeNull();
    // The old interrupted stream is also ignored for the new request rather
    // than blocking it as though it were this restored authoring operation.
    expect(restoreAuthoringResponse({ outline: page, stage: 'content', modelFingerprint: 'original-model',
      inputFingerprint: currentRequest, checkpoint: { ...raw, complete: false } })).toBeNull();
  });
  it.each([{ ...page, audience: 'teacher' as const }, { ...page, type: 'quiz' as const }])('retains the existing content protocol for non-PPT paths', (outline) => {
    expect(slideVisualContentFingerprint(outline, 'existing')).toBe('existing');
    expect(legacySlideVisualContentFingerprint(outline, 'existing')).toBe('existing');
  });
  it.each([{ ...page, visualIntent: { representation: 'native-chart' as const, observationGoal: '观察定量变化' } },
    { ...page, mediaGenerations: [{ type: 'video' as const, elementId: 'video', prompt: '视频' }] }])('versions native chart and video PPT authoring without adopting legacy projection responses', (outline) => {
    expect(slideVisualContentFingerprint(outline, 'existing')).not.toBe('existing');
    expect(previousSlideVisualContentFingerprints(outline, 'existing')).toEqual([fingerprintGenerationValue({
      pageInputFingerprint: 'existing', nativeLectureAuthoringVersion: NATIVE_LECTURE_AUTHORING_VERSION,
    }), fingerprintGenerationValue({
      pageInputFingerprint: 'existing', nativeLectureAuthoringVersion: 'native-lecture-composition-v4-source-fact-sets-and-measured-paragraphs',
    }), fingerprintGenerationValue({
      pageInputFingerprint: 'existing', nativeLectureAuthoringVersion: 'native-lecture-composition-v1',
    })]);
    expect(legacySlideVisualContentFingerprint(outline, 'existing')).toBe('existing');
  });
});
