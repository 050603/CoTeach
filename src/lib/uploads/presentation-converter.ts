import { spawn } from "node:child_process";
import { constants } from "node:fs";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  open,
  rm,
  lstat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { preparePptxPreview } from "./pptx-preview";
import { createImagePdf } from "../assignments/image-pdf";

const DEFAULT_TIMEOUT_MS = 90_000;
const DEFAULT_MAX_PREVIEW_BYTES = 100 * 1024 * 1024;
const MAX_DIAGNOSTIC_CHARS = 8_000;

export type PresentationConversionErrorCode =
  | "CONVERTER_UNAVAILABLE"
  | "CONVERSION_FAILED"
  | "CONVERSION_TIMEOUT"
  | "INVALID_PDF_OUTPUT";

export class PresentationConversionError extends Error {
  constructor(
    readonly code: PresentationConversionErrorCode,
    message: string,
    readonly diagnostic?: string,
    readonly crashed = false,
  ) {
    super(message);
    this.name = "PresentationConversionError";
  }
}

export type PresentationConversionResult = {
  size: number;
  mimeType: "application/pdf";
  imagePages?: number;
};

/**
 * Convert a presentation into a fixed-layout classroom PDF.
 *
 * LibreOffice receives an isolated user profile for every conversion so
 * concurrent uploads cannot share locks or configuration. The caller owns
 * the source file; this function creates only `targetPath` and removes any
 * partial target when conversion fails.
 */
