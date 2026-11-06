import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ resource: vi.fn(), launch: vi.fn(), evaluate: vi.fn(), close: vi.fn() }));
vi.mock('@/lib/course-generation/scheduling-controller', () => ({ withGenerationResource: mocks.resource }));
vi.mock('./slide-browser', () => ({ launchSlideBrowser: mocks.launch }));
import { auditSlideLayout, closeSlideLayoutAuditBrowser } from './slide-layout-audit';

beforeEach(() => {
  mocks.resource.mockReset().mockImplementation(async (_kind, work) => work());
  mocks.evaluate.mockReset().mockResolvedValue({ issues: [], measurements: [] });
  mocks.close.mockReset().mockResolvedValue(undefined);
  mocks.launch.mockReset().mockResolvedValue({ isConnected: () => true, close: mocks.close,
    newPage: async () => ({ route: vi.fn(), goto: vi.fn(), waitForFunction: vi.fn(), evaluate: mocks.evaluate }) });
});
afterEach(async () => { await closeSlideLayoutAuditBrowser(); });
it('waits for the serialized page before acquiring one unified browser permit', async () => {
  let complete!: (value: { issues: []; measurements: [] }) => void;
  mocks.evaluate.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
  const first = auditSlideLayout({ elements: [] }, 'first');
  const second = auditSlideLayout({ elements: [] }, 'second');
  await vi.waitFor(() => expect(mocks.evaluate).toHaveBeenCalledOnce());
  expect(mocks.resource).toHaveBeenCalledExactlyOnceWith('browser', expect.any(Function));
  complete({ issues: [], measurements: [] });
  expect((await first).status).toBe('checked'); expect((await second).status).toBe('checked');
  expect(mocks.resource).toHaveBeenCalledTimes(2); expect(mocks.evaluate).toHaveBeenCalledTimes(2);
});
