// @vitest-environment node
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET } from "@/app/api/platform/activities/[activityId]/assignment/export/route";
import { PlatformError } from "@/lib/platform/platform-error";
import { assignmentConfig, rulesChanged } from "./config";
import { defaultExportName, exportFileName } from "./export-name";

const mocks = vi.hoisted(() => ({ access: vi.fn(), members: vi.fn(), auth: vi.fn() }));
vi.mock("./access", () => ({ teacherAccess: mocks.access, memberStatuses: ["ACTIVE", "COMPLETED"] }));
vi.mock("@/lib/db/client", () => ({ prisma: { enrollment: { findMany: mocks.members } } }));
vi.mock("@/lib/auth/request-guards", () => ({ authenticateRequest: mocks.auth }));

const values = { 学号: "0001", 姓名: "张同学", 作业名称: "报告", 提交项: "文稿", 原文件名: "初稿.v2.PDF" };
const config = assignmentConfig({ schemaVersion: 2, maxScore: 100, dueAt: null, materials: [],
  fields: [{ id: "docs", type: "file", required: false, label: "文稿", extensions: ["pdf"], maxFiles: 3, maxMiB: 50 }] });

it("validates templates separately from locked submission rules and keeps old settings readable", () => {
  expect(config.exportNameTemplate).toBeUndefined();
  const custom = assignmentConfig({ ...config, exportNameTemplate: "{姓名} · {学号}-{提交项}_{原文件名}" });
  expect(rulesChanged(config, custom)).toBe(false);
  expect(exportFileName(custom.exportNameTemplate!, values)).toBe("张同学 · 0001-文稿_初稿.v2.PDF");
  for (const exportNameTemplate of ["", "固定名称", "{姓名}{未知}", "{学号}../文件", "{姓名}:", "{姓名}" + "a".repeat(160)]) {
    expect(() => assignmentConfig({ ...config, exportNameTemplate })).toThrow();
  }
});

it("keeps entries flat, portable and unique even after truncation or case folding", () => {
  const used = new Map<string, number>();
  const name = (original: string) => exportFileName("{原文件名}", { ...values, 原文件名: original }, used);
  expect(name("CON.pdf")).toBe("_CON.pdf");
  expect(name("con_2.PDF")).toBe("con_2.PDF");
  expect(name("_con_2.PDF")).toBe("_con_2.PDF");
  expect(name("CON.PDF")).toBe("_CON_3.PDF");
  expect(exportFileName(defaultExportName, { ...values, 姓名: "{学号}", 作业名称: "../文稿:1" })).toBe("0001_{学号}_.._文稿_1.PDF");
  const long = name("图".repeat(160) + ".pdf");
  expect(Buffer.byteLength(long)).toBeLessThanOrEqual(255);
  expect(name("图".repeat(161) + ".pdf")).toBe(long.replace(".pdf", "_2.pdf"));
});

function attachment(id: string) {
  return { fileId: id, fieldId: "docs", file: { enrollmentId: "enrol", activityId: "task", offeringId: "course", fieldId: "docs",
    asset: { uploadedById: "student", offeringId: "course", deletedAt: null, assetRole: "ASSIGNMENT", size: BigInt(3),
      originalName: "任意" + id + ".PDF", storageKey: id, createdAt: new Date() } } };
}
function member() {
  return { id: "enrol", userId: "student", user: { username: "0001", displayName: "张同学" },
    submissions: [{ payload: { answers: { docs: ["two", "one"] } }, assignmentAttachments: [attachment("one"), attachment("two")] }] };
}
const get = () => GET(new Request("http://localhost/assignment/export"), { params: Promise.resolve({ activityId: "task" }) });
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "assignment-export-"));
  vi.stubEnv("UPLOAD_DIR", dir);
  mocks.auth.mockResolvedValue({ claims: { role: "teacher", sub: "t" } });
  mocks.access.mockResolvedValue({ chapter: { offeringId: "course" }, title: "报告", config });
  mocks.members.mockResolvedValue([member()]);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  await rm(dir, { recursive: true, force: true });
});

it("streams intact originals in answer order from the latest submission per enrolled student", async () => {
  await writeFile(path.join(dir, "one"), "abc");
  await writeFile(path.join(dir, "two"), "xyz");
  const response = await get();
  expect(mocks.auth).toHaveBeenCalledWith(expect.any(Request), "teacher");
  expect(mocks.members.mock.calls[0][0]).toMatchObject({
    where: { offeringId: "course", status: { in: ["ACTIVE", "COMPLETED"] } },
    select: { submissions: { where: { activityId: "task" }, take: 1, orderBy: [{ submittedAt: "desc" }, { id: "desc" }] } },
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toBe("application/zip");
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(response.headers.get("Content-Disposition")).toContain(encodeURIComponent("报告.zip"));
  const bytes = await response.arrayBuffer();
  expect(response.headers.get("Content-Length")).toBe(String(bytes.byteLength));
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  expect(Object.keys(zip.files)).toEqual(["0001_张同学_报告.PDF", "0001_张同学_报告_2.PDF"]);
  expect(await zip.file("0001_张同学_报告.PDF")!.async("string")).toBe("xyz");
  expect(await zip.file("0001_张同学_报告_2.PDF")!.async("string")).toBe("abc");
});

it("stops before sending a ZIP for unauthorized, empty, missing or mismatched files", async () => {
  mocks.access.mockRejectedValueOnce(new PlatformError("FORBIDDEN", "无权访问", 403));
  expect((await get()).status).toBe(403);
  expect(mocks.members).not.toHaveBeenCalled();
  mocks.members.mockResolvedValueOnce([{ ...member(), submissions: [] }]);
  expect((await get()).status).toBe(404);
  expect((await get()).status).toBe(409);
  await writeFile(path.join(dir, "one"), "abc");
  await writeFile(path.join(dir, "two"), "xyz");
  const mixed = member();
  mixed.submissions[0].assignmentAttachments[0].file.enrollmentId = "another";
  mocks.members.mockResolvedValueOnce([mixed]);
  expect((await get()).status).toBe(409);
});

it("exports the submitted PPTX bytes even when an image PDF exists", async () => {
  const student = member();
  const submission = student.submissions[0];
  submission.payload.answers.docs = ["one"];
  const ref = submission.assignmentAttachments[0];
  ref.file.asset.originalName = "演示稿.pptx";
  const original = Buffer.from([80, 75, 3, 4, 0, 255]);
  ref.file.asset.size = BigInt(original.length);
  Object.assign(ref.file, { preview: { storageKey: "preview.pdf", originalName: "演示稿.pdf" } });
  submission.assignmentAttachments = [ref];
  mocks.access.mockResolvedValue({ chapter: { offeringId: "course" }, title: "报告",
    config: { ...config, fields: [{ ...config.fields[0], extensions: ["pptx"] }] } });
  mocks.members.mockResolvedValue([student]);
  await writeFile(path.join(dir, "one"), original);
  await writeFile(path.join(dir, "preview.pdf"), "%PDF-1.7");
  const zip = await JSZip.loadAsync(await (await get()).arrayBuffer(), { checkCRC32: true });
  expect(Object.keys(zip.files)).toEqual(["0001_张同学_报告.pptx"]);
  expect(await zip.file("0001_张同学_报告.pptx")!.async("nodebuffer")).toEqual(original);
});
