'use client';

import { useEffect, useRef, useState } from 'react';
import { useClassroomResourceCacheScope } from '@/components/classroom/student-resource-cache-context';
import { browserAppUrl } from '@/lib/browser/campus-path';
import { invalidateClassroomResource, isClassroomResourceCacheActive, readCachedClassroomResource } from '@/lib/browser/classroom-resource-cache';

/** Resolve at the DOM boundary only: canonical slide/chat/export URLs stay intact. */
export function useStudentCachedResourceUrl(authoredUrl: string | undefined) {
  const source = authoredUrl && browserAppUrl(authoredUrl);
  const scope = useClassroomResourceCacheScope();
  const active = Boolean(scope && source && isClassroomResourceCacheActive(source, scope));
  const key = JSON.stringify([active ? scope : null, source]);
  const [resolved, setResolved] = useState<{ key: string; src: string | undefined }>();
  const objectUrl = useRef<{ key: string; url: string } | null>(null);

  useEffect(() => {
    if (!active || !source || !scope) return;
    let disposed = false;
    const controller = new AbortController();
    let allocated: string | undefined;
    let cancelProbe: (() => void) | undefined;
    void readCachedClassroomResource(source, { scope, signal: controller.signal, timeoutMs: 200 }).then(blob => {
      if (disposed) return;
      if (blob && typeof URL.createObjectURL === 'function') {
        allocated = URL.createObjectURL(blob);
        objectUrl.current = { key, url: allocated };
        // CSS backgrounds have no DOM onError handler. Validate the local URL
        // before exposing it, with a short bound so corrupt/stuck blobs cannot
        // leave a slide blank or hold ordinary image loading indefinitely.
        const probe = new Image();
        const finish = (usable: boolean) => {
          cancelProbe?.();
          if (disposed) return;
          if (!usable) {
            invalidateClassroomResource(source, scope);
            if (allocated) URL.revokeObjectURL(allocated);
            if (objectUrl.current?.key === key && objectUrl.current.url === allocated) objectUrl.current = null;
            allocated = undefined;
          }
          setResolved({ key, src: allocated ?? source });
        };
        const timeout = window.setTimeout(() => finish(false), 500);
        cancelProbe = () => {
          window.clearTimeout(timeout);
          probe.onload = null; probe.onerror = null;
          probe.removeAttribute('src');
        };
        probe.onload = () => finish(true);
        probe.onerror = () => finish(false);
        probe.src = allocated;
        return;
      }
      setResolved({ key, src: allocated ?? source });
    }).catch(() => { if (!disposed) setResolved({ key, src: source }); });
    return () => {
      disposed = true;
      controller.abort();
      cancelProbe?.();
      if (allocated) URL.revokeObjectURL(allocated);
      if (objectUrl.current?.key === key && objectUrl.current.url === allocated) objectUrl.current = null;
    };
  }, [active, key, scope, source]);

  return {
    // Do not first render the HTTP URL while the bounded cache lookup runs.
    src: active ? resolved?.key === key ? resolved.src : undefined : source,
    fallback: () => {
      if (!active || !source || objectUrl.current?.key !== key) return;
      invalidateClassroomResource(source, scope ?? undefined);
      URL.revokeObjectURL(objectUrl.current.url);
      objectUrl.current = null;
      setResolved({ key, src: source });
    },
  };
}
