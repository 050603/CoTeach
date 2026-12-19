import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { concatTransformationMatrix, drawObject, PDFDocument } from "pdf-lib";
import { renderSlideImages } from "./slide-images";

// Poppler emits opaque, non-interlaced RGB8 PNGs. PDF supports the same
// compressed scanlines (PNG predictor 15). Copying IDAT avoids inflating,
// recompressing and retaining all the raw page pixels in the worker.
function imageStream(png: Buffer) {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (!width || !height || Math.max(width, height) > 2560) throw new Error("Invalid slide image size");
  const chunks: Buffer[] = [];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    const end = at + 12 + length;
    if (end > png.length) throw new Error("Invalid slide PNG chunk");
    if (png.toString("ascii", at + 4, at + 8) === "IDAT") chunks.push(png.subarray(at + 8, end - 4));
    at = end;
  }
  if (!chunks.length) throw new Error("Missing slide image data");
  return { width, height, bytes: Buffer.concat(chunks) };
}

/** No text, fonts, annotations or external links from the Office PDF are carried over. */
export async function createImagePdf(input: string, workDir: string, maxBytes: number, signal: AbortSignal) {
  const directory = path.join(workDir, "slides");
  await mkdir(directory, { mode: 0o700 });
  const pages = await renderSlideImages(input, directory, signal);
  const pdf = await PDFDocument.create();
  pdf.setProducer("CoTeach");
  const { context } = pdf;
  for (const [index, { width, height }] of pages.entries()) {
    const png = await readFile(path.join(directory, `${index + 1}.png`), { signal });
    const image = imageStream(png);
    const stream = context.stream(image.bytes, {
      Type: "XObject", Subtype: "Image", Width: image.width, Height: image.height,
      ColorSpace: "DeviceRGB", BitsPerComponent: 8, Filter: "FlateDecode",
      DecodeParms: { Predictor: 15, Colors: 3, BitsPerComponent: 8, Columns: image.width },
    });
    const page = pdf.addPage([width, height]);
    const name = page.node.newXObject("Slide", context.register(stream));
    page.pushOperators(concatTransformationMatrix(width, 0, 0, height, 0, 0), drawObject(name));
  }
  signal.throwIfAborted();
  const bytes = await pdf.save();
  if (bytes.byteLength > maxBytes) throw new Error("Image PDF exceeds the preview size limit");
  const file = path.join(workDir, "slides.pdf");
  await writeFile(file, bytes, { signal, flag: "wx", mode: 0o600 });
  return { file, size: bytes.byteLength, pages: pages.length };
}
