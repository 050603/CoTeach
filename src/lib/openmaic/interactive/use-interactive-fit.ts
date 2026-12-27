// Adapted from THU-MAIC/OpenMAIC c8f2e91a, lib/interactive/use-genui-fit.ts.
// Copyright (c) 2026 THU-MAIC. MIT license, see licenses/OpenMAIC-MIT.txt.

import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { fitInteractiveContent, initialFit, readContentReport } from './logical-viewport';

export function useInteractiveFit(revision: string | undefined, width: number, height: number, screenWidth: number) {
  const key = [revision, Math.round(width), Math.round(height), Math.round(screenWidth)].join('/');
  const [store, setStore] = useState({ key, fit: initialFit });
  const latest = useRef({ key, width, height, screenWidth });
  useLayoutEffect(() => {
    latest.current = { key, width, height, screenWidth };
  }, [key, width, height, screenWidth]);

  // The host has already checked source, current revision and visibility.
  const reportExtent = useCallback((data: unknown) => {
    const report = readContentReport(data);
    if (!report) return;
    const slot = latest.current;
    setStore(previous => {
      const current = previous.key === slot.key ? previous.fit : initialFit;
      const fit = fitInteractiveContent(current, report, slot.width, slot.height, slot.screenWidth);
      return fit === previous.fit && previous.key === slot.key ? previous : { key: slot.key, fit };
    });
  }, []);

  return { key, reportExtent, ...(store.key === key ? store.fit : initialFit) };
}
