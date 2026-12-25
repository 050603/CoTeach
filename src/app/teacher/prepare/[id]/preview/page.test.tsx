import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { Course } from '@/lib/session/types';
import type { CourseResourceIssue } from '@/lib/course-generation/resource-audit-server';
import type { CourseGenerationInputSummary } from '@/lib/course-design/generation-input-summary';
import { emptyResourcePackageDraft } from '@/lib/resource-package/types';
import { getStagesForCourseStagePlan } from '@/lib/system-mode';

const mocks = vi.hoisted(() => ({
  resources: [] as CourseResourceIssue[], refresh: vi.fn(), publish: vi.fn(), downloadPptx: vi.fn(), downloadPdf: vi.fn(), downloadResources: vi.fn(),
  router: { push: vi.fn(), replace: vi.fn() }, search: '', player: vi.fn(), resourcePlayer: vi.fn(), review: vi.fn(),
  generationInput: null as CourseGenerationInputSummary | null,
  repair: undefined as { status: 'idle' | 'running' | 'failed'; errorCode?: string; error?: string } | undefined,
  readiness: null as import('@/lib/classroom/new-system-course').NewSystemReadinessCheck[] | null,
}));
let course: Course;
let restoreFullscreen = () => {};
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'course' }), useRouter: () => mocks.router,
  useSearchParams: () => new URLSearchParams(mocks.search),
}));
vi.mock('@/lib/session/store', () => ({
  useHydrated: () => true, useCourse: () => course,
  useSession: () => ({ user: { name: '张老师' }, refresh: mocks.refresh, publishCourse: mocks.publish }),
}));
vi.mock('@/components/teacher/preparation-shell', () => ({ preparationThemeClassName: 'preparation-theme', PreparationShell: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/hooks/use-course-generation-preview-sync', () => ({ useCourseGenerationPreviewSync: () => ({ refreshKey: 'saved' }) }));
vi.mock('@/components/openmaic-bridge/student-stage-host', () => ({ StudentStageHost: (props: { initialSceneId?: string; mode: string; active?: boolean }) => {
  mocks.player(props); return <div data-testid="classroom-preview" data-scene={props.initialSceneId} data-mode={props.mode} data-active={props.active !== false}/>;
} }));
vi.mock('@/components/classroom/simple-stage-resources', () => ({ StudentPdfResourceViewer: () => <div>PDF 只读预览</div> }));
vi.mock('@/components/openmaic-bridge/openmaic-resource-player', () => ({ OpenMaicResourcePlayer: (props: { classroomId: string; classroomPreview?: boolean }) => { mocks.resourcePlayer(props); return <div data-testid={props.classroomPreview ? 'isolated-branch-player' : undefined}>教师资源只读预览</div>; } }));
vi.mock('@/components/teacher/teaching-tool-runbook', () => ({ TeachingToolRunbook: () => null }));
vi.mock('@/lib/course-resources/download-course-resources', () => ({ downloadCourseResources: mocks.downloadResources, downloadCoursePptx: mocks.downloadPptx, downloadCoursePdf: mocks.downloadPdf }));
vi.mock('@/lib/classroom/new-system-course', () => ({ getNewSystemCourseReadiness: () => mocks.readiness ?? [
  { id: 'basics', label: '课程信息', ok: true, message: '信息完整。' },
  { id: 'full-classroom-generation', label: '完整课程', ok: true, message: '页面完整。' },
  { id: 'timing', label: '讲授时长', ok: false, message: '实测时长仍需教师核对。' },
] }));
vi.mock('@/components/teacher/course-quality-review', async () => {
  const { useEffect } = await import('react');
  return { CourseQualityReview: (props: { onDecisionChange: (value: unknown) => void; onOpenPage: (id: string) => void; visible: boolean }) => {
    mocks.review(props);
    const { onDecisionChange } = props;
    useEffect(() => { onDecisionChange({ canConfirm: true, signature: 'a'.repeat(64), acceptedIssueIds: [], acknowledgeFailedCheck: false }); }, [onDecisionChange]);
    return props.visible ? <button onClick={() => props.onOpenPage('page-two')}>查看第二页问题</button> : null;
  } };
});
import PreviewCoursePage from './page';

beforeEach(() => {
  vi.clearAllMocks(); window.sessionStorage.clear(); mocks.repair = undefined;
  window.sessionStorage.clear();
  mocks.search = '';
  mocks.generationInput = null;
  mocks.readiness = null;
  mocks.downloadPptx.mockResolvedValue(undefined);
  mocks.downloadPdf.mockResolvedValue(undefined);
  course = {
    id: 'course', name: '教学理论与方法', subject: '教育学', grade: '本科一年级', hours: 2,
    summary: '通过真实案例理解教学方法。', drivingQuestion: '怎样理解教学？', expectedOutcome: '完成教学分析', learningObjectives: ['解释教学方法'],
    status: 'preparing', stages: [{ key: 'launch', label: '项目启动', view: 'project-launch', description: '了解项目' }, { key: 'ai-learning', label: '知识讲授', view: 'ai-learning', description: '学习知识' }], aiLearningClassroomId: 'saved-classroom',
    content: { qualityReviewRequired: true, knowledgePoints: [], _openmaicSceneOutlines: [
      { id: 'page-one', title: '教学概念', type: 'slide', stageKey: 'ai-learning', lectureSectionId: 'lesson-one', audience: 'student' },
      { id: 'page-two', title: '教学案例', type: 'slide', stageKey: 'ai-learning', lectureSectionId: 'lesson-two', audience: 'student' },
    ], knowledgeLectureSections: [
      { id: 'lesson-one', title: '理解概念', sceneOutlineIds: ['page-one'] },
      { id: 'lesson-two', title: '分析案例', sceneOutlineIds: ['page-two'] },
    ], stagePlan: { schemaVersion: 2, totalMinutes: 60, stages: [
      { key: 'launch', title: '项目启动', durationMin: 10, requirements: '阅读真实任务', outputs: '提出初步问题', teacherActions: '介绍任务情境', aiActions: '提供案例素材' },
      { key: 'ai-learning', title: '知识讲授', durationMin: 50, requirements: '完成讲授与检测', outputs: '知识小测结果', teacherActions: '查看学习情况', aiActions: '讲解知识与反馈' },
    ], reflectionQuestions: [] },
      classroomGenerationRun: { scope: 'full-course', status: 'completed', generatedOutlineIds: [], fullOutlineCount: 23 } },
  } as unknown as Course;
  mocks.resources = [{ id: 'content:source-sequence:source', type: 'source-consistency', title: '教材清单', detail: '完整来源清单待核对。' }];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.endsWith('/resource-repair')
    ? { issues: mocks.resources, repair: mocks.repair ?? { status: 'idle' }, syncRepair: { status: 'idle' } }
    : { generationInput: mocks.generationInput })));
});
afterEach(() => { cleanup(); restoreFullscreen(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function mockNativeFullscreen() {
  let element: Element | null = null;
  const properties = [[document, 'fullscreenElement'], [document, 'exitFullscreen'], [document.documentElement, 'requestFullscreen']] as const;
  const originals = properties.map(([target, key]) => Object.getOwnPropertyDescriptor(target, key));
  restoreFullscreen = () => properties.forEach(([target, key], index) => {
    if (originals[index]) Object.defineProperty(target, key, originals[index]!);
    else Reflect.deleteProperty(target, key);
  });
  const change = (value: Element | null) => {
    element = value;
    document.dispatchEvent(new Event('fullscreenchange'));
  };
  const request = vi.fn(async () => change(document.documentElement));
  const exit = vi.fn(async () => change(null));
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => element });
  Object.defineProperty(document, 'exitFullscreen', { configurable: true, value: exit });
  Object.defineProperty(document.documentElement, 'requestFullscreen', { configurable: true, value: request });
  return { request, exit, change };
}

function openMore() {
  fireEvent.keyDown(screen.getByRole('button', { name: '课程更多操作' }), { key: 'Enter' });
}

function setConfigurableCourse() {
  course.version = 7;
  course.content.stagePlan = { schemaVersion: 2, source: 'resource-package', stageMode: 'configurable', totalMinutes: 60, lessonCount: 1, minutesPerLesson: 60,
    stages: emptyResourcePackageDraft().stages.map((stage, index) => ({ ...stage, enabled: index < 2, durationMin: index === 0 ? 10 : index === 1 ? 50 : null,
      requirements: stage.key === 'launch' ? '阅读启动资料' : stage.key === 'make' ? '完成课堂实践' : stage.requirements })),
    evaluationCriteria: '', reflectionQuestions: [] };
  course.stages = getStagesForCourseStagePlan(course.content.stagePlan);
  course.resources = [
    { id: 'teacher-pdf', title: '教师课件.pdf', type: 'pdf', size: '1 MiB', downloadedBy: [], stageKey: 'launch', url: '/api/uploads/teacher-pdf' },
    { id: 'practice-file', title: '实践素材.txt', type: 'txt', size: '1 KiB', downloadedBy: [], stageKey: 'make', url: '/api/uploads/practice-file' },
  ];
  mocks.resources = [];
}

describe('course publication readiness', () => {
  it('shows saved generation failures in the course overview with a route back to progress', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.endsWith('/design-workspace')
      ? { jobs: { design: { status: 'completed' }, classroom: { status: 'failed', error: 'PRIVATE_DIAGNOSTIC' } } }
      : { issues: [], repair: { status: 'idle' }, syncRepair: { status: 'idle' } })));
    render(<PreviewCoursePage />);
    expect(await screen.findByText('课程生成异常中断，已保存当前进度，请联系管理员处理。')).toBeVisible();
    expect(screen.queryByText('PRIVATE_DIAGNOSTIC')).toBeNull();
    expect(screen.getByRole('link', { name: '查看生成状态' })).toHaveAttribute('href', '/teacher/prepare/course/verify');
  });

  it('rereads terminal resource diagnostics when the course version changes without a focus event', async () => {
    vi.useFakeTimers();
    mocks.search = 'view=checks';
    course.version = 7;
    const view = render(<PreviewCoursePage />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const reads = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/resource-repair'));
    expect(reads()).toHaveLength(1);
    expect(screen.getByText('教材清单')).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
    expect(reads()).toHaveLength(1);
    mocks.resources = [{ id: 'content:changed-source', type: 'source-consistency', title: '新版资源诊断', detail: '课程版本已变化' }];
    course = { ...course, version: 8 };
    view.rerender(<PreviewCoursePage />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(reads()).toHaveLength(2);
    expect(screen.getByText('新版资源诊断')).toBeInTheDocument();
    expect(screen.queryByText('教材清单')).not.toBeInTheDocument();
    expect(reads().every(([, init]) => !init?.method || init.method === 'GET')).toBe(true);
  });

  it('rereads server diagnostics after a rejected local repair without submitting a replacement request', async () => {
    vi.useFakeTimers();
    mocks.search = 'view=checks';
    course.version = 7;
    let submitted = false;
    const issue = { id: 'animation:page-one', type: 'teaching-tool', title: '动画诊断', detail: '原动画需要核对',
      recoveryAction: 'repair-teaching-animation', outlineId: 'page-one' };
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (!String(url).endsWith('/resource-repair')) return Response.json({ generationInput: null });
      if (init?.method === 'POST') {
        submitted = true;
        return Response.json({ error: '动画修复未接受' }, { status: 503 });
      }
      return Response.json({ issues: [{ ...issue, title: submitted ? '最新服务端诊断' : issue.title }],
        repair: { status: 'idle' }, syncRepair: { status: 'idle' },
        animationRepair: { status: submitted ? 'failed' : 'idle', version: submitted ? 5 : 4 } });
    });
    render(<PreviewCoursePage />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    fireEvent.click(screen.getByRole('button', { name: '修复此页动画' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText('最新服务端诊断')).toBeInTheDocument();
    const requests = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/resource-repair'));
    expect(requests().filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
    expect(requests().filter(([, init]) => !init?.method || init.method === 'GET')).toHaveLength(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
    expect(requests()).toHaveLength(3);
  });

  it('shares a cancellable read across all repairs, pauses hidden pages, and recovers without restarting work', async () => {
    vi.useFakeTimers();
    mocks.search = 'view=checks';
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    let reads = 0;
    vi.mocked(fetch).mockImplementation(async (url) => {
      if (!String(url).endsWith('/resource-repair')) return Response.json({ generationInput: null });
      reads += 1;
      if (reads === 2) throw new TypeError('连接中断');
      return Response.json({ issues: [], repair: { status: 'running' }, syncRepair: { status: 'running' }, animationRepair: { status: 'running', version: 4 } });
    });
    render(<PreviewCoursePage />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(reads).toBe(1);
    act(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
    expect(reads).toBe(1);
    await act(async () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(reads).toBe(2);
    expect(screen.getByText('连接中断')).toBeInTheDocument();
    expect(screen.queryByText('补齐失败')).not.toBeInTheDocument();
    expect(screen.queryByText('修复失败')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重新读取' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(reads).toBe(3);
    expect(screen.queryByText('连接中断')).not.toBeInTheDocument();
    expect(vi.mocked(fetch).mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(true);
  });

  it('labels the authorized wording revision before its preserved historical teacher review', async () => {
    mocks.search = 'view=checks';
    course.content.teacherReview = { schemaVersion: 1, courseId: course.id, classroomId: 'old-classroom', signature: 'a'.repeat(64),
      teacherId: 'teacher', confirmedAt: '2026-09-14', acceptedIssueIds: [], seal: 'b'.repeat(64) };
    course.content.teachingRevisionState = { schemaVersion: 1, changeType: 'mixed', baseClassroomRevision: 1, classroomRevision: 1,
      affectedSceneIds: [], invalidated: [], updatedAt: '2026-11-09', wordingPublication: {
        schemaVersion: 1, kind: 'course-wording-publication', courseId: course.id, teacherId: 'teacher', classroomId: 'saved-classroom',
        teacherReviewSeal: course.content.teacherReview.seal, seal: 'c'.repeat(64),
      } as never };
    render(<PreviewCoursePage />);
    await waitFor(() => expect(screen.getAllByText(/已完成授权的局部措辞修订，保留原终审依据/).length).toBeGreaterThan(0));
    expect(screen.queryByText('当前版本已终审')).not.toBeInTheDocument();
  });

  it('offers a separate explicit paid retry only for unknown media and preserves ordinary repair semantics', async () => {
    mocks.search = 'view=checks';
    mocks.resources = [{ id: 'media:image:asset', type: 'media', title: '课程图片', detail: '状态未知', recoveryAction: 'retry-unknown-media' }];
    render(<PreviewCoursePage />);
    await waitFor(() => expect(screen.getByRole('button', { name: '重新请求未知状态的媒体' })).toBeInTheDocument());
    expect(screen.getByText(/重新请求可能重复计费，已完成的资源会保留/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试缺失资源' }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true));
    expect(vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'POST')?.[1]).not.toHaveProperty('body');
    fireEvent.click(screen.getByRole('button', { name: '重新请求未知状态的媒体' }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([, init]) => typeof init?.body === 'string')).toBe(true));
    const authorized = vi.mocked(fetch).mock.calls.find(([, init]) => typeof init?.body === 'string')?.[1];
    expect(JSON.parse(authorized!.body as string)).toEqual({ retryUnknownMedia: true, requestId: expect.any(String) });
  });

  it('offers one explicit TTS replacement authorization from a structured job code without guessing the message', async () => {
    mocks.search = 'view=checks'; mocks.resources = [{ id: 'tts:page-one:speech', type: 'tts', title: '课堂讲解', detail: '配置语音未生成' }];
    mocks.repair = { status: 'failed', errorCode: 'CLASSROOM_TTS_RESULT_UNKNOWN', error: '供应商暂未完成' };
    render(<PreviewCoursePage />);
    const button = await screen.findByRole('button', { name: '恢复未知状态的语音' }); fireEvent.click(button);
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1));
    const sent = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'POST')?.[1];
    expect(JSON.parse(sent!.body as string)).toEqual({ retryUnknownMedia: true, requestId: expect.any(String) });
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
  });

  it('offers TTS recovery directly from saved resource failure codes before a resource job has run', async () => {
    mocks.search = 'view=checks'; mocks.resources = [{ id: 'tts:page-one:speech', type: 'tts', title: '课堂讲解', detail: '原稿保留',
      code: 'CLASSROOM_TTS_RESULT_UNKNOWN', recoveryAction: 'retry-unknown-media' }];
    render(<PreviewCoursePage />);
    expect(await screen.findByRole('button', { name: '恢复未知状态的语音' })).toBeEnabled();
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it.each(['CLASSROOM_TTS_RECOVERY_BUDGET_EXHAUSTED', 'CLASSROOM_TTS_REQUEST_CHANGED'])('does not repurchase TTS for %s and exposes the existing inspection/configuration route', async code => {
    mocks.search = 'view=checks'; mocks.resources = [{ id: 'tts:page-one:speech', type: 'tts', title: '课堂讲解', detail: '原内容保留',
      code, recoveryAction: 'retry-unknown-media' }];
    mocks.repair = { status: 'failed', errorCode: code, error: '仍需处理当前条件' };
    render(<PreviewCoursePage />);
    const inspect = await screen.findByRole('link', { name: '查看已保存内容与诊断' });
    expect(inspect).toHaveAttribute('href', expect.stringContaining('/teacher/prepare/course/verify/edit?section=classroom'));
    if (code === 'CLASSROOM_TTS_RECOVERY_BUDGET_EXHAUSTED') expect(screen.getByRole('button', { name: '重试缺失资源' })).toBeDisabled();
    else expect(screen.getByRole('button', { name: '核对配置后继续补齐' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: '恢复未知状态的语音' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重新请求未知状态的媒体' })).not.toBeInTheDocument();
    if (code === 'CLASSROOM_TTS_REQUEST_CHANGED') expect(screen.getByRole('link', { name: '核对语音服务配置' })).toHaveAttribute('href', expect.stringContaining('&section=ai&tab=tts'));
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
    if (code === 'CLASSROOM_TTS_REQUEST_CHANGED') {
      fireEvent.click(screen.getByRole('button', { name: '核对配置后继续补齐' }));
      await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1));
      expect(vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'POST')?.[1]).not.toHaveProperty('body');
    } else fireEvent.click(screen.getByRole('button', { name: '重试缺失资源' }));
  });

  it('continues a saved supplier download without authorizing another paid TTS request', async () => {
    mocks.search = 'view=checks'; mocks.resources = [{ id: 'tts:page-one:speech', type: 'tts', title: '课堂讲解', detail: '供应商结果已保留', code: 'CLASSROOM_TTS_DOWNLOAD_INCOMPLETE' }];
    render(<PreviewCoursePage />);
    fireEvent.click(await screen.findByRole('button', { name: '继续下载并补齐语音' }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1));
    expect(vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'POST')?.[1]).not.toHaveProperty('body');
    expect(screen.queryByRole('button', { name: '恢复未知状态的语音' })).not.toBeInTheDocument();
  });

  it('prefers a known saved download over an older unknown-TTS failure instead of offering another purchase', async () => {
    mocks.search = 'view=checks'; mocks.resources = [{ id: 'tts:page-one:speech', type: 'tts', title: '课堂讲解', detail: '旧诊断',
      code: 'CLASSROOM_TTS_RESULT_UNKNOWN', recoveryAction: 'retry-unknown-media' }];
    mocks.repair = { status: 'failed', errorCode: 'CLASSROOM_TTS_DOWNLOAD_INCOMPLETE', error: '已有结果待下载' };
    render(<PreviewCoursePage />);
    expect(await screen.findByRole('button', { name: '继续下载并补齐语音' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: '恢复未知状态的语音' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重新请求未知状态的媒体' })).not.toBeInTheDocument();
  });

  it.each(['job', 'resource'])('requires explicit authorization for an expired TTS result reported by %s', async source => {
    mocks.search = 'view=checks'; mocks.resources = [{ id: 'tts:page-one:speech', type: 'tts', title: '课堂讲解', detail: '原结果保留',
      ...(source === 'resource' ? { code: 'CLASSROOM_TTS_PROVIDER_RESULT_EXPIRED', recoveryAction: 'retry-unknown-media' as const } : {}) }];
    if (source === 'job') mocks.repair = { status: 'failed', errorCode: 'CLASSROOM_TTS_PROVIDER_RESULT_EXPIRED', error: '原结果下载地址已过期' };
    render(<PreviewCoursePage />);
    const authorization = await screen.findByRole('button', { name: '替代已过期的语音结果' });
    expect(screen.getByText(/普通补齐只继续下载/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试缺失资源' }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1));
    expect(vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'POST')?.[1]).not.toHaveProperty('body');
    fireEvent.click(authorization);
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(2));
    const authorized = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')[1][1];
    expect(JSON.parse(authorized!.body as string)).toEqual({ retryUnknownMedia: true, requestId: expect.any(String) });
  });

  it('does not replace a result when a current download status supersedes an older expiry diagnostic', async () => {
    mocks.search = 'view=checks'; mocks.resources = [{ id: 'tts:page-one:speech', type: 'tts', title: '课堂讲解', detail: '旧过期诊断',
      code: 'CLASSROOM_TTS_PROVIDER_RESULT_EXPIRED', recoveryAction: 'retry-unknown-media' }];
    mocks.repair = { status: 'failed', errorCode: 'CLASSROOM_TTS_DOWNLOAD_INCOMPLETE', error: '当前下载可继续' };
    render(<PreviewCoursePage />);
    expect(await screen.findByRole('button', { name: '继续下载并补齐语音' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: '替代已过期的语音结果' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重新请求未知状态的媒体' })).not.toBeInTheDocument();
  });

  it('never infers a paid TTS retry from error prose', async () => {
    mocks.search = 'view=checks'; mocks.resources = [{ id: 'tts:page-one:speech', type: 'tts', title: '课堂讲解', detail: '状态未知' }];
    mocks.repair = { status: 'failed', error: 'CLASSROOM_TTS_RESULT_UNKNOWN' };
    render(<PreviewCoursePage />);
    await screen.findByText(/课程资源暂未补齐。请联系管理员/);
    expect(screen.queryByText('CLASSROOM_TTS_RESULT_UNKNOWN')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '恢复未知状态的语音' })).not.toBeInTheDocument();
  });

  it('reuses an unacknowledged authorization after remount and fences duplicate clicks', async () => {
    mocks.search = 'view=checks'; mocks.resources = [{ id: 'tts:page-one:speech', type: 'tts', title: '课堂讲解', detail: '原稿保留', code: 'CLASSROOM_TTS_RESULT_UNKNOWN' }];
    const originalFetch = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (init?.method === 'POST') throw new Error('连接在确认前中断');
      return originalFetch(url, init);
    });
    const first = render(<PreviewCoursePage />);
    fireEvent.click(await screen.findByRole('button', { name: '恢复未知状态的语音' }));
    await waitFor(() => expect(screen.getByText(/课程资源暂未补齐。请联系管理员/)).toBeInTheDocument());
    expect(screen.queryByText('连接在确认前中断')).not.toBeInTheDocument();
    first.unmount(); render(<PreviewCoursePage />);
    const again = await screen.findByRole('button', { name: '恢复未知状态的语音' });
    fireEvent.click(again); fireEvent.click(again);
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(2));
    const authorizations = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(init!.body as string).requestId);
    expect(new Set(authorizations).size).toBe(1);
  });

  it('offers a versioned local animation repair and preserves diagnostics until a candidate is adopted', async () => {
    mocks.search = 'view=checks'; course.version = 7;
    mocks.resources = [{ id: 'animation:page-one', type: 'teaching-tool', title: '教学概念', detail: '动画对象遮挡',
      recoveryAction: 'repair-teaching-animation', outlineId: 'page-one' }];
    vi.mocked(fetch).mockImplementation(async (url, init) => Response.json(String(url).endsWith('/resource-repair')
      ? { issues: mocks.resources, repair: { status: 'idle' }, syncRepair: { status: 'idle' },
        animationRepair: { status: init?.method === 'POST' ? 'queued' : 'idle', version: 4 } }
      : { generationInput: null }));
    render(<PreviewCoursePage />);
    const button = await screen.findByRole('button', { name: '修复此页动画' });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true));
    const sent = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'POST')?.[1];
    expect(JSON.parse(sent!.body as string)).toEqual({ mode: 'teaching-animation', outlineId: 'page-one',
      requestId: expect.any(String), expectedVersion: 4, expectedCourseVersion: 7 });
    expect(screen.getByText(/动画对象遮挡/)).toBeInTheDocument();
    expect(await screen.findByText(/动画局部修复已排队/)).toBeInTheDocument();
    expect(button).toBeDisabled();
  });

  it('uses standard names in content navigation and settings while preserving lesson-plan titles', () => {
    setConfigurableCourse();
    const sourceTitles = ['教师导入', '学生与AI讲师学习', '小组项目实践', '成果展示', '反思评价'];
    course.content.stagePlan!.stages = course.content.stagePlan!.stages.map((stage, index) => ({ ...stage, title: sourceTitles[index], enabled: true }));
    course.stages = course.stages.map((stage) => ({ ...stage, label: sourceTitles[course.content.stagePlan!.stages.findIndex((item) => item.key === stage.key)] }));
    const original = structuredClone(course);
    mocks.search = 'view=content&stage=ai-learning';
    const { unmount } = render(<PreviewCoursePage />);
    const navigation = within(screen.getByRole('navigation', { name: '教学阶段' }));
    expect(navigation.getByRole('button', { name: /知识讲授/ })).toBeInTheDocument();
    expect(navigation.getByRole('button', { name: /项目实践/ })).toBeInTheDocument();
    expect(navigation.queryByRole('button', { name: /学生与AI讲师学习|小组项目实践/ })).not.toBeInTheDocument();
    unmount();
    mocks.search = 'view=settings';
    render(<PreviewCoursePage />);
    expect(screen.getByText('知识讲授', { selector: 'dt' })).toBeInTheDocument();
    expect(screen.getByText('项目实践', { selector: 'dt' })).toBeInTheDocument();
    expect(course).toEqual(original);
  });

  it('shows five slots and saves optional-stage switches with version protection while retaining resources', async () => {
    setConfigurableCourse();
    const originalResources = course.resources;
    const requests: unknown[] = [];
    const originalFetch = vi.mocked(fetch).getMockImplementation()!;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (!url.endsWith('/stage-settings')) return originalFetch(url, init);
      const body = JSON.parse(String(init?.body));
      requests.push(body);
      course = { ...course, version: (course.version ?? 0) + 1, content: { ...course.content,
        stagePlan: { ...course.content.stagePlan!, stages: course.content.stagePlan!.stages.map((stage) => stage.key === body.stageKey ? { ...stage, enabled: body.enabled } : stage) } } };
      course.stages = getStagesForCourseStagePlan(course.content.stagePlan);
      return Response.json({ course });
    }));
    render(<PreviewCoursePage />);
    expect(screen.getAllByRole('switch')).toHaveLength(5);
    expect(screen.getByRole('switch', { name: '知识讲授阶段' })).toBeChecked();
    expect(screen.getByRole('switch', { name: '知识讲授阶段' })).toBeDisabled();
    expect(screen.getByRole('switch', { name: '项目实践阶段' })).not.toBeChecked();
    fireEvent.click(screen.getByRole('switch', { name: '项目启动阶段' }));
    await waitFor(() => expect(screen.getByRole('switch', { name: '项目启动阶段' })).not.toBeChecked());
    expect(requests).toEqual([{ stageKey: 'launch', enabled: false, expectedVersion: 7 }]);
    expect(mocks.refresh).toHaveBeenCalledWith('teacher');
    fireEvent.click(screen.getByRole('switch', { name: '项目启动阶段' }));
    await waitFor(() => expect(screen.getByRole('switch', { name: '项目启动阶段' })).toBeChecked());
    expect(requests[1]).toEqual({ stageKey: 'launch', enabled: true, expectedVersion: 8 });
    expect(course.resources).toBe(originalResources);
    expect(course.aiLearningClassroomId).toBe('saved-classroom');
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('design-generation') || String(url).endsWith('/generation'))).toBe(false);
  });

  it.each(['default', 'collaborative', 'no-plan'])('offers five stage switches for a legacy %s course without migrating it during reads', async (kind) => {
    course.version = 7;
    if (kind === 'no-plan') delete course.content.stagePlan;
    else course.content.stagePlan!.stageMode = 'default';
    if (kind === 'collaborative') course.content.preparationSource = 'collaborative-preparation';
    const saved = structuredClone(course);
    const requests: unknown[] = [];
    const originalFetch = vi.mocked(fetch).getMockImplementation()!;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (!url.endsWith('/stage-settings')) return originalFetch(url, init);
      requests.push(JSON.parse(String(init?.body)));
      return Response.json({ course });
    }));
    render(<PreviewCoursePage />);
    expect(screen.getAllByRole('switch')).toHaveLength(5);
    expect(screen.getByRole('switch', { name: '知识讲授阶段' })).toBeChecked();
    expect(screen.getByRole('switch', { name: '知识讲授阶段' })).toBeDisabled();
    expect(screen.getByRole('switch', { name: '项目启动阶段' })).toBeChecked();
    expect(screen.getByRole('switch', { name: '项目实践阶段' })).not.toBeChecked();
    expect(screen.getByRole('switch', { name: '成果展示阶段' })).not.toBeChecked();
    expect(screen.getByRole('switch', { name: '反思评价阶段' })).not.toBeChecked();
    for (const name of ['项目启动阶段', '项目实践阶段', '成果展示阶段', '反思评价阶段']) expect(screen.getByRole('switch', { name })).toBeEnabled();
    expect(course).toEqual(saved);
    expect(requests).toEqual([]);
    fireEvent.click(screen.getByRole('switch', { name: '项目实践阶段' }));
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledWith('teacher'));
    expect(requests).toEqual([{ stageKey: 'make', enabled: true, expectedVersion: 7 }]);
  });

  it('retains the current stage switch and reports a refresh conflict when its saved version changed', async () => {
    setConfigurableCourse();
    const originalFetch = vi.mocked(fetch).getMockImplementation()!;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => url.endsWith('/stage-settings')
      ? Response.json({ error: 'COURSE_VERSION_CONFLICT' }, { status: 409 }) : originalFetch(url, init)));
    render(<PreviewCoursePage />);
    fireEvent.click(screen.getByRole('switch', { name: '项目启动阶段' }));
    expect(await screen.findByText('课程已更新，请刷新页面后重试。')).toBeVisible();
    expect(screen.getByRole('switch', { name: '项目启动阶段' })).toBeChecked();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it('keeps downloads in the secondary menu and guards both while exporting', async () => {
    let finish!: () => void;
    mocks.downloadPptx.mockImplementationOnce(async (_id, onProgress) => {
      onProgress({ completed: 2, total: 10 });
      await new Promise<void>((resolve) => { finish = resolve; });
    });
    render(<PreviewCoursePage />);
    expect(screen.queryByRole('menuitem', { name: '下载 PPT' })).not.toBeInTheDocument();
    openMore();
    fireEvent.click(await screen.findByRole('menuitem', { name: '下载 PPT' }));
    await screen.findByRole('menuitem', { name: '正在导出 2/10 页…' });
    expect(mocks.downloadPptx).toHaveBeenCalledWith('course', expect.any(Function));
    expect(mocks.downloadResources).not.toHaveBeenCalled();
    expect(screen.getByRole('menuitem', { name: '下载 PDF' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('menuitem', { name: '下载课程资源' })).toHaveAttribute('aria-disabled', 'true');
    await act(async () => finish());
    expect(screen.getByRole('menuitem', { name: '下载 PPT' })).not.toHaveAttribute('aria-disabled');
    expect(screen.getByRole('menuitem', { name: '下载课程资源' })).not.toHaveAttribute('aria-disabled');
  });

  it('allows retrying the PPT download after a rendering failure', async () => {
    mocks.downloadPptx.mockRejectedValueOnce(new Error('第 1 页图片缺失'));
    render(<PreviewCoursePage />);
    openMore();
    fireEvent.click(await screen.findByRole('menuitem', { name: '下载 PPT' }));
    await waitFor(() => expect(screen.getByRole('menuitem', { name: '下载 PPT' })).not.toHaveAttribute('aria-disabled'));
    fireEvent.click(screen.getByRole('menuitem', { name: '下载 PPT' }));
    await waitFor(() => expect(mocks.downloadPptx).toHaveBeenCalledTimes(2));
  });

  it('downloads PDF from the same menu and excludes other exports until every view completes', async () => {
    let finish!: () => void;
    mocks.downloadPdf.mockImplementationOnce(async (_id, onProgress) => {
      onProgress({ completed: 1, total: 3 });
      await new Promise<void>((resolve) => { finish = resolve; });
    });
    render(<PreviewCoursePage />);
    expect(screen.queryByRole('menuitem', { name: '下载 PDF' })).not.toBeInTheDocument();
    openMore();
    fireEvent.click(await screen.findByRole('menuitem', { name: '下载 PDF' }));
    await screen.findByRole('menuitem', { name: '正在导出 PDF 1/3 页…' });
    expect(mocks.downloadPdf).toHaveBeenCalledWith('course', expect.any(Function));
    expect(screen.getByRole('menuitem', { name: '下载 PPT' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('menuitem', { name: '下载课程资源' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('status', { hidden: true })).toHaveTextContent('正在导出 PDF：1/3 页');
    await act(async () => finish());
    expect(screen.getByRole('menuitem', { name: '下载 PDF' })).not.toHaveAttribute('aria-disabled');
    expect(screen.getByRole('menuitem', { name: '下载 PPT' })).not.toHaveAttribute('aria-disabled');
    expect(mocks.downloadPptx).not.toHaveBeenCalled();
    expect(mocks.downloadResources).not.toHaveBeenCalled();
  });

  it('allows retrying the PDF download after a later phase fails', async () => {
    mocks.downloadPdf.mockRejectedValueOnce(new Error('步骤 2/2 图片缺失'));
    render(<PreviewCoursePage />);
    openMore();
    fireEvent.click(await screen.findByRole('menuitem', { name: '下载 PDF' }));
    await waitFor(() => expect(screen.getByRole('menuitem', { name: '下载 PDF' })).not.toHaveAttribute('aria-disabled'));
    fireEvent.click(screen.getByRole('menuitem', { name: '下载 PDF' }));
    await waitFor(() => expect(mocks.downloadPdf).toHaveBeenCalledTimes(2));
  });

  it('allows publication with advisory diagnostics and keeps their details available in checks', async () => {
    mocks.search = 'view=checks';
    render(<PreviewCoursePage />);
    await waitFor(() => expect(screen.getByRole('button', { name: '确认并发布' })).toBeEnabled());
    expect(screen.getByText('未发布 · 可以发布')).toBeVisible();
    const timing = screen.getAllByText('实测时长仍需教师核对。')[0];
    expect(timing.closest('details')).not.toHaveAttribute('open');
    fireEvent.click(within(timing.closest('details')!).getByText('课程核对提示'));
    expect(timing).toBeVisible();
    expect(screen.getByText('完整来源清单待核对。', { exact: false })).toBeInTheDocument();
    expect(screen.queryByText('影响发布')).toBeNull();
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it('still disables publication when an actual narration audio file is missing', async () => {
    mocks.resources.push({ id: 'tts:scene:speech', type: 'tts', title: '讲解音频', detail: '语音文件不存在。' });
    render(<PreviewCoursePage />);
    await screen.findByText('还有 1 项课程资源需要处理');
    expect(screen.getByRole('button', { name: '确认并发布' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /还有 1 项课程资源需要处理/ }));
    expect(mocks.router.push).toHaveBeenCalledWith('/teacher/prepare/course/preview?view=checks', { scroll: false });
    expect(mocks.publish).not.toHaveBeenCalled();
  });
});

describe('course detail navigation and previews', () => {
  it('keeps closed-stage materials accessible and uploads supplements without reopening the stage', async () => {
    setConfigurableCourse();
    mocks.search = 'view=content&stage=make';
    const originalFetch = vi.mocked(fetch).getMockImplementation()!;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => url === '/api/uploads'
      ? Response.json({ id: 'supplement', url: '/api/uploads/supplement', boundToCourse: false }) : originalFetch(url, init)));
    mocks.refresh.mockImplementationOnce(async () => {
      course = { ...course, version: 8, resources: [...(course.resources ?? []), { id: 'supplement', title: '补充实践.txt', type: 'txt', size: '1 KiB', downloadedBy: [], stageKey: 'make', url: '/api/uploads/supplement' }] };
    });
    const view = render(<PreviewCoursePage />);
    expect(within(screen.getByRole('navigation', { name: '教学阶段' })).getAllByRole('button').map((button) => button.textContent)).toEqual(['01项目启动', '02知识讲授']);
    expect(screen.getByText('本阶段已关闭，仍可查看和补充资料与活动。')).toBeVisible();
    expect(screen.getByText('实践素材.txt')).toBeVisible();
    await waitFor(() => expect(screen.getByLabelText('补充阶段资料')).toBeEnabled());
    fireEvent.change(screen.getByLabelText('补充阶段资料'), { target: { files: [new File(['practice'], '补充实践.txt', { type: 'text/plain' })] } });
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledWith('teacher'));
    view.rerender(<PreviewCoursePage />);
    expect(screen.getByText('补充实践.txt')).toBeVisible();
    const upload = vi.mocked(fetch).mock.calls.find(([url]) => String(url) === '/api/uploads')?.[1]?.body as FormData;
    expect(upload.get('courseId')).toBe('course');
    expect(upload.get('stageKey')).toBe('make');
    expect(upload.get('bindAsCourseResource')).toBe('true');
    expect(course.content.stagePlan!.stages.find((stage) => stage.key === 'make')!.enabled).toBe(false);
    const binding = vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith('/stage-settings'));
    expect(JSON.parse(String(binding?.[1]?.body))).toEqual({ action: 'attach-resource', stageKey: 'make', uploadId: 'supplement', expectedVersion: 7 });
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('design-generation'))).toBe(false);
  });

  it('restores a pending upload receipt only after mounting, keeping the initial server markup stable', async () => {
    setConfigurableCourse();
    mocks.search = 'view=content&stage=make';
    window.sessionStorage.setItem('openpbl:stage-resource-binding:course:make', JSON.stringify({ id: 'pending-file', fileName: '待保存资料.txt' }));
    expect(renderToString(<PreviewCoursePage />)).not.toContain('待保存资料.txt');
    render(<PreviewCoursePage />);
    expect(await screen.findByText('待保存资料.txt · 尚未保存到课程')).toBeVisible();
    expect(screen.getByLabelText('补充阶段资料')).toBeDisabled();
  });

  it('retries saving an uploaded file after a binding failure and remount without uploading it again', async () => {
    setConfigurableCourse();
    mocks.search = 'view=content&stage=make';
    let bindingRequests = 0;
    const originalFetch = vi.mocked(fetch).getMockImplementation()!;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/uploads') return Response.json({ id: 'supplement', url: '/api/uploads/supplement', boundToCourse: false });
      if (url.endsWith('/stage-settings')) {
        bindingRequests += 1;
        return bindingRequests === 1 ? Response.json({ message: '文件已上传，尚未保存到课程，请重试保存资料。' }, { status: 503 }) : Response.json({ course });
      }
      return originalFetch(url, init);
    }));
    const first = render(<PreviewCoursePage />);
    await waitFor(() => expect(screen.getByLabelText('补充阶段资料')).toBeEnabled());
    fireEvent.change(screen.getByLabelText('补充阶段资料'), { target: { files: [new File(['practice'], '补充实践.txt', { type: 'text/plain' })] } });
    expect(await screen.findByText('文件已上传，尚未保存到课程，请重试保存资料。')).toBeVisible();
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(screen.getByLabelText('补充阶段资料')).toBeDisabled();
    first.unmount();
    render(<PreviewCoursePage />);
    expect(await screen.findByText('补充实践.txt · 尚未保存到课程')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '重新保存资料' }));
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledWith('teacher'));
    await waitFor(() => expect(screen.getByLabelText('补充阶段资料')).toBeEnabled());
    expect(bindingRequests).toBe(2);
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url) === '/api/uploads')).toHaveLength(1);
    expect(course.content.stagePlan!.stages.find((stage) => stage.key === 'make')!.enabled).toBe(false);
  });

  it('opens a readable overview with five destinations and no diagnostic rail ahead of content', async () => {
    render(<PreviewCoursePage />);
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['课程总览', '教学内容', '课程资料', '课程设置', '检查与发布']);
    expect(screen.getByRole('tab', { name: '课程总览' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('heading', { name: '教学流程' })).toBeVisible();
    expect(screen.queryByRole('complementary', { name: '课程发布状态' })).toBeNull();
    expect(mocks.player).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /02.*知识讲授/ }));
    expect(mocks.router.push).toHaveBeenCalledWith('/teacher/prepare/course/preview?view=content&stage=ai-learning', { scroll: false });
    await waitFor(() => expect(screen.getByRole('button', { name: '确认并发布' })).toBeEnabled());
  });

  it.each(['overview', 'materials', 'settings', 'checks'])('locates a section in %s without leaving the current course context', (destination) => {
    mocks.search = `view=${destination}&stage=ai-learning&sceneId=page-two`;
    render(<PreviewCoursePage />);
    const navigation = within(screen.getByRole('navigation', { name: '当前页章节' }));
    const links = navigation.getAllByRole('link');
    for (const link of links) expect(document.getElementById(link.getAttribute('href')!.slice(1))).not.toBeNull();
    const last = links.at(-1)!;
    const section = document.getElementById(last.getAttribute('href')!.slice(1))!;
    section.scrollIntoView = vi.fn();
    fireEvent.click(last);
    expect(section.scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'instant' });
    expect(section).toHaveFocus();
    expect(mocks.router.push).not.toHaveBeenCalled();
    expect(mocks.router.replace).not.toHaveBeenCalled();
  });

  it('returns from the publication conditions to the review section without another navigation', async () => {
    mocks.search = 'view=checks&stage=ai-learning&sceneId=page-two';
    render(<PreviewCoursePage />);
    const section = document.getElementById('course-review')!;
    section.scrollIntoView = vi.fn();
    fireEvent.click(await screen.findByRole('button', { name: '打开检查与终审' }));
    expect(section.scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'instant' });
    expect(section).toHaveFocus();
    expect(mocks.router.push).not.toHaveBeenCalled();
  });

  it.each(['pages', 'student'])('keeps the old %s link working as a real page preview', async (view) => {
    mocks.search = `view=${view}&section=lesson-two&sceneId=page-two`;
    render(<PreviewCoursePage />);
    expect(screen.getByRole('tab', { name: '教学内容' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('classroom-preview')).toHaveAttribute('data-scene', 'page-two');
    expect(screen.getByTestId('classroom-preview')).toHaveAttribute('data-mode', 'teacher-preview');
    expect(screen.queryByRole('complementary', { name: '小节与页面' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /课程目录/ })).not.toBeInTheDocument();
    const edit = new URL(screen.getByRole('link', { name: '编辑当前页' }).getAttribute('href')!, 'http://localhost');
    expect(edit.searchParams.get('sceneId')).toBe('page-two');
    expect(edit.searchParams.get('returnTo')).toBe(`/teacher/prepare/course/preview?${mocks.search}`);
    await waitFor(() => expect(mocks.review).toHaveBeenCalled());
  });

  it('restores the URL page and keeps the current stage and section when switching tabs', () => {
    mocks.search = 'view=content&stage=ai-learning&section=lesson-two&sceneId=page-two';
    const view = render(<PreviewCoursePage />);
    expect(screen.getByTestId('classroom-preview')).toHaveAttribute('data-scene', 'page-two');
    expect(screen.getByRole('heading', { name: '教学案例' })).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: '课程资料' }));
    expect(mocks.router.push).toHaveBeenLastCalledWith('/teacher/prepare/course/preview?view=materials&stage=ai-learning&section=lesson-two&sceneId=page-two', { scroll: false });
    mocks.search = 'view=content&stage=ai-learning&section=lesson-one&sceneId=page-one';
    view.rerender(<PreviewCoursePage />);
    expect(screen.getByTestId('classroom-preview')).toHaveAttribute('data-scene', 'page-one');
    expect(screen.getByRole('heading', { name: '教学概念' })).toBeVisible();
  });

  it('keeps the player in its slot while the surrounding content scrolls and pages change', () => {
    mocks.search = 'view=content&stage=ai-learning';
    const { container, rerender } = render(<PreviewCoursePage />);
    const viewport = container.querySelector('[data-course-preview-viewport]');
    const player = screen.getByTestId('classroom-preview');
    fireEvent.scroll(window);
    fireEvent.scroll(container.querySelector('[data-course-detail-workspace]')!);
    expect(viewport).not.toHaveAttribute('style');
    mocks.search = 'view=content&stage=ai-learning&sceneId=page-two';
    rerender(<PreviewCoursePage />);
    expect(screen.getByTestId('classroom-preview')).toBe(player);
    expect(player).toHaveAttribute('data-scene', 'page-two');
    expect(player).toHaveAttribute('data-mode', 'teacher-preview');
    expect(viewport).not.toHaveAttribute('style');
  });

  it('expands the same read-only player and restores navigation on button and native fullscreen exit', async () => {
    const fullscreen = mockNativeFullscreen();
    mocks.search = 'view=content&stage=ai-learning&sceneId=page-two';
    const { container } = render(<PreviewCoursePage />);
    const player = screen.getByTestId('classroom-preview');
    const navigation = screen.getByRole('tab', { name: '课程总览' }).closest('aside')!;
    fireEvent.click(screen.getByRole('button', { name: '全屏预览' }));
    await waitFor(() => expect(fullscreen.request).toHaveBeenCalledOnce());
    expect(container.querySelector('[data-course-preview-fullscreen]')).toContainElement(player);
    expect(navigation.inert).toBe(true);
    expect(document.body.style.overflow).toBe('hidden');
    expect(player).toHaveAttribute('data-scene', 'page-two');
    expect(player).toHaveAttribute('data-mode', 'teacher-preview');
    fireEvent.click(screen.getByRole('button', { name: '退出全屏预览' }));
    await waitFor(() => expect(container.querySelector('[data-course-preview-fullscreen]')).toBeNull());
    expect(fullscreen.exit).toHaveBeenCalledOnce();
    expect(screen.getByTestId('classroom-preview')).toBe(player);
    expect(navigation.inert).toBeFalsy();
    expect(document.body.style.overflow).not.toBe('hidden');
    fireEvent.click(screen.getByRole('button', { name: '全屏预览' }));
    await waitFor(() => expect(fullscreen.request).toHaveBeenCalledTimes(2));
    act(() => fullscreen.change(null));
    expect(screen.getByRole('button', { name: '全屏预览' })).toHaveAttribute('aria-pressed', 'false');
    expect(navigation.inert).toBeFalsy();
    expect(screen.getByTestId('classroom-preview')).toBe(player);
  });

  it('keeps the embedded preview usable when the browser rejects fullscreen', async () => {
    const fullscreen = mockNativeFullscreen();
    fullscreen.request.mockRejectedValue(new Error('Denied'));
    mocks.search = 'view=content&stage=ai-learning';
    const { container } = render(<PreviewCoursePage />);
    const player = screen.getByTestId('classroom-preview');
    fireEvent.click(screen.getByRole('button', { name: '全屏预览' }));
    await expect(screen.findByRole('status')).resolves.toHaveTextContent('浏览器未允许全屏');
    expect(container.querySelector('[data-course-preview-fullscreen]')).toBeNull();
    expect(screen.getByTestId('classroom-preview')).toBe(player);
    // Navigation is restored by the fullscreen effect cleanup after the
    // rejected request has updated the layout.
    await waitFor(() => expect(screen.getByRole('tab', { name: '课程总览' }).closest('aside')!.inert).toBeFalsy());
  });

  it('cleans up fullscreen when browser navigation changes the teaching stage', async () => {
    const fullscreen = mockNativeFullscreen();
    mocks.search = 'view=content&stage=ai-learning';
    const { container, rerender } = render(<PreviewCoursePage />);
    fireEvent.click(screen.getByRole('button', { name: '全屏预览' }));
    await waitFor(() => expect(fullscreen.request).toHaveBeenCalledOnce());
    mocks.search = 'view=content&stage=launch';
    rerender(<PreviewCoursePage />);
    await waitFor(() => expect(fullscreen.exit).toHaveBeenCalledOnce());
    expect(screen.getByRole('tab', { name: '课程总览' }).closest('aside')!.inert).toBeFalsy();
    expect(document.body.style.overflow).not.toBe('hidden');
    mocks.search = 'view=content&stage=ai-learning';
    rerender(<PreviewCoursePage />);
    expect(container.querySelector('[data-course-preview-fullscreen]')).toBeNull();
    expect(screen.getByRole('button', { name: '全屏预览' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('resets content scrolling when changing destination without losing the selected page', () => {
    mocks.search = 'view=content&stage=ai-learning&sceneId=page-two';
    const { container, rerender } = render(<PreviewCoursePage />);
    const workspace = container.querySelector('[data-course-detail-workspace]')!;
    workspace.scrollTop = 450;
    mocks.search = 'view=settings&stage=ai-learning&sceneId=page-two';
    rerender(<PreviewCoursePage />);
    expect(workspace.scrollTop).toBe(0);
    workspace.scrollTop = 320;
    mocks.search = 'view=content&stage=ai-learning&sceneId=page-two';
    rerender(<PreviewCoursePage />);
    expect(workspace.scrollTop).toBe(0);
    expect(screen.getByTestId('classroom-preview')).toHaveAttribute('data-scene', 'page-two');
  });

  it('consolidates the test lesson identity and page counts in the course header', () => {
    course.content.classroomGenerationRun = { scope: 'test-lesson', status: 'completed', generatedOutlineIds: ['page-one', 'page-two'], fullOutlineCount: 29,
      testLesson: { sectionId: 'lesson-one', sectionTitle: '决策类型', sceneOutlineIds: ['page-one', 'page-two'], durationSeconds: 120 } };
    render(<PreviewCoursePage />);
    const header = screen.getByRole('heading', { name: course.name }).closest('header')!;
    expect(within(header).getByText('测试一节 · 不可发布')).toBeVisible();
    expect(within(header).getByText('预览“决策类型” · 2 页 / 完整大纲 29 页')).toBeVisible();
    expect(screen.queryByText(/待扩展为完整课程|当前预览/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '继续生成完整课程' })).toBeEnabled();
  });

  it('keeps the main preview mounted and inactive while the complete branch runs in an isolated player', () => {
    mocks.search = 'view=content&stage=ai-learning&sceneId=page-two';
    course.content.adaptiveLearningPlan = { enabled: true, status: 'teacher-confirmed', timeBudgetMin: 5, thresholds: { enrichmentMasteryMin: 80 }, pretest: { questions: [] }, branches: [{
      id: 'branch', title: '完整分支课堂', enabled: true, kind: 'extension',
      preparedResource: { status: 'ready', classroomId: 'branch-room', scenesCount: 3 },
    }] } as unknown as NonNullable<Course['content']['adaptiveLearningPlan']>;
    const view = render(<PreviewCoursePage />);
    const main = screen.getByTestId('classroom-preview');
    expect(main).toHaveAttribute('data-active', 'true');
    mocks.search += '&classroomId=branch-room';
    view.rerender(<PreviewCoursePage />);
    expect(screen.getByTestId('classroom-preview')).toBe(main);
    expect(main).toHaveAttribute('data-active', 'false');
    expect(screen.getAllByTestId('classroom-preview')).toHaveLength(1);
    expect(screen.getByTestId('isolated-branch-player')).toBeInTheDocument();
    expect(mocks.resourcePlayer).toHaveBeenLastCalledWith(expect.objectContaining({ classroomId: 'branch-room', classroomPreview: true }));
    fireEvent.click(screen.getByRole('button', { name: '关闭课堂实景' }));
    expect(mocks.router.push).toHaveBeenLastCalledWith('/teacher/prepare/course/preview?view=content&stage=ai-learning&sceneId=page-two', { scroll: false });
    mocks.search = 'view=content&stage=ai-learning&sceneId=page-two';
    view.rerender(<PreviewCoursePage />);
    expect(screen.getByTestId('classroom-preview')).toBe(main);
    expect(main).toHaveAttribute('data-active', 'true');
    expect(screen.queryByTestId('isolated-branch-player')).not.toBeInTheDocument();
  });

  it('opens a review issue directly on its lesson page and returns to the same checks context', async () => {
    mocks.search = 'view=checks&stage=ai-learning&section=lesson-two';
    render(<PreviewCoursePage />);
    fireEvent.click(await screen.findByRole('button', { name: '查看第二页问题' }));
    expect(mocks.router.push).toHaveBeenCalledWith('/teacher/prepare/course/preview?view=content&stage=ai-learning&section=lesson-two&sceneId=page-two', { scroll: false });
    expect(mocks.review).toHaveBeenCalledWith(expect.objectContaining({ returnTo: '/teacher/prepare/course/preview?view=checks&stage=ai-learning&section=lesson-two' }));
  });

  it('shows the actual stage responsibilities without mounting the student player', () => {
    mocks.search = 'view=content&stage=launch';
    render(<PreviewCoursePage />);
    for (const value of ['阅读真实任务', '提出初步问题', '介绍任务情境', '提供案例素材']) expect(screen.getByText(value)).toBeVisible();
    expect(mocks.player).not.toHaveBeenCalled();
    expect(screen.getByText('本阶段暂无独立课件，可按上方教学任务与要求开展活动。')).toBeVisible();
  });

  it('keeps course settings read-only and labels class-specific settings accurately', () => {
    mocks.search = 'view=settings';
    course.coverImageUrl = '/api/uploads/cover';
    course.content.adaptiveLearningPlan = { enabled: true, pretest: { questions: [] }, branches: [] } as unknown as NonNullable<Course['content']['adaptiveLearningPlan']>;
    render(<PreviewCoursePage />);
    expect(screen.getByRole('heading', { name: '基本信息与封面' })).toBeVisible();
    expect(new URL(screen.getByRole('img', { name: '教学理论与方法课程封面' }).getAttribute('src')!, 'http://localhost').pathname).toBe('/api/uploads/cover');
    expect(screen.getByText('120 分钟')).toBeVisible();
    expect(screen.getByRole('link', { name: '编辑基本信息与封面' })).toHaveAttribute('href', '/teacher/prepare/course/verify/edit?section=materials&returnTo=%2Fteacher%2Fprepare%2Fcourse%2Fpreview%3Fview%3Dsettings');
    expect(screen.getByRole('link', { name: '查看学习路径' })).toHaveAttribute('href', '/teacher/prepare/course/preview?view=content&stage=ai-learning#course-learning-path');
    expect(screen.getByRole('heading', { name: '时间安排' })).toBeVisible();
    expect(screen.getByText('实际授课时可在对应课堂的班级配置中调整成果形式与人数。')).toBeVisible();
    expect(screen.queryByRole('spinbutton')).toBeNull();
    expect(screen.getByRole('link', { name: '编辑时间安排' })).toHaveAttribute('href', '/teacher/prepare/course/verify/edit?section=stage-plan&returnTo=%2Fteacher%2Fprepare%2Fcourse%2Fpreview%3Fview%3Dsettings');
    expect(vi.mocked(fetch).mock.calls.every(([, init]) => !init || !init.method || init.method === 'GET')).toBe(true);
  });

  it('shows the matching saved task inputs, private download and generated resource destinations without starting playback', async () => {
    mocks.search = 'view=materials&stage=ai-learning&section=lesson-two&sceneId=page-two';
    course.content.resourcePackage = { schemaVersion: 2, id: 'pack', revision: 3,
      source: { id: 'package-file', fileName: '课程资料.zip', url: '/api/resource-package/package-file' }, documents: {}, draft: emptyResourcePackageDraft() };
    course.content.courseEvidence = { items: [{ id: 'source', title: '教学方法', content: '教材摘录', source: { textbookId: 'textbook', revisionId: 'revision', revisionVersion: 2, textbookTitle: '教学教材', sectionPath: ['方法'] } }] } as unknown as NonNullable<Course['content']['courseEvidence']>;
    course.teacherClassroomId = 'teacher-classroom';
    course.content.teacherResources = { scenes: [{ id: 'launch-scene', title: '任务介绍', type: 'slide', stageKey: 'launch' }] } as NonNullable<Course['content']['teacherResources']>;
    mocks.generationInput = { sourceStatus: 'current', resourcePackageId: 'pack', resourcePackageRevision: 3, taskStatus: 'failed', teacherBrief: '请结合学校案例讲解。',
      referenceMaterials: [{ id: '123e4567-e89b-42d3-a456-426614174001', fileName: '案例补充.pdf', mimeType: 'application/pdf' }] };
    render(<PreviewCoursePage />);
    expect(await screen.findByText('案例补充.pdf')).toBeVisible();
    expect(screen.getByRole('heading', { name: '最近生成任务的补充资料' })).toBeVisible();
    expect(screen.getByText('请结合学校案例讲解。')).toBeVisible();
    expect(screen.getByRole('link', { name: '下载补充资料' })).toHaveAttribute('href', '/api/uploads/123e4567-e89b-42d3-a456-426614174001?download=1');
    expect(screen.getByRole('link', { name: '预览知识讲授' })).toHaveAttribute('href', '/teacher/prepare/course/preview?view=content&stage=ai-learning');
    expect(screen.getByRole('link', { name: '预览项目启动' })).toHaveAttribute('href', '/teacher/prepare/course/preview?view=content&stage=launch');
    const textbookLink = new URL(screen.getByRole('link', { name: '查看教材' }).getAttribute('href')!, 'http://localhost');
    expect(textbookLink.searchParams.get('returnTo')).toBe(`/teacher/prepare/course/preview?${mocks.search}`);
    expect(mocks.player).not.toHaveBeenCalled();
    expect(vi.mocked(fetch).mock.calls.every(([url, init]) => !String(url).includes('design-generation') && (!init?.method || init.method === 'GET'))).toBe(true);
  });

  it('hides stale supplemental files and requirements when the current source has changed', async () => {
    mocks.search = 'view=materials';
    course.content.resourcePackage = { schemaVersion: 2, id: 'pack', revision: 4,
      source: { id: 'package-file', fileName: '课程资料.zip', url: '/api/resource-package/package-file' }, documents: {}, draft: emptyResourcePackageDraft() };
    mocks.generationInput = { sourceStatus: 'current', resourcePackageId: 'pack', resourcePackageRevision: 3, taskStatus: 'completed', teacherBrief: '旧任务的要求', referenceMaterials: [{ id: '123e4567-e89b-42d3-a456-426614174001', fileName: '旧资料.pdf' }] };
    render(<PreviewCoursePage />);
    expect(await screen.findByText('当前资源包与最近生成任务不一致，历史补充资料不作为本课程依据。')).toBeVisible();
    expect(screen.queryByText('旧任务的要求')).toBeNull();
    expect(screen.queryByRole('link', { name: '下载补充资料' })).toBeNull();
  });

  it('offers teaching-class arrangement after publication without starting a classroom', async () => {
    course.status = 'ready';
    render(<PreviewCoursePage />);
    fireEvent.click(screen.getByRole('button', { name: '安排到教学班' }));
    expect(mocks.router.push).toHaveBeenCalledWith('/teacher/teach/course/setup');
    expect(screen.queryByRole('button', { name: '开始授课' })).toBeNull();
    expect(mocks.publish).not.toHaveBeenCalled();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
  });
});
