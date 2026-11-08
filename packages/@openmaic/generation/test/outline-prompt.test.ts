// Behavior-parity golden guard for prompt construction in lib/generation/outline-generator.ts.
import { describe, expect, test } from 'vitest';
import { buildOutlinePrompt } from '@openmaic/generation';

describe('buildOutlinePrompt golden output', () => {
  test('opts into lecture-only authoring without changing the saved ordinary prompt', () => {
    const saved = buildOutlinePrompt({ requirement: '案例讲解' });
    const current = buildOutlinePrompt({ requirement: '案例讲解', lectureOnlyMode: true });
    expect(current.user).toBe(saved.user);
    expect(current.system).toContain(saved.system);
    expect(current.system).toContain('do not output `interactive` scenes');
    expect(saved.system).not.toContain('Lecture-only capability');
  });
  test('selects lecture vocabulary and example before authoring, without conflicting operation guidance', () => {
    const prompt = buildOutlinePrompt({ requirement: '解释弹道运动并展示真实案例', interactionPlanningMode: 'lecture' });
    expect(prompt.system).toContain('complete lesson');
    expect(prompt.system).toContain('source facts, reasoning, practical methods and boundaries');
    expect(prompt.system).not.toContain('Interactive Scene Guidelines');
    expect(prompt.system).not.toContain('"type": "interactive"');
    expect(prompt.system).not.toContain('widgetOutline');
    expect(prompt.system).not.toContain('1-2 interactive scenes');
    expect(prompt.user).toContain('"slide" | "quiz"');
    expect(prompt.user).not.toContain('"slide" | "quiz" | "interactive"');
    expect(`${prompt.system}${prompt.user}`).not.toMatch(/\{\{(?:#if|\/if)/);
  });

  test('current deep capability chooses operations by value without a fixed quota', () => {
    const prompt = buildOutlinePrompt({ requirement: '解释弹道运动', interactionPlanningMode: 'deep' });
    expect(prompt.system).toContain('Interactive Scene Guidelines');
    expect(prompt.system).toContain('Choose operations only when they add learning value');
    expect(prompt.system).not.toContain('1-2 interactive scenes');
    expect(prompt.system).not.toContain('max 1-2 per course');
  });
  test('plans formal knowledge headings on the first outline pass', () => {
    const prompt = buildOutlinePrompt({ requirement: '设计一节教学目标分类课' });

    expect(prompt.system).toContain('Instructional Slide Title Contract');
    expect(prompt.system).toContain('“项目式学习”, not “怎样让学生在真实任务中学习？”');
    expect(prompt.system).toContain('Use its standard, formal subject name as the title');
    expect(prompt.system).not.toContain('{{snippet:slide-title-guidelines}}');
    expect(prompt.user).toContain('For slide: formal heading for its actual knowledge');
  });

  test('pins every conditional off', () => {
    expect(
      buildOutlinePrompt(
        { requirement: 'Teach recursion to beginners' },
        { researchContext: '', teacherContext: '' },
      ),
    ).toMatchSnapshot();
  });

  test('pins every conditional on', () => {
    expect(
      buildOutlinePrompt(
        {
          requirement: '用中文讲解光合作用',
          userNickname: 'Lin',
          userBio: 'Middle-school learner',
        },
        {
          pdfText: 'Source notes about chlorophyll.',
          pdfImages: [
            {
              id: 'img_2',
              src: '',
              pageNumber: 2,
              width: 800,
              height: 600,
              description: 'Leaf cross-section',
              sourceDocumentName: 'biology.pdf',
              visionPriority: 3,
            },
          ],
          visionEnabled: true,
          imageMapping: { img_2: 'data:image/png;base64,AAAA' },
          imageGenerationEnabled: true,
          videoGenerationEnabled: true,
          researchContext: 'A current source summary.',
          teacherContext: 'Teacher Persona:\nUse a Socratic style.',
        },
      ),
    ).toMatchSnapshot();
  });

  test('pins image and media conditionals on with video off', () => {
    expect(
      buildOutlinePrompt(
        { requirement: 'Explain the water cycle with generated diagrams' },
        {
          imageGenerationEnabled: true,
          videoGenerationEnabled: false,
        },
      ),
    ).toMatchSnapshot();
  });

  test('pins source-image conditionals on with generated media off', () => {
    const prompt = buildOutlinePrompt(
        { requirement: 'Explain the labeled anatomy diagram' },
        {
          pdfImages: [
            {
              id: 'source_1',
              src: '',
              pageNumber: 4,
              width: 1200,
              height: 900,
              description: 'Labeled cross-section of a plant cell',
              sourceDocumentName: 'cell-biology.pdf',
              sourceTitle: 'Biology Textbook, Unit 3',
              textbookRelation: 'direct',
              required: true,
              knowledgePointIds: ['kp_cell_structure'],
              evidenceItemIds: ['evidence_cell_figure'],
              relationReason: 'Learners must inspect the labeled organelles.',
            },
          ],
          imageGenerationEnabled: false,
          videoGenerationEnabled: false,
        },
      );
    expect(prompt).toMatchSnapshot();
    expect(prompt.user).toContain('textbook relation: direct (required)');
    expect(prompt.user).toContain('knowledge points: kp_cell_structure');
    expect(prompt.user).toContain('evidence: evidence_cell_figure');
    expect(prompt.user).toContain('from Biology Textbook, Unit 3');
  });
});


test('pins the explicit graph contract for fresh jobs while keeping the archived outline prompt available', () => {
  const requirements = { requirement: '解释包含判断、重试与结束出口的流程' };
  const legacy = buildOutlinePrompt(requirements);
  const current = buildOutlinePrompt(requirements, { diagramContract: 'explicit-graph-v1' });
  expect(current.system).toContain('Use topology=graph');
  expect(current.system).toContain('loop returns and loop exits');
  expect(current.system).toContain('Endpoints reference node IDs');
  expect(current.system).not.toContain('one root, every node reachable from that root');
  expect(legacy.system).not.toContain('Use topology=graph');
  expect(current.user).toBe(legacy.user);
});
