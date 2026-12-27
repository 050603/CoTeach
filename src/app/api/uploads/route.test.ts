// @vitest-environment node

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";

const uploadDir = await vi.hoisted(async () => {
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const directory = await mkdtemp(join(tmpdir(), 'coteach-uploads-'));
  vi.stubEnv('UPLOAD_DIR', directory);
  return directory;
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(uploadDir, { recursive: true, force: true });
});

const mocks = vi.hoisted(() => ({
  storedNames: [] as string[],
  uploadFileCreate: vi.fn(),
  courseResourceCreate: vi.fn(),
  courseUpdate: vi.fn(),
  courseEventCreate: vi.fn(),
  receiptFind: vi.fn(),
  fileFind: vi.fn(),
  advisoryLock: vi.fn(),
  publishCourseEvent: vi.fn(),
  courseCount: vi.fn(),
  transaction: vi.fn(),
  uploadScope: vi.fn(),
  studentUploadScope: vi.fn(),
  fileTypeFromBuffer: vi.fn(async () => ({ ext: "png", mime: "image/png" }) as { ext: string; mime: string } | null),
  convertPresentationToPdf: vi.fn(async ({ targetPath }: { targetPath: string }) => {
    await (await import("node:fs/promises")).writeFile(targetPath, "%PDF-preview");
    return { size: 12, mimeType: "application/pdf" as const };
  }),
}));

vi.mock("@/lib/auth/request-guards", () => ({
  authenticateRequest: vi.fn(async () => ({ claims: { sub: "teacher-1", role: "teacher", sv: 1 } })),
  requireSameOrigin: vi.fn(() => null),
}));

vi.mock("@/lib/auth/distributed-rate-limit", () => ({
  checkDistributedRateLimit: vi.fn(async () => ({ allowed: true, retryAfterMs: 0 })),
}));

vi.mock("@/lib/auth/rate-limit", () => ({ rateLimitedResponse: vi.fn() }));

vi.mock("file-type", () => ({
  fileTypeFromBuffer: mocks.fileTypeFromBuffer,
}));

vi.mock("@/lib/uploads/presentation-converter", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/uploads/presentation-converter")>()),
  convertPresentationToPdf: mocks.convertPresentationToPdf,
}));

vi.mock("@/lib/db/client", () => ({
  isDatabaseConfigured: () => true,
  prisma: {
    courseOffering: { count: mocks.courseCount },
    $transaction: mocks.transaction,
    domainEvent: { findUnique: mocks.receiptFind },
    fileAsset: { findUnique: mocks.fileFind },
  },
}));
vi.mock("@/lib/realtime/event-bus", () => ({
  publishCourseEvent: mocks.publishCourseEvent,
}));

vi.mock("@/lib/platform/access", () => ({ canAccessLegacyCourse: vi.fn(async () => true) }));

vi.mock("@/lib/uploads/scope", () => ({ resolveUploadScope: mocks.uploadScope, resolveStudentClassroomUploadScope: mocks.studentUploadScope }));

import { POST } from "./route";
import { authenticateRequest } from '@/lib/auth/request-guards';
import { canAccessLegacyCourse } from '@/lib/platform/access';

const courseId = "course-1";
function uploadRequest(key: string, content = 'first contents', trace = 'trace-1') {
  const form = new FormData();
  form.set('file', new File([content], 'notes.txt', { type: 'text/plain' }));
  form.set('courseId', courseId);
  form.set('bindAsCourseResource', 'true');
  return new Request('http://localhost:3000/api/uploads', { method: 'POST', headers: { origin: 'http://localhost:3000', 'Idempotency-Key': key, 'x-request-id': trace }, body: form });
}
function enableReceipts() {
  const receipts = new Map<string, unknown>();
  mocks.receiptFind.mockImplementation(async ({ where }: { where: { idempotencyKey: string } }) => receipts.get(where.idempotencyKey) ?? null);
  mocks.courseEventCreate.mockImplementation(async ({ data }: { data: { eventType: string; idempotencyKey: string } }) => {
    if (data.eventType === 'UPLOAD_RECEIPT') receipts.set(data.idempotencyKey, { id: 'receipt', ...data });
    return { id: 'event-41', ...data };
  });
  mocks.fileTypeFromBuffer.mockResolvedValue(null);
}

