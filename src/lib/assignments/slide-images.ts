import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const MAX_PAGES = 200;
const MAX_RENDER_MS = 240_000;
const MAX_PAGE_BYTES = 24 * 1024 * 1024;
const MAX_DECK_BYTES = 120 * 1024 * 1024;
const LONG_EDGE = 2560;
const INPUT = "/tmp/slides.pdf";
const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
const RGB_8 = Buffer.from([8, 2, 0, 0, 0]); // Truecolor, no alpha or interlacing.
const PNG_END = Buffer.from("0000000049454e44ae426082", "hex");

// Poppler sees one read-only document and no host output directory. Bound
// stdout before writing any page, even if a malformed PDF defeats scaling.
async function poppler(pdfPath: string, command: string[], maxBuffer: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const { stdout } = await run("/usr/bin/bwrap", [
    "--die-with-parent", "--new-session", "--unshare-all", "--clearenv",
    "--ro-bind", "/usr", "/usr", "--ro-bind", "/lib", "/lib", "--ro-bind", "/lib64", "/lib64",
    "--ro-bind", "/etc/fonts", "/etc/fonts",
    "--ro-bind-try", "/etc/ld.so.cache", "/etc/ld.so.cache",
    "--ro-bind-try", "/var/cache/fontconfig", "/var/cache/fontconfig",
    "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
    "--ro-bind", path.resolve(pdfPath), INPUT, "--chdir", "/tmp",
    "--setenv", "HOME", "/tmp", "--setenv", "LANG", "C.UTF-8", "--setenv", "FC_LANG", "zh-cn",
    "/usr/bin/prlimit", "--cpu=15", "--as=1073741824", "--nofile=128", "--core=0", "--", ...command,
  ], { env: { NODE_ENV: process.env.NODE_ENV }, signal, encoding: "buffer", maxBuffer, killSignal: "SIGKILL" });
  return stdout;
}

type SlideSize = { width: number; height: number };

function slideSizes(info: string): SlideSize[] {
  const counts = [...info.matchAll(/^Pages:[ \t]+(\d+)[ \t]*$/gm)];
  const count = Number(counts[0]?.[1]);
  if (counts.length !== 1 || !Number.isSafeInteger(count) || count < 1 || count > MAX_PAGES) {
    throw new Error("Invalid or excessive slide count");
  }
  const sizes = [...info.matchAll(/^Page +([0-9]+) size: +([0-9.]+) x ([0-9.]+) pts\b/gm)];
  const rotations = [...info.matchAll(/^Page +([0-9]+) rot: +(0|90|180|270) *$/gm)];
  if (sizes.length !== count || rotations.length !== count) throw new Error("Incomplete slide dimensions");
  return sizes.map(([, page, w, h], index) => {
    const width = Number(w);
    const height = Number(h);
    const [, rotatedPage, rotation] = rotations[index];
    if (Number(page) !== index + 1 || page !== rotatedPage || !(width > 0 && height > 0 && width <= 14400 && height <= 14400)) {
      throw new Error("Invalid slide dimensions");
    }
    return Number(rotation) % 180 === 0 ? { width, height } : { width: height, height: width };
  });
}

/** The caller owns a fresh private staging directory and publishes only on success. */
export async function renderSlideImages(pdfPath: string, directory: string, signal: AbortSignal): Promise<SlideSize[]> {
  const stop = new AbortController();
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(MAX_RENDER_MS), stop.signal]);
  const info = await poppler(pdfPath, [
    "/usr/bin/pdfinfo", "-f", "1", "-l", String(MAX_PAGES), INPUT,
  ], 128 * 1024, deadline);
  const sizes = slideSizes(info.toString());

  let remaining = MAX_DECK_BYTES;
  let nextPage = 1;
  async function renderPage(page: number) {
    const png = await poppler(pdfPath, [
      "/usr/bin/pdftocairo", "-png", "-singlefile", "-f", String(page), "-l", String(page),
      "-scale-to", String(LONG_EDGE), INPUT, "-",
    ], Math.min(remaining, MAX_PAGE_BYTES), deadline);
    if (png.length < 45 || !png.subarray(0, 8).equals(PNG_SIGNATURE)
        || !png.subarray(24, 29).equals(RGB_8) || !png.subarray(-12).equals(PNG_END)) {
      throw new Error("Incomplete or incompatible slide image");
    }
    // The other renderer may have consumed the rest of the budget while
    // Poppler was running. Reserve the bytes before either write can begin.
    if (png.length > remaining) throw new Error("Slide deck exceeds the raster size limit");
    remaining -= png.length;
    await writeFile(path.join(directory, `${page}.png`), png, { signal: deadline, flag: "wx", mode: 0o600 });
  }
  // Some vector-heavy slides take several seconds each. Keep the original
  // resolution and page order with at most two isolated processes per deck.
  async function renderPages() {
    while (nextPage <= sizes.length) await renderPage(nextPage++);
  }
  const workers = [renderPages(), renderPages()];
  try {
    await Promise.all(workers);
  } catch (error) {
    stop.abort();
    // Do not let a sibling write into the staging directory during cleanup.
    await Promise.allSettled(workers);
    throw error;
  }
  deadline.throwIfAborted();
  return sizes;
}
