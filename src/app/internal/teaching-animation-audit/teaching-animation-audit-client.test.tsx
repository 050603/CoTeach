import { act, cleanup, render, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { TeachingAnimationResource } from '@/lib/openmaic/teaching-animation/types';
const observations = vi.hoisted(() => ({ mounts: 0, cursors: [] as number[] }));

vi.mock('@/components/openmaic/teaching-animation/teaching-animation-player', async () => {
  const { useLayoutEffect, useRef } = await import('react');
  return { TeachingAnimationPlayer: ({ progress, measurementRevision }: { progress: number; measurementRevision?: number }) => {
    const host = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
      observations.mounts++;
      const root = host.current!.shadowRoot ?? host.current!.attachShadow({ mode: 'open' });
      const removedLink = document.createElement('link'); removedLink.rel = 'stylesheet';
      root.replaceChildren(removedLink);
      // This link never fires load: Strict Mode or a resource replacement
      // can remove a shadow stylesheet while the parent effect waits for it.
      const timer = setTimeout(() => {
        const liveLink = document.createElement('link'); liveLink.rel = 'stylesheet';
        Object.defineProperty(liveLink, 'sheet', { value: {} });
        const content = document.createElement('div'); content.setAttribute('data-node', 'equation');
        root.replaceChildren(liveLink, content);
      }, 20);
      return () => { clearTimeout(timer); root.replaceChildren(); };
    }, []);
    useLayoutEffect(() => { observations.cursors.push(progress); }, [progress, measurementRevision]);
    return <div ref={host} data-animation-html-host />;
  } };
});
import { TeachingAnimationAuditClient, type TeachingAnimationFrameAudit } from './teaching-animation-audit-client';

const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
afterEach(() => {
  cleanup(); vi.unstubAllGlobals();
  if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts);
  else Reflect.deleteProperty(document, 'fonts');
});
it('measures the live shadow stylesheet after replacement instead of waiting forever on a removed link', async () => {
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 1));
  Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: Promise.resolve() } });
  render(<StrictMode><TeachingAnimationAuditClient /></StrictMode>);
  await waitFor(() => expect(window.__openPblAuditTeachingAnimation).toBeTypeOf('function'));
  let pending!: Promise<TeachingAnimationFrameAudit>;
  await act(async () => {
    pending = window.__openPblAuditTeachingAnimation!({ resource: { id: 'saved-fixture' } as TeachingAnimationResource,
      beatIndex: 0, progress: 0, width: 1162, height: 714 });
  });
  let result: TeachingAnimationFrameAudit | undefined;
  void pending.then((value) => { result = value; });
  await waitFor(() => expect(result).toEqual({ issues: [], visibleNodeIds: ['equation'], layoutMeasurement: 'fresh', svgPaint: { status: 'unavailable', primitives: [], reason: '播放器场景不可用' } }));
});
it('keeps one resource mounted for an ordered cursor batch and serializes a concurrent compatibility request', async () => {
  observations.mounts = 0; observations.cursors.length = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 1));
  Object.defineProperty(document, 'fonts', { configurable: true, value: Object.assign(new EventTarget(), { ready: Promise.resolve(), status: 'loaded' }) });
  render(<TeachingAnimationAuditClient />);
  await waitFor(() => expect(window.__openPblAuditTeachingAnimationBatch).toBeTypeOf('function'));
  const resource = { id: 'saved-fixture' } as TeachingAnimationResource;
  const cursor = { beatIndex: 0, width: 1162, height: 714 };
  let batch!: ReturnType<NonNullable<Window['__openPblAuditTeachingAnimationBatch']>>;
  let legacy!: Promise<TeachingAnimationFrameAudit>;
  await act(async () => {
    batch = window.__openPblAuditTeachingAnimationBatch!({ resource, frames: [0, .25, .5, .75, 1].map((progress) => ({ ...cursor, progress })) });
    legacy = window.__openPblAuditTeachingAnimation!({ resource, ...cursor, progress: .2 });
  });
  let result: Awaited<typeof batch> | undefined; let compatibility: TeachingAnimationFrameAudit | undefined;
  void batch.then((value) => { result = value; }); void legacy.then((value) => { compatibility = value; });
  await waitFor(() => expect(result?.frames).toHaveLength(5));
  await waitFor(() => expect(compatibility?.visibleNodeIds).toEqual(['equation']));
  expect(result?.complete).toBe(true); expect(observations.mounts).toBe(1);
  expect(observations.cursors).toEqual([0, 0, .25, .5, .75, 1, .2]);
});
