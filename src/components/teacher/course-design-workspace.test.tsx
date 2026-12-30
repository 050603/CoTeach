import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { TeachingBlueprint } from '@/lib/session/types';
import { createPblTemplateCourse } from '@/lib/platform/pbl-template';
import { PPT_PAGE_PLANNING_VERSION } from '@/lib/course-design/ppt-page-planning-contract';
import { COURSE_DESIGN_WORKSPACE_SECTIONS } from '@/lib/course-design/workspace';
import { emptyResourcePackageDraft } from '@/lib/resource-package/types';

const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), search: 'section=blueprint' }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'course' }),
  useRouter: () => navigation, useSearchParams: () => new URLSearchParams(navigation.search) }));
vi.mock('@/components/teacher/preparation-shell', () => ({ preparationThemeClassName: 'preparation-theme', PreparationShell: ({ children, backHref, backLabel, onNavigate }: { children: ReactNode; backHref: string; backLabel: string; onNavigate?: (href: string) => void }) => <><a href={backHref} onClick={(event) => { event.preventDefault(); onNavigate?.(backHref); }}>{backLabel}</a>{children}</> }));
vi.mock('@/components/teacher/launch-presentation-replacement', () => ({ LaunchPresentationReplacement: () => null }));
vi.mock('@/components/ui', () => ({ toast: { success: vi.fn(), error: vi.fn() }, SaveStatus: ({ state }: { state: string }) => <output aria-label="保存状态">{state}</output> }));
vi.mock('@/lib/session/store', () => ({ useSession: () => ({ user: { name: '教师' }, refresh: vi.fn() }) }));
import { CourseDesignWorkspace } from './course-design-workspace';
import { TeachingBlueprintDetails } from './teaching-blueprint-details';

function blueprint(native: boolean): TeachingBlueprint {
  return { schemaVersion: 3, inputFingerprint: 'source', assessmentMode: 'adaptive', createdAt: '2026-10-04',
    budget: { totalDurationSec: 600, teachingDurationSec: 480, learnerActivityDurationSec: 0,
      assessmentDurationSec: 120, teachingRatio: 0.8, assessmentRatio: 0.2 },
    sections: [{ id: 'section', contentMode: 'spoken', ...(native ? { pptPlanningVersion: PPT_PAGE_PLANNING_VERSION } : {}),
      title: '认识与案例', order: 0, knowledgePointIds: ['kp'], learningObjective: '解释关系', assessmentFocus: ['关系'],
      understandingCriteria: { goals: ['解释关系'], answerEssentials: [], misconceptions: [], supportingUnitIds: ['unit'] },
      sharedContext: { learningPurpose: '理解过程', caseId: '', caseFacts: [], stableTerms: [], fixedWording: [], conceptBoundaries: [] },
      teachingDurationSec: 480, learnerActivityDurationSec: 0, assessmentDurationSec: 120,
      units: [{ id: 'unit', title: '过程', knowledgePointIds: ['kp'], learningOutcome: '理解关系',
        explanation: '', mechanism: '', workedExample: '', conditions: [], misconceptions: [], sourceKind: 'course-source', evidenceQuotes: [],
        explanationNodes: [{ id: 'node', kind: 'concept', content: '完整讲稿与证据原样保留。', knowledgePointIds: ['kp'],
          prerequisiteNodeIds: [], provenance: 'course-source', sourceBindings: [] }] }],
      pages: [{ id: 'page', title: '完整认识', type: 'slide', unitIds: ['unit'], knowledgePointIds: ['kp'],
        description: '概念与案例共同说明关系', keyPoints: ['原生要点'], teachingObjective: '理解关系', introducesNodeIds: ['node'],
        ...(!native ? { presentationItems: [{ text: '旧版显示要点', nodeIds: ['node'], role: 'key-point' as const }] } : {}) }],
    }] };
}

beforeEach(() => { navigation.push.mockClear(); navigation.replace.mockClear(); navigation.search = 'section=blueprint'; });
afterEach(() => vi.unstubAllGlobals());

