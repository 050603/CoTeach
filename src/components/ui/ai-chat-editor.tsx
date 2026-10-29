'use client';

import * as React from 'react';

import { useAIChatEditor } from '@platejs/ai/react';
import { usePlateEditor } from 'platejs/react';

import { BaseEditorKit } from '@/components/editor/editor-base-kit';

import { EditorStatic } from './editor-static';
import { InkStreamMarkdown } from '@/components/ai/ink-stream';
import { code } from '@streamdown/code';

export const AIChatEditor = React.memo(function AIChatEditor({
  content,
  active = false,
}: {
  content: string;
  active?: boolean;
}) {
  const aiEditor = usePlateEditor({
    plugins: BaseEditorKit,
  });

  const value = useAIChatEditor(aiEditor, content);

  // The popover is a read-only preview; keep Slate's structured value and all
  // editable document nodes under Plate's ownership.
  if (active) return <InkStreamMarkdown active plugins={{ code }}
    className="max-h-[min(70vh,320px)] w-full overflow-y-auto px-5 py-3 text-base md:text-sm">{content}</InkStreamMarkdown>;
  return <EditorStatic variant="aiChat" editor={aiEditor} value={value} />;
});
