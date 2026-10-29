'use client';

import { useRef, useEffect, useCallback, type CSSProperties } from 'react';
import { useHistorySnapshot } from '@openmaic/lib/hooks/use-history-snapshot';
import { measureTextElement } from '@openmaic/lib/edit/text-element-layout';
import type { PPTTextElement } from '@openmaic/dsl';
import { useElementShadow } from '../hooks/useElementShadow';
import { ElementOutline } from '../ElementOutline';
import { ProsemirrorEditor } from '../ProsemirrorEditor';
import { useCanvasOperations } from '@openmaic/lib/hooks/use-canvas-operations';
import styles from './text-element.module.css';

export interface TextElementProps {
  elementInfo: PPTTextElement;
  selectElement?: (
    e: React.MouseEvent | React.TouchEvent,
    element: PPTTextElement,
    canMove?: boolean,
  ) => void;
}

function isEmptyText(content: string) {
  const document = new DOMParser().parseFromString(content, 'text/html');
  return !document.body.textContent?.replace(/\u00a0/g, ' ').trim();
}

/**
 * Editable text element component
 * Includes auto-height adjustment and empty text cleanup
 */
export function TextElement({ elementInfo, selectElement }: TextElementProps) {
  const { updateElement, deleteElement } = useCanvasOperations();
  const { addHistorySnapshot } = useHistorySnapshot();

  const { shadowStyle } = useElementShadow(elementInfo.shadow);
  const vAlign = elementInfo.vAlign ?? 'top';

  const elementRef = useRef<HTMLDivElement>(null);
  const currentElementRef = useRef(elementInfo);
  currentElementRef.current = elementInfo;
  const deleteElementRef = useRef(deleteElement);
  deleteElementRef.current = deleteElement;
  const clearedByUserRef = useRef(false);
  const cleanupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelEmptyCleanup = useCallback(() => {
    if (cleanupTimerRef.current !== null) clearTimeout(cleanupTimerRef.current);
    cleanupTimerRef.current = null;
  }, []);

  useEffect(() => cancelEmptyCleanup, [cancelEmptyCleanup]);

  const handleSelectElement = (e: React.MouseEvent | React.TouchEvent, canMove = true) => {
    if (elementInfo.lock) return;
    e.stopPropagation();
    selectElement?.(e, elementInfo, canMove);
  };

  // ProseMirror has already updated its DOM here. Commit the content and its
  // natural size together so a single undo restores the original geometry.
  // Mounting, font loading and external undo/redo never enter this callback.
  const updateContent = useCallback(
    (content: string, ignore = false) => {
      cancelEmptyCleanup();
      clearedByUserRef.current = isEmptyText(content);
      const current = currentElementRef.current;
      const geometry = measureTextElement(elementRef.current, current.vertical);
      // Middle/bottom alignment uses an authored-height box. Shorter edits
      // must retain that room; longer edits can still grow to fit the text.
      if (!current.vertical && current.vAlign && current.vAlign !== 'top'
        && geometry.height !== undefined) {
        geometry.height = Math.max(current.height, geometry.height);
      }
      updateElement({
        id: elementInfo.id,
        props: { content, ...geometry },
      });

      if (!ignore) addHistorySnapshot();
    },
    [elementInfo.id, updateElement, addHistorySnapshot, cancelEmptyCleanup],
  );

  const cleanupEmptyText = useCallback(() => {
    cancelEmptyCleanup();
    if (!clearedByUserRef.current || !elementRef.current?.isConnected) return;
    cleanupTimerRef.current = setTimeout(() => {
      cleanupTimerRef.current = null;
      const current = currentElementRef.current;
      if (clearedByUserRef.current && elementRef.current?.isConnected
        && !current.lock && isEmptyText(current.content)) deleteElementRef.current(current.id);
    }, 300);
  }, [cancelEmptyCleanup]);

  return (
    <div
      className={`editable-element-text absolute ${elementInfo.lock ? 'lock' : ''}`}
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
        onMouseDown={(e) => handleSelectElement(e)}
        onTouchStart={(e) => handleSelectElement(e)}
      >
        <ElementOutline
          width={elementInfo.width}
          height={elementInfo.height}
          outline={elementInfo.outline}
        />
        <div
          ref={elementRef}
          className={`element-content relative p-[10px] leading-[1.5] break-words ${styles.paragraphSpacing} ${elementInfo.lock ? 'cursor-default' : 'cursor-move'}`}
          style={{
            position: 'relative',
            boxSizing: 'border-box',
            padding: '10px',
            overflowWrap: 'break-word',
            width: elementInfo.vertical ? 'auto' : '100%',
            height: elementInfo.vertical ? '100%' : 'auto',
            flexShrink: 0,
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
          <div className="text relative">
            <ProsemirrorEditor
              elementId={elementInfo.id}
              defaultColor={elementInfo.defaultColor}
              defaultFontName={elementInfo.defaultFontName}
              editable={!elementInfo.lock}
              value={elementInfo.content}
              onUpdate={({ value, ignore }) => updateContent(value, ignore)}
              onFocus={cancelEmptyCleanup}
              onBlur={cleanupEmptyText}
              onMouseDown={(e) => handleSelectElement(e as React.MouseEvent, false)}
            />
          </div>

          {/* Drag handlers for better interaction when text overflows */}
          <div className="drag-handler top absolute left-0 right-0 h-[10px] top-0" />
          <div className="drag-handler bottom absolute left-0 right-0 h-[10px] bottom-0" />
        </div>
      </div>
    </div>
  );
}
