// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { runWithGenerationExecution } from './execution-context';
import { observeParkableAdmission, parkOneWaitingCourse } from './parked-admission';

it('yields only unsent work on a different resource and protects active siblings', () => {
  const enter = (ticket: number, park: () => void) => runWithGenerationExecution(
    { jobId: String(ticket), courseId: String(ticket), executionId: String(ticket), queueTicketId: ticket },
    () => observeParkableAdmission('llm', park)!);
  const first = vi.fn(), last = vi.fn();
  const a = enter(1, first), b = enter(2, last), inFlight = enter(2, vi.fn());
  try {
    const later = Date.now() + 6_000;
    inFlight.acquired();
    parkOneWaitingCourse('llm', ['1', '2'], later);
    expect(first).not.toHaveBeenCalled();
    parkOneWaitingCourse('preparation', ['1', '2'], later);
    expect(first).toHaveBeenCalledOnce();
    expect(last).not.toHaveBeenCalled();
    inFlight.done();
    parkOneWaitingCourse('preparation', ['1', '2'], later);
    expect(last).toHaveBeenCalledOnce();
  } finally { a.done(); b.done(); inFlight.done(); }
});
