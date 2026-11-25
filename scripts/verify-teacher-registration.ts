// Run only against a disposable database after deploying migrations.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { prisma } from "../src/lib/db/client";
import { hashPassword } from "../src/lib/auth/password";
import { signTeacherToken, signStudentToken } from "../src/lib/auth/session";
import { PATCH as profile } from "../src/app/api/platform/auth/teacher-profile/route";
import { GET as me } from "../src/app/api/auth/me/route";
import { GET as registrationOptions, POST as register } from "../src/app/api/platform/auth/teacher-register/route";
import { POST as checkRegistration } from "../src/app/api/platform/auth/teacher-register/check/route";
import { POST as login } from "../src/app/api/platform/auth/teacher-login/route";
import { POST as query, PATCH as resubmit } from "../src/app/api/platform/auth/teacher-application/route";
import { GET as list } from "../src/app/api/platform/admin/teacher-applications/route";
import { PATCH as review } from "../src/app/api/platform/admin/teacher-applications/[applicationId]/route";
import { POST as createOrganization } from "../src/app/api/platform/admin/organizations/route";
import { GET as readOrganization, PATCH as updateOrganization } from "../src/app/api/platform/admin/organizations/[id]/route";
import { POST as organizationTransfer } from "../src/app/api/platform/admin/organizations/[id]/ai-config/route";
import { POST as platformTransfer } from "../src/app/api/openmaic/provider-config/transfer/route";
import { GET as managedSettings, PATCH as saveSpeech } from "../src/app/api/teacher/organization-ai/route";
import { GET as providerCapabilities } from "../src/app/api/openmaic/server-providers/route";
import { withTeacherOrganizationAi } from "../src/lib/organizations/ai-context";
import { checkOrganizationRegistration, confirmOrganizationRegistration } from "../src/lib/organizations/service";
import { AiConfigTransferSchema, type AiConfigTransfer } from "../src/lib/teacher/ai-config-transfer";
import { withOrganizationMediaPermissions } from "../src/lib/organizations/media-policy";
import { resolveModel } from "../src/lib/openmaic/server/resolve-model";
import { clearServerProviderConfigCache } from "../src/lib/openmaic/server/provider-config";
import { resolveExplanationTtsConfig } from "../src/lib/courses/knowledge-tutor-tts-config";
import { getActiveAiSettings } from "../src/lib/llm/settings";
import { closeRedisClient } from "../src/lib/redis/client";

const request = (path: string, method: string, body?: unknown, token?: string) => new Request(`http://localhost${path}`, {
  method, headers: { Origin: "http://localhost", "Content-Type": "application/json", ...(token ? { Cookie: `openpbl_teacher=${token}` } : {}) },
  ...(body ? { body: JSON.stringify(body) } : {}),
});
const registerPath = "/api/platform/auth/teacher-register";
const checkPath = `${registerPath}/check`;
const checkUsername = (username: string) => checkRegistration(request(checkPath, "POST", { action: "username", username }));
const checkOrganization = (organizationId?: string, joinKey?: string) =>
  checkRegistration(request(checkPath, "POST", { action: "organization", organizationId, joinKey }));