describe("teacher course resource upload", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.storedNames.length = 0;
    mocks.courseCount.mockResolvedValue(1);
    mocks.studentUploadScope.mockResolvedValue(null);
    mocks.uploadScope.mockResolvedValue({ offeringId: "course-1", templateOwnerId: null });
    process.env.NEXT_PUBLIC_OPENPBL_SYSTEM_MODE = "new";
    process.env.OPENPBL_PPTX_CLASSROOM_CONVERSION_ENABLED = "true";
    mocks.fileTypeFromBuffer.mockResolvedValue({ ext: "png", mime: "image/png" });
    mocks.uploadFileCreate.mockImplementation(async ({ data }: { data: { storageKey: string } }) => {
      mocks.storedNames.push(data.storageKey);
      return { id: data.storageKey, ...data };
    });
    mocks.courseResourceCreate.mockResolvedValue({});
    mocks.courseUpdate.mockResolvedValue({ version: 7 });
    mocks.courseEventCreate.mockResolvedValue({ id: "event-41" });
    mocks.receiptFind.mockResolvedValue(null);
    mocks.fileFind.mockResolvedValue(null);
    mocks.advisoryLock.mockResolvedValue([]);
    mocks.publishCourseEvent.mockResolvedValue(undefined);
    mocks.transaction.mockImplementation(async (callback: (tx: unknown) => Promise<unknown>) => callback({
      fileAsset: { create: mocks.uploadFileCreate },
      resource: { create: mocks.courseResourceCreate },
      courseOffering: { update: mocks.courseUpdate },
      domainEvent: { create: mocks.courseEventCreate, findUnique: mocks.receiptFind },
      $queryRaw: mocks.advisoryLock,
    }));
  });

  function studentRequest(key = 'student-upload') {
    const form = new FormData(); form.set('file', new File(['student notes'], 'notes.txt', { type: 'text/plain' }));
    form.set('courseId', courseId);
    return new Request('http://localhost:3000/api/uploads', { method: 'POST', headers: { origin: 'http://localhost:3000', 'Idempotency-Key': key }, body: form });
  }
  const studentClaims = { sub: 'student-1', role: 'student', username: 'student', displayName: 'Student', studentName: 'Student', sv: 1 } as const;
  it('uses joined authorization and offering ownership for student multipart uploads and exact receipt replay', async () => {
    enableReceipts();
    mocks.studentUploadScope.mockResolvedValue({ allowed: true, scope: { offeringId: 'student-offering', templateOwnerId: null, templateId: null } });
    vi.mocked(authenticateRequest).mockResolvedValueOnce({ claims: studentClaims }).mockResolvedValueOnce({ claims: studentClaims });
    const first = await POST(studentRequest()); const replay = await POST(studentRequest());
    expect(first.status).toBe(201); expect(replay.status).toBe(201);
    expect(await replay.json()).toEqual(await first.json());
    expect(mocks.studentUploadScope).toHaveBeenCalledTimes(2);
    expect(canAccessLegacyCourse).not.toHaveBeenCalled(); expect(mocks.uploadScope).not.toHaveBeenCalled();
    expect(mocks.uploadFileCreate).toHaveBeenCalledTimes(1);
    expect(mocks.uploadFileCreate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ offeringId: 'student-offering', uploadedById: 'student-1' }) }));
  });
  it('denies revoked student access before looking at a committed receipt with unchanged forbidden response', async () => {
    vi.mocked(authenticateRequest).mockResolvedValueOnce({ claims: studentClaims });
    mocks.studentUploadScope.mockResolvedValue({ allowed: false });
    const response = await POST(studentRequest());
    expect(response.status).toBe(403); expect(await response.json()).toMatchObject({ code: 'FORBIDDEN', message: '课程当前不允许上传文件。' });
    expect(mocks.receiptFind).not.toHaveBeenCalled(); expect(canAccessLegacyCourse).not.toHaveBeenCalled();
    expect(mocks.uploadScope).not.toHaveBeenCalled(); expect(mocks.uploadFileCreate).not.toHaveBeenCalled();
  });
  it('falls back to unchanged namespace authorization when the fast path does not resolve an instance', async () => {
    vi.mocked(authenticateRequest).mockResolvedValueOnce({ claims: studentClaims });
    mocks.studentUploadScope.mockResolvedValue(null);
    vi.mocked(canAccessLegacyCourse).mockResolvedValueOnce(false);
    expect((await POST(studentRequest())).status).toBe(403);
    expect(canAccessLegacyCourse).toHaveBeenCalledWith(studentClaims, courseId, 'write');
    expect(mocks.uploadScope).not.toHaveBeenCalled();
  });

  it("accepts a UTF-8 source file as an archived student outcome", async () => {
    mocks.fileTypeFromBuffer.mockResolvedValueOnce(null);
    const form = new FormData();
    form.append("file", new File(["print('hello')\n"], "prototype.py", { type: "text/x-python" }));
    form.append("courseId", courseId);

    const response = await POST(new Request("http://localhost:3000/api/uploads", {
      method: "POST",
      headers: { Origin: "http://localhost:3000" },
      body: form,
    }));
    const payload = await response.json();

    expect(response.status).toBe(201);
    expect(payload).toMatchObject({ fileName: "prototype.py", fileType: "PY" });
    expect(mocks.uploadFileCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ mimeType: "text/x-python", sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }),
    });
  });
  it("stores a resource package as a private template input with course provenance", async () => {
    mocks.fileTypeFromBuffer.mockResolvedValueOnce({ ext: "zip", mime: "application/zip" });
    mocks.uploadScope.mockResolvedValueOnce({ offeringId: null, templateOwnerId: "teacher-1", templateId: courseId });
    const form = new FormData();
    form.append("file", new File(["PK package"], "完整资源包.zip", { type: "application/zip" }));
    form.append("courseId", courseId);
    form.append("purpose", "course-resource-package");
    const response = await POST(new Request("http://localhost:3000/api/uploads", { method: "POST", headers: { Origin: "http://localhost:3000" }, body: form }));
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ purpose: "course-resource-package", boundToCourse: false });
    expect(mocks.uploadFileCreate).toHaveBeenCalledWith({ data: expect.objectContaining({ offeringId: null, regenerationRecipe: { schemaVersion: 1, operation: "course-resource-package-upload", courseId } }) });
    expect(mocks.courseResourceCreate).not.toHaveBeenCalled();
  });
  it("rejects publishing the original ZIP as a student classroom resource", async () => {
    const form = new FormData();
    form.append("file", new File(["PK package"], "完整资源包.zip", { type: "application/zip" }));
    form.append("courseId", courseId);
    form.append("purpose", "course-resource-package");
    form.append("bindAsCourseResource", "true");
    const response = await POST(new Request("http://localhost:3000/api/uploads", { method: "POST", headers: { Origin: "http://localhost:3000" }, body: form }));
    expect(response.status).toBe(400);
    expect(mocks.uploadFileCreate).not.toHaveBeenCalled();
  });

  it.each([
    ["课程资料.md", "text/markdown", null],
    ["课程资料.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "pptx"],
  ] as const)("stores %s as a private generation reference without a classroom preview", async (name, mime, ext) => {
    mocks.fileTypeFromBuffer.mockResolvedValueOnce(ext ? { ext, mime } : null);
    const form = new FormData();
    form.append("file", new File(["核心概念与课程边界"], name, { type: mime }));
    form.append("courseId", courseId);
    form.append("purpose", "generation-reference");

    const response = await POST(new Request("http://localhost:3000/api/uploads", {
      method: "POST",
      headers: { Origin: "http://localhost:3000" },
      body: form,
    }));
    const payload = await response.json();

    expect(response.status).toBe(201);
    expect(payload).toMatchObject({
      fileName: name,
      convertedToPdf: false,
      purpose: "generation-reference",
      boundToCourse: false,
    });
    expect(mocks.uploadFileCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        offeringId: courseId,
      }),
    });
    expect(mocks.courseResourceCreate).not.toHaveBeenCalled();
    expect(mocks.convertPresentationToPdf).not.toHaveBeenCalled();
  });

  it("accepts a legacy string course id and atomically binds the file to the course", async () => {
    const form = new FormData();
    form.append("file", new File([Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])], "project.png", { type: "image/png" }));
    form.append("title", "项目图片");
    form.append("courseId", courseId);
    form.append("bindAsCourseResource", "true");
    form.append("stageKey", "showcase");
    const request = new Request("http://localhost:3000/api/uploads", {
      method: "POST",
      headers: { Origin: "http://localhost:3000" },
      body: form,
    });

    const response = await POST(request);
    const payload = await response.json();

    expect(response.status).toBe(201);
    expect(payload).toMatchObject({ title: "项目图片", fileType: "PNG", boundToCourse: true });
    expect(mocks.uploadFileCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ offeringId: courseId }),
    });
    expect(mocks.courseResourceCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ id: payload.id, offeringId: courseId, title: "项目图片", metadata: { stageKey: "showcase" } }),
    });
    expect(mocks.courseUpdate).toHaveBeenCalledWith({
      where: { id: courseId },
      data: { version: { increment: 1 } },
      select: { version: true },
    });
    expect(mocks.courseEventCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ offeringId: courseId, payload: { source: "resource-upload", offeringVersion: 7 } }),
    }));
    expect(mocks.publishCourseEvent).toHaveBeenCalledWith(
      courseId,
      expect.objectContaining({ payload: expect.objectContaining({ eventCursor: "event-41" }) }),
    );
  });

  it("streams classroom video uploads without multipart parsing", async () => {
    mocks.fileTypeFromBuffer.mockResolvedValueOnce({ ext: "mp4", mime: "video/mp4" });
    const response = await POST(new Request("http://localhost:3000/api/uploads", {
      method: "POST",
      headers: {
        Origin: "http://localhost:3000",
        "Content-Type": "video/mp4",
        "Content-Length": "12",
        "X-OpenPBL-Upload-Mode": "stream",
        "X-Upload-File-Name": encodeURIComponent("课堂实验.mp4"),
        "X-Upload-Title": encodeURIComponent("课堂实验.mp4"),
        "X-Upload-Course-Id": courseId,
        "X-Upload-Stage-Key": "launch",
        "X-Upload-Bind-Course-Resource": "true",
      },
      body: Uint8Array.from([0, 0, 0, 20, 102, 116, 121, 112, 105, 115, 111, 109]),
    }));
    const payload = await response.json();

    expect(response.status).toBe(201);
    expect(payload).toMatchObject({ fileName: "课堂实验.mp4", fileType: "MP4", sizeBytes: 12, boundToCourse: true });
    expect(mocks.uploadFileCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ mimeType: "video/mp4", size: BigInt(12), sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }),
    });
    expect(mocks.courseResourceCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ offeringId: courseId, metadata: { stageKey: "launch" }, type: "MP4" }),
    });
  });

  it("rejects and removes a video when an upstream truncates its body", async () => {
    const response = await POST(new Request("http://localhost:3000/api/uploads", {
      method: "POST",
      headers: {
        Origin: "http://localhost:3000",
        "Content-Type": "video/mp4",
        "Content-Length": "60",
        "X-OpenPBL-Upload-Mode": "stream",
        "X-Upload-File-Name": "lesson.mp4",
        "X-Upload-Course-Id": courseId,
        "X-Upload-Stage-Key": "launch",
        "X-Upload-Bind-Course-Resource": "true",
      },
      body: Uint8Array.from([0, 0, 0, 20, 102, 116, 121, 112, 105, 115, 111, 109]),
    }));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ code: "UPLOAD_INCOMPLETE" });
    expect(mocks.uploadFileCreate).not.toHaveBeenCalled();
  });

  it.each(["showcase", undefined])("preserves the PPTX and binds its PDF preview for stage %s", async stage => {
    if (!stage) {
      vi.stubEnv("OPENPBL_PPTX_CLASSROOM_CONVERSION_ENABLED", undefined);
      vi.stubEnv("OPENPBL_ASSIGNMENT_OFFICE_ROOT", "/configured/office");
    }
    mocks.fileTypeFromBuffer.mockResolvedValueOnce({
      ext: "pptx",
      mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    });
    const form = new FormData();
    form.append("file", new File(["pptx-package"], "课堂演示.pptx", {
      type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    }));
    form.append("courseId", courseId);
    form.append("bindAsCourseResource", "true");
    if (stage) form.append("stageKey", stage);

    const response = await POST(new Request("http://localhost:3000/api/uploads", {
      method: "POST",
      headers: { Origin: "http://localhost:3000" },
      body: form,
    }));
    const payload = await response.json();

    expect(response.status).toBe(201);
    expect(payload).toMatchObject({
      fileType: "PPTX",
      displayMode: "slides",
      convertedToPdf: true,
      previewType: "PDF",
      previewUrl: expect.stringContaining("?variant=classroom"),
    });
    expect(await readFile(path.join(uploadDir, `${payload.id}.pptx`), "utf8")).toBe("pptx-package");
    expect(mocks.convertPresentationToPdf).toHaveBeenCalledWith({
      sourcePath: expect.stringMatching(/\.pptx$/),
      targetPath: expect.stringMatching(/\.classroom\.pdf$/),
    });
    expect(mocks.uploadFileCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        originalName: "课堂演示.pptx.pdf",
        storageKey: expect.stringMatching(/\.classroom\.pdf$/),
        mimeType: "application/pdf",
        size: BigInt(12),
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        assetRole: "CLASSROOM_PREVIEW",
        backupPolicy: "REGENERATE",
        sourceAssetId: payload.id,
        regenerationRecipe: expect.objectContaining({ operation: "presentation-to-pdf" }),
      }),
    });
    expect(mocks.courseResourceCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: "PPTX",
        fileAssetId: payload.id,
        metadata: { ...(stage ? { stageKey: stage } : {}), displayMode: "slides", previewType: "PDF", previewAssetId: expect.any(String), previewUrl: `/api/uploads/${payload.id}?variant=classroom` },
      }),
    });
  });

  it("accepts a private replacement PPTX for a course template and generates its classroom preview", async () => {
    process.env.OPENPBL_PPTX_CLASSROOM_CONVERSION_ENABLED = "false";
    mocks.fileTypeFromBuffer.mockResolvedValueOnce({ ext: "pptx", mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation" });
    mocks.uploadScope.mockResolvedValueOnce({ offeringId: null, templateOwnerId: "teacher-1", templateId: courseId });
    const form = new FormData();
    form.append("file", new File(["pptx-package"], "新版启动课件.pptx", { type: "application/vnd.openxmlformats-officedocument.presentationml.presentation" }));
    form.append("courseId", courseId);
    form.append("purpose", "launch-presentation-replacement");
    const response = await POST(new Request("http://localhost:3000/api/uploads", { method: "POST", headers: { Origin: "http://localhost:3000" }, body: form }));
    const payload = await response.json();
    expect(response.status).toBe(201);
    expect(payload).toMatchObject({ convertedToPdf: true, previewType: "PDF", boundToCourse: false });
    expect(mocks.convertPresentationToPdf).toHaveBeenCalledOnce();
    expect(mocks.uploadFileCreate).toHaveBeenCalledWith({ data: expect.objectContaining({
      id: payload.id,
      regenerationRecipe: { schemaVersion: 1, operation: "launch-presentation-replacement", courseId },
    }) });
    expect(mocks.courseResourceCreate).not.toHaveBeenCalled();
  });

  it("stores slide playback mode for a teacher-exported presentation PDF", async () => {
    mocks.fileTypeFromBuffer.mockResolvedValueOnce({ ext: "pdf", mime: "application/pdf" });
    const form = new FormData();
    form.append("file", new File(["%PDF-1.7\npresentation"], "课堂演示.pdf", {
      type: "application/pdf",
    }));
    form.append("courseId", courseId);
    form.append("bindAsCourseResource", "true");
    form.append("stageKey", "launch");
    form.append("pdfDisplayMode", "slides");

    const response = await POST(new Request("http://localhost:3000/api/uploads", {
      method: "POST",
      headers: { Origin: "http://localhost:3000" },
      body: form,
    }));
    const payload = await response.json();

    expect(response.status).toBe(201);
    expect(payload).toMatchObject({ fileType: "PDF", displayMode: "slides" });
    expect(mocks.courseResourceCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: "PDF",
        metadata: { stageKey: "launch", displayMode: "slides" },
      }),
    });
  });

  it.each([["false", "/configured/office"], [undefined, undefined]])("respects disabled or unconfigured classroom conversion (%s, %s)", async (override, office) => {
    vi.stubEnv("OPENPBL_PPTX_CLASSROOM_CONVERSION_ENABLED", override);
    vi.stubEnv("OPENPBL_ASSIGNMENT_OFFICE_ROOT", office);
    const form = new FormData();
    form.append("file", new File(["pptx-package"], "需要保真.pptx", {
      type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    }));
    form.append("courseId", courseId);
    form.append("bindAsCourseResource", "true");
    form.append("stageKey", "launch");

    const response = await POST(new Request("http://localhost:3000/api/uploads", {
      method: "POST",
      headers: { Origin: "http://localhost:3000" },
      body: form,
    }));
    const payload = await response.json();

    expect(response.status).toBe(415);
    expect(payload).toMatchObject({
      code: "PPTX_CLASSROOM_REQUIRES_PDF",
      message: expect.stringContaining("导出 PDF"),
    });
    expect(mocks.convertPresentationToPdf).not.toHaveBeenCalled();
    expect(mocks.uploadFileCreate).not.toHaveBeenCalled();
  });

  it("returns a diagnosable server error when database binding fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.transaction.mockRejectedValueOnce(new Error("database unavailable"));
    const form = new FormData();
    form.append("file", new File([Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])], "project.png", { type: "image/png" }));
    form.append("courseId", courseId);
    form.append("bindAsCourseResource", "true");

    const response = await POST(new Request("http://localhost:3000/api/uploads", {
      method: "POST",
      headers: { Origin: "http://localhost:3000", "x-request-id": "upload-test-500" },
      body: form,
    }));
    const payload = await response.json();

    expect(response.status).toBe(500);
    expect(payload).toEqual({
      code: "UPLOAD_SERVICE_ERROR",
      message: "上传服务暂时不可用，请稍后重试。",
      requestId: "upload-test-500",
    });
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('"requestId":"upload-test-500"'));
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('"failureStage":"bind-database"'));
    errorSpy.mockRestore();
  });
  it('replays the same file and resource after response loss even with a new tracing request ID', async () => {
    enableReceipts();
    const first = await POST(uploadRequest('logical-upload', 'first contents', 'nginx-trace-a'));
    const replay = await POST(uploadRequest('logical-upload', 'first contents', 'nginx-trace-b'));
    expect(first.status).toBe(201);
    expect(replay.status).toBe(201);
    const original = await first.json();
    expect(await replay.json()).toEqual(original);
    expect(original.requestId).toBe('logical-upload');
    expect(replay.headers.get('x-request-id')).toBe('nginx-trace-b');
    expect(mocks.uploadFileCreate).toHaveBeenCalledTimes(1);
    expect(mocks.courseResourceCreate).toHaveBeenCalledTimes(1);
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
  });
  it('rejects changed input for a committed operation but allows an intentional new upload', async () => {
    enableReceipts();
    const first = await POST(uploadRequest('logical-upload'));
    const changed = await POST(uploadRequest('logical-upload', 'different contents'));
    expect(changed.status).toBe(409);
    expect(await changed.json()).toMatchObject({ code: 'UPLOAD_REQUEST_CONFLICT' });
    const fresh = await POST(uploadRequest('new-operation'));
    expect((await fresh.json()).id).not.toBe((await first.json()).id);
    expect(mocks.uploadFileCreate).toHaveBeenCalledTimes(2);
  });
  it('authorizes before reading a receipt and scopes identical keys to the authenticated user', async () => {
    enableReceipts();
    await POST(uploadRequest('logical-upload'));
    mocks.receiptFind.mockClear();
    vi.mocked(canAccessLegacyCourse).mockResolvedValueOnce(false);
    expect((await POST(uploadRequest('logical-upload'))).status).toBe(403);
    expect(mocks.receiptFind).not.toHaveBeenCalled();
    vi.mocked(authenticateRequest).mockResolvedValueOnce({ claims: { sub: 'teacher-2', role: 'teacher', username: 'teacher-2', displayName: 'Teacher 2', sv: 1 } });
    expect((await POST(uploadRequest('logical-upload'))).status).toBe(201);
    expect(mocks.uploadFileCreate).toHaveBeenCalledTimes(2);
  });
  it('never unlinks a committed file when the transaction acknowledgement is lost', async () => {
    enableReceipts();
    const normalTransaction = mocks.transaction.getMockImplementation()!;
    mocks.transaction.mockImplementationOnce(async (...args: unknown[]) => {
      await normalTransaction(...args);
      throw new Error('connection lost after commit');
    });
    mocks.fileFind.mockResolvedValue({ id: 'committed-file' });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect((await POST(uploadRequest('lost-commit-ack'))).status).toBe(500);
      expect(await readFile(path.join(uploadDir, mocks.storedNames[0]), 'utf8')).toBe('first contents');
      expect((await POST(uploadRequest('lost-commit-ack'))).status).toBe(201);
      expect(mocks.uploadFileCreate).toHaveBeenCalledTimes(1);
    } finally { errorSpy.mockRestore(); }
  });
});
