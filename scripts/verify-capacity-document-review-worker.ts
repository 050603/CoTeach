// Historical receipt, audit retention and transaction recovery checks only.
// Invoked by the marked disposable PostgreSQL harness; no retired HTTP/model calls.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { DocumentRequestInput } from "../src/lib/ai-collaboration/document-request-store";

async function main() {
  const marker = process.env.OPENPBL_VERIFICATION_MARKER;
  assert.match(marker ?? "", /^openpbl-research-check-[0-9a-f-]{36}$/);
  const target = new URL(process.env.DATABASE_URL ?? "");
  assert.equal(target.hostname, "127.0.0.1"); assert.equal(target.username, "postgres");
  assert.equal(target.password, ""); assert.equal(target.pathname, "/postgres"); assert.ok(target.port);
  const { prisma } = await import("../src/lib/db/client");
  try {
    const nonce = await prisma.$queryRaw<Array<{ marker: string }>>`SELECT marker FROM "_OpenpblVerification" WHERE marker = ${marker}`;
    assert.equal(nonce.length, 1, "Disposable database nonce is required");
    delete process.env.REDIS_URL;
    const { claimDocumentRequest, completeDocumentRequest, getDocumentRequest } = await import("../src/lib/ai-collaboration/document-request-store");
    const { appendAiInteractionEvents } = await import("../src/lib/ai-collaboration/audit-store");
    const { companionMessage } = await import("../src/lib/companion/server-store");
    const user = (name: string, role = "STUDENT") => prisma.user.create({ data: { username: name, usernameKey: name, displayName: name, role, passwordHash: "test-only-unusable" } });
    const teacher = await user("review-teacher", "TEACHER");
    const offering = await prisma.courseOffering.create({ data: { name: "Isolated review verification", status: "OPEN" } });
    const chapter = await prisma.chapter.create({ data: { offeringId: offering.id, title: "Verification", position: 0 } });
    const activity = await prisma.activity.create({ data: { chapterId: chapter.id, title: "Practice", type: "CLASSROOM", position: 0 } });
    const template = await prisma.classroomTemplate.create({ data: { ownerId: teacher.id, title: "Review" } });
    const version = await prisma.classroomTemplateVersion.create({ data: { templateId: template.id, version: 1, status: "PUBLISHED", snapshot: { title: "Review" } } });
    const instance = await prisma.classroomInstance.create({ data: { activityId: activity.id, templateVersionId: version.id, status: "TEACHING", runtimeConfig: { version: 1, currentStageIndex: 2 } } });
    const students = await Promise.all(Array.from({ length: 40 }, async (_, index) => {
      const student = await user(`review-student-${index}`);
      const enrollment = await prisma.enrollment.create({ data: { userId: student.id, offeringId: offering.id } });
      const participation = await prisma.classroomParticipation.create({ data: { instanceId: instance.id, enrollmentId: enrollment.id } });
      const input: DocumentRequestInput = { requestId: randomUUID(), participationId: participation.id, studentId: student.id,
        courseId: instance.id, stageKey: "make", workspaceKind: "document", threadStageKey: "ai-collaboration-comments:make",
        conversationId: "proactive-document-comment", documentVersion: `document-${index}`, message: `Paragraph ${index}`,
        intent: "proactive-document-comment", fingerprint: `fingerprint-${index}`, history: [] };
      return { input, enrollment, comment: index % 2 === 0 };
    }));
    const prepare = async (student: typeof students[number]) => {
      const claim = await claimDocumentRequest(student.input); assert.equal(claim.kind, "run");
      if (claim.kind !== "run") throw new Error("Expected a new review claim");
      const raw = JSON.stringify({ shouldComment: student.comment, reason: "完整独立模型证据".repeat(2000) });
      const rawSha256 = createHash("sha256").update(raw).digest("hex");
      await appendAiInteractionEvents([{ id: `document-review-model:${claim.token}:1`, ...student.input, source: "proactive-comment",
        eventType: "response", actorRole: "system", content: raw,
        payload: { kind: "model-output", requestAttemptId: claim.token, modelAttempt: 1, rawSha256, rawLength: raw.length } }]);
      const reviewDecision = { outcome: student.comment ? "comment" : "no-comment", reasonCodes: student.comment ? [] : ["MODEL_NO_COMMENT"],
        modelShouldComment: student.comment, reviewVersion: 4, rawSha256 };
      const messages = student.comment ? [companionMessage({ role: "system-trigger", content: "Review anchor", visibility: "teacher-only" }),
        companionMessage({ role: "agent", content: "Independent supported comment", visibility: "student-and-teacher" })] : [];
      const response = { requestId: student.input.requestId, status: "completed", commentThread: student.comment ? { id: messages[1].id } : null, reviewDecision };
      const auditEvents = [{ idempotencyKey: `document-review-decision:${student.input.participationId}:${student.input.requestId}`,
        eventType: "policy", actor: "system" as const, content: reviewDecision.outcome,
        payload: { schemaVersion: 1, detail: { kind: "document-comment-review", ...reviewDecision } } }];
      return { ...student.input, token: claim.token, messages, response, auditEvents, raw, rawSha256 };
    };
    const prepared = await Promise.all(students.map(prepare));
    await Promise.all(prepared.map(async completion => assert.equal(await completeDocumentRequest(completion), true)));
    await Promise.all(prepared.map(async (completion, index) => {
      const duplicate = await claimDocumentRequest(completion); assert.equal(duplicate.kind, "existing");
      if (duplicate.kind === "existing") assert.deepEqual(duplicate.state.response, completion.response);
      assert.equal(await completeDocumentRequest(completion), false);
      assert.equal((await claimDocumentRequest({ ...completion, fingerprint: "different" })).kind, "conflict");
      const events = await prisma.aiInteractionEvent.findMany({ where: { participationId: completion.participationId, requestId: completion.requestId } });
      assert.equal(events.length, 2 + completion.messages.length);
      assert.ok(events.every(row => row.userId === completion.studentId && row.researchKey === students[index].enrollment.researchKey));
      const originals = events.filter(row => row.eventType === "response" && row.actor === "system");
      assert.equal(originals.length, 1); assert.equal(originals[0].content, completion.raw);
      assert.equal(createHash("sha256").update(originals[0].content!).digest("hex"), completion.rawSha256);
      assert.equal(events.filter(row => row.eventType === "policy").length, 1);
      const messageFacts = events.filter(row => row.idempotencyKey.startsWith("companion-message:"));
      assert.deepEqual(messageFacts.map(row => row.idempotencyKey).sort(), completion.messages.map(message => `companion-message:${message.id}`).sort());
      assert.ok(messageFacts.every(row => row.content === null && (row.payload as { detail?: { contentRef?: string } }).detail?.contentRef === "AiMessage"));
      assert.equal(await prisma.aiMessage.count({ where: { conversation: { participationId: completion.participationId } } }), students[index].comment ? 2 : 0);
    }));
    console.log("PASS 40 concurrent reviews: 20 comments / 20 no-comment; full 16K+ raw evidence, ownership, exact completed replay, conflicting input rejected, no fake no-comment messages");

    const failureInput = { ...students[0], input: { ...students[0].input, requestId: randomUUID(), fingerprint: "fault" } };
    const failure = await prepare(failureInput);
    const beforeMessages = await prisma.aiMessage.count();
    await prisma.$executeRawUnsafe(`CREATE FUNCTION reject_review_decision() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."eventType" = 'policy' THEN RAISE EXCEPTION 'injected review decision failure'; END IF; RETURN NEW; END; $$`);
    await prisma.$executeRawUnsafe('CREATE TRIGGER reject_review_decision BEFORE INSERT ON "AiInteractionEvent" FOR EACH ROW EXECUTE FUNCTION reject_review_decision()');
    await assert.rejects(() => completeDocumentRequest(failure));
    assert.equal(await prisma.aiMessage.count(), beforeMessages);
    assert.equal((await getDocumentRequest(failure))?.status, "processing");
    assert.equal(await prisma.aiInteractionEvent.count({ where: { requestId: failure.requestId } }), 1, "Raw evidence survives; transactional decision and message facts roll back");
    await prisma.$executeRawUnsafe('DROP TRIGGER reject_review_decision ON "AiInteractionEvent"');
    assert.equal(await completeDocumentRequest(failure), true);
    assert.equal((await getDocumentRequest(failure))?.status, "completed");
    assert.equal(await prisma.aiMessage.count(), beforeMessages + 2);
    console.log("PASS injected audit failure rolls back actual PostgreSQL messages and task completion, preserves original raw, and then completes once after recovery");

  } finally {
    await prisma.$disconnect();
  }
}
main().catch(error => { console.error(error instanceof Error ? error.stack : error); process.exitCode = 1; });
