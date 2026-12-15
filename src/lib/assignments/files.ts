import type { AssignmentFile, FileAsset } from "@prisma/client";
import type { AssignmentFileInfo } from "./contract";

export function fileInfo({ id, asset, status, error }: AssignmentFile & { asset: FileAsset }): AssignmentFileInfo {
  return {
    id, name: asset.originalName, size: Number(asset.size), mimeType: asset.mimeType,
    status: status === "ready" || status === "failed" || status === "pending" ? status : "download",
    error,
  };
}
