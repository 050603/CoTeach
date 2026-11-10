// @vitest-environment node
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: mocks.spawn }));
import { encodeCompactAudio } from './compact-audio';

function processFixture() {
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(), stderr: { resume: vi.fn() },
    stdin: { on: vi.fn(), end: vi.fn() },
    kill: vi.fn(() => { child.emit('close', -9); return true; }),
  });
  return child;
}
const wav = new Uint8Array(100);
const signal = () => new AbortController().signal;
function finish(child: ReturnType<typeof processFixture>) {
  child.stdout.emit('data', Buffer.from([255, 243, 1])); child.emit('close', 0);
}
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

describe('bounded playback encoder processes', () => {
  it('runs at most two encoders and removes a cancelled queued student request', async () => {
    const children: ReturnType<typeof processFixture>[] = [];
    mocks.spawn.mockImplementation(() => { const child = processFixture(); children.push(child); return child; });
    const first = encodeCompactAudio(wav, signal());
    const second = encodeCompactAudio(wav, signal());
    const leaving = new AbortController();
    const queued = encodeCompactAudio(wav, leaving.signal);
    const assertion = expect(queued).rejects.toMatchObject({ name: 'AbortError' });
    await Promise.resolve();
    expect(mocks.spawn).toHaveBeenCalledTimes(2);
    leaving.abort(); await assertion;
    finish(children[0]); finish(children[1]);
    await Promise.all([first, second]);
    expect(mocks.spawn).toHaveBeenCalledTimes(2);
  });

  it('bounds queue waiting at five seconds without starving the next request', async () => {
    vi.useFakeTimers();
    const children: ReturnType<typeof processFixture>[] = [];
    mocks.spawn.mockImplementation(() => { const child = processFixture(); children.push(child); return child; });
    const first = encodeCompactAudio(wav, signal()); const second = encodeCompactAudio(wav, signal());
    const queued = encodeCompactAudio(wav, signal());
    const assertion = expect(queued).rejects.toThrow('queue wait exceeded');
    await vi.advanceTimersByTimeAsync(5_000); await assertion;
    finish(children[0]); finish(children[1]); await Promise.all([first, second]);
    const next = encodeCompactAudio(wav, signal()); await Promise.resolve();
    expect(mocks.spawn).toHaveBeenCalledTimes(3);
    finish(children[2]); await next;
  });

  it('kills an unavailable encoder at fifteen seconds and releases its slot', async () => {
    vi.useFakeTimers();
    const child = processFixture(); mocks.spawn.mockReturnValue(child);
    const pending = encodeCompactAudio(wav, signal());
    const assertion = expect(pending).rejects.toThrow('encoder unavailable');
    await vi.advanceTimersByTimeAsync(15_000); await assertion;
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
  });
});
