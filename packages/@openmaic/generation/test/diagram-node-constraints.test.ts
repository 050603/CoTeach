import { describe, expect, test } from 'vitest';

import { extractWidgetConfig, generateWidgetContent } from '@openmaic/generation';
import type { AICallFn } from '@openmaic/generation';
import type { SceneOutline } from '@openmaic/generation';

const renderDiagramPrompts = async (widgetOutline: SceneOutline['widgetOutline']) => {
  const captured = { system: '', user: '' };
  const aiCall: AICallFn = async (system, user) => {
    captured.system = system;
    captured.user = user;
    return `<!DOCTYPE html>
<html>
  <body>
    <script type="application/json" id="widget-config">
      {"nodes":[],"edges":[],"revealOrder":[]}
    </script>
  </body>
</html>`;
  };

  const outline: SceneOutline = {
    id: 'diagram-scene',
    type: 'interactive',
    title: 'System Map',
    description: 'Explore the system hierarchy.',
    keyPoints: ['Root', 'Branch'],
    order: 1,
    widgetType: 'diagram',
    widgetOutline,
  };

  await generateWidgetContent(outline, aiCall);
  return captured;
};

const renderDiagramPrompt = async (widgetOutline: SceneOutline['widgetOutline']) =>
  (await renderDiagramPrompts(widgetOutline)).user;

describe('diagram widget node constraints', () => {
  test('forwards the requested count and prescribed nodes to the content prompt', async () => {
    const adopted: NonNullable<SceneOutline['widgetOutline']> = {
      diagramType: 'hierarchy',
      nodeCount: 3,
      nodes: [
        { id: 'root', label: 'Root', icon: '🎯', details: 'Original root evidence' },
        { id: 'branch', label: 'Branch', parentId: 'root', icon: '🔎', details: 'Original branch condition' },
        { id: 'independent', label: 'Independent', details: 'Separate component without an invented edge' },
      ],
      edges: [{ from: 'root', to: 'branch', label: 'Original relation', condition: 'Original condition' }],
    };
    const { system, user: prompt } = await renderDiagramPrompts(adopted);

    expect(prompt).toContain('Maximum node count: 3');
    expect(prompt).toContain('"id": "root"');
    expect(prompt).toContain('"parentId": "root"');
    expect(prompt).toContain('Preserve every supplied node exactly once');
    expect(prompt).toContain('including its id, label, icon and\ndetails');
    expect(prompt).toContain('Derive hierarchy edges from parentId when present');
    expect(prompt).toContain('do not invent edges\nbetween independent components');
    expect(system).toContain('Keep every adopted node and edge, including independent components; never invent a connection');
    const task = prompt.split('## Adopted task (authoritative)')[1]!
      .split('## Teaching and operation plan')[0]!.trim();
    expect(JSON.parse(task)).toEqual(adopted);
    expect(prompt).not.toContain('{{');
  });

  test('forwards a count constraint without requiring prescribed nodes', async () => {
    const prompt = await renderDiagramPrompt({
      diagramType: 'flowchart',
      nodeCount: 4,
    });

    expect(prompt).toContain('Maximum node count: 4');
    expect(prompt).not.toContain('## Prescribed Nodes');
    expect(prompt).not.toContain('{{');
  });

  test('omits node constraints when the outline does not provide them', async () => {
    const prompt = await renderDiagramPrompt({ diagramType: 'system' });

    expect(prompt).not.toContain('## Node Count Constraint');
    expect(prompt).not.toContain('## Prescribed Nodes');
    expect(prompt).not.toContain('{{');
  });
});

describe('diagram hover transform contract', () => {
  test('keeps node positioning and hover animation on separate elements', async () => {
    const { system } = await renderDiagramPrompts({ diagramType: 'flowchart' });

    expect(system).toContain(
      'Never apply a CSS `transform` to an element that already carries an SVG `transform` attribute',
    );
    expect(system).toContain('## Node Structure');
    expect(system).toContain('.node:hover .node-body { transform: translateY(-4px); }');
  });
});

describe('extractWidgetConfig', () => {
  const configHtml = (json: string) => `<!doctype html>
<script type="application/json" id="widget-config">${json}</script>`;

  test('seeds a missing type from the routed widget type', () => {
    expect(
      extractWidgetConfig(configHtml('{"nodes":[],"edges":[],"revealOrder":[]}'), 'diagram'),
    ).toEqual({ type: 'diagram', nodes: [], edges: [], revealOrder: [] });
  });

  test('preserves an existing valid type', () => {
    expect(extractWidgetConfig(configHtml('{"type":"game","questions":[]}'), 'diagram')).toEqual({
      type: 'game',
      questions: [],
    });
  });

  test.each(['[]', '"diagram"', '42'])('drops non-object config JSON %s', (json) => {
    expect(extractWidgetConfig(configHtml(json), 'diagram')).toBeUndefined();
  });
});
