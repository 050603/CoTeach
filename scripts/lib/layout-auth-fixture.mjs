import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SignJWT } from 'jose';
import { require as requireTypeScript } from 'tsx/cjs/api';

const { authCookieName, authTokenAudience, isSecureCookieDeployment } =
  requireTypeScript('../../src/lib/auth/deployment.ts', import.meta.url);

// Match the target's OPENPBL_DEPLOYMENT_ID, NODE_ENV and PUBLIC_BASE_URL in
// the audit environment. LAYOUT_BASE_URL still points at the loopback server.
export async function layoutAuthCookies(baseURL) {
  const scope = new URL('/', baseURL);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(scope.hostname)) throw new Error('Layout fixtures require a local instance');
  // Playwright derives Secure from the cookie URL. A __Host- cookie needs
  // HTTPS scope even when the local Chromium test navigates over loopback HTTP.
  if (isSecureCookieDeployment()) scope.protocol = 'https:';
  const secret = process.env.LAYOUT_JWT_SECRET || readFileSync(process.env.LAYOUT_JWT_SECRET_FILE || 'deploy/secrets/jwt_secret.txt', 'utf8').trim();
  const key = new TextEncoder().encode(secret);
  return Promise.all(['teacher', 'student'].map(async role => ({
    name: authCookieName(role), url: scope.href, httpOnly: true, sameSite: 'Lax',
    value: await new SignJWT({ role, sv: 1, username: 'layout', displayName: '布局测试', userId: `layout-${role}`, studentName: '布局测试' })
      .setProtectedHeader({ alg: 'HS256' }).setSubject(`layout-${role}`).setIssuer('openpbl')
      .setAudience(authTokenAudience()).setExpirationTime('1h').sign(key),
  })));
}

// A failed Playwright trace contains request headers. Keep the diagnostic
// archive, but only publish it after removing the two fixture token values.
export async function stopLayoutTrace(context, destination, cookies) {
  if (!destination) return context.tracing.stop();
  const { default: JSZip } = await import('jszip');
  const temporary = await mkdtemp(path.join(tmpdir(), 'openpbl-layout-trace-'));
  try {
    const raw = path.join(temporary, 'trace.zip');
    await context.tracing.stop({ path: raw });
    const archive = await JSZip.loadAsync(await readFile(raw));
    for (const entry of Object.values(archive.files)) {
      if (entry.dir) continue;
      const bytes = await entry.async('nodebuffer');
      let changed = false;
      for (const { value } of cookies) {
        if (!value) continue;
        for (let offset = bytes.indexOf(value); offset >= 0; offset = bytes.indexOf(value, offset + value.length)) {
          bytes.fill(42, offset, offset + value.length);
          changed = true;
        }
      }
      if (changed) archive.file(entry.name, bytes, { date: entry.date });
    }
    await writeFile(destination, await archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), { mode: 0o600 });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
