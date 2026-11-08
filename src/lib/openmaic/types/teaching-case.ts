/** The adopted case facts, owned by existing manuscript segments. */
export interface TeachingCasePresentation {
  title: string;
  parts: Array<{ text: string; segmentIds: string[] }>;
  /** Empty when this page establishes the case and analysis follows later. */
  analysisSegmentId: string;
  origin: 'source' | 'adapted' | 'fictional';
  resourceIds?: string[];
}
