"use client";

import dynamic from "next/dynamic";

const PreviewContent = dynamic(() => import("./rich-document-preview-content").then(module => module.RichDocumentPreviewContent), {
  ssr: false,
  loading: () => <p role="status" className="px-1 py-3 text-sm text-stone-500">正在加载文档预览…</p>,
});

/** Read-only renderer shared by teacher monitoring and archived snapshots. */
export function RichDocumentPreview({
  html,
  className,
  minHeight = 180,
}: {
  html: string;
  className?: string;
  minHeight?: number;
}) {
  return (
    <div
      className={className}
      style={{ minHeight }}
      data-document-preview="true"
    >
      <PreviewContent html={html} />
    </div>
  );
}