describe('native page plan in the teacher workspace', () => {
  it.each([true, false])('conserves task time when the teacher edits the last interactive page (remove=%s)', async (removeTask) => {
    const course = createPblTemplateCourse('course', { name: '课程', subject: '科学', grade: '七年级', hours: 1 });
    course.version = 1;
    course.content.knowledgePoints = [{ id: 'kp', name: '知识', description: '关系' }];
    const design = blueprint(true), section = design.sections[0]!;
    section.timingPolicy = 'separate-operation-v1';
    section.teachingDurationSec = 395;
    section.learnerActivityDurationSec = 80;
    section.transitionDurationSec = 5;
    section.interactionDecision = { mode: 'standard', selected: true, reason: '比较实际操作结果' };
    section.pages[0] = { ...section.pages[0]!, type: 'interactive', sectionPlanVersion: 'accepted-layout',
      targetDurationSec: 480, plannedTiming: { narrationSec: 395, learnerActivitySec: 80, transitionSec: 5, role: 'teaching', completionPolicy: 'explicit-completion' },
      interactionPlan: { version: 'guided-operation-v1', initialVisibleTargetIds: ['task'], stages: [], estimatedOperationSec: 80 } };
    design.budget = { ...design.budget, teachingDurationSec: 395, learnerActivityDurationSec: 80, transitionDurationSec: 5 };
    course.content.teachingBlueprint = design;
    const payload = { course, statuses: Object.fromEntries(COURSE_DESIGN_WORKSPACE_SECTIONS.map(({ key }) => [key, 'ready'])),
      pendingUpdates: [], publication: { latestVersion: null, publishedVersion: null, draftVersion: null }, jobs: { design: null, classroom: null } };
    const requests: Array<{ data: TeachingBlueprint }> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, options?: RequestInit) => {
      if (options?.method === 'PATCH') requests.push(JSON.parse(options.body as string));
      return { ok: true, json: async () => payload };
    }));
    render(<CourseDesignWorkspace />);
    await screen.findByLabelText('页面类型');
    if (removeTask) fireEvent.change(screen.getByLabelText('页面类型'), { target: { value: 'slide' } });
    else fireEvent.change(screen.getByLabelText('页面标题'), { target: { value: '教师修改标题，保留实际操作' } });
    fireEvent.click(screen.getByRole('button', { name: '保存蓝图大纲' }));
    await waitFor(() => expect(requests).toHaveLength(1));
    const saved = requests[0]!.data, savedSection = saved.sections[0]!;
    expect(savedSection).toMatchObject({ teachingDurationSec: removeTask ? 475 : 395,
      learnerActivityDurationSec: removeTask ? 0 : 80, transitionDurationSec: 5 });
    expect(saved.budget).toMatchObject({ totalDurationSec: 600, teachingDurationSec: removeTask ? 475 : 395,
      learnerActivityDurationSec: removeTask ? 0 : 80,
      transitionDurationSec: 5, assessmentDurationSec: 120 });
    expect(savedSection.pages[0]).toMatchObject({ type: removeTask ? 'slide' : 'interactive', sectionPlanVersion: 'accepted-layout' });
    if (removeTask) {
      expect(savedSection.pages[0]!.plannedTiming).toBeUndefined();
      expect(savedSection.pages[0]!.interactionPlan).toBeUndefined();
    } else {
      expect(savedSection.pages[0]!.plannedTiming!.learnerActivitySec).toBe(80);
      expect(savedSection.pages[0]!.interactionPlan!.estimatedOperationSec).toBe(80);
    }
    expect(savedSection.interactionDecision!.selected).toBe(!removeTask);
    expect(savedSection.teachingDurationSec + savedSection.learnerActivityDurationSec
      + savedSection.transitionDurationSec! + savedSection.assessmentDurationSec).toBe(600);
    const { teachingBlueprintToOutlines, validateTeachingBlueprintBudget } = await import('@/lib/course-design/teaching-blueprint');
    const compiled = teachingBlueprintToOutlines(saved, '中文');
    expect(compiled.reduce((sum, outline) => sum + outline.targetDurationSec!, 0)).toBe(600);
    expect(validateTeachingBlueprintBudget(saved, compiled, { reviewContent: false })).toEqual([]);
  });

  it.each([true, false])('edits the authoritative page fields and preserves canonical speech (native=%s)', async (native) => {
    const course = createPblTemplateCourse('course', { name: '课程', subject: '科学', grade: '七年级', hours: 1 });
    course.version = 1;
    course.content.knowledgePoints = [{ id: 'kp', name: '知识', description: '关系' }];
    course.content.teachingBlueprint = blueprint(native);
    const originalUnits = structuredClone(course.content.teachingBlueprint.sections[0]!.units);
    const payload = { course, statuses: Object.fromEntries(COURSE_DESIGN_WORKSPACE_SECTIONS.map(({ key }) => [key, 'ready'])),
      pendingUpdates: [], publication: { latestVersion: null, publishedVersion: null, draftVersion: null },
      jobs: { design: null, classroom: null } };
    const requests: Array<{ data: TeachingBlueprint }> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, options?: RequestInit) => {
      if (options?.method === 'PATCH') {
        const request = JSON.parse(options.body as string);
        requests.push(request);
        course.content.teachingBlueprint = request.data;
      }
      return { ok: true, json: async () => payload };
    }));
    render(<CourseDesignWorkspace />);
    const point = await screen.findByDisplayValue(native ? '原生要点' : '旧版显示要点');
    fireEvent.change(point, { target: { value: '教师修改后的页面要点' } });
    fireEvent.change(screen.getByLabelText('页面说明'), { target: { value: '新的完整页面职责' } });
    if (native) fireEvent.click(screen.getByRole('button', { name: '添加页面' }));
    fireEvent.click(screen.getByRole('button', { name: '保存蓝图大纲' }));
    await waitFor(() => expect(requests).toHaveLength(1));
    const saved = requests[0]!.data.sections[0]!;
    expect(saved.pages[0]).toMatchObject({ keyPoints: ['教师修改后的页面要点'], description: '新的完整页面职责' });
    expect(saved.units).toEqual(originalUnits);
    if (native) {
      expect(saved.pptPlanningVersion).toBe(PPT_PAGE_PLANNING_VERSION);
      expect(saved.pages).toHaveLength(2);
      expect(saved.pages.every((page) => page.presentationItems === undefined)).toBe(true);
      expect(saved.pages[1]).toMatchObject({ type: 'slide', introducesNodeIds: [], keyPoints: ['请补充页面要点'] });
    } else expect(saved.pages[0]!.presentationItems?.[0]?.text).toBe('教师修改后的页面要点');
  });

  it.each([true, false])('shows the adopted page duties in review details (native=%s)', (native) => {
    render(<TeachingBlueprintDetails blueprint={blueprint(native)} />);
    expect(screen.getByText(native ? '原生要点' : '旧版显示要点')).toBeTruthy();
    expect(screen.getByText('概念与案例共同说明关系')).toBeTruthy();
    expect(screen.getByText('完整讲稿与证据原样保留。')).toBeTruthy();
  });
});

