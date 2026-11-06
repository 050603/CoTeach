import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PPTElement } from '@openmaic/dsl';
import { useWhiteboardPagesStore } from '@openmaic/lib/store/whiteboard-pages';
import { useTeachingAnimationStore } from '@openmaic/lib/store/teaching-animation';
import type { TeachingAnimationCursor, TeachingAnimationResource } from '@openmaic/lib/teaching-animation/types';
import { animationManuscriptFingerprint } from '@openmaic/lib/teaching-animation/resource';
import { LectureChatProvider, useLectureChatSelection, type LectureChatSelection } from '@/components/openmaic-bridge/lecture-chat-context';
import { dispatchPlaybackModalBlock } from '@openmaic/lib/playback/activity-events';
import { useRelationshipPresentationStore } from '@openmaic/lib/store/relationship-presentation';
import type { Scene } from '@openmaic/lib/types/stage';

vi.mock('@openmaic/components/stage/scene-renderer', () => ({
  SceneRenderer: ({ fitToContainer }: { fitToContainer?: boolean }) => <div data-fit-to-container={fitToContainer}>scene</div>,
}));
vi.mock('@openmaic/lib/contexts/scene-context', () => ({
  SceneProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@openmaic/components/whiteboard', () => ({
  Whiteboard: () => <div>whiteboard</div>,
}));
vi.mock('@openmaic/components/teaching-animation/teaching-animation-player', () => ({
  TeachingAnimationPlayer: ({ beatIndex, progress }: { beatIndex: number; progress: number }) => <div data-testid="resource-player">{beatIndex}:{progress}</div>,
}));
vi.mock('@openmaic/components/canvas/canvas-toolbar', () => ({
  CanvasToolbar: () => <div>toolbar</div>,
}));
vi.mock('@openmaic/lib/hooks/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}));
vi.mock('@openmaic/components/scene-renderers/classroom-complete', () => ({
  ClassroomCompletePageConnected: ({ onReviewScene }: { onReviewScene?: (sceneId: string) => void }) => (
    <button type="button" onClick={() => onReviewScene?.('review-scene')}>complete</button>
  ),
}));

import { CanvasArea } from './canvas-area';

afterEach(() => {
  useWhiteboardPagesStore.setState({ pages: [], activePageKeys: {}, reviewPageId: null, reviewStageId: null });
  useTeachingAnimationStore.setState({ scope: null, live: null, history: [], reviewId: null, dismissed: null, ownsSurface: false, diagnostics: [] });
  useRelationshipPresentationStore.getState().clear();
});

const baseProps = {
  currentScene: {
    id: 'scene-1',
    stageId: 'stage-1',
    title: '测试场景',
    order: 0,
    type: 'slide' as const,
    content: {
      type: 'slide' as const,
      canvas: {
        id: 'slide-1',
        viewportSize: 1920,
        viewportRatio: 0.5625,
        theme: {
          themeColors: [],
          fontColor: '#000000',
          fontName: 'Arial',
          backgroundColor: '#ffffff',
        },
        elements: [],
      },
    },
    actions: [],
  },
  currentSceneIndex: 0,
  scenesCount: 1,
  mode: 'playback' as const,
  engineState: 'idle' as const,
  whiteboardOpen: true,
  onPrevSlide: vi.fn(),
  onNextSlide: vi.fn(),
  onPlayPause: vi.fn(),
  onWhiteboardClose: vi.fn(),
  hideToolbar: true,
};

function relationshipScene(phased = false): Scene {
  const elements = ['a', 'b'].map((id) => ({ id, type: 'text' as const, left: 30, top: 80, width: 200, height: 60,
    rotate: 0, content: id, defaultFontName: 'Arial', defaultColor: '#111111' }));
  return { ...baseProps.currentScene, content: { type: 'slide', canvas: { ...baseProps.currentScene.content.canvas, elements,
    relationshipPresentation: { version: 'relationship-presentation-v1', layoutVersion: 'measured-relations-v1', regions: [{
      id: 'relation', sourceFingerprint: 'original-source', mode: phased ? 'phased' : 'steps',
      nodes: [{ id: 'a', label: '条件' }, { id: 'b', label: '结果' }], edges: [], elementIds: ['a', 'b'],
      nodeElementIds: { a: ['a'], b: ['b'] }, edgeElementIds: {}, frames: phased
        ? [{ id: 'first', elementIds: ['a'] }, { id: 'second', elementIds: ['b'] }]
        : [{ id: 'static', elementIds: ['a', 'b'] }],
    }] },
  } } };
}

it('keeps relationship text unobstructed while retaining click-to-play and legacy slide play hints', () => {
  const onPlayPause = vi.fn();
  const { container, rerender } = render(<CanvasArea {...baseProps} hideToolbar={false} whiteboardOpen={false} engineState="paused" onPlayPause={onPlayPause} />);
  expect(container.querySelector('[data-canvas-play-hint]')).toBeInTheDocument();
  rerender(<CanvasArea {...baseProps} currentScene={relationshipScene()} hideToolbar={false} whiteboardOpen={false} engineState="paused" onPlayPause={onPlayPause} />);
  expect(container.querySelector('[data-canvas-play-hint]')).toBeNull();
  expect(screen.getByText('toolbar')).toBeVisible();
  fireEvent.click(screen.getByText('scene'));
  expect(onPlayPause).toHaveBeenCalledOnce();
});

it.each([{ readOnly: true }, { minimalToolbar: true }])('keeps all phases manually reachable in lightweight preview: %j', (previewProps) => {
  const onNextSlide = vi.fn();
  render(<CanvasArea {...baseProps} {...previewProps} currentScene={relationshipScene(true)} whiteboardOpen={false} onNextSlide={onNextSlide} />);
  expect(screen.getByText('步骤 1/2')).toBeVisible();
  const next = screen.getByRole('button', { name: '下一步关系' });
  expect(next.closest('[data-projected-canvas]')).toBeNull();
  fireEvent.click(next);
  expect(screen.getByText('步骤 2/2')).toBeVisible();
  expect(onNextSlide).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '上一步关系' }));
  expect(screen.getByText('步骤 1/2')).toBeVisible();
});

