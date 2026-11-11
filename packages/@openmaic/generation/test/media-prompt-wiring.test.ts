import { describe, expect, test } from 'vitest';
import { generateSceneContent } from '@openmaic/generation';
import type { SceneOutline } from '@openmaic/generation';
import type { AICallFn } from '@openmaic/generation';

describe('media prompt condition wiring', () => {
  test('slide content generation exposes only media element rules backed by outline media', async () => {
    let capturedPrompt = '';
    let capturedUser = '';
    const aiCall: AICallFn = async (system, user) => {
      capturedPrompt = `${system}\n${user}`;
      capturedUser = user;
      return JSON.stringify({
        background: { type: 'solid', color: '#ffffff' },
        elements: [
          {
            id: 'title',
            type: 'text',
            left: 60,
            top: 80,
            width: 880,
            height: 76,
            content: '<p style="font-size: 28px;">Evaporation</p>',
            defaultFontName: '',
            defaultColor: '#333333',
          },
        ],
      });
    };

    const outline: SceneOutline = {
      id: 'scene_1',
      type: 'slide',
      title: 'Evaporation Motion',
      description: 'Explain evaporation as a moving process',
      keyPoints: ['Molecules gain energy', 'Water changes into vapor'],
      order: 1,
      mediaGenerations: [
        {
          type: 'video',
          prompt: 'Animation of water molecules evaporating',
          elementId: 'gen_vid_unique1',
          aspectRatio: '16:9',
        },
      ],
    };

    const result = await generateSceneContent(outline, aiCall);

    expect(result).not.toBeNull();
    expect(capturedPrompt).toContain('VideoElement');
    expect(capturedPrompt).toContain('mediaRef');
    expect(capturedPrompt).toContain('gen_vid_unique1');
    expect(capturedPrompt).not.toContain('"src": "gen_vid_1"');
    expect(capturedPrompt).not.toContain('ImageElement');
    expect(capturedPrompt).not.toContain('gen_img_');
    expect(capturedPrompt).toContain('Choose the representation from the teaching need');
    expect(capturedPrompt).toContain('Use a table when learners need to compare the same dimensions');
    expect(capturedPrompt).toContain('Use a chart only when complete supplied data');
    expect(capturedPrompt).toContain('There is no requirement to use a certain number of formats');
    expect(capturedPrompt).toContain('Do not copy a fixed title-plus-bullets composition');
    expect(capturedUser).not.toContain('Point One');
    expect(capturedPrompt).not.toContain('{{');
  });
});
