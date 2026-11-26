"use client";

import { useEffect, useState } from "react";
import { Plate, usePlateEditor } from "platejs/react";
import { importDocx } from "@platejs/docx-io";
import { BaseEditorKit } from "@/components/editor/editor-base-kit";
import { EditorStatic } from "@/components/ui/editor-static";

export function WordPreview({ url }: { url: string }) {
  const editor = usePlateEditor({ plugins: BaseEditorKit });
  const [value, setValue] = useState<typeof editor.children | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      const response = await fetch(url, { headers: { "X-OpenPBL-Role": "teacher" }, signal: controller.signal });
      if (!response.ok) throw new Error();
      const bytes = await response.arrayBuffer();
      controller.signal.throwIfAborted();
      const result = await importDocx(editor, bytes);
      if (!controller.signal.aborted) setValue(result.nodes);
    }
    void read().catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [editor, url]);
  if (failed) return <p role="alert">无法预览此 Word 文档，可下载原件查看。</p>;
  if (!value) return <p role="status">正在读取 Word 文档…</p>;
  return <Plate editor={editor} readOnly><EditorStatic editor={editor} value={value} className="px-1 py-2 text-sm leading-7"/></Plate>;
}
