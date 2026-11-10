import { act, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const canvas = vi.hoisted(() => ({ load: vi.fn(), ready: undefined as (() => void) | undefined }));
vi.mock('./Canvas', async () => {
  canvas.load();
  await new Promise<void>(resolve => { canvas.ready = resolve; });
  return { default: () => <div>可编辑画布</div> };
});
vi.mock('./ScreenCanvas', () => ({ ScreenCanvas: ({ fitToContainer }: { fitToContainer: boolean }) => <div data-fit={fitToContainer}>只读课件</div> }));
vi.mock('@openmaic/lib/contexts/scene-context', () => ({ useSceneData: () => ({ sceneId: 'slide', sceneData: { canvas: { elements: [] } } }) }));
vi.mock('@openmaic/lib/store/stage', () => ({ useStageStore: (selector: (state: unknown) => unknown) => selector({ scenes: [{ id: 'slide', stageId: 'stage' }] }) }));
vi.mock('@openmaic/components/canvas/relationship-frame-controls', () => ({ RelationshipFrameControls: () => null }));

import { SlideEditor } from './index';

describe('student slide loading boundary', () => {
  it('shows playback without requesting editable code, then loads the editable canvas on demand', async () => {
    const { rerender } = render(<SlideEditor mode="playback" fitToContainer />);
    await act(async () => {});
    expect(screen.getByText('只读课件').getAttribute('data-fit')).toBe('true');
    expect(canvas.load).not.toHaveBeenCalled();

    rerender(<SlideEditor mode="autonomous" />);
    expect(screen.getByRole('status').textContent).toContain('正在加载编辑画布');
    await waitFor(() => expect(canvas.load).toHaveBeenCalledOnce());
    await act(async () => { canvas.ready!(); });
    expect(await screen.findByText('可编辑画布')).toBeTruthy();
    rerender(<SlideEditor mode="playback" />);
    expect(screen.getByText('只读课件')).toBeTruthy();
    expect(screen.queryByText('可编辑画布')).toBeNull();
  });
});
