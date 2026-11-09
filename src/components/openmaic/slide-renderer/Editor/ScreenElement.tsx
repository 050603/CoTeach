'use client';

import { ElementTypes, type PPTElement } from '@openmaic/dsl';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { lectureReferenceElement } from '@/lib/courses/lecture-chat-references';

import { BaseImageElement } from '../components/element/ImageElement/BaseImageElement';
import { BaseTextElement } from '../components/element/TextElement/BaseTextElement';
import { BaseShapeElement } from '../components/element/ShapeElement/BaseShapeElement';
import { BaseLineElement } from '../components/element/LineElement/BaseLineElement';
import { BaseChartElement } from '../components/element/ChartElement/BaseChartElement';
import { BaseLatexElement } from '../components/element/LatexElement/BaseLatexElement';
import { BaseTableElement } from '../components/element/TableElement/BaseTableElement';
import { BaseVideoElement } from '../components/element/VideoElement/BaseVideoElement';
import { BaseCodeElement } from '../components/element/CodeElement/BaseCodeElement';
import { useSceneSelector } from '@openmaic/lib/contexts/scene-context';
import type { SceneContent } from '@openmaic/lib/types/stage';

interface ScreenElementProps {
  readonly elementInfo: PPTElement;
  readonly elementIndex: number;
  readonly animate?: boolean;
  readonly referenceSelection?: {
    active: boolean;
    selectedIndex: number;
    limitReached: boolean;
    onToggle: (elementId: string) => void;
    scale: number;
  };
}

export function ScreenElement({ elementInfo, elementIndex, animate, referenceSelection }: ScreenElementProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [renderedSize, setRenderedSize] = useState<{ width: number; height: number } | null>(null);
  const reference = useMemo(() => lectureReferenceElement(elementInfo), [elementInfo]);
  const selecting = !!referenceSelection?.active;
  const selected = referenceSelection ? referenceSelection.selectedIndex >= 0 : false;
  const showReference = !!reference && (selecting || selected);
  const blocked = !selected && !!referenceSelection?.limitReached;
  const referenceScale = Math.max(0.1, referenceSelection?.scale || 1);

  useLayoutEffect(() => {
    if (!showReference) return;
    // The renderer's text and tables can grow beyond the stored DSL box.
    // Measure untransformed dimensions, retaining the renderer's rotation pivot.
    const content = rootRef.current?.querySelector<HTMLElement>('.element-content');
    if (!content) return;
    const measure = () => {
      const next = { width: Math.max(elementInfo.width, content.offsetWidth), height: Math.max('height' in elementInfo ? elementInfo.height : 0, content.offsetHeight, content.scrollHeight) };
      setRenderedSize((previous) => previous?.width === next.width && previous.height === next.height ? previous : next);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(content);
    return () => observer?.disconnect();
  }, [showReference, elementInfo]);
  const CurrentElementComponent = useMemo(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- element components have varying prop signatures
    const elementTypeMap: Record<string, any> = {
      [ElementTypes.IMAGE]: BaseImageElement,
      [ElementTypes.TEXT]: BaseTextElement,
      [ElementTypes.SHAPE]: BaseShapeElement,
      [ElementTypes.LINE]: BaseLineElement,
      [ElementTypes.CHART]: BaseChartElement,
      [ElementTypes.LATEX]: BaseLatexElement,
      [ElementTypes.TABLE]: BaseTableElement,
      [ElementTypes.VIDEO]: BaseVideoElement,
      [ElementTypes.CODE]: BaseCodeElement,
      // TODO: Add other element types
      // [ElementTypes.AUDIO]: BaseAudioElement,
    };
    return elementTypeMap[elementInfo.type] || null;
  }, [elementInfo.type]);

  const theme = useSceneSelector<SceneContent, { fontColor: string; fontName: string }>(
    (content) => {
      if (content.type === 'slide') {
        return content.canvas.theme;
      }
      return {
        fontColor: '#333333',
        fontName: 'Microsoft YaHei',
      };
    },
  );

  if (!CurrentElementComponent) {
    return null;
  }

  return (
    <div
      ref={rootRef}
      className={`screen-element${selecting ? ' [&_*]:pointer-events-none' : ''}`}
      id={`screen-element-${elementInfo.id}`}
      data-slide-element-id={elementInfo.id}
      data-slide-element-type={elementInfo.type}
      style={{
        zIndex: elementIndex,
        color: theme.fontColor,
        fontFamily: theme.fontName,
      }}
    >
      <CurrentElementComponent elementInfo={elementInfo} animate={animate} />
      {showReference && referenceSelection && 'height' in elementInfo && (
        <button
          type="button"
          data-lecture-reference-element={elementInfo.id}
          aria-label={`${selected ? '取消引用' : '引用'}${reference.text.slice(0, 100) || '公式'}`}
          aria-pressed={selected}
          aria-disabled={blocked || undefined}
          aria-hidden={!selecting || undefined}
          tabIndex={selecting ? 0 : -1}
          onPointerDown={(event) => { event.stopPropagation(); }}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (selecting && !blocked) referenceSelection.onToggle(elementInfo.id);
          }}
          onKeyDown={(event) => {
            // Keep slide playback shortcuts away from selectable content.
            event.stopPropagation();
          }}
          className="absolute m-0 rounded-sm p-0 focus-visible:shadow-[inset_0_0_0_3px_var(--pbl-student,#16766D)]"
          style={{
            left: elementInfo.left,
            top: elementInfo.top,
            width: renderedSize?.width ?? elementInfo.width,
            height: renderedSize?.height ?? elementInfo.height,
            transform: `rotate(${elementInfo.rotate || 0}deg)`,
            transformOrigin: `${elementInfo.width / 2}px ${elementInfo.height / 2}px`,
            zIndex: elementIndex,
            pointerEvents: selecting ? 'auto' : 'none',
            border: `${(selected ? 2 : 1) / referenceScale}px ${selected ? 'solid' : 'dashed'} ${selected ? 'var(--pbl-student, #16766D)' : 'rgba(22, 118, 109, 0.55)'}`,
            background: selected ? 'rgba(22, 118, 109, 0.08)' : 'transparent',
            cursor: blocked ? 'not-allowed' : 'pointer',
          }}
        >
          {selected && <span aria-hidden="true" className="absolute flex items-center justify-center rounded-full bg-[var(--pbl-student,#16766D)] font-semibold text-white"
            style={{ left: 3 / referenceScale, top: 3 / referenceScale, width: 22 / referenceScale, height: 22 / referenceScale, fontSize: 12 / referenceScale, lineHeight: 1 }}>
            {referenceSelection.selectedIndex + 1}
          </span>}
        </button>
      )}
    </div>
  );
}
