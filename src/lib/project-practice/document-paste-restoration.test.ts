import { describe, expect, it } from "vitest";
import { inspectRestoredDocument } from "./document-paste-restoration";

describe("rich-text restoration validation", () => {
  it("keeps decoded text, block identities, native images and table formatting", () => {
    const html = '<p data-openpbl-block-id="block_1" style="text-align:center;font-family:宋体">原有<strong>重点</strong> &amp; '
      + '<a href="/materials" target="_blank" rel="noreferrer">资料</a></p>'
      + '<figure><img alt="原图" src="data:image/png;base64,aGVsbG8="></figure>'
      + '<table style="border-collapse:collapse"><tbody><tr><td colspan="2" style="background-color:rgba(0, 64, 255, 0.5);padding:4px">记录</td></tr></tbody></table>';
    expect(inspectRestoredDocument(html)).toEqual({ safe: true, text: "原有重点 & 资料记录" });
  });
  it("declines unsupported interactive elements and extra attributes", () => {
    expect(inspectRestoredDocument('<p title="注记"><button>外部操作</button></p>').safe).toBe(false);
    expect(inspectRestoredDocument('<p data-unknown="x">正文</p>').safe).toBe(false);
  });
});
