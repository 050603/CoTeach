'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { Streamdown, type AnimateOptions, type StreamdownProps } from 'streamdown';
import 'streamdown/styles.css';
import styles from './ink-stream.module.css';

export const INK_STREAM_ANIMATION: AnimateOptions = {
  animation: 'blurIn',
  duration: 200,
  easing: 'ease-out',
  sep: 'char',
  stagger: 0,
};

function subscribeToMotion(callback: () => void) {
  const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  media?.addEventListener('change', callback);
  document.addEventListener('visibilitychange', callback);
  return () => {
    media?.removeEventListener('change', callback);
    document.removeEventListener('visibilitychange', callback);
  };
}

function motionEnabled() {
  return document.visibilityState !== 'hidden'
    && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/** Shared by token entrance effects and waiting text; SSR always stays still. */
export function useAiMotionEnabled() {
  return useSyncExternalStore(subscribeToMotion, motionEnabled, () => false);
}

export type InkStreamMarkdownProps = StreamdownProps & { active?: boolean; reveal?: boolean };

/** Animate only live additions. Streamdown retains the previous text count. */
export function InkStreamMarkdown({
  active,
  reveal = false,
  animated = INK_STREAM_ANIMATION,
  isAnimating,
  mode,
  className,
  ...props
}: InkStreamMarkdownProps) {
  const allowMotion = useAiMotionEnabled();
  const [settledContent, setSettledContent] = useState<StreamdownProps['children']>(undefined);
  const entrance = reveal && settledContent !== props.children;
  useEffect(() => {
    if (!reveal) return;
    const timer = window.setTimeout(() => setSettledContent(props.children), 250);
    return () => window.clearTimeout(timer);
  }, [reveal, props.children]);
  const live = active ?? isAnimating ?? false;
  const running = (live || entrance) && isAnimating !== false;
  return <Streamdown
    {...props}
    className={[styles.markdown, className].filter(Boolean).join(' ')}
    mode={mode ?? (live || entrance ? 'streaming' : 'static')}
    animated={running && allowMotion ? animated : false}
    isAnimating={running && allowMotion}
  />;
}
