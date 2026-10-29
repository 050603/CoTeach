'use client';

/**
 * Assistant text renderer — Streamdown via the official assistant-ui bridge.
 *
 * Used for its streaming-first RENDERING only: incomplete-markdown repair (no
 * mid-stream flicker on unclosed bold/links), memoized block rendering, and
 * Shiki code blocks. Only newly streamed characters receive the ink entrance;
 * completed messages stay still while reading history.
 */
import 'streamdown/styles.css';
import { StreamdownTextPrimitive } from '@assistant-ui/react-streamdown';
import { code } from '@streamdown/code';
import { INK_STREAM_ANIMATION, useAiMotionEnabled } from '@/components/ai/ink-stream';

export function MarkdownText() {
  const allowMotion = useAiMotionEnabled();
  return (
    <StreamdownTextPrimitive
      className="text-[13.5px] leading-relaxed text-foreground [overflow-wrap:anywhere]"
      smooth={{ maxCharIntervalMs: 18, drainMs: 320 }}
      animated={allowMotion ? INK_STREAM_ANIMATION : false}
      plugins={{ code }}
    />
  );
}
