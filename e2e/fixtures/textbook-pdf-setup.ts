/** Disposable local PDF browser fixtures. Never reads production teaching data. */
import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { createCanvas } from '@napi-rs/canvas';
import { SignJWT } from 'jose';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const fixtureKinds = ['text', 'scan', 'mixed'] as const;
type FixtureKind = typeof fixtureKinds[number];
type FixtureBook = { kind: FixtureKind; textbookId: string; revisionId: string };
type SetupConfig = { baseURL: URL; databaseUrl: string; secret: string; outputPath: string };

function readConfig(): SetupConfig {
  const rawBase = process.env.OPENPBL_RESOURCE_E2E_BASE_URL;
  const databaseUrl = process.env.DATABASE_URL;
  const secret = process.env.JWT_SECRET;
  const output = process.env.OPENPBL_TEXTBOOK_PDF_FIXTURE;
  if (!rawBase || !databaseUrl || !secret || !output) throw new Error('Set OPENPBL_RESOURCE_E2E_BASE_URL, DATABASE_URL, JWT_SECRET and OPENPBL_TEXTBOOK_PDF_FIXTURE explicitly.');
  const baseURL = new URL(rawBase);
  if (!['http:', 'https:'].includes(baseURL.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(baseURL.hostname) || baseURL.username || baseURL.password || baseURL.pathname !== '/' || baseURL.search || baseURL.hash) throw new Error('The PDF acceptance server must be an explicit loopback origin.');
  const database = new URL(databaseUrl);
  if (!['postgres:', 'postgresql:'].includes(database.protocol) || database.pathname !== '/textbook_pdf_validation') throw new Error('DATABASE_URL must select the disposable textbook_pdf_validation database.');
  if (secret.length < 32) throw new Error('JWT_SECRET must contain at least 32 characters and match the acceptance server.');
  const outputPath = path.resolve(output);
  for (const candidate of [outputPath, ...fixtureKinds.map((kind) => path.join(path.dirname(outputPath), `${kind}.pdf`))]) {
    try { execFileSync('git', ['check-ignore', '-q', '--', candidate], { cwd: repoRoot, stdio: 'ignore' }); }
    catch { throw new Error('Write generated PDF fixtures and credentials beneath a Git-ignored directory such as .openpbl-runtime/textbook-pdf.'); }
  }
  return { baseURL, databaseUrl, secret, outputPath };
}

async function generatePdf(kind: FixtureKind, runId: string): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Synthetic PDF ${kind} ${runId}`);
  pdf.setAuthor('CoTeach browser regression fixture generator');
  if (kind !== 'scan') {
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const page = pdf.addPage([600, 800]);
    page.drawText('1 Introduction', { x: 52, y: 735, size: 22, font });
    const paragraphs = [
      'This is synthetic textbook material for browser regression.',
      'The exact measured value is 42. Do not reverse this condition.',
      'A reliable citation preserves the complete original statement.',
      'Teachers can inspect the corresponding original PDF region.',
    ];
    for (const [index, text] of paragraphs.entries()) page.drawText(text, { x: 52, y: 685 - index * 28, size: 12, font });
    page.drawText('1.1 Reading source evidence', { x: 52, y: 530, size: 17, font });
    page.drawText('Numbers and negative conditions must survive extraction.', { x: 52, y: 490, size: 12, font });
  }
  if (kind !== 'text') {
    const canvas = createCanvas(1200, 1600);
    const context = canvas.getContext('2d');
    context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = '#111827'; context.font = 'bold 44px sans-serif';
    context.fillText('2 Scanned source material', 90, 140);
    context.font = '28px sans-serif';
    const lines = [
      'Synthetic image page. No real textbook or classroom data.',
      'The correct result is 25, not 15.',
      'The limit applies only while condition A is satisfied.',
      'Formula: x = 5 * 5 = 25',
      'Figure 1. Compare the two measured values below.',
    ];
    for (const [index, text] of lines.entries()) context.fillText(text, 90, 240 + index * 85);
    context.lineWidth = 3; context.strokeStyle = '#374151';
    for (let row = 0; row <= 3; row++) { context.beginPath(); context.moveTo(90, 780 + row * 95); context.lineTo(1100, 780 + row * 95); context.stroke(); }
    for (const x of [90, 580, 1100]) { context.beginPath(); context.moveTo(x, 780); context.lineTo(x, 1065); context.stroke(); }
    for (const [index, row] of [['Sample', 'Result'], ['A', '25'], ['B', '15']].entries()) {
      context.fillText(row[0], 115, 840 + index * 95); context.fillText(row[1], 605, 840 + index * 95);
    }
    const image = await pdf.embedPng(canvas.toBuffer('image/png'));
    pdf.addPage([600, 800]).drawImage(image, { x: 0, y: 0, width: 600, height: 800 });
  }
  return Buffer.from(await pdf.save());
}

async function uploadAndWait(config: SetupConfig, token: string, kind: FixtureKind, bytes: Buffer): Promise<FixtureBook> {
  const headers = { Cookie: `openpbl_teacher=${token}`, Origin: config.baseURL.origin };
  const form = new FormData();
  form.set('file', new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }), `${kind}.pdf`);
  const response = await fetch(new URL('/api/textbooks', config.baseURL), { method: 'POST', headers, body: form, signal: AbortSignal.timeout(30_000), redirect: 'error' });
  if (!response.ok) throw new Error(`${kind} upload failed (HTTP ${response.status}): ${(await response.text()).slice(0, 500)}`);
  const uploaded = await response.json() as { textbook?: { id?: string }; revision?: { id?: string } };
  if (!uploaded.textbook?.id || !uploaded.revision?.id) throw new Error(`${kind} upload response omitted textbook/revision IDs.`);
  const book = { kind, textbookId: uploaded.textbook.id, revisionId: uploaded.revision.id };
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const detail = await fetch(new URL(`/api/textbooks/${encodeURIComponent(book.textbookId)}?revisionId=${encodeURIComponent(book.revisionId)}`, config.baseURL), { headers, signal: AbortSignal.timeout(15_000), redirect: 'error' });
    if (!detail.ok) throw new Error(`${kind} detail failed (HTTP ${detail.status}).`);
    const data = await detail.json() as { sourceBlocks?: unknown[]; revision?: { status?: string; error?: string | null } };
    if (data.sourceBlocks?.length) return book;
    if (data.revision?.status === 'FAILED') throw new Error(`${kind} ingestion failed: ${data.revision.error || 'no usable source blocks'}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${kind} ingestion did not persist source blocks within 120 seconds.`);
}

async function main() {
  const config = readConfig();
  const runId = randomUUID();
  await mkdir(path.dirname(config.outputPath), { recursive: true, mode: 0o700 });
  const generated = new Map<FixtureKind, Buffer>();
  for (const kind of fixtureKinds) {
    const bytes = await generatePdf(kind, runId);
    generated.set(kind, bytes);
    await writeFile(path.join(path.dirname(config.outputPath), `${kind}.pdf`), bytes, { mode: 0o600 });
  }
  if (process.argv.includes('--generate-only')) {
    console.log('Generated synthetic text.pdf, scan.pdf and mixed.pdf; no database or HTTP writes.');
    return;
  }
  const prisma = new PrismaClient({ datasources: { db: { url: config.databaseUrl } } });
  try {
    const username = `pdf-fixture-${runId}`;
    const teacher = await prisma.user.create({ data: { username, usernameKey: username.toLowerCase(), displayName: 'PDF 教材回归教师', passwordHash: `fixture-login-disabled:${randomBytes(32).toString('hex')}`, role: 'TEACHER', status: 'ACTIVE', sessionVersion: 1 } });
    const token = await new SignJWT({ role: 'teacher', sv: teacher.sessionVersion, username: teacher.username, displayName: teacher.displayName })
      .setProtectedHeader({ alg: 'HS256' }).setSubject(teacher.id).setIssuer('openpbl').setAudience('openpbl-app').setIssuedAt().setExpirationTime('4h').sign(new TextEncoder().encode(config.secret));
    const books: FixtureBook[] = [];
    for (const kind of ['text', 'mixed'] as const) {
      books.push(await uploadAndWait(config, token, kind, generated.get(kind)!));
      console.log(`Prepared ${kind} textbook with persisted source blocks.`);
    }
    await writeFile(config.outputPath, `${JSON.stringify({ token, books, databaseUrl: config.databaseUrl }, null, 2)}\n`, { mode: 0o600 });
    await chmod(config.outputPath, 0o600);
    console.log('PDF browser fixture is ready; the authentication token is stored only in the ignored fixture file.');
  } finally { await prisma.$disconnect(); }
}

main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : 'PDF fixture preparation failed.'); process.exitCode = 1; });
