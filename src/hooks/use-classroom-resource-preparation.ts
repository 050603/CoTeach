'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { boundedFetch } from '@/lib/browser/bounded-fetch';
import { browserAppUrl, campusGatewayPrefix } from '@/lib/browser/campus-path';
import { GatewaySessionError } from '@/lib/browser/campus-gateway';
import {
  activateClassroomResourceCache,
  clearClassroomResourcesForCourse,
  type ClassroomResourceCacheScope,
} from '@/lib/browser/classroom-resource-cache';
import type { ClassroomResourceManifest } from '@/lib/browser/classroom-resource-contract';

type PreparationOptions = {
  courseId?: string;
  classroomId?: string;
  studentId?: string;
  status?: string;
  enabled?: boolean;
  accessLost?: boolean;
};
type Handle = ReturnType<typeof activateClassroomResourceCache>;

/** Preparing resources never enters a classroom or changes learning records.
 * The endpoint must authenticate existing participation before a cache scope
 * exists; an enrolled but not-yet-entered student simply continues normally.
 */
export function useClassroomResourcePreparation({
  courseId, classroomId, studentId, status, enabled = true, accessLost = false,
}: PreparationOptions) {
  // A → B → A is a new visit, even if the B request never resolved. A previous
  // visit's authorization must not become visible during revalidation.
  const key = useMemo(() => ({ courseId, classroomId, studentId, status, enabled, accessLost }),
    [courseId, classroomId, studentId, status, enabled, accessLost]);
  const [prepared, setPrepared] = useState<{ key: PreparationOptions; scope: ClassroomResourceCacheScope; confirmation: number }>();
  const handle = useRef<{ key: PreparationOptions; value: Handle } | null>(null);
  const pending = useRef<{ key: PreparationOptions; request: AbortController; value: Promise<ClassroomResourceCacheScope | null> } | null>(null);
  const refreshRef = useRef<{ key: PreparationOptions; refresh: (revalidate?: boolean) => void } | null>(null);

  useEffect(() => {
    if (!courseId) return;
    if (status === 'finished' || accessLost) {
      void clearClassroomResourcesForCourse(courseId, studentId).catch(() => undefined);
      return;
    }
    if (!enabled || !['scheduled', 'teaching'].includes(status ?? '') || (!campusGatewayPrefix() && typeof caches === 'undefined')) return;
    let disposed = false;
    let denied = false;
    let controller: AbortController | undefined;
    let currentHandle: Handle | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let retryAttempt = 0;
    const clearRetry = () => { clearTimeout(retryTimer); retryTimer = undefined; };
    const scheduleRetry = () => {
      if (disposed || denied || document.hidden || navigator.onLine === false) return;
      clearRetry();
      const ceiling = Math.min(1_500 * 2 ** retryAttempt, 15_000);
      retryAttempt = Math.min(retryAttempt + 1, 4);
      // A classroom-wide first timeout must not synchronize the next requests.
      retryTimer = setTimeout(() => { retryTimer = undefined; refresh(); }, ceiling * (0.75 + Math.random() * 0.25));
    };

    const revoke = async () => {
      denied = true;
      const prior = currentHandle;
      currentHandle = undefined;
      if (handle.current?.key === key) handle.current = null;
      setPrepared(undefined);
      await prior?.dispose({ clear: true });
      if (disposed) return;
      await clearClassroomResourcesForCourse(courseId, studentId ?? prior?.scope.studentId).catch(() => undefined);
    };
    const refresh = (revalidate = false) => {
      if (disposed || denied && !revalidate || controller || navigator.onLine === false || document.hidden) return;
      // Explicit foreground revalidation may follow a real classroom entry;
      // automatic recovery must never turn a prior denial into an access loop.
      if (revalidate) denied = false;
      clearRetry();
      const request = new AbortController();
      controller = request;
      const work: Promise<ClassroomResourceCacheScope | null> = (async () => {
        let retryable = false;
        try {
          const search = new URLSearchParams({ courseId });
          if (classroomId) search.set('id', classroomId);
          const response = await boundedFetch(browserAppUrl(`/api/openmaic/classroom-preparation?${search}`), {
            cache: 'no-store', headers: { 'X-OpenPBL-Role': 'student' }, signal: request.signal,
          });
          if (disposed || request.signal.aborted) return null;
          if ([400, 401, 403, 404, 409, 410].includes(response.status)) {
            await revoke();
            return null;
          }
          if (!response.ok) {
            retryable = [408, 425, 429, 500, 502, 503, 504].includes(response.status);
            return null;
          }
          const data = await response.json() as { success?: boolean; manifest?: ClassroomResourceManifest };
          const manifest = data.manifest;
          if (disposed || request.signal.aborted) return null;
          if (!data.success || manifest?.protocol !== 1 || manifest.courseId !== courseId
            || !manifest.studentId || !manifest.classroomId || !manifest.version
            || studentId && manifest.studentId !== studentId || classroomId && manifest.classroomId !== classroomId) {
            await revoke();
            return null;
          }
          const next = activateClassroomResourceCache(manifest);
          const previous = currentHandle;
          currentHandle = next;
          handle.current = { key, value: next };
          retryAttempt = 0;
          next.start();
          void previous?.dispose().catch(() => undefined);
          setPrepared(current => {
            const sameScope = current?.key === key
              && current.scope.studentId === next.scope.studentId && current.scope.courseId === next.scope.courseId
              && current.scope.classroomId === next.scope.classroomId && current.scope.version === next.scope.version;
            return { key, scope: sameScope ? current.scope : next.scope, confirmation: (current?.key === key ? current.confirmation : 0) + 1 };
          });
          return next.scope;
        } catch (error) {
          if (!disposed && !request.signal.aborted && error instanceof GatewaySessionError) await revoke();
          retryable = !request.signal.aborted && error instanceof TypeError;
          return null;
        }
        finally {
          if (controller === request) controller = undefined;
          if (pending.current?.request === request) pending.current = null;
          if (retryable) scheduleRetry();
        }
      })();
      pending.current = { key, request, value: work };
    };
    const wake = () => {
      if (document.hidden || navigator.onLine === false) {
        clearRetry(); controller?.abort();
        return;
      }
      // A visibility/online event may arrive before an aborted request settles.
      // Join its cleanup before restarting, retaining one manifest flight.
      if (controller?.signal.aborted) {
        const work = pending.current?.request === controller ? pending.current.value : undefined;
        if (work) void work.then(() => refresh());
      } else refresh();
    };
    refreshRef.current = { key, refresh };
    refresh();
    window.addEventListener('online', wake);
    window.addEventListener('offline', wake);
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      disposed = true;
      clearRetry();
      const request = controller;
      request?.abort();
      window.removeEventListener('online', wake);
      window.removeEventListener('offline', wake);
      window.removeEventListener('focus', wake);
      document.removeEventListener('visibilitychange', wake);
      if (handle.current?.value === currentHandle) handle.current = null;
      if (pending.current?.request === request) pending.current = null;
      if (refreshRef.current?.refresh === refresh) refreshRef.current = null;
      // Route transitions and teacher projection remounts keep durable bytes.
      void currentHandle?.dispose().catch(() => undefined);
    };
  }, [accessLost, classroomId, courseId, enabled, key, status, studentId]);

  const getScope = useCallback((timeoutMs: number, signal?: AbortSignal, revalidate = false): Promise<ClassroomResourceCacheScope | null> => {
    if (signal?.aborted) return Promise.resolve(null);
    if (revalidate && refreshRef.current?.key === key) refreshRef.current.refresh(true);
    if (!revalidate && handle.current?.key === key) return Promise.resolve(handle.current.value.scope);
    const work = pending.current?.key === key ? pending.current.value : undefined;
    if (!work || timeoutMs <= 0) return Promise.resolve(null);
    return new Promise(resolve => {
      let settled = false;
      const finish = (value: ClassroomResourceCacheScope | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        resolve(value);
      };
      const abort = () => finish(null);
      const timer = setTimeout(abort, timeoutMs);
      signal?.addEventListener('abort', abort, { once: true });
      void work.then(finish, () => finish(null));
      if (signal?.aborted) abort();
    });
  }, [key]);

  return { scope: prepared?.key === key ? prepared.scope : null,
    confirmation: prepared?.key === key ? prepared.confirmation : 0, getScope };
}