async function main() {
  assert.equal(process.env.OPENPBL_VERIFICATION_MARKER, "teacher-registration-disposable");
  assert.equal(await prisma.user.count(), 0, "Use an empty disposable database");
  const password = "verification-password-123";
  const originalAdmin = await prisma.user.create({ data: { username: "admin", usernameKey: "admin", displayName: "审核管理员", role: "TEACHER", passwordHash: await hashPassword(password) } });
  const initialize = (initialPassword: string) => new Promise<void>((resolve, reject) => {
    const child = spawn("pnpm", ["admin:init-admin"], { env: { ...process.env, OPENPBL_INITIAL_ADMIN_PASSWORD: initialPassword }, stdio: ["ignore", "ignore", "pipe"], timeout: 30_000 });
    let stderr = "";
    child.stderr.on("data", chunk => { stderr += String(chunk); });
    child.on("error", reject);
    child.on("close", code => code === 0 ? resolve() : reject(new Error(stderr || `Initialization failed: ${code}`)));
  });
  const initialAdminPassword = "initpass";
  await Promise.all([initialize(initialAdminPassword), initialize(initialAdminPassword)]);
  const admin = await prisma.user.findUniqueOrThrow({ where: { id: originalAdmin.id } });
  assert.equal(admin.role, "ADMIN"); assert.equal(admin.sessionVersion, 2);
  await initialize("must-not-replace-existing-password");
  assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: admin.id } })).passwordHash, admin.passwordHash);
  assert.equal(await prisma.user.count(), 1);

  const teacher = await prisma.user.create({ data: { username: "existing", usernameKey: "existing", displayName: "原教师", role: "TEACHER", passwordHash: await hashPassword(password) } });
  const student = await prisma.user.create({ data: { username: "student", usernameKey: "student", displayName: "示例学生", role: "STUDENT", passwordHash: await hashPassword(password) } });
  const studentToken = (await signStudentToken({ userId: student.id, studentName: student.displayName, sessionVersion: student.sessionVersion })).token;
  const adminToken = (await signTeacherToken({ role: "admin", teacherId: admin.id, username: admin.username, displayName: admin.displayName, sessionVersion: admin.sessionVersion })).token;
  const teacherToken = (await signTeacherToken({ teacherId: teacher.id, username: teacher.username, displayName: teacher.displayName, sessionVersion: teacher.sessionVersion })).token;
  const input = { username: "new.teacher", password, confirmPassword: password, displayName: "新教师", school: "示例学校", contact: "teacher@example.test" };
  const manual = await checkOrganization();
  assert.equal(manual.status, 200);
  assert.deepEqual(await manual.json(), { ok: true });
  assert.equal(await prisma.teacherApplication.count(), 0);
  for (const otherAccount of ["  ADMIN ", "ExiSTing", "STUDENT"]) {
    const response = await checkUsername(otherAccount);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    assert.deepEqual(await response.json(), { available: false });
  }
  const otherOrigin = request(checkPath, "POST", { action: "username", username: input.username });
  otherOrigin.headers.set("Origin", "https://different-origin.test");
  assert.equal((await checkRegistration(otherOrigin)).status, 403);
  assert.equal((await checkUsername("中文账号")).status, 400);
  assert.equal((await checkRegistration(request(checkPath, "POST", { action: "username", username: "a".repeat(16_384) }))).status, 413);
  assert.deepEqual(await (await checkUsername(" New.Teacher ")).json(), { available: true });
  const created = await register(request(registerPath, "POST", input, adminToken));
  assert.equal(created.status, 201); assert.equal(created.headers.get("set-cookie"), null);
  let application = (await created.json()).application;
  assert.equal(application.status, "PENDING");
  assert.equal((await register(request(registerPath, "POST", input))).status, 409);
  assert.deepEqual(await (await checkUsername("NEW.TEACHER")).json(), { available: false });
  const registrations = await Promise.all(["Concurrent.Teacher", " concurrent.teacher "].map((username) =>
    register(request(registerPath, "POST", { ...input, username }))));
  assert.deepEqual(registrations.map((response) => response.status).sort(), [201, 409]);
  const conflict = registrations.find((response) => response.status === 409)!;
  assert.equal((await conflict.json()).code, "USERNAME_TAKEN");
  const concurrent = await prisma.user.findUniqueOrThrow({ where: { usernameKey: "concurrent.teacher" }, include: { teacherApplication: true } });
  assert.equal(concurrent.status, "PENDING");
  assert.equal(concurrent.teacherApplication?.status, "PENDING");
  assert.equal(await prisma.teacherApplication.count(), 2);
  assert.equal((await login(request("/api/platform/auth/teacher-login", "POST", input))).status, 403);
  assert.equal((await query(request("/api/platform/auth/teacher-application", "POST", { ...input, password: "wrong" }))).status, 401);
  const deniedTeacher = await list(request("/api/platform/admin/teacher-applications", "GET", undefined, teacherToken));
  assert.equal(deniedTeacher.status, 403); assert.equal(deniedTeacher.headers.get("set-cookie"), null);
  assert.equal((await list(new Request("http://localhost/api/platform/admin/teacher-applications", { headers: { Cookie: `openpbl_student=${studentToken}` } }))).status, 401);
  const forgedAdmin = (await signTeacherToken({ role: "admin", teacherId: teacher.id, username: teacher.username, displayName: teacher.displayName, sessionVersion: teacher.sessionVersion })).token;
  assert.equal((await list(request("/api/platform/admin/teacher-applications", "GET", undefined, forgedAdmin))).status, 401);
  assert.equal((await list(request("/api/platform/admin/teacher-applications", "GET", undefined, adminToken))).status, 200);
  const context = { params: Promise.resolve({ applicationId: application.id }) };
  assert.equal((await review(request("/api/platform/admin/teacher-applications/id", "PATCH", { version: 1, decision: "REJECTED" }, adminToken), context)).status, 400);
  assert.equal((await review(request("/api/platform/admin/teacher-applications/id", "PATCH", { version: 1, decision: "REJECTED", reason: "请补全单位" }, adminToken), context)).status, 200);
  assert.equal((await login(request("/api/platform/auth/teacher-login", "POST", input))).status, 403);
  const queried = await query(request("/api/platform/auth/teacher-application", "POST", input));
  application = (await queried.json()).application;
  assert.equal(application.reason, "请补全单位"); assert.equal(application.history.length, 1);
  const submitted = await resubmit(request("/api/platform/auth/teacher-application", "PATCH", { ...input, version: 1, school: "已补全学校" }));
  assert.equal(submitted.status, 200); assert.equal(submitted.headers.get("set-cookie"), null);
  assert.equal((await review(request("/api/platform/admin/teacher-applications/id", "PATCH", { version: 1, decision: "APPROVED" }, adminToken), context)).status, 409);
  const decisions = await Promise.all([1, 2].map(() => review(request("/api/platform/admin/teacher-applications/id", "PATCH", { version: 2, decision: "APPROVED" }, adminToken), context)));
  assert.deepEqual(decisions.map(response => response.status).sort(), [200, 409]);
  const loggedIn = await login(request("/api/platform/auth/teacher-login", "POST", input));
  assert.equal(loggedIn.status, 200); assert.ok(loggedIn.headers.get("set-cookie"));
  assert.equal((await login(request("/api/platform/auth/teacher-login", "POST", { username: "existing", password }))).status, 200);
  const saved = await prisma.teacherApplication.findUniqueOrThrow({ where: { id: application.id }, include: { history: true } });
  assert.equal(saved.status, "APPROVED"); assert.equal(saved.version, 2); assert.equal(saved.history.length, 2);
  await verifyOrganizations(input, adminToken, teacherToken);
  const adminLogin = await login(request("/api/platform/auth/teacher-login", "POST", { username: "admin", password: initialAdminPassword }));
  assert.equal((await adminLogin.json()).user.role, "admin");
  const changed = await profile(request("/api/platform/auth/teacher-profile", "PATCH", { currentPassword: initialAdminPassword, newPassword: "replacement-password-123", confirmPassword: "replacement-password-123" }, adminToken));
  assert.equal(changed.status, 200); assert.equal((await changed.json()).user.role, "admin");
  assert.equal((await me(request("/api/auth/me", "GET", undefined, adminToken))).status, 401);
  const refreshedCookie = changed.headers.get("set-cookie")!.split(";")[0];
  const current = await me(new Request("http://localhost/api/auth/me", { headers: { Cookie: `${refreshedCookie}; openpbl_student=${studentToken}`, "X-OpenPBL-Role": "teacher" } }));
  assert.equal((await current.json()).user.role, "admin");
  console.log("PASS registration, no session replacement, duplicate account, rejected/resubmit history, stale/concurrent review, teacher/admin login and permissions");
}

