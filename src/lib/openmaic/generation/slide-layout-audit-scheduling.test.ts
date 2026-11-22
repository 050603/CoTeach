import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ resource: vi.fn(), launch: vi.fn(), newPage: vi.fn(), evaluate: vi.fn(), closePage: vi.fn(), close: vi.fn() }));
vi.mock('@/lib/course-generation/scheduling-controller', () => ({ withGenerationResource: mocks.resource }));
vi.mock('./slide-browser', () => ({ launchSlideBrowser: mocks.launch }));
import { auditSlideLayout, closeSlideLayoutAuditBrowser } from './slide-layout-audit';

beforeEach(() => {
  mocks.resource.mockReset().mockImplementation(async (_kind, work) => work());
  mocks.evaluate.mockReset().mockResolvedValue({ issues: [], measurements: [] });
  mocks.closePage.mockReset().mockResolvedValue(undefined);
  mocks.close.mockReset().mockResolvedValue(undefined);
  mocks.newPage.mockReset().mockImplementation(async () => ({ route: vi.fn(), goto: vi.fn(), waitForFunction: vi.fn(),
    evaluate: mocks.evaluate, close: mocks.closePage }));
  mocks.launch.mockReset().mockResolvedValue({ isConnected: () => true, close: mocks.close, newPage: mocks.newPage });
});
afterEach(async () => { await closeSlideLayoutAuditBrowser(); });
it('waits for the serialized page before acquiring one unified browser permit', async () => {
  let complete!: (value: { issues: []; measurements: [] }) => void;
  mocks.evaluate.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
  const first = auditSlideLayout({ elements: [] }, 'first');
  const second = auditSlideLayout({ elements: [] }, 'second');
  await vi.waitFor(() => expect(mocks.evaluate).toHaveBeenCalledOnce());
  expect(mocks.resource).toHaveBeenCalledExactlyOnceWith('browser', expect.any(Function), { signal: undefined });
  complete({ issues: [], measurements: [] });
  expect((await first).status).toBe('checked'); expect((await second).status).toBe('checked');
  expect(mocks.resource).toHaveBeenCalledTimes(2); expect(mocks.evaluate).toHaveBeenCalledTimes(2);
});

it('removes a cancelled audit from the page queue while another course keeps rendering', async () => {
  let complete!: (value: { issues: []; measurements: [] }) => void;
  mocks.evaluate.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
  const first = auditSlideLayout({ elements: [] }, 'first');
  await vi.waitFor(() => expect(mocks.evaluate).toHaveBeenCalledOnce());
  const controller = new AbortController();
  const cancelled = auditSlideLayout({ elements: [] }, 'cancelled', controller.signal);
  const next = auditSlideLayout({ elements: [] }, 'next');
  const reason = new Error('Course archived');
  controller.abort(reason);

  await expect(cancelled).rejects.toBe(reason);
  expect(mocks.resource).toHaveBeenCalledOnce();
  expect(mocks.closePage).not.toHaveBeenCalled();
  complete({ issues: [], measurements: [] });
  await expect(first).resolves.toMatchObject({ status: 'checked' });
  await expect(next).resolves.toMatchObject({ status: 'checked' });
  expect(mocks.resource).toHaveBeenCalledTimes(2);
  expect(mocks.newPage).toHaveBeenCalledOnce();
});

it('closes the cancelled course page before handing the browser permit to the next course', async () => {
  let rejectRender!: (error: Error) => void;
  mocks.evaluate.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectRender = reject; }));
  let finishClose!: () => void;
  mocks.closePage.mockImplementationOnce(() => {
    rejectRender(new Error('Page closed'));
    return new Promise<void>(resolve => { finishClose = resolve; });
  });
  const controller = new AbortController();
  const first = auditSlideLayout({ elements: [] }, 'first', controller.signal);
  await vi.waitFor(() => expect(mocks.evaluate).toHaveBeenCalledOnce());
  const next = auditSlideLayout({ elements: [] }, 'next');
  const reason = new Error('Course deleted');
  const cancelled = expect(first).rejects.toBe(reason);
  controller.abort(reason);

  await vi.waitFor(() => expect(mocks.closePage).toHaveBeenCalledOnce());
  expect(mocks.resource).toHaveBeenCalledExactlyOnceWith('browser', expect.any(Function), { signal: controller.signal });
  finishClose();
  await cancelled;
  await expect(next).resolves.toMatchObject({ status: 'checked' });
  expect(mocks.newPage).toHaveBeenCalledTimes(2);
  expect(mocks.launch).toHaveBeenCalledOnce();
  expect(mocks.close).not.toHaveBeenCalled();
});