export async function convertPresentationToPdf({
  sourcePath,
  targetPath,
  signal,
  assignment = false,
}: {
  sourcePath: string;
  targetPath: string;
  signal?: AbortSignal;
  /** Untrusted student and teacher attachments must never run on the host directly. */
  assignment?: boolean;
}): Promise<PresentationConversionResult> {
  signal?.throwIfAborted();
  const workDir = await mkdtemp(path.join(tmpdir(), "openpbl-presentation-"));
  const pptx = /\.pptx$/i.test(sourcePath);
  const converter = process.env.OPENPBL_PRESENTATION_CONVERTER_BIN?.trim() || "libreoffice";
  // The built-in Linux renderer uses the same offline Office environment
  // for classroom resources, package imports, recovery and private submissions.
  // A configured external classroom converter retains its own CLI contract.
  const isolated = assignment || (process.platform === "linux" && /^(?:\/usr\/bin\/)?(?:libreoffice|soffice)$/.test(converter));
  const timeoutMs = readBoundedInteger(
    process.env.OPENPBL_PRESENTATION_CONVERSION_TIMEOUT_MS,
    DEFAULT_TIMEOUT_MS,
    10_000,
    5 * 60_000,
  );
  const maxPreviewBytes = readBoundedInteger(
    process.env.OPENPBL_PRESENTATION_PREVIEW_MAX_BYTES,
    DEFAULT_MAX_PREVIEW_BYTES,
    1024 * 1024,
    200 * 1024 * 1024,
  );

  let copied = false;
  try {
    // Share one deadline across preparation and both Office attempts. A
    // crashed importer must not leave a partial PDF or profile for its retry.
    const expires = Date.now() + timeoutMs;
    const attempt = async (input: string, name: string) => {
      const profileDir = path.join(workDir, name + "-profile");
      const outputDir = path.join(workDir, name + "-output");
      await mkdir(profileDir, { mode: 0o700 });
      await mkdir(outputDir, { mode: 0o700 });
      const remaining = expires - Date.now();
      if (remaining <= 0) throw new PresentationConversionError("CONVERSION_TIMEOUT", "PPT 转换超时。");
      const diagnostic = await runConverter({
        converter, sourcePath: input, outputDir, profileDir, timeoutMs: remaining, signal, isolated,
      });
      const generatedPath = path.join(outputDir, isolated ? "preview.pdf" : `${path.parse(input).name}.pdf`);
      const info = await lstat(generatedPath).catch(() => null);
      return { generatedPath, diagnostic, info };
    };
    const prepared = pptx ? await preparePptxPreview(sourcePath, path.join(workDir, "input"), false, signal) : undefined;
    const { generatedPath, diagnostic, info } = await attempt(prepared ?? sourcePath, "main").catch(async error => {
      if (!pptx || !(error instanceof PresentationConversionError) || error.code !== "CONVERSION_FAILED"
          || !error.crashed || Date.now() >= expires) throw error;
      const fallback = await preparePptxPreview(sourcePath, path.join(workDir, "fallback"), true, signal);
      if (!fallback) throw error;
      return attempt(fallback, "retry");
    });
    if (!info?.isFile() || info.size <= 0 || info.size > maxPreviewBytes) {
      throw new PresentationConversionError(
        "INVALID_PDF_OUTPUT",
        "转换器没有生成有效的 PDF 课堂版。",
        diagnostic,
      );
    }
    if (!(await hasPdfSignature(generatedPath))) {
      throw new PresentationConversionError(
        "INVALID_PDF_OUTPUT",
        "转换结果不是有效的 PDF 文件。",
        diagnostic,
      );
    }

    signal?.throwIfAborted();
    const slides = assignment && /\.pptx?$/i.test(sourcePath)
      ? await createImagePdf(generatedPath, workDir, maxPreviewBytes, signal ?? new AbortController().signal)
      : undefined;
    await copyFile(slides?.file ?? generatedPath, targetPath, constants.COPYFILE_EXCL);
    copied = true;
    signal?.throwIfAborted();
    await chmod(targetPath, assignment ? 0o600 : 0o644);
    return { size: slides?.size ?? info.size, mimeType: "application/pdf", imagePages: slides?.pages };
  } catch (error) {
    if (copied) await unlink(targetPath).catch(() => undefined);
    signal?.throwIfAborted();
    if (error instanceof PresentationConversionError) throw error;
    throw new PresentationConversionError(
      "CONVERSION_FAILED",
      "PPT 转换服务执行失败。",
      error instanceof Error ? error.message : String(error),
    );
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

// Keep installed or embedded typefaces first. Only the isolated Office
// process sees these fallbacks, including the Simplified Chinese TTC faces.
const presentationFontFamilies = [
  {
    requested: ["Microsoft YaHei", "Microsoft YaHei UI", "微软雅黑", "SimHei", "黑体", "DengXian", "等线",
      "Source Han Sans SC", "思源黑体", "Noto Sans SC", "PingFang SC", "苹方-简"],
    fallback: ["Noto Sans CJK SC", "WenQuanYi Micro Hei"],
  },
  {
    requested: ["SimSun", "宋体", "NSimSun", "新宋体", "FangSong", "仿宋", "Source Han Serif SC", "思源宋体",
      "SimSong", "华文中宋", "STZhongsong", "Noto Serif SC", "Source Han Serif CN"],
    fallback: ["Noto Serif CJK SC", "AR PL UMing CN"],
  },
  { requested: ["KaiTi", "楷体", "楷体_GB2312"], fallback: ["AR PL UKai CN", "Noto Serif CJK SC"] },
  { requested: ["Calibri", "Calibri Light", "Aptos", "Aptos Display"], fallback: ["Carlito", "Liberation Sans"] },
  { requested: ["Cambria"], fallback: ["Caladea", "Liberation Serif"] },
];

const presentationFontConfig = `<fontconfig>
${presentationFontFamilies.flatMap(({ requested, fallback }) => requested.map(family =>
  `<alias binding="strong"><family>${family}</family><accept>${fallback.map(name => `<family>${name}</family>`).join("")}</accept></alias>`
)).join("\n")}
<include>/etc/fonts/fonts.conf</include>
</fontconfig>`;

async function runConverter({
  converter,
  sourcePath,
  outputDir,
  profileDir,
  timeoutMs,
  signal,
  isolated,
}: {
  converter: string;
  sourcePath: string;
  outputDir: string;
  profileDir: string;
  timeoutMs: number;
  signal?: AbortSignal;
  isolated: boolean;
}): Promise<string> {
  const extension = path.extname(sourcePath).toLowerCase();
  if (isolated && ![".doc", ".docx", ".ppt", ".pptx"].includes(extension)) {
    throw new PresentationConversionError("CONVERSION_FAILED", "不支持该作业文件格式。");
  }
  const fontConfig = path.join(profileDir, "fonts.conf");
  if (isolated) await writeFile(fontConfig, presentationFontConfig, { mode: 0o600 });
  const slides = extension.startsWith(".ppt");
  const office = slides && process.env.OPENPBL_ASSIGNMENT_OFFICE_ROOT?.trim();
  const input = isolated ? `/tmp/preview${extension}` : sourcePath;
  // Fail closed if the host cannot isolate an Office process. Only this source
  // and a fresh output directory cross the boundary, never the uploads tree.
  const args = [
    ...(isolated ? [
      "--die-with-parent", "--new-session", "--unshare-all", "--clearenv",
      "--ro-bind", "/usr", "/usr", "--ro-bind", "/bin", "/bin",
      "--ro-bind", "/lib", "/lib", "--ro-bind", "/lib64", "/lib64",
      "--ro-bind", "/etc/fonts", "/etc/fonts",
      ...(office ? [
        "--ro-bind", path.join(office, "usr/lib/libreoffice"), "/usr/lib/libreoffice",
        "--ro-bind", path.join(office, "usr/share/libreoffice"), "/usr/share/libreoffice",
        "--ro-bind", path.join(office, "etc/libreoffice"), "/etc/libreoffice",
        "--ro-bind-try", path.join(office, "usr/share/fonts/truetype/crosextra"), "/usr/local/share/fonts",
      ] : ["--ro-bind-try", "/etc/libreoffice", "/etc/libreoffice"]),
      "--ro-bind-try", "/etc/ld.so.cache", "/etc/ld.so.cache",
      "--ro-bind-try", "/var/cache/fontconfig", "/var/cache/fontconfig",
      "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
      "--ro-bind", fontConfig, "/tmp/fonts.conf",
      "--setenv", "FONTCONFIG_FILE", "/tmp/fonts.conf", "--setenv", "FC_LANG", "zh-cn",
      "--ro-bind", path.resolve(sourcePath), input,
      "--bind", outputDir, "/out", "--chdir", "/tmp",
      "--setenv", "HOME", "/tmp", "--setenv", "PATH", "/usr/bin:/bin",
      "--setenv", "LANG", slides ? "zh_CN.UTF-8" : "C.UTF-8", "--setenv", "SAL_USE_VCLPLUGIN", "svp",
      // Bound LibreOffice thread stacks within the sandbox address space on many-core hosts.
      "--setenv", "MAX_CONCURRENCY", "2", "--setenv", "SAL_DISABLE_OPENCL", "1",
      "/usr/bin/prlimit", "--cpu=90", "--as=4294967296", "--fsize=209715200",
      "--nofile=512", "--core=0", "--", converter,
    ] : []),
    `-env:UserInstallation=${isolated ? "file:///tmp/profile" : pathToFileURL(profileDir).href}`,
    "--headless",
    "--nologo",
    "--nodefault",
    "--nofirststartwizard",
    "--nolockcheck",
    "--norestore",
    "--convert-to",
    isolated && extension.startsWith(".doc") ? "pdf:writer_pdf_Export" : "pdf:impress_pdf_Export",
    "--outdir",
    isolated ? "/out" : outputDir,
    input,
  ];

  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const separateGroup = (isolated || Boolean(signal)) && process.platform !== "win32";
    const child = spawn(isolated ? "/usr/bin/bwrap" : converter, args, {
      env: isolated ? { NODE_ENV: process.env.NODE_ENV, PATH: "/usr/bin:/bin" } : { ...process.env, SAL_USE_VCLPLUGIN: "svp" },
      stdio: ["ignore", "pipe", "pipe"],
      detached: separateGroup,
    });
    let output = "";
    let timedOut = false;

    const appendOutput = (chunk: Buffer | string) => {
      if (output.length >= MAX_DIAGNOSTIC_CHARS) return;
      output += chunk.toString().slice(0, MAX_DIAGNOSTIC_CHARS - output.length);
    };
    child.stdout?.on("data", appendOutput);
    child.stderr?.on("data", appendOutput);

    const terminate = () => {
      if (!separateGroup || !child.pid) { child.kill("SIGKILL"); return; }
      try { process.kill(-child.pid, "SIGKILL"); }
      catch { child.kill("SIGKILL"); }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, timeoutMs);
    signal?.addEventListener("abort", terminate, { once: true });
    if (signal?.aborted) terminate();
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", terminate);
    };

    child.once("error", (error: NodeJS.ErrnoException) => {
      cleanup();
      reject(new PresentationConversionError(
        error.code === "ENOENT" ? "CONVERTER_UNAVAILABLE" : "CONVERSION_FAILED",
        error.code === "ENOENT"
          ? "服务器未安装 PPT 转换器。"
          : "PPT 转换器无法启动。",
        error.message,
      ));
    });
    child.once("close", (code, exitSignal) => {
      cleanup();
      if (signal?.aborted) { reject(signal.reason); return; }
      if (timedOut) {
        reject(new PresentationConversionError(
          "CONVERSION_TIMEOUT",
          "PPT 转换超时。",
          output,
        ));
        return;
      }
      if (code !== 0) {
        reject(new PresentationConversionError(
          "CONVERSION_FAILED",
          "PPT 转换器返回失败状态。",
          `${output}\nexit=${code ?? "null"} signal=${exitSignal ?? "none"}`.trim(),
          code === 139 || exitSignal === "SIGSEGV",
        ));
        return;
      }
      resolve(output.trim());
    });
  });
}

async function hasPdfSignature(filePath: string): Promise<boolean> {
  const handle = await open(filePath, "r");
  try {
    const signature = Buffer.alloc(5);
    const { bytesRead } = await handle.read(signature, 0, signature.length, 0);
    return bytesRead === signature.length && signature.toString("ascii") === "%PDF-";
  } finally {
    await handle.close();
  }
}

function readBoundedInteger(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}