function editableWorkspace() {
  const course = createPblTemplateCourse('course', { name: '课程', subject: '科学', grade: '七年级', hours: 1 });
  course.version = 1;
  course.content.teachingBlueprint = blueprint(true);
  return { course, statuses: Object.fromEntries(COURSE_DESIGN_WORKSPACE_SECTIONS.map(({ key }) => [key, 'ready'])),
    pendingUpdates: [], publication: { latestVersion: null, publishedVersion: null, draftVersion: null },
    jobs: { design: null, classroom: null } };
}

it('edits saved lecture section minutes in the stage plan', async () => {
  navigation.search = 'section=stage-plan';
  const payload = editableWorkspace();
  payload.course.content.stagePlan = {
    schemaVersion: 2, source: 'teacher-input', stageMode: 'configurable', totalMinutes: 60,
    lessonCount: null, minutesPerLesson: null, evaluationCriteria: '', reflectionQuestions: [],
    stages: emptyResourcePackageDraft().stages.map(stage => stage.key === 'ai-learning' ? { ...stage, durationMin: 30 } : stage),
    lectureSections: [{ title: '观察现象', durationMin: 20, knowledgePointIds: ['observation'] }, { title: '归纳规律', durationMin: 10 }],
  };
  const save = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async (_url: string, options?: RequestInit) => {
    if (options?.method === 'PATCH') {
      const request = JSON.parse(String(options.body));
      save(request);
      payload.course.content.stagePlan = request.data;
    }
    return { ok: true, json: async () => payload };
  }));
  render(<CourseDesignWorkspace />);
  const firstSection = await screen.findByLabelText('观察现象（分钟）');
  const stage = within(firstSection.closest('article')!);
  expect(firstSection).toHaveValue(20);
  fireEvent.change(stage.getByLabelText('时长（分钟）', { exact: true }), { target: { value: '35' } });
  expect(stage.getByText(/分段须共同安排在知识讲授的 35 分钟内/)).toBeVisible();
  fireEvent.change(firstSection, { target: { value: '25' } });
  fireEvent.change(stage.getByLabelText('归纳规律（分钟）'), { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: '保存教学安排' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ section: 'stage-plan', data: expect.objectContaining({
    stages: expect.arrayContaining([expect.objectContaining({ key: 'ai-learning', durationMin: 35 })]),
    lectureSections: [{ title: '观察现象', durationMin: 25, knowledgePointIds: ['observation'] }, { title: '归纳规律', durationMin: null }],
  }) })));
  await waitFor(() => expect(screen.getByLabelText('保存状态')).toHaveTextContent('saved'));
});

