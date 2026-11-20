// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ authorize: vi.fn(), enqueue: vi.fn(), load: vi.fn(), confirm: vi.fn(), save: vi.fn(), startRender: vi.fn(), freshQuality: vi.fn(), freshRender: vi.fn(), structureIssues: vi.fn(), authenticReview: vi.fn(), audioPublication: vi.fn(), wordingPublication: vi.fn() }));
vi.mock('@/lib/platform/template-access', () => ({ authorizeTemplateRequest: mocks.authorize }));
vi.mock('@/lib/course-quality-review/job-runner', () => ({ enqueueCourseQualityReview: mocks.enqueue }));
vi.mock('@/lib/course-quality-review/semantic-review', () => ({ collectCourseStructureIssues: mocks.structureIssues }));
vi.mock('@/lib/course-quality-review/review-service', () => ({
  CourseReviewError: class extends Error {},
  loadCourseReviewContext: mocks.load,
  requiresCourseTeacherReview: () => true,
  freshQualityReport: mocks.freshQuality,
  freshRenderReview: mocks.freshRender,
  isTechnicalStructureIssue: (issue: { title: string }) => ['课堂页面未生成', '讲授页面缺少实际讲稿'].includes(issue.title),
  confirmCourseTeacherReview: mocks.confirm,
  saveCourseRenderPage: mocks.save,
  startCourseRenderReview: mocks.startRender,
  isAuthenticTeacherReview: mocks.authenticReview,
}));
vi.mock('@/lib/course-quality-review/audio-publication', () => ({ hasAuthenticCourseAudioPublication: mocks.audioPublication }));
vi.mock('@/lib/course-quality-review/wording-publication', () => ({ hasAuthenticCourseWordingPublication: mocks.wordingPublication }));
import { GET, POST } from './route';
const context = { params: Promise.resolve({ courseId: 'course' }) };
const url = 'http://localhost/api/courses/course/quality-review';
beforeEach(() => {
  vi.clearAllMocks();
  mocks.structureIssues.mockReturnValue([]);
  mocks.freshQuality.mockReturnValue(undefined);
  mocks.freshRender.mockReturnValue(undefined);
  mocks.authorize.mockResolvedValue('teacher');
  mocks.authenticReview.mockReturnValue(false);
  mocks.audioPublication.mockReturnValue(false);
  mocks.wordingPublication.mockReturnValue(false);
  mocks.load.mockResolvedValue({ course: { content: {} }, classroom: { id: 'classroom', scenes: [] }, signature: 'a'.repeat(64) });
});
describe('optional teacher checks', () => {
  it('GET is read-only and reports absent checks as null', async () => {
    const response = await GET(new Request(url), context);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      quality: null,
      blockingIssues: [],
      renderReview: null,
      teacherReview: null,
      teacherReviewItems: [],
      teacherReviewSummary: null,
      teacherReviewVersion: null,
    });
    expect(mocks.load).toHaveBeenCalledTimes(1);
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('reports the selected test lesson and marks the rest unchecked', async () => {
    mocks.load.mockResolvedValue({ course: { content: { classroomGenerationRun: {
      scope: 'test-lesson', testLesson: { sectionId: 'unit-a', sectionTitle: '方法基础', sceneOutlineIds: ['parent-a', 'parent-b'] },
      generatedOutlineIds: ['child-a1', 'child-a2', 'child-b'], fullOutlineCount: 8,
    }, teachingBlueprint: { sections: [{}, {}, {}] } } }, classroom: { id: 'classroom', scenes: [] }, signature: 'a'.repeat(64) });
    const body = await (await GET(new Request(url), context)).json();
    expect(body.reviewScope).toEqual({ kind: 'test-lesson', checkedSectionId: 'unit-a', checkedSectionTitle: '方法基础',
      checkedOutlineIds: ['parent-a', 'parent-b'], uncheckedOutlineCount: 6, unreviewedSectionCount: 2 });
  });
  it('retains authenticated source review evidence and explicitly identifies the new audio as an operational update', async () => {
    const teacherReview = { signature: 'old-source-signature', seal: 'old-authentic-seal', classroomId: 'original-classroom' };
    const qualityReview = { signature: 'old-source-signature', status: 'completed', issues: [] };
    const renderReview = { signature: 'old-source-signature', pages: [{ sceneId: 'slide', status: 'completed', issues: [] }] };
    const audioPublication = { publishedAt: '2026-10-14T00:00:00Z', sourceVersionId: 'v3' };
    mocks.load.mockResolvedValue({ course: { id: 'course', content: { teacherReview, qualityReview, renderReview,
      teachingRevisionState: { audioPublication } } }, classroom: { id: 'new-classroom', scenes: [] }, signature: 'a'.repeat(64) });
    mocks.authenticReview.mockReturnValue(true); mocks.audioPublication.mockReturnValue(true);
    const body = await (await GET(new Request(url), context)).json();
    expect(body.teacherReview).toEqual(teacherReview);
    expect(body.quality.signature).toBe(qualityReview.signature);
    expect(body.renderReview.signature).toBe(renderReview.signature);
    expect(body.audioPublication).toEqual({ ...audioPublication, inheritsTeacherContentReview: true, audioTeacherReviewed: false });
    expect(mocks.enqueue).not.toHaveBeenCalled(); expect(mocks.confirm).not.toHaveBeenCalled();
    mocks.audioPublication.mockReturnValue(false);
    const stale = await (await GET(new Request(url), context)).json();
    expect(stale.teacherReview).toBeNull(); expect(stale.audioPublication).toBeNull(); expect(stale.quality).toBeNull();
  });
  it('returns a separately verified wording receipt and historical review without relabeling the change as audio-only', async () => {
    const teacherReview = { signature: 'old-source-signature', seal: 'old-authentic-seal', classroomId: 'original-classroom', teacherId: 'admin-reviewer' };
    const qualityReview = { signature: 'old-source-signature', status: 'completed', issues: [] };
    const renderReview = { signature: 'old-source-signature', pages: [] };
    const wordingPublication = { publishedAt: '2026-11-09T00:00:00Z', sourceVersionId: 'v4' };
    const classroom = { id: 'new-classroom', scenes: [] };
    const course = { id: 'course', content: { teacherReview, qualityReview, renderReview, teachingRevisionState: { wordingPublication } } };
    mocks.load.mockResolvedValue({ course, classroom, signature: 'a'.repeat(64) });
    mocks.authenticReview.mockReturnValue(true); mocks.wordingPublication.mockReturnValue(true);
    const body = await (await GET(new Request(url), context)).json();
    expect(body.teacherReview).toEqual(teacherReview);
    expect(body.quality.signature).toBe(qualityReview.signature);
    expect(body.renderReview.signature).toBe(renderReview.signature);
    expect(body.audioPublication).toBeNull();
    expect(body.wordingPublication).toEqual({ ...wordingPublication, inheritsOriginalTeacherReview: true, fullCourseTeacherReviewed: false });
    expect(mocks.wordingPublication).toHaveBeenCalledWith(course, classroom, 'admin-reviewer');
    expect(mocks.enqueue).not.toHaveBeenCalled(); expect(mocks.confirm).not.toHaveBeenCalled();
    mocks.wordingPublication.mockReturnValue(false);
    const stale = await (await GET(new Request(url), context)).json();
    expect(stale.wordingPublication).toBeNull(); expect(stale.teacherReview).toBeNull(); expect(stale.quality).toBeNull();
    expect(stale.renderReview).toBeNull();
  });
  it('reports unsolved knowledge coverage as a diagnostic without starting or blocking on another review', async () => {
    mocks.structureIssues.mockReturnValue([{ id: 'hard', origin: 'structure', severity: 'error', blocking: true, title: '必需知识缺少讲授页面', evidence: '知识点 A', suggestion: '补齐讲授页' }]);
    const response = await GET(new Request(url), context);
    expect(await response.json()).toMatchObject({
      blockingIssues: [],
      qualityDiagnostics: [expect.objectContaining({ id: 'hard', blocking: false, title: '必需知识缺少讲授页面' })],
    });
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });
  it('starts content checking only after an explicit request', async () => {
    const response = await POST(new Request(url, { method: 'POST', body: JSON.stringify({ action: 'check' }) }), context);
    expect(response.status).toBe(200);
    expect(mocks.enqueue).toHaveBeenCalledExactlyOnceWith('course', { mode: 'check', requestedBy: 'teacher' });
  });
  it('separates a full check from retrying failed sections', async () => {
    const response = await POST(new Request(url, { method: 'POST', body: JSON.stringify({ action: 'retry' }) }), context);
    expect(response.status).toBe(200);
    expect(mocks.enqueue).toHaveBeenCalledExactlyOnceWith('course', { mode: 'retry', requestedBy: 'teacher' });
  });
  it('returns only live structural publication blockers when an optional report is stale', async () => {
    mocks.structureIssues.mockReturnValue([{ id: 'live', origin: 'structure', severity: 'error', blocking: true, title: '讲授页面缺少实际讲稿', evidence: '页 A', suggestion: '补齐' }]);
    mocks.freshQuality.mockReturnValue({ status: 'completed', issues: [
      { id: 'live', origin: 'structure', severity: 'error', blocking: true, title: '旧证据', evidence: '', suggestion: '' },
      { id: 'old', origin: 'semantic', severity: 'error', blocking: true, title: '旧规则阻断', evidence: '', suggestion: '' },
    ] });
    const body = await (await GET(new Request(url), context)).json();
    expect(body.blockingIssues).toEqual([expect.objectContaining({ id: 'live', title: '讲授页面缺少实际讲稿' })]);
    expect(body.quality.issues).toEqual([expect.objectContaining({ id: 'old', blocking: false, severity: 'suggestion' })]);
  });
  it('never treats saved browser measurements as publication blockers', async () => {
    mocks.freshRender.mockReturnValue({ pages: [{ sceneId: 'slide', status: 'completed', issues: [
      { id: 'old-render', origin: 'render', severity: 'error', blocking: true, title: '旧布局判定', evidence: '', suggestion: '' },
    ] }] });
    const body = await (await GET(new Request(url), context)).json();
    expect(body.renderReview.pages[0].issues).toEqual([expect.objectContaining({ blocking: false, severity: 'suggestion' })]);
    expect(body.blockingIssues).toEqual([]);
  });
  it('starts a render batch and requires its id on every saved page', async () => {
    const signature = 'a'.repeat(64);
    const renderReview = { runId: '123e4567-e89b-42d3-a456-426614174000', reviewPolicyVersion: 'render-visible-content-v2', pages: [] };
    mocks.startRender.mockResolvedValue(renderReview);
    const start = await POST(new Request(url, { method: 'POST', body: JSON.stringify({ action: 'render-start', signature, mode: 'all' }) }), context);
    expect(await start.json()).toMatchObject({ renderReview });
    expect(mocks.startRender).toHaveBeenCalledWith('course', signature, 'check');
    const page = { sceneId: 'slide', status: 'completed', issues: [] };
    const missingBatch = await POST(new Request(url, { method: 'POST', body: JSON.stringify({ action: 'render-page', signature, page }) }), context);
    expect(missingBatch.status).toBe(400);
    const saved = await POST(new Request(url, { method: 'POST', body: JSON.stringify({ action: 'render-page', signature, runId: renderReview.runId, page }) }), context);
    expect(saved.status).toBe(200);
    expect(mocks.save).toHaveBeenCalledWith('course', signature, renderReview.runId, expect.objectContaining({ sceneId: 'slide' }));
  });
  it('retains authorization before loading or checking', async () => {
    mocks.authorize.mockResolvedValue(new Response('Forbidden', { status: 403 }));
    expect((await GET(new Request(url), context)).status).toBe(403);
    expect((await POST(new Request(url, { method: 'POST', body: JSON.stringify({ action: 'check' }) }), context)).status).toBe(403);
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });
});
