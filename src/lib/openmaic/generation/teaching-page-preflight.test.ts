import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SceneOutline } from '../types/generation';
const mocks = vi.hoisted(() => ({ measure: vi.fn(), replan: vi.fn() }));
vi.mock('./semantic-page-capacity', () => ({ evaluateSemanticPageCapacity: mocks.measure }));
vi.mock('./section-capacity-replanner', () => ({ replanMeasuredTeachingSection: mocks.replan }));
import { prepareTeachingPageCapacity } from './teaching-page-preflight';
import { OBSERVATION_LED_LECTURE_TYPOGRAPHY } from './slide-presentation-typography';
const page: SceneOutline = { id: 'p', order: 0, type: 'slide', title: '概念', description: '解释概念',
  keyPoints: ['完整定义'], generationPurpose: 'knowledge-teaching', lectureSectionId: 's' };
const assessment = (outlineId: string, decision = 'fits') => ({ outlineId, decision, reason: decision });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.measure.mockImplementation(async (outline: SceneOutline) => assessment(outline.id));
  mocks.replan.mockResolvedValue({ status: 'infeasible' });
});
describe('shared pre-confirmation and production capacity preflight', () => {
  it('passes runtime typography only to eligible native pages and leaves locked and completed contracts unchanged', async () => {
    const locked = { ...page, id: 'locked', order: 1 }, completed = { ...page, id: 'completed', order: 2 };
    const sources = [page, locked, completed], original = structuredClone(sources);
    const result = await prepareTeachingPageCapacity(sources, { nativeLectureAuthoring: true,
      referenceLectureTypography: OBSERVATION_LED_LECTURE_TYPOGRAPHY,
      lockedOutlineIds: [locked.id], completedOutlineIds: [completed.id] });
    expect(mocks.measure.mock.calls.map(call => call[0].id)).toEqual([page.id, locked.id]);
    const options = mocks.measure.mock.calls[0][1];
    expect(options.referenceLectureTypography).toBe(OBSERVATION_LED_LECTURE_TYPOGRAPHY);
    expect(options.useReferenceLectureTypography(page)).toBe(true);
    expect(options.useReferenceLectureTypography(locked)).toBe(false);
    expect(result.outlines).toEqual(original);
    expect(sources).toEqual(original);
    expect(mocks.replan).not.toHaveBeenCalled();
  });
  const jointPage = (): SceneOutline => ({ ...page, teachingBrief: {
    schemaVersion: 1, pptPlanningVersion: 'joint-native-pages-4615-v1',
    explanation: '', examples: [], conditions: [], evidence: [], assessmentFocus: '',
  } });
  it.each(['page-overflow', 'section-overload', 'measurement-unavailable'])('records joint-plan %s without redistributing its pages', async (decision) => {
    const source = jointPage(), saved = structuredClone(source);
    mocks.measure.mockResolvedValue(assessment(source.id, decision));
    const result = await prepareTeachingPageCapacity([source]);
    expect(result).toMatchObject({ outlines: [saved], changed: false,
      assessments: [assessment(source.id, decision)], diagnostics: [expect.stringContaining(decision)] });
    expect(result.outlines[0]).toBe(source);
    expect(mocks.measure).toHaveBeenCalledOnce();
    expect(mocks.replan).not.toHaveBeenCalled();
  });
  it('does not let a legacy neighbour redistribute a joint page during recovery', async () => {
    const adopted = jointPage(), legacy = { ...page, id: 'legacy', order: 1 };
    mocks.measure.mockImplementation(async (outline: SceneOutline) => assessment(outline.id, outline.id === 'legacy' ? 'page-overflow' : 'fits'));
    const result = await prepareTeachingPageCapacity([adopted, legacy]);
    expect(result.outlines).toEqual([adopted, legacy]);
    expect(result.changed).toBe(false);
    expect(result.diagnostics).toEqual([expect.stringContaining('legacy')]);
    expect(mocks.replan).not.toHaveBeenCalled();
  });
  it('keeps completed joint pages exempt from remeasurement', async () => {
    const source = jointPage();
    expect(await prepareTeachingPageCapacity([source], { completedOutlineIds: [source.id] }))
      .toEqual({ outlines: [source], assessments: [], changed: false, diagnostics: [] });
    expect(mocks.measure).not.toHaveBeenCalled();
    expect(mocks.replan).not.toHaveBeenCalled();
  });
  it('excludes animation surfaces without claiming completed or feasible PPT content', async () => {
    const animation = { ...page, id: 'animation', targetDurationSec: 40, knowledgePointIds: ['mechanism'] };
    const ppt = { ...page, order: 1, targetDurationSec: 30, knowledgePointIds: ['definition'] };
    mocks.measure.mockResolvedValue(assessment(ppt.id, 'page-overflow'));
    const result = await prepareTeachingPageCapacity([animation, ppt], { nonPptOutlineIds: [animation.id] });
    expect(result.outlines).toEqual([animation, ppt]);
    expect(result.assessments).toEqual([assessment(ppt.id, 'page-overflow')]);
    expect(result.changed).toBe(false);
    expect(mocks.measure.mock.calls.map(([outline]) => outline.id)).toEqual([ppt.id]);
    expect(mocks.replan).not.toHaveBeenCalled();
  });
  it('measures and verifies a deterministic split before returning the reviewable plan', async () => {
    mocks.measure.mockResolvedValueOnce(assessment('p', 'page-overflow'));
    const source: SceneOutline = { ...page, targetDurationSec: 60, knowledgePointIds: ['concept'],
      visualIntent: { representation: 'source-image', observationGoal: '观察教材案例',
        resourceRefs: [{ kind: 'source-image', resourceId: 'figure', required: true, reason: '解释概念' }] },
      teachingBrief: { schemaVersion: 1, explanation: '定义和条件。', examples: [], conditions: [], evidence: [], assessmentFocus: '',
        manuscript: { sectionId: 's', segmentIds: ['definition', 'condition'] },
        teachingPlan: { purpose: '', priorKnowledge: '', newContent: '', learnerQuestion: '', reasoningSteps: [],
          takeaway: '', visibleContent: [], narrationFocus: [], introduces: ['definition', 'condition'], deepens: [] } } };
    const next = ['definition', 'condition'].map((segmentId, index): SceneOutline => ({
      ...structuredClone(source), id: index ? 'p-b' : 'p', order: index, sourcePageIds: ['p'],
      sectionPlanVersion: 'measured-plan', targetDurationSec: 30,
      teachingBrief: { ...structuredClone(source.teachingBrief!), manuscript: { sectionId: 's', segmentIds: [segmentId] },
        teachingPlan: { ...structuredClone(source.teachingBrief!.teachingPlan!), introduces: [segmentId] } },
    }));
    mocks.replan.mockResolvedValue({ status: 'replanned', outlines: next });
    const dimensions = { figure: { width: 1200, height: 900 } };
    const result = await prepareTeachingPageCapacity([source], { resourceDimensions: dimensions });
    expect(result).toMatchObject({ outlines: next, changed: true });
    expect(mocks.measure).toHaveBeenCalledTimes(3);
    expect(mocks.measure.mock.calls.every((call) => call[1].resourceDimensions === dimensions)).toBe(true);
  });
  it('preserves a teacher-confirmed page and records overload without stopping generation', async () => {
    mocks.measure.mockResolvedValue(assessment('p', 'page-overflow'));
    expect(await prepareTeachingPageCapacity([page], { lockedOutlineIds: ['p'] })).toMatchObject({
      outlines: [page], changed: false, diagnostics: [expect.stringContaining('page-overflow')],
    });
    expect(mocks.replan).not.toHaveBeenCalled();
  });
  it('preserves completed pages without remeasurement', async () => {
    expect(await prepareTeachingPageCapacity([page], { completedOutlineIds: ['p'] })).toEqual({ outlines: [page], assessments: [], changed: false, diagnostics: [] });
    expect(mocks.measure).not.toHaveBeenCalled();
  });
  it('does not infer pagination from unavailable measurements', async () => {
    mocks.measure.mockResolvedValue(assessment('p', 'measurement-unavailable'));
    expect(await prepareTeachingPageCapacity([page])).toMatchObject({ outlines: [page],
      assessments: [assessment('p', 'measurement-unavailable')], diagnostics: [expect.stringContaining('measurement-unavailable')] });
    expect(mocks.replan).not.toHaveBeenCalled();
  });
  it('does not redistribute a selected subset of a complete section', async () => {
    mocks.measure.mockResolvedValue(assessment('p', 'page-overflow'));
    expect(await prepareTeachingPageCapacity([page], { allOutlines: [page, { ...page, id: 'other' }] })).toMatchObject({
      outlines: [page], changed: false, diagnostics: [expect.stringContaining('page-overflow')],
    });
    expect(mocks.replan).not.toHaveBeenCalled();
  });
  it('supplies only actually introduced prior nodes from the full execution plan to a selected complete section', async () => {
    const earlier: SceneOutline = { ...page, id: 'earlier', lectureSectionId: 'before', teachingBrief: {
      schemaVersion: 1, explanation: '已实际讲授的前提。', examples: [], conditions: [], evidence: [], assessmentFocus: '',
      teachingPlan: { purpose: '', priorKnowledge: '', newContent: '', learnerQuestion: '', reasoningSteps: [], takeaway: '',
        visibleContent: [], narrationFocus: [], introduces: ['established'], deepens: [], references: ['reference-only'] },
    } };
    const later = { ...earlier, id: 'later', lectureSectionId: 'after' };
    later.teachingBrief = { ...earlier.teachingBrief!, teachingPlan: { ...earlier.teachingBrief!.teachingPlan!, introduces: ['future'] } };
    mocks.measure.mockResolvedValue(assessment('p', 'page-overflow'));
    expect(await prepareTeachingPageCapacity([page], { allOutlines: [earlier, page, later] })).toMatchObject({ outlines: [page], changed: false });
    expect(mocks.replan).toHaveBeenCalledWith([page], expect.objectContaining({ priorTeachingNodeIds: ['established'] }));
  });
});
