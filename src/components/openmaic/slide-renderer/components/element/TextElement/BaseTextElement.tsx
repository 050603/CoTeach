'use client';

import type { PPTTextElement } from '@openmaic/dsl';
import type { CSSProperties } from 'react';
import { useElementShadow } from '../hooks/useElementShadow';
import { ElementOutline } from '../ElementOutline';
import styles from './text-element.module.css';

export interface BaseTextElementProps {
  elementInfo: PPTTextElement;
  target?: string;
}

/**
 * Base text element component (read-only)
 * Renders static text content with styling
 */
export function BaseTextElement({ elementInfo, target }: BaseTextElementProps) {
  const { shadowStyle } = useElementShadow(elementInfo.shadow);
  const vAlign = elementInfo.vAlign ?? 'top';

  return (
    <div
      className="base-element-text absolute"
      style={{
        position: 'absolute',
        top: `${elementInfo.top}px`,
        left: `${elementInfo.left}px`,
        width: `${elementInfo.width}px`,
        height: `${elementInfo.height}px`,
        opacity: elementInfo.opacity,
      }}
    >
      <div
        className="rotate-wrapper w-full h-full"
        style={{
          position: 'relative',
          width: '100%',
          height: '100%',
          transform: `rotate(${elementInfo.rotate}deg)`,
          backgroundColor: elementInfo.fill,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <ElementOutline
          width={elementInfo.width}
          height={elementInfo.height}
          outline={elementInfo.outline}
        />
        <div
          className={`element-content relative p-[10px] leading-[1.5] break-words ${styles.paragraphSpacing}`}
          style={{
            position: 'relative',
            boxSizing: 'border-box',
            padding: '10px',
            overflowWrap: 'break-word',
            width: elementInfo.vertical ? 'auto' : '100%',
            height: elementInfo.vertical ? '100%' : 'auto',
            flexShrink: 0,
            // Auto margins consume available space, then become zero when
            // content overflows so middle/bottom alignment cannot hide its start.
            marginTop: vAlign === 'top' ? 0 : 'auto',
            marginBottom: vAlign === 'middle' ? 'auto' : 0,
            textShadow: shadowStyle,
            lineHeight: elementInfo.lineHeight ?? 1.5,
            letterSpacing: `${elementInfo.wordSpace || 0}px`,
            color: elementInfo.defaultColor,
            fontFamily: elementInfo.defaultFontName,
            writingMode: elementInfo.vertical ? 'vertical-rl' : 'horizontal-tb',
            ...({ '--paragraphSpace': `${elementInfo.paragraphSpace ?? 5}px` } as CSSProperties),
          }}
        >
          <div
            className={`text ProseMirror-static relative ${target === 'thumbnail' ? 'pointer-events-none' : ''}`}
            dangerouslySetInnerHTML={{ __html: elementInfo.content }}
          />
        </div>
      </div>
    </div>
  );
}
