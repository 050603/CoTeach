import { execFile } from "node:child_process";
import { lstat, mkdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

// The optional compatibility pass has no access to the rest of uploads,
// the Office profile or the published PDF. Never use an incomplete rewrite.
export async function preparePptxPreview(source: string, directory: string, fallback: boolean, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const info = await lstat(source);
  if (!info.isFile() || info.size > 100 * 1024 * 1024) return;
  await mkdir(directory, { mode: 0o700 });
  const script = path.join(process.cwd(), "scripts", "prepare-pptx-preview.py");
  try {
    await run("/usr/bin/bwrap", [
      "--die-with-parent", "--new-session", "--unshare-all", "--clearenv",
      "--ro-bind", "/usr", "/usr", "--ro-bind", "/lib", "/lib", "--ro-bind", "/lib64", "/lib64",
      "--dev", "/dev", "--tmpfs", "/tmp", "--chdir", "/tmp",
      "--ro-bind", script, "/tmp/prepare.py", "--ro-bind", path.resolve(source), "/tmp/source.pptx",
      "--bind", directory, "/out",
      "/usr/bin/prlimit", "--cpu=12", "--as=536870912", "--fsize=157286400", "--nofile=64", "--core=0",
      "--", "/usr/bin/python3", "-I", "-B", "-S", "/tmp/prepare.py", ...(fallback ? ["--fallback"] : []),
    ], { signal, killSignal: "SIGKILL", timeout: 15_000, maxBuffer: 4096, env: { NODE_ENV: process.env.NODE_ENV } });
    const copy = path.join(directory, "preview.pptx");
    if ((await lstat(copy)).isFile()) return copy;
  } catch {
    signal?.throwIfAborted();
    // Unsupported packages still go through the normal isolated Office path.
  }
}
