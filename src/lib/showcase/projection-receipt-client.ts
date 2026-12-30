import type { ShowcaseProjectionReceipt } from "./projection-receipt-types";

const receipts = new Map<string, ShowcaseProjectionReceipt>();
let sequence = 0;
export function showcaseReceipt(courseId: string) { return receipts.get(courseId); }
export function setShowcaseReceipt(courseId: string, receipt: ShowcaseProjectionReceipt | undefined) {
  const previous = receipts.get(courseId);
  const changed = previous?.presentationId !== receipt?.presentationId || previous?.artifactVersionId !== receipt?.artifactVersionId
    || previous?.status !== receipt?.status || previous?.projectionVersion !== receipt?.projectionVersion;
  if (receipt) {
    sequence = Math.max(sequence + 1, Date.now());
    receipts.set(courseId, { ...receipt, sequence });
  }
  else receipts.delete(courseId);
  if (changed)
    window.dispatchEvent(new CustomEvent("openpbl-showcase-receipt", { detail: courseId }));
}
