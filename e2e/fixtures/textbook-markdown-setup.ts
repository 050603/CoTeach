/** Authentication fixture for the disposable Markdown textbook acceptance database. */
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { SignJWT } from "jose";

async function main() {
  const base = process.env.OPENPBL_RESOURCE_E2E_BASE_URL;
  const databaseUrl = process.env.DATABASE_URL;
  const secret = process.env.JWT_SECRET;
  const output = process.env.OPENPBL_TEXTBOOK_MARKDOWN_FIXTURE;
  if (!base || !databaseUrl || !secret || secret.length < 43 || !output) throw new Error("Set the loopback server URL, disposable DATABASE_URL, matching JWT_SECRET (43+ chars) and OPENPBL_TEXTBOOK_MARKDOWN_FIXTURE explicitly.");
  const server = new URL(base);
  if (!["http:", "https:"].includes(server.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(server.hostname) || server.username || server.password || server.pathname !== "/" || server.search || server.hash) throw new Error("The Markdown acceptance server must be an explicit loopback origin.");
  const database = new URL(databaseUrl);
  if (!["postgres:", "postgresql:"].includes(database.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(database.hostname) || database.pathname !== "/textbook_markdown_validation") throw new Error("Use the local disposable textbook_markdown_validation database.");
  const outputPath = path.resolve(output);
  try { execFileSync("git", ["check-ignore", "-q", "--", outputPath], { stdio: "ignore" }); }
  catch { throw new Error("Store the authentication fixture in an ignored directory such as .openpbl-runtime/textbook-markdown."); }
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  try {
    const username = `markdown-fixture-${randomUUID()}`;
    const teacher = await prisma.user.create({ data: {
      username, usernameKey: username, displayName: "Markdown 教材回归教师",
      passwordHash: `fixture-login-disabled:${randomBytes(32).toString("hex")}`, role: "TEACHER", status: "ACTIVE", sessionVersion: 1,
    } });
    const token = await new SignJWT({ role: "teacher", sv: teacher.sessionVersion, username, displayName: teacher.displayName })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" }).setSubject(teacher.id).setIssuer("openpbl").setAudience("openpbl-app")
      .setIssuedAt().setExpirationTime("4h").sign(new TextEncoder().encode(secret));
    await mkdir(path.dirname(outputPath), { recursive: true, mode: 0o700 });
    await writeFile(outputPath, JSON.stringify({ token, databaseUrl }), { mode: 0o600 });
    console.log("Markdown browser fixture is ready; authentication remains in the ignored fixture file.");
  } finally { await prisma.$disconnect(); }
}

main().catch(() => { console.error("Markdown fixture setup failed. Check the isolated database, migrations and required environment variables."); process.exitCode = 1; });