describe('collaborative preparation source isolation in the editor', () => {
  it.each(['materials', 'knowledge'])('does not reuse a retained package in %s', async (section) => {
    navigation.search = `section=${section}`;
    const payload = editableWorkspace();
    const draft = emptyResourcePackageDraft();
    payload.course.content.preparationSource = 'collaborative-preparation';
    payload.course.content.knowledgePoints = [{ id: 'kp', name: '实验观察', description: '观察与比较现象' }];
    payload.course.content.resourcePackage = {
      schemaVersion: 2, id: 'old-package', revision: 1,
      source: { id: 'old-upload', fileName: '旧交接包.zip', url: '/api/uploads/old-upload' }, documents: {},
      draft: { ...draft, stages: draft.stages.map((stage) => stage.key === 'ai-learning'
        ? { ...stage, title: '旧包的讲授名称', requirements: '比较旧案例', aiActions: '提供其他指导' } : stage) },
    };
    payload.course.content.teachingRequirements = { schemaVersion: 1, conflicts: [], items: [
      { id: 'legacy-requirement', kind: 'stage-requirement', source: 'resource-package', text: '比较旧案例', sourceKnowledgePointIds: [] },
      { id: 'current-activity', kind: 'stage-requirement', source: 'teacher', responsibility: 'learner-activity', text: '观察新的实验现象', sourceKnowledgePointIds: [] },
    ] };
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => payload })));
    render(<CourseDesignWorkspace />);
    await screen.findByText(/比较旧案例/);
    expect(screen.queryByText('旧交接包.zip')).toBeNull();
    if (section === 'materials') {
      expect(screen.getByText(/讲授责任：比较旧案例/)).toBeTruthy();
    } else {
      expect(screen.getByText('阶段讲授要求')).toBeTruthy();
      expect(screen.getByText('阶段：知识讲授 / 学习任务与要求')).toBeTruthy();
      expect(screen.queryByText(/旧包的讲授名称/)).toBeNull();
    }
  });
});

