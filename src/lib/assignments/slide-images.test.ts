// @vitest-environment node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PDFDocument, PDFName, PDFStream, degrees, rgb } from "pdf-lib";
import sharp from "sharp";
import pptxgen from "pptxgenjs";
import { convertPresentationToPdf } from "../uploads/presentation-converter";
import { afterEach, beforeEach, expect, it } from "vitest";
import { renderSlideImages } from "./slide-images";
import { createImagePdf } from "./image-pdf";

// Some CI containers install bubblewrap but disable unprivileged namespaces.
const available = ["bwrap", "pdfinfo", "pdftocairo", "prlimit"].every(name => existsSync("/usr/bin/" + name))
  && spawnSync("/usr/bin/bwrap", ["--unshare-all", "--ro-bind", "/usr", "/usr",
    "--ro-bind", "/lib", "/lib", "--ro-bind", "/lib64", "/lib64", "/usr/bin/true"], { timeout: 2000 }).status === 0;
let root: string;
let input: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "assignment-raster-"));
  input = path.join(root, "input.pdf");
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

it("honors cancellation before starting a renderer", async () => {
  const error = new Error("stopped");
  await expect(renderSlideImages(input, root, AbortSignal.abort(error))).rejects.toBe(error);
  expect(await readdir(root)).toEqual([]);
});

it.skipIf(!available)("renders full-size private pages in order, preserving page proportions, colors and white paper", async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([640, 360]);
  page.drawRectangle({ x: 0, y: 0, width: 640, height: 360, color: rgb(0, 0.2, 0.4) });
  page.drawText("White title", { x: 50, y: 240, size: 30, color: rgb(1, 1, 1) });
  pdf.addPage([480, 360]).setRotation(degrees(90));
  await writeFile(input, await pdf.save());
  expect(await renderSlideImages(input, root, new AbortController().signal)).toEqual([
    { width: 640, height: 360 }, { width: 360, height: 480 },
  ]);
  for (const [name, width, height, color] of [
    ["1.png", 2560, 1440, [0, 51, 102]],
    ["2.png", 1920, 2560, [255, 255, 255]],
  ] as const) {
    const file = path.join(root, name);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const image = sharp(file);
    expect(await image.metadata()).toMatchObject({ format: "png", width, height, depth: "uchar", channels: 3, isProgressive: false });
    const pixel = await image.extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer();
    expect([...pixel]).toEqual(color);
  }
  const title = await sharp(path.join(root, "1.png")).extract({ left: 200, top: 360, width: 600, height: 140 }).raw().toBuffer();
  expect(title.includes(Buffer.from([255, 255, 255]))).toBe(true);
});

it.skipIf(!available)("rejects an oversized deck before rendering a partial preview", async () => {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < 201; i++) pdf.addPage([640, 360]);
  await writeFile(input, await pdf.save());
  await expect(renderSlideImages(input, root, new AbortController().signal)).rejects.toThrow("slide count");
  expect(await readdir(root)).toEqual(["input.pdf"]);
});

it.skipIf(!available)("packages each rendered slide as a single image without source fonts or text", async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([640, 360]);
  page.drawRectangle({ x: 0, y: 0, width: 640, height: 360, color: rgb(0, 0.2, 0.4) });
  page.drawText("White title", { x: 50, y: 240, size: 30, color: rgb(1, 1, 1) });
  pdf.addPage([360, 480]);
  await writeFile(input, await pdf.save());
  const signal = new AbortController().signal;
  const result = await createImagePdf(input, root, 1024 * 1024, signal);
  const bytes = await readFile(result.file);
  expect(result).toMatchObject({ pages: 2, size: bytes.length });
  const output = await PDFDocument.load(bytes);
  expect(output.getPages().map(item => item.getSize())).toEqual([{ width: 640, height: 360 }, { width: 360, height: 480 }]);
  for (const item of output.getPages()) {
    const resources = item.node.normalizedEntries();
    expect(resources.Font.keys().length).toBe(0);
    expect(resources.XObject.keys().length).toBe(1);
    const stream = resources.XObject.lookup(resources.XObject.keys()[0], PDFStream);
    expect(stream.dict.get(PDFName.of("Subtype"))).toBe(PDFName.of("Image"));
  }
  // Decode the final PDF independently to catch corrupt scanline predictors.
  await renderSlideImages(result.file, root, signal);
  const title = await sharp(path.join(root, "1.png")).extract({ left: 200, top: 360, width: 600, height: 140 }).raw().toBuffer();
  expect(title.includes(Buffer.from([255, 255, 255]))).toBe(true);
  expect([...title.subarray(0, 3)]).toEqual([0, 51, 102]);
}, 15000);

it.skipIf(!available || !existsSync("/usr/bin/libreoffice"))("keeps the PPTX intact and publishes only the image PDF", async () => {
  const deck = new pptxgen();
  deck.layout = "LAYOUT_4x3";
  const slide = deck.addSlide();
  slide.background = { color: "003366" };
  slide.addText("课堂讲评 PPT", { x: 1, y: 1, w: 7, h: 1, fontFace: "微软雅黑", fontSize: 36, color: "FFFFFF" });
  const sourcePath = path.join(root, "work.pptx");
  const original = await deck.write({ outputType: "nodebuffer" }) as Buffer;
  await writeFile(sourcePath, original);
  const result = await convertPresentationToPdf({ sourcePath, targetPath: input, assignment: true });
  expect(result.imagePages).toBe(1);
  expect(await readFile(sourcePath)).toEqual(original);
  expect((await stat(input)).mode & 0o777).toBe(0o600);
  const [page] = (await PDFDocument.load(await readFile(input))).getPages();
  expect(page.getWidth() / page.getHeight()).toBeCloseTo(4 / 3);
  expect(page.node.normalizedEntries().Font.keys()).toHaveLength(0);
  expect(page.node.normalizedEntries().XObject.keys()).toHaveLength(1);
}, 30000);
