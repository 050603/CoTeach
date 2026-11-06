import { AsyncLocalStorage } from 'node:async_hooks';
import type { PersistedClassroomData } from './classroom-storage';
import type { Prisma } from '@prisma/client';

export type ClassroomMutationGuard = {
  before: (classroomId: string, current: PersistedClassroomData | null) => Promise<void>;
  after: (classroomId: string, saved: PersistedClassroomData) => Promise<void>;
};
const key = Symbol.for('openpbl.classroom-mutation-context.v1');
const shared = globalThis as typeof globalThis & { [key]?: AsyncLocalStorage<ClassroomMutationGuard> };
const context = shared[key] ??= new AsyncLocalStorage<ClassroomMutationGuard>();
const transactionContext = new AsyncLocalStorage<Prisma.TransactionClient>();
export const currentClassroomMutationGuard = () => context.getStore();
export const currentClassroomMutationTransaction = () => transactionContext.getStore();
export function withClassroomMutationTransaction<T>(transaction: Prisma.TransactionClient, operation: () => T): T {
  return transactionContext.run(transaction, operation);
}
export function withClassroomMutationGuard<T>(guard: ClassroomMutationGuard, operation: () => T): T {
  return context.run(guard, operation);
}