describe('course editor navigation', () => {
  it('uses one course title and one detail return entry with the complete step navigation', async () => {
    navigation.search = 'section=materials';
    const payload = editableWorkspace();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => payload })));
    render(<CourseDesignWorkspace />);
    expect(await screen.findByRole('heading', { level: 1, name: '课程' })).toBeVisible();
    expect(screen.getAllByRole('link', { name: '返回课程详情' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: '返回课程列表' })).toBeNull();
    expect(screen.getByLabelText('课程名称')).toBeVisible();
    expect(screen.getByRole('region', { name: '课程设计环节' }).querySelectorAll('ol button')).toHaveLength(6);
  });

  it('blocks confirmation while edits are unsaved or saving and clears the notice after saving', async () => {
    const payload = editableWorkspace();
    const pending = { ...payload, pendingUpdates: [{ source: 'timing', target: 'blueprint', includesManualEdits: true }] };
    let finish!: (response: Response) => void;
    const saving = new Promise<Response>(resolve => { finish = resolve; });
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json(pending)).mockReturnValueOnce(saving);
    vi.stubGlobal('fetch', fetcher);
    render(<CourseDesignWorkspace />);
    const confirm = await screen.findByRole('button', { name: '确认沿用当前内容' });
    expect(confirm).toBeEnabled();
    fireEvent.change(screen.getByLabelText('页面标题'), { target: { value: '修订标题' } });
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(fetcher).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '保存蓝图大纲' }));
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const saveRequest = JSON.parse(fetcher.mock.calls[1][1].body);
    expect(saveRequest).toMatchObject({ action: 'save', expectedVersion: 1 });
    payload.course.content.teachingBlueprint = saveRequest.data;
    payload.course.version = 2;
    await act(async () => { finish(Response.json(payload)); });
    expect(confirm).not.toBeInTheDocument();
    expect(screen.getByLabelText('页面标题')).toHaveValue('修订标题');
  });

  it('locks editing during a confirmation and uses its acknowledged version on the next save', async () => {
    const payload = editableWorkspace();
    const pending = { ...payload, pendingUpdates: [{ source: 'timing', target: 'blueprint' }] };
    let finish!: (response: Response) => void;
    const confirming = new Promise<Response>(resolve => { finish = resolve; });
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json(pending)).mockReturnValueOnce(confirming)
      .mockResolvedValueOnce(Response.json({ ...payload, course: { ...payload.course, version: 3 } }));
    vi.stubGlobal('fetch', fetcher);
    render(<CourseDesignWorkspace />);
    fireEvent.click(await screen.findByRole('button', { name: '确认沿用当前内容' }));
    const title = screen.getByLabelText('页面标题');
    expect(title).toBeDisabled();
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toMatchObject({ action: 'confirm-current', expectedVersion: 1 });
    await act(async () => { finish(Response.json({ ...payload, course: { ...payload.course, version: 2 } })); });
    expect(title).toBeEnabled();
    fireEvent.change(title, { target: { value: '修订标题' } });
    fireEvent.click(screen.getByRole('button', { name: '保存蓝图大纲' }));
    await waitFor(() => expect(screen.getByLabelText('保存状态')).toHaveTextContent('saved'));
    expect(JSON.parse(fetcher.mock.calls[2][1].body)).toMatchObject({ action: 'save', expectedVersion: 2 });
  });

  it('only enables cover generation and upload after the latest local edits are saved', async () => {
    navigation.search = 'section=materials';
    const payload = editableWorkspace();
    let finish!: (response: Response) => void;
    const saving = new Promise<Response>(resolve => { finish = resolve; });
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json(payload)).mockReturnValueOnce(saving)
      .mockResolvedValueOnce(Response.json({ ...payload, course: { ...payload.course, name: '二稿', version: 3 } }));
    vi.stubGlobal('fetch', fetcher);
    render(<CourseDesignWorkspace />);
    const name = await screen.findByLabelText('课程名称');
    const controls = [screen.getByRole('button', { name: '生成封面' }), screen.getByRole('button', { name: '上传封面' }),
      screen.getByLabelText('选择课程封面图片')];
    for (const control of controls) expect(control).toBeEnabled();
    fireEvent.change(name, { target: { value: '一稿' } });
    for (const control of controls) expect(control).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '保存资料定位' }));
    for (const control of controls) expect(control).toBeDisabled();
    fireEvent.change(name, { target: { value: '二稿' } });
    await act(async () => { finish(Response.json({ ...payload, course: { ...payload.course, name: '一稿', version: 2 } })); });
    for (const control of controls) expect(control).toBeDisabled();
    expect(name).toHaveValue('二稿');
    fireEvent.click(screen.getByRole('button', { name: '保存资料定位' }));
    await waitFor(() => expect(screen.getByLabelText('保存状态')).toHaveTextContent('saved'));
    expect(JSON.parse(fetcher.mock.calls[2][1].body)).toMatchObject({ action: 'save', expectedVersion: 2 });
    for (const control of controls) expect(control).toBeEnabled();
  });

  it.each(['版本记录', '返回课程详情'])('protects unsaved edits from %s and keeps them after a save conflict', async (name) => {
    const payload = editableWorkspace();
    navigation.search += '&returnTo=' + encodeURIComponent('/teacher/prepare/course/preview?view=content&sceneId=page');
    vi.stubGlobal('fetch', vi.fn(async (_url, options) => options?.method === 'PATCH'
      ? { ok: false, json: async () => ({ message: '课程版本已更新' }) }
      : { ok: true, json: async () => payload }));
    render(<CourseDesignWorkspace />);
    const point = await screen.findByDisplayValue('原生要点');
    fireEvent.change(point, { target: { value: '本地修改' } });
    fireEvent.click(screen.getByRole('link', { name }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(navigation.push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '保存并继续' }));
    await screen.findByText('课程版本已更新');
    expect(point).toHaveValue('本地修改');
    expect(navigation.push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(point).toHaveValue('本地修改');
  });

  it('returns to the original detail position after discarding', async () => {
    const payload = editableWorkspace();
    const returnTo = '/teacher/prepare/course/preview?view=content&stage=ai-learning&sceneId=page';
    navigation.search += '&returnTo=' + encodeURIComponent(returnTo);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => payload })));
    render(<CourseDesignWorkspace />);
    fireEvent.change(await screen.findByDisplayValue('原生要点'), { target: { value: '本地修改' } });
    fireEvent.click(screen.getByRole('link', { name: '返回课程详情' }));
    fireEvent.click(screen.getByRole('button', { name: '放弃修改' }));
    expect(navigation.push).toHaveBeenCalledWith(returnTo);
  });

  it('preserves newer edits while a save is pending and stays in the editor', async () => {
    const payload = editableWorkspace();
    let complete!: (value: unknown) => void;
    const saving = new Promise((resolve) => { complete = resolve; });
    vi.stubGlobal('fetch', vi.fn(async (_url, options) => options?.method === 'PATCH' ? saving : { ok: true, json: async () => payload }));
    render(<CourseDesignWorkspace />);
    const point = await screen.findByDisplayValue('原生要点');
    fireEvent.change(point, { target: { value: '首次修改' } });
    fireEvent.click(screen.getByRole('link', { name: '返回课程详情' }));
    fireEvent.click(screen.getByRole('button', { name: '保存并继续' }));
    fireEvent.change(point, { target: { value: '保存期间的新修改' } });
    complete({ ok: true, json: async () => payload });
    await waitFor(() => expect(screen.getByLabelText('保存状态')).toHaveTextContent('unsaved'));
    expect(point).toHaveValue('保存期间的新修改');
    expect(navigation.push).not.toHaveBeenCalled();
  });
});

