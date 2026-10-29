'use client';

import { useCallback, useLayoutEffect, useRef, useState } from 'react';

/** Three to four rendered lines, including when the student's font size changes. */
export function aiChatFollowDistance(element: HTMLElement): number {
  const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
  return Number.isFinite(lineHeight) && lineHeight > 0 ? lineHeight * 3.5 : 72;
}

export function useAiChatScroll({
  contentKey,
  enabled = true,
  resetKey,
  initialFollow = true,
}: {
  contentKey: unknown;
  enabled?: boolean;
  resetKey?: unknown;
  initialFollow?: boolean;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const following = useRef(initialFollow);
  const readingTop = useRef(0);
  const lastTop = useRef(0);
  const lastBottom = useRef(0);
  const [showJump, setShowJump] = useState(false);

  const sync = useCallback(() => {
    const element = scrollRef.current;
    if (!enabled || !element || element.clientHeight <= 0) {
      setShowJump(false);
      return;
    }
    // A stream chunk can render before the browser dispatches the queued
    // scroll event. Respect a reading position that has already moved.
    if (Math.abs(element.scrollTop - lastTop.current) > 1) {
      const distance = aiChatFollowDistance(element);
      const previousGap = lastBottom.current - element.scrollTop;
      const currentGap = element.scrollHeight - element.clientHeight - element.scrollTop;
      if (previousGap > distance && currentGap > distance) {
        following.current = false;
        readingTop.current = element.scrollTop;
      } else if (previousGap <= distance) {
        following.current = true;
      }
    }
    if (following.current) {
      // Only this viewport moves. scrollIntoView would also scroll the page.
      element.scrollTop = element.scrollHeight;
    } else {
      element.scrollTop = readingTop.current;
    }
    lastTop.current = element.scrollTop;
    readingTop.current = element.scrollTop;
    lastBottom.current = Math.max(0, element.scrollHeight - element.clientHeight);
    const gap = Math.max(0, element.scrollHeight - element.clientHeight - element.scrollTop);
    const nearBottom = gap <= aiChatFollowDistance(element);
    if (nearBottom) following.current = true;
    setShowJump(!following.current && !nearBottom);
  }, [enabled]);

  const onScroll = useCallback(() => {
    const element = scrollRef.current;
    if (!enabled || !element || element.clientHeight <= 0) return;
    const top = element.scrollTop;
    const gap = Math.max(0, element.scrollHeight - element.clientHeight - top);
    const nearBottom = gap <= aiChatFollowDistance(element);
    if (nearBottom) following.current = true;
    // Content growth alone increases the gap. It must not be mistaken for
    // the student scrolling up, even when a large token batch arrives.
    else if (Math.abs(top - lastTop.current) > 1 || !following.current) following.current = false;
    lastTop.current = top;
    readingTop.current = top;
    setShowJump(!following.current && !nearBottom);
  }, [enabled]);

  const jumpToLatest = useCallback(() => {
    following.current = true;
    lastTop.current = scrollRef.current?.scrollTop ?? 0;
    sync();
  }, [sync]);

  useLayoutEffect(() => {
    following.current = initialFollow;
    readingTop.current = 0;
    lastTop.current = scrollRef.current?.scrollTop ?? 0;
    lastBottom.current = 0;
    sync();
  }, [resetKey, initialFollow, sync]);

  useLayoutEffect(() => { sync(); }, [contentKey, sync]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!enabled || !element) return;
    const previousAnchor = element.style.overflowAnchor;
    const previousOverscroll = element.style.overscrollBehaviorY;
    element.style.overflowAnchor = 'none';
    element.style.overscrollBehaviorY = 'contain';
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(sync);
    observer?.observe(element);
    if (contentRef.current) observer?.observe(contentRef.current);
    window.addEventListener('resize', sync);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', sync);
      element.style.overflowAnchor = previousAnchor;
      element.style.overscrollBehaviorY = previousOverscroll;
    };
  }, [enabled, resetKey, sync]);

  return { scrollRef, contentRef, showJump: enabled && showJump, jumpToLatest, onScroll };
}
