import { createHash } from 'node:crypto';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Authored synthetic teaching content, served through the real classroom APIs. */
export function createAcceptanceLearningFixture({ classroomId, timestamp = new Date().toISOString() }) {
  const sectionId = 'acceptance-observation-section';
  const quizOutlineId = 'acceptance-observation-quiz';
  const lectureSceneId = 'acceptance-observation-lecture';
  const comparisonSceneId = 'acceptance-observation-comparison';
  const quizSceneId = 'acceptance-observation-quiz-scene';
  const speechId = 'acceptance-observation-speech';
  const lectureText = '科学观察需要留下可以复查的证据。比较两处绿地的鸟类数量时，应保持相同的观察时长，记录日期、地点和鸟类数量。不同的观察时长可能影响记录到的数量，因此不能只比较两个原始总数。请先核对比较条件，再解释观察结果。';
  const comparisonText = '观察记录包含日期、地点、观察时长和数量。一次观察只能支持这次观察条件下的描述，不能直接证明整个校园的长期变化。提出结论时，需要说明证据的范围，保留原始记录，并避免把没有测量的原因写成已经证实的事实。';
  const questions = [
    { id: 'acceptance-duration-question', type: 'single', format: 'single_choice', points: 2,
      question: '比较两处绿地的鸟类数量时，哪种观察方法更可靠？',
      options: [{ value: 'A', label: '保持相同观察时长并记录日期、地点与数量' }, { value: 'B', label: '任选不同观察时长，仅比较鸟类总数' }],
      answer: ['A'], analysis: '比较应保持观察时长一致，并保存日期、地点与数量记录，避免把观察时长不同造成的差异误判为地点差异。', knowledgePointIds: ['acceptance-observation'] },
    { id: 'acceptance-boundary-question', type: 'single', format: 'single_choice', points: 3,
      question: '只观察一次校园东侧绿地，能够支持下列哪项结论？',
      options: [{ value: 'A', label: '描述本次观察条件下东侧绿地的记录结果' }, { value: 'B', label: '证明整个校园所有绿地的鸟类数量长期增加' }],
      answer: ['A'], analysis: '一次局部观察只能支持本次观察条件下的描述，不能据此推断整个校园的长期变化。', knowledgePointIds: ['acceptance-evidence'] },
  ];
  const slide = (id, title, text, order, point, speech) => ({
    id, stageId: classroomId, outlineId: id, lectureSectionId: sectionId, type: 'slide', title, order,
    audience: 'student', stageKey: 'ai-learning', generationPurpose: 'knowledge-teaching', knowledgePointIds: [point],
    content: { type: 'slide', canvas: { id: `canvas-${id}`, viewportSize: 1000, viewportRatio: 0.5625,
      theme: { backgroundColor: '#ffffff', themeColors: ['#16766d'], fontColor: '#29394f', fontName: 'Noto Sans SC' },
      background: { type: 'solid', color: '#ffffff' }, elements: [
        { id: `${id}-title`, type: 'text', left: 48, top: 48, width: 900, height: 75, rotate: 0,
          defaultFontName: 'Noto Sans SC', defaultColor: '#29394f', content: `<p style="font-size:34px">${title}</p>` },
        { id: `${id}-body`, type: 'text', left: 48, top: 158, width: 900, height: 300, rotate: 0,
          defaultFontName: 'Noto Sans SC', defaultColor: '#29394f', content: `<p style="font-size:26px;line-height:1.6">${text}</p>` },
      ] } },
    actions: [
      // The generated media has a decoded duration but no word alignment. These authored
      // cues deliberately start at media time zero; semantic anchors require alignment.
      { id: `${id}-board-open`, type: 'wb_open', speechId: speech, speechOffsetMs: 0 },
      { id: `${id}-board-note`, type: 'wb_draw_text', elementId: `${id}-note`, content: title,
        x: 40, y: 100, fontSize: 28, speechId: speech, speechOffsetMs: 0 },
      { id: speech, type: 'speech', text },
      { id: `${id}-board-close`, type: 'wb_close' },
    ],
  });
  const scenes = [slide(lectureSceneId, '科学观察与公平比较', lectureText, 0, 'acceptance-observation', speechId),
    slide(comparisonSceneId, '证据范围与结论', comparisonText, 1, 'acceptance-evidence', 'acceptance-comparison-speech'),
    { id: quizSceneId, stageId: classroomId, outlineId: quizOutlineId, lectureSectionId: sectionId,
      type: 'quiz', title: '观察方法与证据边界检测', order: 2, audience: 'student', stageKey: 'ai-learning',
      generationPurpose: 'knowledge-teaching', knowledgePointIds: ['acceptance-observation', 'acceptance-evidence'],
      content: { type: 'quiz', questions }, actions: [] }];
  const courseMindMap = { schemaVersion: 1, sourceFingerprint: digest([lectureText, comparisonText]),
    bindingFingerprint: digest(scenes.map(scene => [scene.id, scene.actions])), rootId: 'observation-root', diagnostics: [],
    nodes: [{ id: 'observation-root', label: '科学观察', knowledgePointIds: [], order: 0 },
      { id: 'fair-comparison', parentId: 'observation-root', label: '公平比较', description: questions[0].analysis, knowledgePointIds: ['acceptance-observation'], order: 0 },
      { id: 'evidence-boundary', parentId: 'observation-root', label: '证据范围', description: questions[1].analysis, knowledgePointIds: ['acceptance-evidence'], order: 1 }],
    relations: [{ id: 'conditions-to-conclusion', source: 'fair-comparison', target: 'evidence-boundary', label: '共同约束结论', rationale: '比较条件和证据范围共同约束观察结论。' }],
    bindings: [{ sceneId: lectureSceneId, defaultNodeId: 'fair-comparison', cues: [{ speechId, nodeId: 'fair-comparison', anchor: { quote: '相同的观察时长' } }] },
      { sceneId: comparisonSceneId, defaultNodeId: 'evidence-boundary', cues: [] },
      { sceneId: quizSceneId, defaultNodeId: 'observation-root', cues: [] }] };
  return { classroom: { id: classroomId, revision: 1, createdAt: timestamp, updatedAt: timestamp,
    stage: { id: classroomId, name: '科学观察整课验收', createdAt: timestamp, updatedAt: timestamp }, scenes },
  designContent: { pblOutline: '独立记录观察条件，使用可复查的证据形成结论。', lessonOutline: [],
    knowledgePoints: [{ id: 'acceptance-observation', name: '公平比较', description: questions[0].analysis },
      { id: 'acceptance-evidence', name: '证据范围', description: questions[1].analysis }],
    knowledgeLectureSections: [{ id: sectionId, title: '科学观察', order: 0, quizOutlineId,
      sceneOutlineIds: [lectureSceneId, comparisonSceneId], estimatedMinutes: 5, knowledgePointIds: ['acceptance-observation', 'acceptance-evidence'] }],
    teachingBlueprint: { sections: [{ id: sectionId, units: [] }] }, evaluationPlan: { dimensions: [], overallRubric: '' }, courseMindMap },
  question: questions[0], questions, sectionId, quizOutlineId, lectureSceneId, comparisonSceneId, quizSceneId, speechId, lectureText, comparisonText };
}
