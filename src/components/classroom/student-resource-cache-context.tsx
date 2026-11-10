'use client';

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { ClassroomResourceCacheScope } from '@/lib/browser/classroom-resource-cache';

type ResourceCacheAccess = {
  scope: ClassroomResourceCacheScope | null;
  confirmation: number;
  getScope?: (timeoutMs: number, signal?: AbortSignal, revalidate?: boolean) => Promise<ClassroomResourceCacheScope | null>;
};

// Absent by default, including teacher previews, editors and exported slides.
const StudentResourceCacheContext = createContext<ResourceCacheAccess>({ scope: null, confirmation: 0 });

export function StudentResourceCacheProvider({ value, getScope, confirmation = 0, children }: {
  value: ClassroomResourceCacheScope | null;
  confirmation?: number;
  getScope?: ResourceCacheAccess['getScope'];
  children: ReactNode;
}) {
  const access = useMemo(() => ({ scope: value, getScope, confirmation }), [value, getScope, confirmation]);
  return <StudentResourceCacheContext.Provider value={access}>{children}</StudentResourceCacheContext.Provider>;
}

export function useClassroomResourceCacheScope() {
  return useContext(StudentResourceCacheContext).scope;
}

export function useClassroomResourceCacheAccess() {
  return useContext(StudentResourceCacheContext);
}
