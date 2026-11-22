// @vitest-environment node
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { convertPresentationToPdf } from './presentation-converter';

it.skipIf(process.platform === 'win32')('stops a cancelled conversion process and removes its temporary output', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'openpbl-presentation-cancel-test-'));
  const converter = path.join(root, 'converter');
  const started = path.join(root, 'started');
  const source = path.join(root, 'source.pptx');
  const target = path.join(root, 'output.pdf');
  const controller = new AbortController();
  const reason = new DOMException('Course archived', 'AbortError');
  try {
    vi.stubEnv('TMPDIR', root);
    vi.stubEnv('OPENPBL_PRESENTATION_CONVERTER_BIN', converter);
    await writeFile(converter, `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(started)}, String(process.pid));\nsetInterval(() => {}, 1000);`, { mode: 0o700 });
    await writeFile(source, 'fixture');
    const result = convertPresentationToPdf({ sourcePath: source, targetPath: target, signal: controller.signal });
    void result.catch(() => undefined);
    let pid = 0;
    try {
      await expect.poll(async () => {
        pid = Number(await readFile(started, 'utf8').catch(() => '0'));
        return pid;
      }).toBeGreaterThan(0);
    } finally { controller.abort(reason); }
    await expect(result).rejects.toBe(reason);
    expect(() => process.kill(pid, 0)).toThrow(/ESRCH/u);
    expect((await readdir(root)).sort()).toEqual(['converter', 'source.pptx', 'started']);
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