it('retains the edited draft and its original version across a delayed workspace read', async () => {
  const course = createPblTemplateCourse('course', { name: '课程', subject: '科学', grade: '七年级', hours: 1 });
  course.version = 5;
  course.content.teachingBlueprint = blueprint(true);
  const payload = { course, statuses: Object.fromEntries(COURSE_DESIGN_WORKSPACE_SECTIONS.map(({ key }) => [key, 'ready'])),
    pendingUpdates: [], publication: {}, jobs: { design: null, classroom: { status: 'running' } } };
  let resolve!: (response: Response) => void;
  const slow = new Promise<Response>(done => { resolve = done; });
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json(payload)).mockReturnValueOnce(slow)
    .mockResolvedValueOnce(Response.json({ message: '版本冲突，请核对。' }, { status: 409 }));
  vi.stubGlobal('fetch', fetcher);
  render(<CourseDesignWorkspace />);
  const title = await screen.findByLabelText('页面标题');
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(fetcher).toHaveBeenCalledTimes(2);
  fireEvent.change(title, { target: { value: '本地新稿' } });
  await act(async () => { resolve(Response.json({ ...payload, course: { ...course, version: 6 } })); });
  expect(title).toHaveValue('本地新稿');
  expect(screen.getByRole('alert')).toHaveTextContent('其他页面更新');
  fireEvent.click(screen.getByRole('button', { name: '保存蓝图大纲' }));
  expect(await screen.findByText('版本冲突，请核对。')).toBeInTheDocument();
  expect(JSON.parse(fetcher.mock.calls[2][1].body)).toMatchObject({ expectedVersion: 5 });
  expect(title).toHaveValue('本地新稿');
});
