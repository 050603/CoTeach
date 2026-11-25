import { currentGenerationExecution } from './execution-context';
import type { ProviderResourceKind, GenerationResourceKind } from './scheduling-config';

type Admission = { kind: ProviderResourceKind; since: number; busy: boolean; park: () => void };
const executions = new Map<string, { courseId: string; ticket: number; calls: Set<Admission> }>();

/** A participating job may yield only its unsent waiters. Already granted
 * operations finish normally and all page work drains before ownership moves. */
export function observeParkableAdmission(kind: ProviderResourceKind, park: () => void) {
  const execution = currentGenerationExecution();
  if (!execution?.queueTicketId) return;
  const key = execution.executionId;
  const owner = executions.get(key) ?? { courseId: execution.courseId, ticket: execution.queueTicketId, calls: new Set<Admission>() };
  const call = { kind, since: Date.now(), busy: false, park };
  executions.set(key, owner);
  owner.calls.add(call);
  return {
    acquired() { call.busy = true; },
    done() { owner.calls.delete(call); if (!owner.calls.size) executions.delete(key); },
  };
}

export function parkOneWaitingCourse(nextResource: GenerationResourceKind, participants: string[], now = Date.now()) {
  const owners = [...executions.values()].filter(owner => participants.includes(owner.courseId)
    && [...owner.calls].every(call => !call.busy && call.kind !== nextResource && now - call.since >= 5_000));
  owners.sort((a, b) => b.ticket - a.ticket);
  const selected = owners[0];
  if (!selected) return;
  for (const call of selected.calls) { call.busy = true; call.park(); }
}
