'use client';

import { useEffect, useState } from 'react';
import { useAiMotionEnabled } from './ink-stream';
import styles from './ink-stream.module.css';

const THINKING_HINTS = ['正在思考', '正在梳理你的问题', '正在组织回应'];
const GENERATING_HINTS = ['正在生成回应', '正在整理表达', '正在继续回答'];

/** Loading punctuation belongs to the indicator, never to translated labels. */
export function normalizeAiThinkingLabel(label: string): string {
  return label.replace(/[\s.…⋯．]+$/u, '').trim();
}

export function AiThinkingStatus({
  label,
  phase = 'thinking',
  className,
  inlineOnly = false,
}: {
  label?: string;
  phase?: string;
  className?: string;
  inlineOnly?: boolean;
}) {
  const allowMotion = useAiMotionEnabled();
  const normalizedLabel = label ? normalizeAiThinkingLabel(label) : '';
  const phraseKey = `${phase}:${normalizedLabel}`;
  const [rotation, setRotation] = useState({ key: phraseKey, index: 0 });
  const index = rotation.key === phraseKey ? rotation.index : 0;
  const hints = phase === 'recovering' ? ['正在查询处理结果']
    : phase === 'queued' ? ['请求已排队']
      : phase === 'sending' ? ['正在发送请求']
        : phase === 'loading' ? ['正在加载']
        : phase === 'generating' ? GENERATING_HINTS : THINKING_HINTS;
  // A caller's label describes a confirmed state. Do not append a second,
  // potentially contradictory status to it just to keep the text changing.
  const phrases = normalizedLabel ? [normalizedLabel] : hints;
  const rotating = phrases.length > 1;
  useEffect(() => {
    if (!allowMotion || !rotating) return;
    const timer = window.setInterval(() => setRotation(previous => ({ key: phraseKey,
      index: previous.key === phraseKey ? previous.index + 1 : 1 })), 2_500);
    return () => window.clearInterval(timer);
  }, [allowMotion, phraseKey, rotating]);

  // A changed phase/label is immediately truthful, including in reduced motion.
  const phrase = allowMotion ? phrases[index % phrases.length] : phrases[0];
  return <span role={inlineOnly ? undefined : 'status'} aria-live={inlineOnly ? undefined : 'polite'} aria-atomic={inlineOnly ? undefined : true}
    data-ai-thinking-status={phase}
    className={[styles.thinking, className].filter(Boolean).join(' ')}>
    <span className={styles.accessibleStatus}>{normalizedLabel || hints[0]}</span>
    <span key={phrase} data-ai-thinking-text aria-hidden="true" className={allowMotion ? styles.thinkingText : undefined}>{phrase}</span>
    <span data-ai-thinking-dots data-paused={!allowMotion} className={styles.thinkingDots} aria-hidden="true">
      {[0, 1, 2].map(dot => <i className={styles.thinkingDot} key={dot} />)}
    </span>
  </span>;
}