it('previews the true initial animation frame before playback without rendering the final export poster', () => {
  const speech = { id: 'speech', type: 'speech' as const, text: '先观察。再解释。最后完成。' };
  const binding = (quote: string) => ({ speechId: speech.id, speechAnchor: { quote } });
  const resource: TeachingAnimationResource = { kind: 'teaching-animation', version: 1, id: 'preview', title: '动画初态',
    question: '如何变化', rationale: '观察变化', visualIdea: '真实对象逐步变化', sourceBasis: ['教材'], width: 1280, height: 720,
    manuscriptFingerprint: animationManuscriptFingerprint([speech]),
    layers: [{ id: 'object', kind: 'text', text: '初始条件', label: '条件', fontSize: 32, width: 300, height: 60 }],
    beats: [{ id: 'observe', goal: '观察', explanation: '先观察对象', durationMs: 600, ...binding('先观察'),
      poses: [{ layerId: 'object', x: 50, y: 100 }] },
    { id: 'explain', goal: '解释', explanation: '再解释变化', durationMs: 600, ...binding('再解释'),
      poses: [{ layerId: 'object', x: 500, y: 100 }] }], exit: binding('最后完成') };
  const currentScene = { ...baseProps.currentScene, teachingSurface: 'animation' as const,
    actions: [speech], teachingAnimations: [resource] };
  const { rerender } = render(<CanvasArea {...baseProps} currentScene={currentScene} />);
  expect(screen.getByTestId('resource-player')).toHaveTextContent('0:0');
  expect(screen.queryByText('scene')).toBeNull();
  expect(screen.queryByText('whiteboard')).toBeNull();
  expect(useTeachingAnimationStore.getState().history).toEqual([]);
  rerender(<CanvasArea {...baseProps} currentScene={currentScene} engineState="playing" whiteboardOpen={false} />);
  expect(screen.getByTestId('resource-player')).toHaveTextContent('0:0');
  expect(screen.queryByText('scene')).toBeNull();
  rerender(<CanvasArea {...baseProps} currentScene={{ ...currentScene, teachingSurface: 'mixed' }} whiteboardOpen={false} />);
  expect(screen.queryByTestId('resource-player')).toBeNull();
  expect(screen.getByText('scene')).toBeVisible();
});

it('uses an independent resource surface and returns to PPT on close without revealing the old whiteboard', () => {
  const cursor = { resource: { id: 'resource', title: '独立教学动画', manuscriptFingerprint: 'manuscript' }, beatIndex: 1, progress: 0.4 } as TeachingAnimationCursor;
  useTeachingAnimationStore.getState().update('stage-1:scene-1', cursor, [cursor]);
  const { container } = render(<CanvasArea {...baseProps} />);
  expect(container.querySelector('[data-teaching-animation-layer]')).toHaveAttribute('data-teaching-animation-layer', 'live');
  expect(screen.queryByText('scene')).toBeNull();
  expect(screen.queryByText('whiteboard')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '收起教学动画' }));
  expect(screen.getByText('scene')).toBeVisible();
  expect(screen.queryByText('whiteboard')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '回看教学动画' }));
  expect(container.querySelector('[data-teaching-animation-layer]')).toHaveAttribute('data-teaching-animation-layer', 'review');
  expect(screen.getByTestId('resource-player')).toHaveTextContent('1:0.4');
});