async function verifyOrganizations(input: { password: string; confirmPassword: string; displayName: string; school: string; contact: string }, adminToken: string, legacyTeacherToken: string) {
  const base = "/api/platform/admin/organizations";
  const aiPath = "/api/teacher/organization-ai";
  const create = async (name: string) => {
    const response = await createOrganization(request(base, "POST", { name }, adminToken));
    assert.equal(response.status, 201);
    return (await response.json()).organization as { id: string; version: number };
  };
  assert.equal((await createOrganization(request(base, "POST", { name: "不可创建" }, legacyTeacherToken))).status, 403);
  const [one, two] = await Promise.all([create("组织甲"), create("组织乙")]);
  const change = (org: typeof one, payload: Record<string, unknown>) => updateOrganization(
    request(`${base}/${org.id}`, "PATCH", payload, adminToken), { params: Promise.resolve({ id: org.id }) },
  );
  const saveConfig = (org: typeof one, payload: Record<string, unknown>) => change(org, { ...payload, version: org.version });
  const saveVersioned = async (org: typeof one, payload: Record<string, unknown>) => {
    const response = await saveConfig(org, payload);
    assert.equal(response.status, 200);
    org.version++;
    return response.json();
  };

  const legacyKey = "legacy-random_join-key";
  await prisma.organization.update({ where: { id: one.id }, data: { joinKeyHash: createHash("sha256").update(legacyKey).digest("hex") } });
  const verify = (key: string) => checkOrganizationRegistration(one.id, key).then(Boolean);
  assert.equal(await verify(legacyKey), true);
  assert.deepEqual(await (await checkOrganization(one.id, legacyKey)).json(), { ok: true });
  assert.equal((await saveConfig(one, { action: "join-key", joinKey: "123-45" })).status, 400);
  const joinKey = "731954";
  assert.deepEqual(await saveVersioned(one, { action: "join-key", joinKey }), { ok: true });
  assert.equal(await verify(joinKey), true);
  assert.equal((await checkOrganization()).status, 400);
  assert.equal((await checkOrganization(two.id, joinKey)).status, 400);
  assert.equal((await checkOrganization(one.id, "incorrect")).status, 400);
  assert.deepEqual(await (await checkOrganization(one.id, joinKey)).json(), { ok: true });
  assert.deepEqual(await (await checkOrganization(two.id)).json(), { ok: true });
  await assert.rejects(verify(legacyKey));
  const previouslyVerified = await checkOrganizationRegistration(one.id, joinKey);
  const rotated = "TeachAlpha";
  await saveVersioned(one, { action: "join-key", joinKey: rotated });
  assert.match((await prisma.organization.findUniqueOrThrow({ where: { id: one.id } })).joinKeyHash!, /^\$argon2id\$/);
  await assert.rejects(prisma.$transaction(tx => confirmOrganizationRegistration(tx, one.id, previouslyVerified)),
    { code: "INVALID_ORGANIZATION_KEY" });
  const options = await (await registrationOptions()).json();
  assert.equal(options.organizations.length, 2);
  assert.equal(options.organizations.find((item: { id: string }) => item.id === one.id).acceptsJoinKey, true);
  assert.ok(!JSON.stringify(options).includes(rotated));
  const application = (username: string, organizationId?: string, key?: string) =>
    register(request(registerPath, "POST", { ...input, username, organizationId, joinKey: key }));
  assert.equal((await application("missing.organization")).status, 400);
  assert.equal((await application("wrong.organization", two.id, rotated)).status, 400);
  assert.equal((await application("retired.key", one.id, joinKey)).status, 400);
  assert.deepEqual(await (await checkUsername("retired.key")).json(), { available: true });
  const admitted = await application("organization.one", one.id, rotated);
  assert.equal(admitted.status, 201);
  assert.equal((await admitted.json()).application.status, "APPROVED");
  const pending = await application("organization.two", two.id);
  assert.equal(pending.status, 201);
  const pendingApplication = (await pending.json()).application;
  assert.equal(pendingApplication.status, "PENDING");
  const matching = await list(request(`/api/platform/admin/teacher-applications?organizationId=${two.id}`, "GET", undefined, adminToken));
  const scopedReview = await matching.json();
  assert.equal(scopedReview.organization.name, "组织乙");
  assert.deepEqual(scopedReview.applications.map((entry: { id: string }) => entry.id), [pendingApplication.id]);
  assert.equal((await review(request("/api/platform/admin/teacher-applications/id", "PATCH", { version: 1, decision: "APPROVED" }, adminToken),
    { params: Promise.resolve({ applicationId: pendingApplication.id }) })).status, 200);

  const resolveTeacher = async (username: string) => {
    const response = await login(request("/api/platform/auth/teacher-login", "POST", { username, password: input.password }));
    assert.equal(response.status, 200);
    return { id: (await response.json()).user.id as string, token: response.headers.get("set-cookie")!.split(";")[0].split("=")[1] };
  };
  const [teacherOne, teacherTwo] = await Promise.all([resolveTeacher("organization.one"), resolveTeacher("organization.two")]);
  const providers = (model: string, apiKey: string) => ({ action: "provider", section: "providers",
    provider: { providerId: "openai", model, apiKey, baseUrl: "", enabled: true } });
  await saveVersioned(one, providers("organization-one-model", "synthetic-organization-one"));
  await saveVersioned(two, providers("organization-two-model", "synthetic-organization-two"));
  assert.equal((await saveConfig({ ...one, version: one.version - 1 }, providers("stale-model", "stale-key"))).status, 409);
  const read = await readOrganization(request(`${base}/${one.id}`, "GET", undefined, adminToken), { params: Promise.resolve({ id: one.id }) });
  const organization = (await read.json()).organization;
  assert.equal(organization.teacherCount, 1);
  assert.equal(organization.teachers[0].teacherApplication.contact, input.contact);
  assert.equal(organization.providers.providers.hasApiKey, true);
  assert.ok(!JSON.stringify(organization).includes("synthetic-organization-one"));

  const teachers = [{ account: teacherOne, label: "one" }, { account: teacherTwo, label: "two" }];
  await Promise.all(teachers.map(async ({ account, label }) => {
    const capabilities = await providerCapabilities(request("/api/openmaic/server-providers", "GET", undefined, account.token));
    assert.equal(capabilities.status, 200);
    const publicConfig = await capabilities.json();
    assert.equal(publicConfig.providers.openai.defaultModel, `organization-${label}-model`);
    assert.ok(!JSON.stringify(publicConfig).includes("synthetic-organization"));
    await withTeacherOrganizationAi(account.id, async () => {
      const resolved = await resolveModel({ modelString: "deepseek:other", apiKey: "client-key", baseUrl: "https://example.test", stage: "scene-content" });
      assert.equal(resolved.modelString, `openai:organization-${label}-model`);
      assert.equal(resolved.apiKey, `synthetic-organization-${label}`);
      assert.notEqual(resolved.baseUrl, "https://example.test");
      assert.equal((await getActiveAiSettings()).model, `organization-${label}-model`);
    });
  }));
  const proxy = process.env.OPENPBL_DEEPSEEK_PROXY;
  try {
    process.env.OPENPBL_DEEPSEEK_PROXY = "http://127.0.0.1:9999";
    const provider = { providerId: "deepseek", model: "deepseek-test", apiKey: "synthetic-deepseek-key", baseUrl: "", enabled: true };
    await saveVersioned(two, { action: "provider", section: "providers", provider });
    assert.equal(await withTeacherOrganizationAi(teacherTwo.id, async () => (await getActiveAiSettings()).proxy), process.env.OPENPBL_DEEPSEEK_PROXY);
    await saveVersioned(two, { action: "provider", section: "providers", provider: { ...provider, baseUrl: "https://1.1.1.1/v1" } });
    assert.equal(await withTeacherOrganizationAi(teacherTwo.id, async () => (await getActiveAiSettings()).proxy), undefined);
  } finally {
    if (proxy === undefined) delete process.env.OPENPBL_DEEPSEEK_PROXY;
    else process.env.OPENPBL_DEEPSEEK_PROXY = proxy;
  }
  const wrongRole = request("/api/teacher/organization-ai", "GET", undefined, teacherOne.token);
  wrongRole.headers.set("X-OpenPBL-Role", "student");
  assert.equal((await providerCapabilities(wrongRole)).status, 401);

  await saveVersioned(one, { action: "provider", section: "tts", provider: {
    providerId: "minimax-tts", model: "speech-2.8-hd", voice: "female-yujie", enabled: true, baseUrl: "", apiKey: "synthetic-tts-key",
  } });
  assert.equal((await saveSpeech(request(aiPath, "PATCH", { speed: 1.2 }, teacherOne.token))).status, 403);
  const initialSpeechScope = { ...one };
  await saveVersioned(one, { action: "speech", permissions: { voice: false, speed: true, pitch: true } });
  assert.equal((await saveSpeech(request(aiPath, "PATCH", { speed: 1.2, organization: initialSpeechScope }, teacherOne.token))).status, 409);
  assert.equal((await saveSpeech(request(aiPath, "PATCH", { speed: 1.2, pitch: 2, apiKey: "client-key" }, teacherOne.token))).status, 400);
  const saves = await Promise.all([{ speed: 1.2 }, { pitch: 2 }].map((preferences) =>
    saveSpeech(request(aiPath, "PATCH", { ...preferences, organization: one }, teacherOne.token))));
  assert.deepEqual(saves.map((response) => response.status), [200, 200]);
  const speech = await withTeacherOrganizationAi(teacherOne.id, () => resolveExplanationTtsConfig());
  assert.equal(speech?.modelId, "speech-2.8-hd");
  assert.equal(speech?.speed, 1.2);
  assert.equal(speech?.pitch, 2);
  const minimaxEnabled = process.env.TTS_MINIMAX_ENABLED;
  try {
    process.env.TTS_MINIMAX_ENABLED = "false";
    clearServerProviderConfigCache();
    const blocked = await managedSettings(request(aiPath, "GET", undefined, teacherOne.token));
    assert.equal((await blocked.json()).settings.providers.tts, undefined);
    const adminView = await readOrganization(request(`${base}/${one.id}`, "GET", undefined, adminToken), { params: Promise.resolve({ id: one.id }) });
    assert.equal((await adminView.json()).organization.providers.tts.platformDisabled, true);
    assert.equal((await saveSpeech(request(aiPath, "PATCH", { speed: 1.3, organization: one }, teacherOne.token))).status, 403);
    assert.equal(await withTeacherOrganizationAi(teacherOne.id, () => withOrganizationMediaPermissions({ enableTTS: true }).enableTTS), false);
  } finally {
    if (minimaxEnabled === undefined) delete process.env.TTS_MINIMAX_ENABLED;
    else process.env.TTS_MINIMAX_ENABLED = minimaxEnabled;
    clearServerProviderConfigCache();
  }
  assert.equal((await change(one, { action: "move-teacher", teacherId: teacherOne.id, targetId: two.id })).status, 200);
  assert.equal((await (await managedSettings(request(aiPath, "GET", undefined, teacherOne.token))).json()).settings.organization.id, two.id);
  assert.equal((await change(two, { action: "teacher-status", teacherId: teacherOne.id, status: "DISABLED" })).status, 200);
  assert.equal((await managedSettings(request(aiPath, "GET", undefined, teacherOne.token))).status, 401);
  const cohort = Array.from({ length: 20 }, (_, i) => `cohort.teacher.${i}`);
  await Promise.all(cohort.map(async username => {
    const registered = await application(username, one.id, rotated);
    assert.equal(registered.status, 201);
    assert.equal((await registered.json()).application.status, "APPROVED");
  }));
  const readers = await Promise.all(cohort.map(resolveTeacher));
  assert.equal(new Set(readers.map(reader => reader.id)).size, 20);
  console.log("PASS 20 concurrent teacher registrations and logins from the same client address");
  await saveVersioned(one, { action: "join-key", joinKey: null });
  assert.equal((await (await checkOrganization(one.id, rotated)).json()).code, "ORGANIZATION_KEY_DISABLED");
  assert.deepEqual(await (await checkOrganization(one.id)).json(), { ok: true });
  const afterDisable = await application("closed.key", one.id, rotated);
  assert.equal((await afterDisable.json()).code, "ORGANIZATION_KEY_DISABLED");
  await verifyProviderTransfer(one, adminToken, legacyTeacherToken);
  console.log("PASS organization registration, manual keys, configuration transfer, review, member permissions and concurrent speech preferences");
}

