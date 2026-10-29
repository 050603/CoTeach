import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LectureChatProvider, useLectureChatSelection, type LectureChatSelection } from '@/components/openmaic-bridge/lecture-chat-context';

const source = vi.hoisted(() => ({
  sceneId: 'page',
  scenes: [{ id: 'page', type: 'slide' }],
  content: { type: 'slide', canvas: { elements: [{ id: 'concept', type: 'text', content: '概念', left: 10, top: 20, width: 100, height: 50, rotate: 0 }], background: undefined } },
}));
vi.mock('@openmaic/lib/store', () => ({ useCanvasStore: { use: { canvasScale: () => 0.5, zoomTarget: () => null } } }));
vi.mock('@openmaic/lib/store/stage', () => ({ useStageStore: (selector: (value: unknown) => unknown) => selector({ scenes: source.scenes }) }));
vi.mock('@openmaic/lib/contexts/scene-context', () => ({
  useSceneData: () => ({ sceneId: source.sceneId }),
  useSceneSelector: (selector: (value: unknown) => unknown) => selector(source.content),
}));
vi.mock('@openmaic/lib/hooks/use-slide-background-style', () => ({ useSlideBackgroundStyle: () => ({ backgroundStyle: {} }) }));
vi.mock('./Canvas/hooks/useViewportSize', () => ({ useViewportSize: () => ({ viewportStyles: { width: 1000, height: 562.5, left: 0, top: 0 } }) }));
vi.mock('./ScreenElement', () => ({
  ScreenElement: ({ referenceSelection }: { referenceSelection?: { active: boolean; selectedIndex: number } }) => <div data-testid="rendered-element" data-selection={referenceSelection ? String(referenceSelection.active) : 'off'} data-index={referenceSelection?.selectedIndex} />,
}));
vi.mock('./HighlightOverlay', () => ({ HighlightOverlay: () => <div data-testid="highlight-effect" /> }));
vi.mock('./SpotlightOverlay', () => ({ SpotlightOverlay: () => <div data-testid="spotlight-effect" /> }));
vi.mock('./LaserPointerOverlay', () => ({ LaserPointerOverlay: () => <div data-testid="laser-effect" /> }));

import { ScreenCanvas } from './ScreenCanvas';

describe('lecture reference canvas', () => {
  it('selects only the resolved current page, suppresses playback effects during selection and exits on Escape', () => {
    let selection: LectureChatSelection | null = null;
    function Controls() {
      selection = useLectureChatSelection();
      return <ScreenCanvas />;
    }
    render(<LectureChatProvider scope={{ courseId: 'course', classroomId: 'room', studentId: 'student' }}><Controls /></LectureChatProvider>);
    expect(screen.getByTestId('rendered-element').dataset.selection).toBe('off');
    expect(screen.getByTestId('highlight-effect')).toBeTruthy();
    act(() => selection!.beginSelection(JSON.stringify(['room', 'page']), ['concept']));
    expect(screen.getByTestId('rendered-element').dataset.selection).toBe('true');
    expect(screen.getByTestId('rendered-element').dataset.index).toBe('0');
    for (const effect of ['highlight-effect', 'spotlight-effect', 'laser-effect']) expect(screen.queryByTestId(effect)).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(selection!.selecting).toBe(false);
    expect(selection!.referenceElementIds).toEqual(['concept']);
    expect(screen.getByTestId('rendered-element').dataset.selection).toBe('false');
    expect(screen.getByTestId('highlight-effect')).toBeTruthy();
    act(() => selection!.beginSelection(JSON.stringify(['room', 'other-page']), ['concept']));
    expect(screen.getByTestId('rendered-element').dataset.selection).toBe('off');
    expect(screen.getByTestId('highlight-effect')).toBeTruthy();
  });
});
