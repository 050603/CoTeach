import { prisma } from "../src/lib/db/client";
import { hashInitialAdministratorPassword } from "../src/lib/auth/password";

async function main() {
  const username = "admin";
  const existing = await prisma.user.findUnique({ where: { usernameKey: username } });
  if (existing?.role.toUpperCase() === "ADMIN") {
    if (existing.status.toUpperCase() !== "ACTIVE") throw new Error("Existing administrator is disabled; initialization will not reactivate it.");
    console.log("Administrator already exists; password and identity preserved.");
    return;
  }
  const password = process.env.OPENPBL_INITIAL_ADMIN_PASSWORD;
  if (!password || password.length < 8 || password.length > 256) throw new Error("Set OPENPBL_INITIAL_ADMIN_PASSWORD (8 to 256 characters) for administrator initialization.");
  const passwordHash = await hashInitialAdministratorPassword(password);
  const data = { role: "ADMIN", status: "ACTIVE", passwordHash, displayName: "管理员" };
  if (existing) {
    const result = await prisma.user.updateMany({ where: { id: existing.id, role: existing.role, sessionVersion: existing.sessionVersion }, data: { ...data, sessionVersion: { increment: 1 } } });
    if (result.count !== 1) {
      const current = await prisma.user.findUnique({ where: { id: existing.id } });
      if (current?.role.toUpperCase() === "ADMIN" && current.status.toUpperCase() === "ACTIVE") { console.log("Administrator was initialized concurrently; password preserved."); return; }
      throw new Error("Account changed during initialization; no password was overwritten.");
    }
  } else {
    try { await prisma.user.create({ data: { ...data, username, usernameKey: username } }); }
    catch (error) {
      if (!error || typeof error !== "object" || !("code" in error) || error.code !== "P2002") throw error;
      const current = await prisma.user.findUnique({ where: { usernameKey: username } });
      if (current?.role.toUpperCase() !== "ADMIN" || current.status.toUpperCase() !== "ACTIVE") throw error;
      console.log("Administrator was created concurrently; password preserved.");
      return;
    }
  }
  const admin = await prisma.user.findUniqueOrThrow({ where: { usernameKey: username } });
  console.log(`Administrator initialized: ${admin.username} (${admin.id}).`);
}
main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
