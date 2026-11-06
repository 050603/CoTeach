import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createDefaultSlideContent } from '@openmaic/lib/api/stage-api-defaults';
import { useRelationshipPresentationStore } from '@openmaic/lib/store/relationship-presentation';
import { RelationshipFrameControls } from './relationship-frame-controls';

afterEach(() => useRelationshipPresentationStore.getState().clear());

it('pauses before manual changes, keeps the native page intact and scopes navigation to the current page', () => {
  const slide = createDefaultSlideContent().canvas;
  slide.elements = ['a', 'b'].map((id) => ({ id, type: 'text' as const, left: 0, top: 0, width: 100, height: 50,
    rotate: 0, content: id, defaultColor: '#111111', defaultFontName: 'Arial' }));
  slide.relationshipPresentation = { version: 'relationship-presentation-v1', layoutVersion: 'measured-relations-v1', regions: [{
    id: 'r', sourceFingerprint: 'source', mode: 'phased', nodes: [{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }], edges: [],
    elementIds: ['a', 'b'], nodeElementIds: { a: ['a'], b: ['b'] }, edgeElementIds: {}, frames: [
      { id: 'one', label: '甲', elementIds: ['a'] }, { id: 'two', label: '乙', elementIds: ['b'] },
    ],
  }] };
  const onBeforeChange = vi.fn(() => expect(useRelationshipPresentationStore.getState().frameIndex).toBe(0));
  const { rerender } = render(<RelationshipFrameControls slide={slide} sceneId="page" stageId="stage" onBeforeChange={onBeforeChange} />);
  expect(screen.getByRole('button', { name: '上一步关系' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '下一步关系' }));
  expect(onBeforeChange).toHaveBeenCalledOnce();
  expect(screen.getByText('步骤 2/2')).toBeVisible();
  expect(slide.elements).toHaveLength(2);
  rerender(<RelationshipFrameControls slide={slide} sceneId="other" stageId="stage" />);
  expect(screen.getByText('步骤 1/2')).toBeVisible();
  act(() => useRelationshipPresentationStore.getState().selectFrame(JSON.stringify(['stage', 'other']), 1, 2));
  expect(screen.getByText('步骤 2/2')).toBeVisible();
});
