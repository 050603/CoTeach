'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { TeachingAnimationCursor } from '@openmaic/lib/teaching-animation/types';
import { sampleTeachingAnimationFrame, teachingAnimationViewport } from '@openmaic/lib/teaching-animation/frame';
import { safeAnimationVector } from '@openmaic/lib/teaching-animation/resource';
import { TeachingAnimationHtmlPlayer } from './teaching-animation-html-player';

function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(query.matches);
    update(); query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return reduced;
}

function VectorArtwork({ svg, draw, prefix }: { svg: string; draw: number; prefix: string }) {
  const ref = useRef<SVGGElement>(null);
  const safe = useMemo(() => {
    const markup = safeAnimationVector(svg);
    if (!markup) return '';
    const namespace = prefix.replace(/[^\w-]/g, '-');
    return markup.replace(/\bid\s*=\s*(['"])([A-Za-z][\w.-]*)\1/g, (_m, q, id) => `id=${q}${namespace}-${id}${q}`)
      .replace(/url\(#([A-Za-z][\w.-]*)\)/g, (_m, id) => `url(#${namespace}-${id})`);
  }, [svg, prefix]);
  useEffect(() => {
    ref.current?.querySelectorAll<SVGElement>('path,line,polyline,polygon,circle,ellipse,rect').forEach((shape) => {
      if (shape.closest('defs,clipPath')) return;
      if (draw < 0.999) {
        // Passive artwork allows presentation attributes, never model CSS.
        // Read the nearest authored (possibly inherited) value, not a style
        // left by the previous frame, so reverse seeks cannot compound alpha.
        const authored = shape.closest('[fill-opacity]')?.getAttribute('fill-opacity') || '1';
        const value = parseFloat(authored) / (authored.trim().endsWith('%') ? 100 : 1);
        const baseOpacity = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1;
        shape.setAttribute('pathLength', '1');
        shape.style.strokeDasharray = '1'; shape.style.strokeDashoffset = String(1 - draw);
        shape.style.fillOpacity = String(baseOpacity * draw);
      } else {
        shape.removeAttribute('pathLength');
        shape.style.removeProperty('stroke-dasharray'); shape.style.removeProperty('stroke-dashoffset');
        shape.style.removeProperty('fill-opacity');
      }
    });
  }, [draw, safe]);
  return <g ref={ref} dangerouslySetInnerHTML={{ __html: safe }} />;
}

/** Native playback of an independent generated resource. Artwork and shot
 * composition belong to the resource; the board supplies only a viewport.
 * Every render is an absolute media-time frame, including paused and history. */
export function TeachingAnimationPlayer({ resource, beatIndex, progress, eventDurationMs, measurementRevision }: TeachingAnimationCursor & { measurementRevision?: number }) {
  const reduced = useReducedMotion();
  const displayedProgress = reduced ? 1 : Math.max(0, Math.min(1, progress));
  const layers = useMemo(() => sampleTeachingAnimationFrame(resource, beatIndex, displayedProgress),
    [resource, beatIndex, displayedProgress]);
  const beat = resource.beats[beatIndex];
  const viewport = useMemo(() => teachingAnimationViewport(resource), [resource]);
  return <div className="flex h-full min-h-0 w-full flex-col bg-[#fcfbf8] text-[#243446]"
    data-teaching-animation={resource.id} data-animation-beat={beat?.id}
    data-animation-beat-index={beatIndex} data-animation-progress={displayedProgress} data-animation-resource-version={resource.version}>
    {resource.version === 2 ? <TeachingAnimationHtmlPlayer resource={resource} beatIndex={beatIndex} progress={displayedProgress} eventDurationMs={eventDurationMs} measurementRevision={measurementRevision} /> : <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden">
      <svg className="block h-full w-full" viewBox={`${viewport.x} ${viewport.y} ${viewport.width} ${viewport.height}`} role="img" aria-label={resource.question}
        preserveAspectRatio="xMidYMid meet" data-animation-scene>
        <title>{resource.question}</title>
        {layers.map(({ layer, pose }) => <g key={layer.id} data-animation-layer={layer.id}
          data-animation-kind={layer.kind} data-animation-label={layer.label}
          transform={`translate(${pose.x} ${pose.y}) scale(${pose.scale}) rotate(${pose.rotate} ${layer.width / 2} ${layer.height / 2})`}
          opacity={pose.opacity}>
          {layer.kind === 'vector'
            ? <VectorArtwork svg={layer.svg} draw={pose.draw} prefix={`${resource.id}-${layer.id}`} />
            : <foreignObject x="0" y="0" width={layer.width} height={layer.height} overflow="visible">
              <div data-animation-text={layer.id} style={{ width: layer.width, height: layer.height,
                fontFamily: "'Noto Sans SC', sans-serif", fontSize: layer.fontSize, fontWeight: layer.weight ?? 500,
                lineHeight: 1.35, textAlign: layer.align ?? 'left', color: layer.color ?? '#243446',
                whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: 0 }}>{layer.text}</div>
            </foreignObject>}
        </g>)}
      </svg>
    </div>}
  </div>;
}
