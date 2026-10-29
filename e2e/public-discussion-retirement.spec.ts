import { expect, test } from '@playwright/test';
import { SignJWT } from 'jose';
import { readFileSync } from 'node:fs';
import { nativeLearningFixture } from './fixtures/native-learning';

const baseURL = process.env.OPENPBL_RESOURCE_E2E_BASE_URL || 'http://127.0.0.1:3000';
if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseURL).hostname)) {
  throw new Error('Public discussion retirement fixtures require a local acceptance service.');
}
test.use({ baseURL, serviceWorkers: 'block' });

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 720 }]) {
  test(`student knowledge learning stays available without public discussion requests or overlays ${viewport.width}x${viewport.height}`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    const fixture = nativeLearningFixture();
    fixture.setMode('quiz');
    const secret = readFileSync(process.env.OPENPBL_E2E_JWT_SECRET_FILE || 'deploy/secrets/jwt_secret.txt', 'utf8').trim();
    const studentId = 'native-brand-student';
    const token = await new SignJWT({ role: 'student', sv: 1, userId: studentId, studentName: '原生缩放验收' })
      .setProtectedHeader({ alg: 'HS256' }).setSubject(studentId).setIssuer('openpbl')
      .setAudience('openpbl-app').setIssuedAt().setExpirationTime('1h')
      .sign(new TextEncoder().encode(secret));
    await page.context().addCookies([{ name: 'openpbl_student', value: token, url: baseURL }]);
    const pageErrors: string[] = [];
    const discussionRequests: string[] = [];
    const unexpected: string[] = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    page.on('request', request => {
      if (new URL(request.url()).pathname.includes('/public-discussion')) discussionRequests.push(request.url());
    });
    await page.routeWebSocket(/.*/, socket => {
      if (new URL(socket.url()).pathname.startsWith('/_next/')) { socket.connectToServer(); return; }
      socket.onMessage(message => {
        const payload = JSON.parse(String(message)) as { type?: string; courseId?: string };
        if (payload.type === 'subscribe') socket.send(JSON.stringify({ type: 'subscribed', courseId: payload.courseId }));
      });
    });
    // Every API response is synthetic; retired endpoints deliberately have no fixture response.
    await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      const path = url.pathname;
      const method = request.method();
      const json = (value: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
      if (url.origin !== new URL(baseURL).origin) {
        unexpected.push(`External ${request.url()}`);
        return route.abort();
      }
      if (!path.startsWith('/api/') && ['GET', 'HEAD'].includes(method)) return route.continue();
      if (method === 'GET' && path === '/api/auth/me') return json({ user: { id: studentId, role: 'student', name: '原生缩放验收', displayName: '原生缩放验收' } });
      const body = ['GET', 'HEAD'].includes(method) ? {} : request.postDataJSON() ?? {};
      const response = fixture.response(path, method, body);
      if (response) return json(response.body, response.status);
      unexpected.push(`${method} ${path}`);
      return json({ error: 'Fixture endpoint missing' }, 404);
    });

    await page.goto(`/student/classroom/${fixture.id}`);
    await expect(page.getByText(fixture.question.analysis, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '助教讲解', exact: true })).toBeEnabled();
    await expect(page.getByRole('dialog', { name: '回答课堂提问', includeHidden: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /公开讨论/ })).toHaveCount(0);
    await page.clock.install();
    await page.clock.fastForward(30_000);
    await expect(page.getByText(fixture.question.analysis, { exact: true })).toBeVisible();
    await expect(page.getByRole('dialog', { name: '回答课堂提问', includeHidden: true })).toHaveCount(0);
    expect(discussionRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(unexpected).toEqual([]);
    await page.screenshot({ path: info.outputPath('knowledge-learning-without-public-discussion.png') });
  });
}
