// @vitest-environment node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { afterEach, beforeEach, expect, it } from "vitest";
import { preparePptxPreview } from "./pptx-preview";

const available = existsSync("/usr/bin/python3") && spawnSync("/usr/bin/bwrap", [
  "--unshare-all", "--ro-bind", "/usr", "/usr", "--ro-bind", "/lib", "/lib", "--ro-bind", "/lib64", "/lib64",
  "/usr/bin/true",
], { timeout: 2000 }).status === 0;

let root: string;
let source: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "pptx-preview-"));
  source = path.join(root, "original.pptx");
});
afterEach(() => rm(root, { recursive: true, force: true }));

const slide = "ppt/slides/slide1.xml";
const body = `<p:sp><p:spPr><a:xfrm><a:ext cx="1200000" cy="400000"/></a:xfrm></p:spPr><p:txBody>`
  + `<a:bodyPr wrap="square"><a:spAutoFit/></a:bodyPr><a:p><a:r><a:rPr sz="1800"/><a:t>中文 &amp; PPT</a:t></a:r></a:p></p:txBody></p:sp>`;
const xml = (content: string) => `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">${content}</p:sld>`;

async function prepare(zip: JSZip, fallback = false) {
  const original = await zip.generateAsync({ type: "nodebuffer" });
  await writeFile(source, original);
  const copy = await preparePptxPreview(source, path.join(root, "copy"), fallback);
  expect(await readFile(source)).toEqual(original);
  if (!copy) return;
  expect((await stat(copy)).mode & 0o777).toBe(0o600);
  return JSZip.loadAsync(await readFile(copy));
}

it.skipIf(!available)("keeps text within saved bounds, preserving text, size, geometry, tables and explicit fit rules", async () => {
  const untouched = body.replace('cy="400000"', 'cy="0"') + body.replace('cy="400000"', 'cy="120000"') + body.replace("spAutoFit", 'normAutofit fontScale="87000"')
    + body.replace('wrap="square"', 'vert="vert"') + '<a:tc><a:bodyPr><a:spAutoFit/></a:bodyPr></a:tc>';
  const original = xml(body + untouched);
  const copy = await prepare(new JSZip().file(slide, original).file("ppt/media/image1.png", "image"));
  expect(await copy?.file(slide)?.async("text")).toBe(original.replace("spAutoFit", "normAutofit"));
  expect(await copy?.file("ppt/media/image1.png")?.async("text")).toBe("image");
});

it.skipIf(!available)("repairs Windows separators only in empty directory records and preserves all slide parts", async () => {
  const copy = await prepare(new JSZip().file("ppt\\slides/", null, { dir: true, createFolders: false })
    .file(slide, xml("<a:t>ppt\\slides/</a:t>"), { createFolders: false }));
  expect(await copy?.file(slide)?.async("text")).toBe(xml("<a:t>ppt\\slides/</a:t>"));
  expect(copy?.files["ppt\\slides/"]).toBeUndefined();
});

it.skipIf(!available).each(["ppt\\slides/", "ppt\\../", "ppt\\slide.xml"])("skips ambiguous or unsafe entry %s", async name => {
  const zip = new JSZip().file(slide, xml(body)).file(name, "", { dir: name.endsWith("/"), createFolders: false });
  expect(await prepare(zip)).toBeUndefined();
});

it.skipIf(!available).each([false, true])("only changes embedded fonts and tight line spacing in fallback mode (%s)", async fallback => {
  const fonts = "<p:embeddedFontLst><p:embeddedFont/></p:embeddedFontLst>";
  const text = xml(body.replace("<a:p>", '<a:p><a:pPr><a:lnSpc><a:spcPts val="1600"/></a:lnSpc></a:pPr>'));
  const zip = new JSZip().file("ppt/presentation.xml", `<p:presentation>${fonts}</p:presentation>`).file(slide, text);
  const copy = await prepare(zip, fallback);
  const manifest = await copy?.file("ppt/presentation.xml")?.async("text");
  expect(manifest).toBe(`<p:presentation>${fallback ? "" : fonts}</p:presentation>`);
  const adjusted = text.replace("spAutoFit", "normAutofit");
  expect(await copy?.file(slide)?.async("text")).toBe(fallback ? adjusted.replace("1600", "1800") : adjusted);
});

it("honors cancellation before reading a presentation", async () => {
  const error = new Error("cancelled");
  await expect(preparePptxPreview(source, root, false, AbortSignal.abort(error))).rejects.toBe(error);
});

const presentation = '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">'
  + '<p:sldSz cx="10000000" cy="6000000"/></p:presentation>';
function title(x: number, fit: string, text: string) {
  return `<p:sp><p:spPr><a:xfrm><a:off x="${x}" y="2000000"/><a:ext cx="7000000" cy="1500000"/></a:xfrm>`
    + '<a:prstGeom prst="rect"/></p:spPr><p:txBody>'
    + `<a:bodyPr anchor="b" wrap="square" lIns="0" rIns="0">${fit}</a:bodyPr>`
    + '<a:lstStyle><a:lvl1pPr algn="ctr"/></a:lstStyle><a:p><a:pPr><a:lnSpc><a:spcPts val="5000"/></a:lnSpc></a:pPr>'
    + `<a:r><a:rPr sz="3600" lang="zh-CN"><a:ea typeface="宋体"/></a:rPr><a:t xml:space="preserve">${text}</a:t></a:r>`
    + '<a:br/></a:p></p:txBody></p:sp>';
}

it.skipIf(!available).each(["&#10;", "&#xA;", "\r\n", "&#13;&#10;"])("normalizes inline %j as one soft break with the original styled runs", async separator => {
  const original = title(0, "<a:noAutofit/>", ` 第一句 &amp; ${separator}第二句 `);
  const copy = await prepare(new JSZip().file(slide, xml(original)));
  const output = await copy?.file(slide)?.async("text");
  expect(output).toContain('> 第一句 &amp; </a:t></a:r><br xmlns="http://schemas.openxmlformats.org/drawingml/2006/main"/><a:r>');
  expect(output).toContain('xml:space="preserve">第二句 </a:t></a:r><a:br/>');
  expect(output?.match(/<a:ea typeface="宋体"\/>/g)).toHaveLength(2);
  expect(output).toContain("<a:noAutofit/>");
});

it.skipIf(!available).each([-1000000, 4000000])("keeps the centre and real line height for a title crossing either slide edge at %i", async x => {
  const text = "主题&#10;关于人工智能教育应用的讨论与实践";
  const fixed = title(x, "<a:noAutofit/>", text);
  const untreated = title(0, "<a:noAutofit/>", "普通的标题")
    + title(x, "<a:noAutofit/>", "短标题")
    + title(x, '<a:normAutofit fontScale="88000"/>', text.replace("&#10;", ""))
    + title(x, "<a:noAutofit/>", text.replace("&#10;", "")).replace('algn="ctr"', 'algn="l"')
    + '<p:grpSp>' + title(x, "<a:noAutofit/>", text.replace("&#10;", "")) + '</p:grpSp>';
  const copy = await prepare(new JSZip().file("ppt/presentation.xml", presentation)
    .file(slide, xml(`<p:cSld><p:spTree>${fixed}${untreated}</p:spTree></p:cSld>`)));
  const output = await copy?.file(slide)?.async("text");
  expect(output).toContain('lIns="1228600" rIns="1228600" wrap="square" tIns="-450720"><a:normAutofit/>');
  expect(output).toContain(untreated);
});
