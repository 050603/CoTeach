import { describe, expect, it } from 'vitest';
import type { SceneOutline } from '@openmaic/lib/types/generation';
import { buildAssessmentContext, buildQuizNarrationContext, lectureAssessmentEvidence, type CompletedTeachingEvidence } from './assessment-dependencies';

function page(id: string, patch: Partial<SceneOutline> = {}): SceneOutline {
  return { id, type: 'slide', title: id, description: 'planned but not taught', keyPoints: [], order: 0, ...patch };
}
function taught(outline: SceneOutline, text = '实际讲授的解释'): CompletedTeachingEvidence {
  return { outline, speech: [{ text }] };
}
const quiz = page('quiz', { type: 'quiz', order: 10, lectureSectionId: 'section-a', teachingBrief: {
  schemaVersion: 1,
  sharedContext: { learningPurpose: '判断一条说法能否采用', caseId: 'verification', caseFacts: [], fixedWording: [], stableTerms: ['核验'], conceptBoundaries: ['删除一句依据只能说明教案没有明说，不能证明设计没有依据'] },
  explanation: '依据需要结合表述功能判断', examples: [], conditions: ['替换检验只能作为辅助线索'], evidence: [{ sourceId: 'course-source', quote: '教学理论提供底层逻辑支持。' }], assessmentFocus: '说明判断理由',
} });

