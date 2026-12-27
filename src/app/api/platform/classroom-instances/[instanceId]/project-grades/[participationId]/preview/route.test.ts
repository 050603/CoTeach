import { beforeEach, expect, it, vi } from "vitest";
import { PlatformError } from "@/lib/platform/platform-error";
import { GET } from "./route";

const mock = vi.hoisted(() => ({ preview: vi.fn(), authenticate: vi.fn(), participant: vi.fn(), artifacts: vi.fn(), content: vi.fn() }));
vi.mock("@/lib/auth/request-guards", () => ({ authenticateRequest: mock.authenticate }));
vi.mock("@/lib/db/client", () => ({ prisma: { fileAsset: { findFirst: mock.preview } } }));
vi.mock("@/lib/evaluation/project-grade-service", () => ({
  requireProjectGradeParticipant: mock.participant, getProjectGradeArtifacts: mock.artifacts,
}));
vi.mock("@/lib/evaluation/project-grade-content", () => ({ readProjectGradeContent: mock.content }));

const context = { params: Promise.resolve({ instanceId: "run", participationId: "target" }) };
const request = () => new Request("http://localhost/preview?artifactVersionId=version");
beforeEach(() => {
  vi.resetAllMocks();
  mock.authenticate.mockResolvedValue({ claims: { sub: "teacher", role: "teacher" } });
  mock.participant.mockResolvedValue({ participationId: "target", studentId: "student", instance: { id: "run", offeringId: "course" } });
  mock.artifacts.mockResolvedValue([{ versionId: "version", type: "FILE_ARCHIVE", fileName: "报告.pptx", uploadId: "asset" }]);
});

it("reads extracted slide text only after restricting the version to this student and classroom", async () => {
  mock.content.mockResolvedValue({ blocks: [{ location: "段落1", text: "第 1 页" }, { location: "段落2", text: "观察池塘水质" }] });
  const response = await GET(request(), context);
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  expect(await response.json()).toEqual({ text: "第 1 页\n观察池塘水质" });
  expect(mock.artifacts).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ participationId: "target", studentId: "student" }), "version");
});

it("keeps denied or unrelated files out of the text extractor", async () => {
  mock.participant.mockRejectedValueOnce(new PlatformError("FORBIDDEN", "无权查看此班级", 403));
  expect((await GET(request(), context)).status).toBe(403);
  expect(mock.artifacts).not.toHaveBeenCalled();
  mock.artifacts.mockResolvedValueOnce([]);
  expect((await GET(request(), context)).status).toBe(404);
  expect(mock.content).not.toHaveBeenCalled();
});

it("returns a protected version URL for a matching derived preview and never exposes storage keys", async () => {
  mock.preview.mockResolvedValue({ id: "private-preview" });
  const result = await GET(request(), context);
  expect(result.headers.get("cache-control")).toBe("private, no-store");
  expect(await result.json()).toEqual({ previewUrl: "/api/courses/run/showcase/artifacts/version?preview=1" });
  expect(mock.preview.mock.calls[0][0].where).toMatchObject({ sourceAssetId: "asset", assetRole: "SHOWCASE_PREVIEW", uploadedById: "student",
    offeringId: "course", sourceAsset: { artifactVersions: { some: { id: "version", status: "SUBMITTED", artifact: { participationId: "target" } } } } });
  expect(mock.content).not.toHaveBeenCalled();
});
