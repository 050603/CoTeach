import type { TeachingAnimationSvgPaintFrame } from './svg-paint-audit';

export type TeachingAnimationSvgPaintEvidence = {
  status: 'checked' | 'partial' | 'unavailable';
  framesChecked: number;
  unavailableFrames: number;
  /** Quantitative partial coverage is evidence, not an invented missing edge. */
  primitives: Array<{ stage: string; beat: number; key: string; owner: string; tag: string; frames: number; samples: number;
    uncoveredSamples: number; occludedSamples: number; unverifiedSamples: number; fullyOccluded: boolean; reasons: string[] }>;
};
type Accumulated = TeachingAnimationSvgPaintEvidence['primitives'][number] & { completedFrames: number; completelyCoveredFrames: number; incompleteCompletedFrames: number };
export class TeachingAnimationSvgPaintAccumulator {
  private framesChecked = 0;
  private unavailableFrames = 0;
  private entries = new Map<string, Accumulated>();
  add(stage: string, beat: number, frame: TeachingAnimationSvgPaintFrame | undefined): void {
    this.framesChecked++;
    if (!frame || frame.status === 'unavailable') this.unavailableFrames++;
    for (const primitive of frame?.primitives ?? []) {
      const key = JSON.stringify([stage, beat, primitive.key]);
      let entry = this.entries.get(key);
      if (!entry) {
        entry = { stage, beat, key: primitive.key, owner: primitive.owner, tag: primitive.tag, frames: 0, samples: 0, uncoveredSamples: 0,
          occludedSamples: 0, unverifiedSamples: 0, fullyOccluded: false, reasons: [], completedFrames: 0, completelyCoveredFrames: 0, incompleteCompletedFrames: 0 };
        this.entries.set(key, entry);
      }
      entry.frames++; entry.samples += primitive.samples; entry.uncoveredSamples += primitive.uncoveredSamples;
      entry.occludedSamples += primitive.occludedSamples; entry.unverifiedSamples += primitive.unverifiedSamples;
      if (!primitive.drawing) {
        entry.completedFrames++;
        if (primitive.reason || primitive.unverifiedSamples || !primitive.samples) entry.incompleteCompletedFrames++;
        if (primitive.fullyOccludedBy.length && !primitive.unverifiedSamples && !primitive.reason) entry.completelyCoveredFrames++;
      }
      if (primitive.reason && !entry.reasons.includes(primitive.reason)) entry.reasons.push(primitive.reason);
    }
  }
  finish(): { evidence: TeachingAnimationSvgPaintEvidence; issues: string[]; diagnosticOnlyIssues: string[] } {
    const issues = new Set<string>();
    const diagnosticOnlyIssues = new Set<string>();
    const grouped = new Map<string, { stage: string; owner: string; tag: string; covered: number[]; incomplete: number[] }>();
    let partial = this.unavailableFrames > 0;
    if (this.unavailableFrames) {
      const message = 'SVG 绘制覆盖检查部分不可用，不能视为视觉质量已通过';
      issues.add(message); diagnosticOnlyIssues.add(message);
    }
    const primitives = [...this.entries.values()].map((entry) => {
      // A moving object may briefly pass behind a panel. Require every
      // completed state in the beat to be covered, and no uncovered sample
      // anywhere in that beat, before calling the primitive fully hidden.
      const fullyOccluded = entry.completedFrames > 0 && entry.completelyCoveredFrames === entry.completedFrames && !entry.uncoveredSamples;
      const key = JSON.stringify([entry.stage, entry.key, entry.owner]);
      const group = grouped.get(key) ?? { stage: entry.stage, owner: entry.owner, tag: entry.tag, covered: [], incomplete: [] };
      grouped.set(key, group);
      if (fullyOccluded) group.covered.push(entry.beat + 1);
      if (entry.incompleteCompletedFrames || !entry.completedFrames) {
        partial = true;
        group.incomplete.push(entry.beat + 1);
      }
      const { completedFrames: _completed, completelyCoveredFrames: _covered, incompleteCompletedFrames: _incomplete, ...result } = entry;
      void _completed; void _covered; void _incomplete;
      return { ...result, fullyOccluded };
    });
    for (const group of grouped.values()) {
      if (group.covered.length) issues.add(`${group.stage}：教学阶段 ${group.covered.join('、')} 中“${group.owner}”的 SVG ${group.tag} 图元被不透明 HTML 完整遮挡`);
      if (group.incomplete.length) {
        const message = `${group.stage}：教学阶段 ${group.incomplete.join('、')} 中“${group.owner}”的 SVG ${group.tag} 墨迹覆盖核验不完整，需复核实际绘制`;
        issues.add(message); diagnosticOnlyIssues.add(message);
      }
    }
    return { evidence: { status: this.unavailableFrames === this.framesChecked && this.framesChecked > 0 ? 'unavailable' : partial ? 'partial' : 'checked',
      framesChecked: this.framesChecked, unavailableFrames: this.unavailableFrames, primitives }, issues: [...issues],
      diagnosticOnlyIssues: [...diagnosticOnlyIssues] };
  }
}
