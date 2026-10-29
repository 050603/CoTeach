'use client';

import type { CSSProperties } from 'react';
import type { PPTTextElement } from '@openmaic/dsl';
import { useElementShadow } from '../shared/useElementShadow';
import { ElementOutline } from '../shared/ElementOutline';

export interface BaseTextElementProps {
  elementInfo: PPTTextElement;
  target?: string;
}

export function BaseTextElement({ elementInfo, target }: BaseTextElementProps) {
  const { shadowStyle } = useElementShadow(elementInfo.shadow);

  const vAlign = elementInfo.vAlign ?? 'top';

  return (
    <div
      className="base-element-text"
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
        className="rotate-wrapper"
        style={{
          position: 'relative',
          width: '100%',
          height: '100%',
          transform: `rotate(${elementInfo.rotate}deg)`,
          // Fill and outline belong to the whole rotated text box, even when
          // the text only occupies a small part of its authored height.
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
          className="element-content slide-renderer-prose"
          style={{
            position: 'relative',
            // Keep thumbnails and package consumers on the same geometry as
            // the OpenMAIC prompt and the classroom player.
            boxSizing: 'border-box',
            padding: '10px',
            overflowWrap: 'break-word',
            width: elementInfo.vertical ? 'auto' : '100%',
            height: elementInfo.vertical ? '100%' : 'auto',
            flexShrink: 0,
            // Unlike center/end justification, auto margins become zero when
            // content exceeds the box, keeping its first line accessible.
            marginTop: vAlign === 'top' ? 0 : 'auto',
            marginBottom: vAlign === 'middle' ? 'auto' : 0,
            textShadow: shadowStyle,
            // Keep read-only playback on the same metrics used by the editor,
            // generation prompt and deterministic layout audit. Browser
            // `normal` differs across fonts and previously turned a valid DSL
            // box into an overlapping classroom slide.
            lineHeight: elementInfo.lineHeight ?? 1.5,
            letterSpacing:
              elementInfo.wordSpace !== undefined ? `${elementInfo.wordSpace}px` : undefined,
            color: elementInfo.defaultColor,
            fontFamily: elementInfo.defaultFontName,
            writingMode: elementInfo.vertical ? 'vertical-rl' : 'horizontal-tb',
            ...({ '--paragraphSpace': `${elementInfo.paragraphSpace ?? 5}px` } as CSSProperties),
          }}
        >
          <div
            className="text ProseMirror-static"
            style={{
              position: 'relative',
              pointerEvents: target === 'thumbnail' ? 'none' : undefined,
            }}
            dangerouslySetInnerHTML={{ __html: elementInfo.content }}
          />
        </div>
      </div>
    </div>
  );
}