it('passes completion review navigation back to the player', () => {
  const onReviewScene = vi.fn();
  render(<CanvasArea {...baseProps} currentScene={null} whiteboardOpen={false} isPendingScene isCourseComplete onReviewScene={onReviewScene} />);
  fireEvent.click(screen.getByRole('button', { name: 'complete' }));
  expect(onReviewScene).toHaveBeenCalledWith('review-scene');
});

it('fits projected courseware to its container without an extra card or local scene number', () => {
  const { container, rerender } = render(<CanvasArea {...baseProps} whiteboardOpen={false} readOnly />);
  expect(screen.getByText('scene')).toHaveAttribute('data-fit-to-container', 'true');
  expect(container.querySelector('[data-projected-canvas]')).toHaveClass('w-full', 'bg-transparent', 'shadow-none');
  expect(screen.queryByText('01')).toBeNull();

  rerender(<CanvasArea {...baseProps} whiteboardOpen={false} />);
  expect(screen.getByText('scene')).toHaveAttribute('data-fit-to-container', 'false');
  expect(container.querySelector('[data-projected-canvas]')).toBeNull();
  expect(screen.getByText('01')).toBeVisible();
});

describe('CanvasArea whiteboard restore entry', () => {
  it('lets the user reopen a minimized whiteboard when the toolbar is hidden', () => {
    const onWhiteboardClose = vi.fn();
    const { rerender } = render(
      <CanvasArea {...baseProps} onWhiteboardClose={onWhiteboardClose} />,
    );

    rerender(
      <CanvasArea
        {...baseProps}
        onWhiteboardClose={onWhiteboardClose}
        whiteboardOpen={false}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '重新打开白板' }));
    expect(onWhiteboardClose).toHaveBeenCalledTimes(1);
  });

  it('opens only the current PPT page’s saved boards', () => {
    const store = useWhiteboardPagesStore.getState();
    store.startPage('stage-1', 'earlier-scene', 'first-board');
    store.retainCurrentPage({
      stageId: 'stage-1', sceneId: 'earlier-scene', completed: true,
      elements: [{ id: 'first-note', type: 'text', content: '<p>前期分析</p>' } as PPTElement],
    });
    store.startPage('stage-1', 'scene-1', 'current-board');
    const currentPage = store.retainCurrentPage({
      stageId: 'stage-1', sceneId: 'scene-1', completed: true,
      elements: [{ id: 'current-note', type: 'text', content: '<p>本页板书</p>' } as PPTElement],
    })!;
    const onWhiteboardClose = vi.fn();
    render(<CanvasArea {...baseProps} whiteboardOpen={false} onWhiteboardClose={onWhiteboardClose} />);

    fireEvent.click(screen.getByRole('button', { name: 'whiteboard.reviewPages' }));
    expect(useWhiteboardPagesStore.getState().reviewPageId).toBe(currentPage.id);
    expect(onWhiteboardClose).not.toHaveBeenCalled();
    expect(screen.queryByText('scene')).toBeNull();
  });

  it('hides both review and reopen entries on a page without boards and restores access on return', () => {
    const store = useWhiteboardPagesStore.getState();
    store.startPage('stage-1', 'scene-1', 'board');
    store.retainCurrentPage({ stageId: 'stage-1', sceneId: 'scene-1', completed: true,
      elements: [{ id: 'note', type: 'text', content: '<p>本页板书</p>' } as PPTElement] });
    const { rerender } = render(<CanvasArea {...baseProps} />);

    rerender(<CanvasArea {...baseProps} whiteboardOpen={false}
      currentScene={{ ...baseProps.currentScene, id: 'scene-without-boards' }} />);
    expect(screen.queryByRole('button', { name: 'whiteboard.reviewPages' })).toBeNull();
    expect(screen.queryByRole('button', { name: '重新打开白板' })).toBeNull();
    expect(screen.getByText('scene')).toBeVisible();

    rerender(<CanvasArea {...baseProps} whiteboardOpen={false} />);
    expect(screen.getByRole('button', { name: 'whiteboard.reviewPages' })).toHaveTextContent('1');
  });

  it('keeps each PPT page’s entry and active review separate within the same course', () => {
    const store = useWhiteboardPagesStore.getState();
    const pages = ['scene-1', 'scene-2'].map((sceneId) => {
      store.startPage('stage-1', sceneId, 'board');
      return store.retainCurrentPage({ stageId: 'stage-1', sceneId, completed: true,
        elements: [{ id: sceneId, type: 'text', content: `<p>${sceneId}</p>` } as PPTElement] })!;
    });
    const { rerender } = render(<CanvasArea {...baseProps} whiteboardOpen={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'whiteboard.reviewPages' }));
    expect(useWhiteboardPagesStore.getState().reviewPageId).toBe(pages[0].id);

    rerender(<CanvasArea {...baseProps} whiteboardOpen={false}
      currentScene={{ ...baseProps.currentScene, id: 'scene-2' }} />);
    expect(screen.getByText('scene')).toBeVisible();
    const entry = screen.getByRole('button', { name: 'whiteboard.reviewPages' });
    expect(entry).toHaveTextContent('1');
    fireEvent.click(entry);
    expect(useWhiteboardPagesStore.getState().reviewPageId).toBe(pages[1].id);
  });

  it('does not expose another course’s retained boards', () => {
    const store = useWhiteboardPagesStore.getState();
    store.startPage('other-stage', 'other-scene', 'board');
    store.retainCurrentPage({ stageId: 'other-stage', sceneId: 'other-scene', completed: true,
      elements: [{ id: 'other', type: 'text', content: '<p>Other</p>' } as PPTElement] });
    render(<CanvasArea {...baseProps} whiteboardOpen={false} />);
    expect(screen.queryByRole('button', { name: 'whiteboard.reviewPages' })).toBeNull();
  });
});

