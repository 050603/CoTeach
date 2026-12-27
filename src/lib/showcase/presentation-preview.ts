export const SHOWCASE_PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
export const SHOWCASE_PREVIEW_QUEUE = "showcase-presentation-preview";
export const showcasePreviewTaskId = (versionId: string) => `${SHOWCASE_PREVIEW_QUEUE}:${versionId}`;
export const showcasePreviewFilter = {
  assetRole: "SHOWCASE_PREVIEW", mimeType: "application/pdf", deletedAt: null, backupPolicy: "REGENERATE",
};
