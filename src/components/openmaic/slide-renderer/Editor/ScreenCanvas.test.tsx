import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LectureChatProvider, useLectureChatSelection, type LectureChatSelection } from '@/components/openmaic-bridge/lecture-chat-context';
import { useRelationshipPresentationStore } from '@openmaic/lib/store/relationship-presentation';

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
  ScreenElement: ({ elementInfo, referenceSelection }: { elementInfo: { id: string }; referenceSelection?: { active: boolean; selectedIndex: number } }) => <div data-testid="rendered-element" data-element-id={elementInfo.id} data-selection={referenceSelection ? String(referenceSelection.active) : 'off'} data-index={referenceSelection?.selectedIndex} />,
}));
vi.mock('./HighlightOverlay', () => ({ HighlightOverlay: () => <div data-testid="highlight-effect" /> }));
vi.mock('./SpotlightOverlay', () => ({ SpotlightOverlay: () => <div data-testid="spotlight-effect" /> }));
vi.mock('./LaserPointerOverlay', () => ({ LaserPointerOverlay: () => <div data-testid="laser-effect" /> }));

import { ScreenCanvas } from './ScreenCanvas';

afterEach(() => {
  useRelationshipPresentationStore.getState().clear();
  source.content.canvas.elements = source.content.canvas.elements.filter((element) => element.id === 'concept');
  Reflect.deleteProperty(source.content.canvas, 'relationshipPresentation');
});

describe('lecture reference canvas', () => {
  it('renders only the selected native step and preserves unrelated content on the same page', () => {
    source.content.canvas.elements.push(...['first', 'second'].map((id) => ({ ...source.content.canvas.elements[0], id })));
    Object.assign(source.content.canvas, { relationshipPresentation: { version: 'relationship-presentation-v1', layoutVersion: 'measured-relations-v1', regions: [{
      id: 'r', sourceFingerprint: 'saved', mode: 'phased', nodes: [{ id: 'a', label: '条件' }, { id: 'b', label: '变化' }], edges: [],
      elementIds: ['first', 'second'], nodeElementIds: { a: ['first'], b: ['second'] }, edgeElementIds: {}, frames: [
        { id: 'one', elementIds: ['first'] }, { id: 'two', elementIds: ['second'] },
      ],
    }] } });
    render(<ScreenCanvas />);
    expect(screen.getAllByTestId('rendered-element').map((element) => element.dataset.elementId)).toEqual(['concept', 'first']);
    act(() => useRelationshipPresentationStore.getState().selectFrame(JSON.stringify([undefined, 'page']), 1, 2));
    expect(screen.getAllByTestId('rendered-element').map((element) => element.dataset.elementId)).toEqual(['concept', 'second']);
    expect(source.content.canvas.elements).toHaveLength(3);
  });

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