describe('CanvasArea automatic page advance', () => {
  it('hides only the center play hint while a finished slide waits to advance', () => {
    const onPlayPause = vi.fn();
    const { rerender, container } = render(
      <CanvasArea
        {...baseProps}
        autoAdvancePending
        onPlayPause={onPlayPause}
        whiteboardOpen={false}
      />,
    );

    expect(container.querySelector('[data-canvas-play-hint]')).toBeNull();
    fireEvent.click(screen.getByText('scene'));
    expect(onPlayPause).not.toHaveBeenCalled();

    rerender(
      <CanvasArea
        {...baseProps}
        autoAdvancePending={false}
        engineState="paused"
        onPlayPause={onPlayPause}
        whiteboardOpen={false}
      />,
    );
    expect(container.querySelector('[data-canvas-play-hint]')).not.toBeNull();
  });
});

describe('CanvasArea lecture reference selection', () => {
  it('removes the center play target immediately and keeps canvas clicks paused until lecture chat releases playback', () => {
    const onPlayPause = vi.fn();
    let selection: LectureChatSelection | null = null;
    function Player() {
      selection = useLectureChatSelection();
      return <CanvasArea {...baseProps} whiteboardOpen={false} engineState="paused" onPlayPause={onPlayPause} />;
    }
    const { container } = render(<LectureChatProvider scope={{ courseId: 'course', classroomId: 'room', studentId: 'student' }}>
      <Player />
    </LectureChatProvider>);
    expect(container.querySelector('[data-canvas-play-hint]')).not.toBeNull();
    act(() => selection!.beginSelection(JSON.stringify(['room', 'scene-1'])));
    // Removing AnimatePresence as well prevents its exiting play button from
    // intercepting reference clicks during the fade-out animation.
    expect(container.querySelector('[data-canvas-play-hint]')).toBeNull();
    fireEvent.click(screen.getByText('scene'));
    expect(onPlayPause).not.toHaveBeenCalled();
    act(() => dispatchPlaybackModalBlock({ blocked: true, source: 'lecture-chat', restorePlayback: false }));
    act(() => selection!.finishSelection());
    expect(container.querySelector('[data-canvas-play-hint]')).toBeNull();
    fireEvent.click(screen.getByText('scene'));
    expect(onPlayPause).not.toHaveBeenCalled();
    act(() => dispatchPlaybackModalBlock({ blocked: false, source: 'lecture-chat', restorePlayback: false }));
    expect(container.querySelector('[data-canvas-play-hint]')).not.toBeNull();
    fireEvent.click(screen.getByText('scene'));
    expect(onPlayPause).toHaveBeenCalledOnce();
  });

  it('keeps ordinary playback available without a student lecture chat scope', () => {
    const onPlayPause = vi.fn();
    const { container } = render(<CanvasArea {...baseProps} whiteboardOpen={false} engineState="paused" onPlayPause={onPlayPause} />);
    act(() => dispatchPlaybackModalBlock({ blocked: true, source: 'lecture-chat', restorePlayback: false }));
    expect(container.querySelector('[data-canvas-play-hint]')).not.toBeNull();
    fireEvent.click(screen.getByText('scene'));
    expect(onPlayPause).toHaveBeenCalledOnce();
  });
});
