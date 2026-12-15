import type { ArmName } from './frozen-course-input';
import { json, readBundle, verifiedFile } from './frozen-course-input';
import { buildFrozenSpokenRequest, replayArm, withoutCourseNetwork } from './frozen-course-replay';
import type { TeachingBlueprintInput } from '../../src/lib/course-design/teaching-blueprint';
import type { TeachingBlueprintSection } from '../../src/lib/session/types';

async function main() {
  const [dir, id, name, output] = process.argv.slice(2);
  if (!dir || !id || !output || !['baseline', 'candidate'].includes(name ?? '')) throw new Error('校准回放缺少分组定位');
  const result = await withoutCourseNetwork(async () => {
    const bundle = await readBundle(dir);
    const item = bundle.cases.find(entry => entry.id === id);
    if (!item) throw new Error('冻结包缺少指定案例');
    const arm = item.arms[name as ArmName];
    if (output === '--input-only' && arm) {
      const input = await json(await verifiedFile(dir, arm.files.sectionInput)) as TeachingBlueprintInput;
      const prior = arm.files.priorSections ? await json(await verifiedFile(dir, arm.files.priorSections)) as TeachingBlueprintSection[] : [];
      const { request, speechCalibration } = await buildFrozenSpokenRequest(dir, arm, input, prior, bundle.registrationDigest);
      return { status: 'input-verified', requestFingerprint: request.fingerprint, speechCalibration };
    }
    return replayArm(dir, arm, output, item.variedPolicyField, bundle.registrationDigest);
  });
  console.log('FROZEN_OUTCOME=' + JSON.stringify(result));
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
