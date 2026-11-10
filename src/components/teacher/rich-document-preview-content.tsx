"use client";

import { Plate, usePlateEditor } from "platejs/react";
import { BaseEditorKit } from "@/components/editor/editor-base-kit";
import { EditorStatic } from "@/components/ui/editor-static";

/** Loaded only when a document preview is actually mounted. */
export function RichDocumentPreviewContent({ html }: { html: string }) {
  const editor = usePlateEditor({ plugins: BaseEditorKit, value: html || "<p></p>" }, [html]);
  return <Plate editor={editor} readOnly>
    <EditorStatic
      className="pointer-events-none min-h-full whitespace-pre-wrap px-1 py-1 text-sm leading-7 text-stone-700"
      editor={editor}
      value={editor.children}
    />
  </Plate>;
}