describe('assessment teaching dependencies', () => {
  it('does not append reference-mode compatibility conclusions as another answer authority', () => {
    const unsupported = '所有任务都必须重新训练';
    const check: SceneOutline = { ...quiz, teachingBrief: { ...quiz.teachingBrief!,
      conditions: [unsupported], assessmentFocus: unsupported,
      sharedContext: { ...quiz.teachingBrief!.sharedContext!, learningPurpose: unsupported, conceptBoundaries: [unsupported] },
      understandingCriteria: { goalSource: 'references', goals: [unsupported], answerEssentials: [unsupported],
        misconceptions: [unsupported], supportingUnitIds: ['unit-a'], basis: [{ id: 'use', goal: unsupported,
          operation: 'apply', nodeIds: ['application'], claimRefs: [{ knowledgePointId: 'point', claimId: 'source' }] }] },
      authoring: { nodes: [], knowledge: [], examplePlans: [] },
    } };
    const first = taught(page('first', { lectureSectionId: 'section-a', teachingUnitIds: ['unit-a'],
      teachingBrief: { ...quiz.teachingBrief!, teachingPlan: { purpose: '', priorKnowledge: '', newContent: unsupported,
        learnerQuestion: '', reasoningSteps: [], takeaway: unsupported, visibleContent: [], narrationFocus: [] } } }),
    '可以复用已有模型处理新任务或新领域。');
    const next = taught(page('next', { order: 11, lectureSectionId: 'section-b', teachingObjective: unsupported,
      teachingBrief: first.outline.teachingBrief }), '接下来比较给定接口的输入方式。');
    const assessment = JSON.parse(buildAssessmentContext(check, [first]));
    expect(assessment).not.toHaveProperty('answerAuthority');
    expect(JSON.stringify(assessment)).not.toContain(unsupported);
    expect(assessment.pages[0].narration).toEqual(first.speech.map(({ text }) => text));
    const narration = JSON.parse(buildQuizNarrationContext(check, [first, next], [first.outline, check, next.outline]));
    expect(JSON.stringify(narration)).not.toContain(unsupported);
    expect(narration.currentSection.understandingCriteria).toMatchObject({ goalSource: 'references',
      basis: [{ operation: 'apply', claimRefs: [{ knowledgePointId: 'point', claimId: 'source' }] }] });
    expect(narration.precedingSection[0].actualNarration).toEqual(first.speech.map(({ text }) => text));
    expect(narration.nextPage.actualOpening).toBe(next.speech[0].text);
  });

  it('uses only completed earlier student narration from this section, in teaching order', () => {
    const context = JSON.parse(buildAssessmentContext(quiz, [
      taught(page('second', { lectureSectionId: 'section-a', order: 2 }), '第二个例子'),
      taught(page('first', { lectureSectionId: 'section-a', order: 1 }), '先讲清概念'),
      taught(page('teacher', { lectureSectionId: 'section-a', audience: 'teacher' })),
      taught(page('resource', { lectureSectionId: 'section-a', generationPurpose: 'teacher-resource' })),
      taught(page('unrelated', { lectureSectionId: 'section-b' })),
      taught(page('future', { lectureSectionId: 'section-a', order: 11 })),
      taught(page('other-quiz', { lectureSectionId: 'section-a', type: 'quiz' })),
    ]));
    expect(context.pages.map((item: { pageId: string }) => item.pageId)).toEqual(['first', 'second']);
    expect(context.pages[0].narration).toEqual(['先讲清概念']);
    expect(context.answerAuthority.conceptBoundaries[0]).toContain('不能证明设计没有依据');
    expect(context.answerAuthority.evidence[0].quote).toContain('底层逻辑支持');
    expect(context.instruction).toContain('不得因讲稿解释不足而降低标准');
    expect(JSON.stringify(context)).not.toContain('planned but not taught');
  });

  it('supports activity and course scope when no section identifier exists', () => {
    const activityQuiz = page('check', { type: 'quiz', order: 2, parentActivityId: 'activity' });
    expect(buildAssessmentContext(activityQuiz, [taught(page('teaching', { activityId: 'activity' }))]))
      .toContain('实际讲授的解释');
    expect(buildAssessmentContext(page('check', { type: 'quiz', order: 2 }), [taught(page('teaching'))]))
      .toContain('实际讲授的解释');
  });

  it('allows a cross-section final only with complete confirmed teaching-unit dependencies', () => {
    const finalQuiz = { ...quiz, lectureSectionId: 'final', assessmentUnitIds: ['unit-a', 'unit-b'] };
    const first = taught(page('a', { lectureSectionId: 'a', teachingUnitIds: ['unit-a'] }));
    const second = taught(page('b', { lectureSectionId: 'b', teachingUnitIds: ['unit-b'] }));
    expect(JSON.parse(buildAssessmentContext(finalQuiz, [first, second])).pages).toHaveLength(2);
    expect(() => buildAssessmentContext(finalQuiz, [first])).toThrow('不能降低题目标准');
    expect(() => buildAssessmentContext({ ...finalQuiz, assessmentUnitIds: [] }, [first, second])).toThrow('缺少');
  });

  it('uses retained and regenerated speech in teaching order for a partial lecture-end quiz update', () => {
    const check = page('final', { type: 'quiz', order: 2, assessmentPlacement: 'lecture-end',
      lectureSectionId: 'final', assessmentUnitIds: ['u1', 'u2', 'u3'] });
    const completed = (unit: string, order: number) =>
      taught(page(unit, { order, lectureSectionId: unit, teachingUnitIds: [unit] }), unit);
    const generated = [completed('u2', 0)];
    const retained = [completed('u3', 7), completed('other', 3), completed('u1', 2)];
    const evidence = lectureAssessmentEvidence(check, generated, retained);
    expect(JSON.parse(buildAssessmentContext(check, evidence)).pages.map((item: { pageId: string }) => item.pageId))
      .toEqual(['u1', 'u2', 'u3']);
    expect(lectureAssessmentEvidence(quiz, generated, retained)).toBe(generated);
  });

  it('merges current-section teaching with explicitly referenced prior teaching', () => {
    const mixedQuiz = {
      ...quiz,
      assessmentUnitIds: ['unit-local', 'unit-prior'],
    };
    const prior = taught(page('prior', {
      lectureSectionId: 'section-before', order: 1, teachingUnitIds: ['unit-prior'],
    }), '前一节已经讲清的依据');
    const local = taught(page('local', {
      lectureSectionId: 'section-a', order: 2, teachingUnitIds: ['unit-local'],
    }), '本节补充的判断方法');
    const unrelated = taught(page('unrelated-prior', {
      lectureSectionId: 'section-before', order: 0, teachingUnitIds: ['unit-other'],
    }), '没有被测验引用的内容');

    const context = JSON.parse(buildAssessmentContext(mixedQuiz, [local, unrelated, prior]));

    expect(context.pages.map((item: { pageId: string }) => item.pageId)).toEqual(['prior', 'local']);
    expect(JSON.stringify(context)).not.toContain('没有被测验引用的内容');
  });

  it('fails explicitly for quiz-only or unspoken teaching instead of inventing taught context', () => {
    for (const evidence of [[], [taught(page('empty', { lectureSectionId: 'section-a' }), '  ')]]) {
      try {
        buildAssessmentContext(quiz, evidence);
        expect.fail('missing dependencies must fail');
      } catch (error) {
        expect(error).toMatchObject({ code: 'ASSESSMENT_TEACHING_DEPENDENCY_MISSING', isRetryable: false });
      }
    }
    expect(buildAssessmentContext(page('ordinary'), [])).toBe('');
  });

  it('keeps the predeclared understanding standard when actual narration misses a supporting unit', () => {
    const assessed = { ...quiz, teachingBrief: { ...quiz.teachingBrief!, understandingCriteria: {
      goals: ['说明两个概念如何共同作用'], answerEssentials: ['关系与理由'],
      misconceptions: ['只背名称'], supportingUnitIds: ['unit-a', 'unit-b'],
    } } };
    expect(() => buildAssessmentContext(assessed, [
      taught(page('a', { lectureSectionId: 'section-a', teachingUnitIds: ['unit-a'] })),
    ])).toThrow('不能降低题目标准');
  });

  it('supplies the same-section actual speech and the immediate next teaching opening to quiz narration', () => {
    const current = taught(page('current', { lectureSectionId: 'section-a', order: 2 }), '抽样方式决定谁有机会进入样本。');
    const previous = taught(page('old', { lectureSectionId: 'section-before', order: 1 }), '另一节的讲稿');
    const next = taught(page('next', { lectureSectionId: 'section-b', lectureSectionTitle: '设计可靠的实验', order: 4,
      teachingObjective: '说明对照条件如何排除其他解释',
      teachingBrief: {
        schemaVersion: 1,
        sharedContext: { learningPurpose: '用实验设计判断因果', caseId: '', caseFacts: [], fixedWording: [], stableTerms: [], conceptBoundaries: [] },
        teachingPlan: { purpose: '', priorKnowledge: '', newContent: '用对照条件判断因果', learnerQuestion: '',
          reasoningSteps: [], takeaway: '', visibleContent: [], narrationFocus: [],
          entryPoint: { kind: 'continuation', object: '相关不等于因果', bridge: '需要排除同时变化的其他条件' } },
        explanation: '', examples: [], conditions: [], evidence: [], assessmentFocus: '',
      },
    }), '接下来先看怎样控制其他因素。');
    const later = taught(page('later', { lectureSectionId: 'section-b', order: 5 }), '不能代替第一屏');
    const context = JSON.parse(buildQuizNarrationContext(quiz, [later, current, previous, next], [
      previous.outline, current.outline, quiz, next.outline, later.outline,
    ]));

    expect(context.precedingSection.map((item: { pageId: string }) => item.pageId)).toEqual(['current']);
    expect(context.precedingSection[0].actualNarration).toEqual(['抽样方式决定谁有机会进入样本。']);
    expect(context.nextPage).toMatchObject({
      title: 'next', sectionTitle: '设计可靠的实验', learningPurpose: '用实验设计判断因果',
      teachingObjective: '说明对照条件如何排除其他解释',
      entryPoint: { object: '相关不等于因果', bridge: '需要排除同时变化的其他条件' },
      newContent: '用对照条件判断因果', actualOpening: '接下来先看怎样控制其他因素。',
    });
    expect(context.currentSection).toMatchObject({ learningPurpose: '判断一条说法能否采用', assessmentFocus: '说明判断理由' });
    expect(JSON.stringify(context)).not.toContain('不能代替第一屏');
  });

  it('grounds the final AI-learning quiz in the project-practice destination', () => {
    const final = page('final-check', { type: 'quiz', order: 3, stageKey: 'ai-learning' });
    expect(buildQuizNarrationContext(final, [], [final])).toBe('{"currentSection":{},"precedingSection":[],"continuation":"project-practice","nextPage":{"type":"pbl","stageLabel":"项目实践"}}');
    const context = JSON.parse(buildQuizNarrationContext(final, [], [final]));
    expect(context).toMatchObject({ continuation: 'project-practice', nextPage: { stageLabel: '项目实践' } });
    const project = page('make', { type: 'pbl', order: 4, stageKey: 'make', title: '项目动手环节' });
    const explicit = JSON.parse(buildQuizNarrationContext(final, [], [final, project]));
    expect(explicit).toMatchObject({ continuation: 'project-practice', nextPage: { type: 'pbl', stageLabel: '项目实践' } });
    expect(explicit.nextPage).not.toHaveProperty('actualOpening');
  });

  it('continues a bounded section into declared future knowledge without inventing a next page', () => {
    const check = { ...quiz, stageKey: 'ai-learning', teachingBrief: { ...quiz.teachingBrief!, learningBoundary: {
      prerequisiteKnowledge: [], previouslyTaughtKnowledge: [], currentKnowledge: [],
      futureKnowledge: [{ id: 'sequential', name: '序贯决策' }, { id: 'routes', name: '决策技术路线' }],
    } } };
    const old = buildQuizNarrationContext(check, [], [check]);
    expect(buildQuizNarrationContext(check, [], [check], { explicitContinuation: false })).toBe(old);
    expect(JSON.parse(old)).toMatchObject({ continuation: 'project-practice' });
    const context = JSON.parse(buildQuizNarrationContext(check, [], [check], { explicitContinuation: true }));
    expect(context).toMatchObject({ continuation: 'continues-knowledge-teaching', nextPage: null,
      upcomingKnowledge: ['序贯决策', '决策技术路线'] });
    expect(context.instruction).toContain('不得宣布整课结束或转入项目实践');
    expect(context.instruction).toContain('不得编造页面标题');
  });

  it('does not infer a project destination from the AI-learning stage under explicit continuation', () => {
    const final = page('final-check', { type: 'quiz', order: 3, stageKey: 'ai-learning' });
    const context = JSON.parse(buildQuizNarrationContext(final, [], [final], { explicitContinuation: true }));
    expect(context).toMatchObject({ continuation: 'verified-course-end', nextPage: null });
    expect(context).not.toHaveProperty('upcomingKnowledge');
  });

  it.each([{ type: 'pbl' as const }, { stageKey: 'make' }, { stageKey: 'project-practice' }])
    ('uses an actual project destination under explicit continuation (%j)', (destination) => {
      const project = page('actual-project', { order: 11, title: '实际实践任务', ...destination });
      const context = JSON.parse(buildQuizNarrationContext(quiz, [], [quiz, project], { explicitContinuation: true }));
      expect(context).toMatchObject({ continuation: 'project-practice', nextPage: { title: '实际实践任务' } });
    });

  it('prefers the actual next teaching page to a future-knowledge agenda', () => {
    const check = { ...quiz, teachingBrief: { ...quiz.teachingBrief!, learningBoundary: {
      prerequisiteKnowledge: [], previouslyTaughtKnowledge: [], currentKnowledge: [],
      futureKnowledge: [{ id: 'later', name: '再后面的知识' }],
    } } };
    const next = page('next', { order: 11, title: '实际下一页' });
    const context = JSON.parse(buildQuizNarrationContext(check, [], [check, next], { explicitContinuation: true }));
    expect(context).toMatchObject({ continuation: 'next-page', nextPage: { title: '实际下一页' } });
    expect(context).not.toHaveProperty('upcomingKnowledge');
  });
});