async function verifyProviderTransfer(organization: { id: string; version: number }, adminToken: string, teacherToken: string) {
  const platform = (body: unknown) => platformTransfer(request("/api/openmaic/provider-config/transfer", "POST", body, adminToken));
  const org = (body: unknown, token = adminToken) => organizationTransfer(
    request(`/api/platform/admin/organizations/${organization.id}/ai-config`, "POST", body, token),
    { params: Promise.resolve({ id: organization.id }) },
  );
  const sample: AiConfigTransfer = {
    format: "coteach-ai-provider-config", version: 1, exportedAt: new Date().toISOString(),
    providers: [
      { section: "providers", providerId: "openai", entry: { apiKey: "synthetic-fallback", defaultModel: "fallback-model", priority: 10 } },
      { section: "providers", providerId: "deepseek", entry: { apiKey: "synthetic-transfer", defaultModel: "priority-model", priority: 0 } },
    ],
  };
  assert.equal((await platform({ action: "import", configuration: sample })).status, 200);
  const source = AiConfigTransferSchema.parse(await (await platform({ action: "export" })).json());
  assert.equal((await org({ action: "export" }, teacherToken)).status, 403);
  const importBody = { action: "import", version: organization.version, configuration: source };
  assert.equal((await org(importBody, teacherToken)).status, 403);

  const invalid: AiConfigTransfer = { ...source, providers: [...source.providers,
    { section: "tts", providerId: "azure-tts", entry: { apiKey: "", defaultModel: "speech", enabled: true } },
  ] };
  const failed = await org({ ...importBody, configuration: invalid });
  assert.equal(failed.status, 400);
  assert.ok(!(await failed.text()).includes("synthetic-transfer"));

  const imported = await org(importBody);
  assert.equal(imported.status, 200);
  assert.equal((await imported.json()).imported, 1);
  assert.equal((await org(importBody)).status, 409);
  const exported = await org({ action: "export" });
  assert.equal(exported.headers.get("Cache-Control"), "private, no-store");
  const output = AiConfigTransferSchema.parse(await exported.json());
  const llm = output.providers.find((item) => item.section === "providers");
  assert.equal(llm?.providerId, "deepseek");
  assert.equal(llm?.entry.defaultModel, "priority-model");
  assert.equal(llm?.entry.apiKey, "synthetic-transfer");
  assert.ok(output.providers.some((item) => item.section === "tts"));
  assert.equal((await platform({ action: "import", configuration: output })).status, 200);
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  await Promise.all([prisma.$disconnect(), closeRedisClient()]);
});
