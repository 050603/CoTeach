// @vitest-environment node
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlatformError } from "@/lib/platform/platform-error";
import { POST as upload } from "./route";
import { GET, HEAD, POST as retry } from "./[id]/route";

const mocks = vi.hoisted(() => ({
  user: vi.fn(), csrf: vi.fn(), student: vi.fn(), teacher: vi.fn(), find: vi.fn(),
  create: vi.fn(), asset: vi.fn(), update: vi.fn(),
}));
vi.mock("@/lib/db/client", () => {
  const db = {
    assignmentFile: { findUnique: mocks.find, create: mocks.create, updateMany: mocks.update },
    fileAsset: { create: mocks.asset },
  };
  return { prisma: { ...db, $transaction: async (callback: (tx: typeof db) => unknown) => callback(db) } };
});
vi.mock("@/lib/auth/request-guards", () => ({ authenticateRequest: mocks.user, requireSameOrigin: mocks.csrf }));
vi.mock("@/lib/auth/distributed-rate-limit", () => ({ checkDistributedRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/assignments/access", () => ({ studentAccess: mocks.student }));
vi.mock("@/lib/platform/repository", () => ({ teacherForOffering: mocks.teacher }));

const context = { params: Promise.resolve({ id: "work" }) };
const base = "http://localhost/api/platform/assignment-files";
const student = `${base}/work?role=student`;
const teacher = `${base}/work?role=teacher`;
const active = {
  open: true, canSubmit: true, activity: { chapter: { offeringId: "class" } }, enrollment: { id: "me" },
  config: { fields: [{ id: "file", type: "file", extensions: ["pdf", "js", "docx"], maxMiB: 1 }], materials: [] },
};
const source = { id: "work", offeringId: "class", uploadedById: "student", assetRole: "ASSIGNMENT",
  storageKey: "source.pptx", originalName: "我的作品.pptx", size: BigInt(6), mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation" };
const preview = { ...source, id: "preview", sourceAssetId: "work", assetRole: "ASSIGNMENT_PREVIEW",
  originalName: "我的作品.pdf", storageKey: "preview.pdf", size: BigInt(9), mimeType: "application/pdf" };
const row = { id: "work", status: "ready", activityId: "hw", offeringId: "class", enrollmentId: "me", asset: source, preview, attachments: [] };
let root: string;
beforeEach(async () => {
  vi.resetAllMocks();
  root = await mkdtemp(path.join(tmpdir(), "assignment-files-test-"));
  vi.stubEnv("UPLOAD_DIR", root);
  mocks.user.mockImplementation(async (_request, role) => ({ claims: { role, sub: role } }));
  mocks.student.mockResolvedValue(active);
  mocks.find.mockResolvedValue(row);
  mocks.create.mockImplementation(async ({ data }) => ({ ...data, asset: mocks.asset.mock.calls[0][0].data }));
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });

function request(name: string, body: string, scope = "role=student&activityId=hw&fieldId=file") {
  return new Request(`${base}?${scope}&name=${encodeURIComponent(name)}`, {
    method: "POST", body, headers: { "content-length": String(Buffer.byteLength(body)) },
  });
}

describe("private assignment uploads", () => {
  it("accepts private filenames in headers and rejects invalid encodings and paths", async () => {
    const send = (name: string) => upload(new Request(`${base}?role=student&activityId=hw&fieldId=file`, {
      method: "POST", body: "%PDF-1.7\n", headers: { "content-length": "9", "x-upload-file-name": name },
    }));
    expect((await send("%zz")).status).toBe(400);
    expect((await send("..%2Fwork.pdf")).status).toBe(415);
    expect(await readdir(root)).toEqual([]);
    const response = await send(encodeURIComponent("报告 100%.pdf"));
    expect(response.status).toBe(201);
    expect((await response.json()).file.name).toBe("报告 100%.pdf");
  });
  it("registers a private original only after checking the current activity twice", async () => {
    const response = await upload(request("演示.pdf", "%PDF-1.7\n"));
    expect(response.status).toBe(201);
    const { file } = await response.json();
    expect(file).toMatchObject({ name: "演示.pdf", status: "ready", mimeType: "application/pdf", size: 9 });
    expect(file.storageKey).toBeUndefined();
    expect(mocks.student).toHaveBeenCalledTimes(2);
    expect(mocks.asset.mock.calls[0][0].data).toMatchObject({ assetRole: "ASSIGNMENT", backupPolicy: "REQUIRED", uploadedById: "student" });
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({ id: file.id, enrollmentId: "me", fieldId: "file", activityId: "hw" });
    expect(await readFile(path.join(root, `${file.id}.pdf`), "utf8")).toBe("%PDF-1.7\n");
  });
  it("keeps teacher uploads private and unbound until the activity is saved", async () => {
    const response = await upload(request("代码.js", "alert(1)", "role=teacher&offeringId=class"));
    expect(response.status).toBe(201);
    expect((await response.json()).file.mimeType).toBe("text/plain");
    expect(mocks.teacher).toHaveBeenCalledTimes(2);
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({ enrollmentId: null, activityId: null, fieldId: null, offeringId: "class" });
  });
  it("rejects a closed window even if it closes during transfer", async () => {
    mocks.student.mockResolvedValueOnce(active).mockResolvedValueOnce({ ...active, canSubmit: false });
    expect((await upload(request("work.pdf", "%PDF-1.7\n"))).status).toBe(403);
    expect(mocks.asset).not.toHaveBeenCalled();
    expect(await readdir(root)).toEqual([]);
  });
  it("protects both writes against cross-site requests", async () => {
    mocks.csrf.mockReturnValue(new Response(null, { status: 403 }));
    expect((await upload(request("work.pdf", "%PDF-1.7\n"))).status).toBe(403);
    expect((await retry(new Request(student, { method: "POST" }), context)).status).toBe(403);
    expect(mocks.user).not.toHaveBeenCalled();
  });
  it("applies both the field limit and the platform limit without trusting the client", async () => {
    const small = request("work.pdf", "fake");
    small.headers.set("content-length", "1048577");
    expect((await upload(small)).status).toBe(413);
    const large = request("work.pdf", "fake", "role=teacher&offeringId=class");
    large.headers.set("content-length", "104857601");
    expect((await upload(large)).status).toBe(413);
    expect((await upload(request("photo.jpg", "photo"))).status).toBe(415);
    expect((await upload(request("work.pdf", "not a PDF"))).status).toBe(415);
    expect((await upload(request("work.docx", "PK\x03\x04badzip"))).status).toBe(415);
    expect((await upload(request("../file.js", "code"))).status).toBe(415);
    expect((await upload(request("file.js", "binary\0payload"))).status).toBe(415);
    expect(await readdir(root)).toEqual([]);
  });
});

describe("assignment file access", () => {
  it("never shares a draft or another student's files and checks the teacher's offering", async () => {
    expect((await GET(new Request(teacher + "&info=1"), context)).status).toBe(404);
    mocks.find.mockResolvedValue({ ...row, enrollmentId: "other", attachments: [{ submissionId: "submitted" }] });
    expect((await GET(new Request(student + "&download=1"), context)).status).toBe(404);
    expect((await GET(new Request(teacher + "&info=1"), context)).status).toBe(200);
    mocks.teacher.mockRejectedValue(new PlatformError("FORBIDDEN", "无权查看", 403));
    expect((await GET(new Request(teacher + "&info=1"), context)).status).toBe(403);
    expect(mocks.teacher).toHaveBeenCalledWith(expect.anything(), "class");
  });
  it("requires teacher materials to be linked and open, and limits retries to teachers", async () => {
    mocks.find.mockResolvedValue({ ...row, enrollmentId: null, asset: { ...source, uploadedById: "teacher" } });
    const info = new Request(student + "&info=1");
    expect((await GET(info, context)).status).toBe(404);
    const config = { ...active.config, materials: [{ fileId: "work" }] };
    mocks.student.mockResolvedValue({ ...active, config, open: false });
    expect((await GET(info, context)).status).toBe(404);
    mocks.student.mockResolvedValue({ ...active, config });
    expect((await GET(info, context)).status).toBe(200);
    expect((await retry(new Request(student, { method: "POST" }), context)).status).toBe(404);
  });
  it("streams the preview and the original separately and validates ranges", async () => {
    await writeFile(path.join(root, "source.pptx"), "source");
    await writeFile(path.join(root, "preview.pdf"), "%PDF-1.7\n");
    const range = await GET(new Request(student, { headers: { Range: "bytes=0-3" } }), context);
    expect(range.status).toBe(206);
    expect(range.headers.get("content-range")).toBe("bytes 0-3/9");
    expect(range.headers.get("cache-control")).toContain("no-store");
    expect(await range.text()).toBe("%PDF");
    expect((await GET(new Request(student, { headers: { Range: "bytes=20-" } }), context)).status).toBe(416);
    expect((await HEAD(new Request(student, { method: "HEAD" }), context)).body).toBeNull();
    const file = await GET(new Request(student + "&download=1"), context);
    expect(file.headers.get("content-disposition")).toContain(encodeURIComponent(source.originalName));
    expect(await file.text()).toBe("source");
    mocks.find.mockResolvedValue({ ...row, preview: { ...preview, sourceAssetId: "unrelated" } });
    expect((await GET(new Request(student), context)).status).toBe(404);
  });
  it("retains the original when conversion fails and requeues the same file", async () => {
    await writeFile(path.join(root, "source.pptx"), "source");
    mocks.find.mockResolvedValue({ ...row, status: "failed", error: "无法转换", preview: null });
    expect((await GET(new Request(student), context)).status).toBe(409);
    expect(await (await GET(new Request(student + "&download=1"), context)).text()).toBe("source");
    const response = await retry(new Request(student, { method: "POST" }), context);
    expect((await response.json()).file).toMatchObject({ id: "work", status: "pending", error: null });
    expect(mocks.update).toHaveBeenCalledWith({ where: { id: "work", status: "failed" }, data: { status: "pending", startedAt: null, error: null } });
  });
});
