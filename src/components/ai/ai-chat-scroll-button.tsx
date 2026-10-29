'use client';

import { useLayoutEffect, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown } from 'lucide-react';
import styles from './ai-chat-scroll-button.module.css';

/** A viewport overlay, rather than a sticky child at the end of a long log. */
export function AiChatScrollButton({ scrollRef, show, onClick }: {
  scrollRef: RefObject<HTMLDivElement | null>;
  show: boolean;
  onClick: () => void;
}) {
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!show) return;
    const element = scrollRef.current;
    if (!element) return;
    const update = () => {
      const rect = element.getBoundingClientRect();
      const viewport = window.visualViewport;
      const leftEdge = Math.max(rect.left, viewport?.offsetLeft ?? 0);
      const rightEdge = Math.min(rect.right, (viewport?.offsetLeft ?? 0) + (viewport?.width ?? window.innerWidth));
      const topEdge = Math.max(rect.top, viewport?.offsetTop ?? 0);
      const bottomEdge = Math.min(rect.bottom, (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight));
      const next = rightEdge > leftEdge && bottomEdge > topEdge
        ? { left: (leftEdge + rightEdge) / 2, top: bottomEdge - 10 } : null;
      setPosition(previous => previous?.left === next?.left && previous?.top === next?.top ? previous : next);
    };
    update();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update);
    observer?.observe(element);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    window.addEventListener('transitionend', update, true);
    window.visualViewport?.addEventListener('resize', update);
    window.visualViewport?.addEventListener('scroll', update);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('transitionend', update, true);
      window.visualViewport?.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('scroll', update);
    };
  }, [show, scrollRef]);

  if (!show || !position) return null;
  return createPortal(<button aria-label="回到最新消息" className={styles.jump}
    onClick={onClick} style={position} title="回到最新消息" type="button">
    <ArrowDown aria-hidden="true" size={19} />
  </button>, document.body);
}
