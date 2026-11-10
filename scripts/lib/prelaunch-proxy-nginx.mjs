import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { connect as connectHttp2 } from 'node:http2';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { startPrelaunchProxy } from './prelaunch-proxy.mjs';

const execute = promisify(execFile);
const image = 'nginx:1.28.0-alpine';
const run = (bin, args) => execute(bin, args, { timeout: 30_000, maxBuffer: 2 * 1024 * 1024 });

/** Browser -> one shared TLS/TCP downlink -> real Nginx TLS/HTTP2/gzip and
 * campus-IP policies -> disposable Next application. The optional diagnostic
 * hop is a separate experiment and is never silently added to capacity runs.
 * Uses the production template with only loopback ports/host/certificate paths
 * adapted. No production service, image pull, firewall or OS shaping changes.
 */
export async function startPrelaunchNginxProxy({ root, directory, output, port, appPort, websocketPort,
  nginxPort = 3194, diagnosticPort = 3196, redirectPort = 3192, monitorPort = 3193, networkProfile, tracePath, diagnosticHop = false }) {
  assert.equal(new Set([port, appPort, websocketPort, nginxPort, diagnosticPort, redirectPort, monitorPort]).size, 7, 'Isolated ingress ports must differ');
  await run('docker', ['image', 'inspect', image]);
  await mkdir(directory, { recursive: true });
  const template = await readFile(path.join(root, 'deploy/nginx/openpbl.conf.template'), 'utf8');
  const substitutions = { OPENPBL_UPSTREAM_HOST: '127.0.0.1', PUBLIC_HOST: 'localhost', NGINX_INTERNAL_LISTEN: `127.0.0.1:${monitorPort}`,
    LOAD_TEST_CLIENT_IP: '127.0.0.1', OPENPBL_WEBSOCKET_MAX_CONNECTIONS_PER_IP: '1000' };
  let rendered = template.replace(/\$\{([A-Z_]+)\}/g, (_match, key) => { assert.ok(key in substitutions, `Missing isolated Nginx setting ${key}`); return substitutions[key]; });
  rendered = rendered.replaceAll('server 127.0.0.1:3000;', `server 127.0.0.1:${diagnosticHop ? diagnosticPort : appPort};`)
    .replaceAll('server 127.0.0.1:3001;', `server 127.0.0.1:${diagnosticHop ? diagnosticPort : websocketPort};`)
    .replace('listen 80;', `listen 127.0.0.1:${redirectPort};`)
    .replace(/listen 443 ssl( reuseport)?;/, (_match, reuseport = '') => `listen 127.0.0.1:${nginxPort} ssl${reuseport};`)
    .replaceAll('/etc/letsencrypt/live/localhost/fullchain.pem', '/tmp/openpbl-ingress/cert.pem')
    .replaceAll('/etc/letsencrypt/live/localhost/privkey.pem', '/tmp/openpbl-ingress/key.pem')
    // The loopback URL has a non-default port; the deployed :443 URL does not.
    .replaceAll('proxy_set_header Host $host;', 'proxy_set_header Host $http_host;');
  for (const match of rendered.matchAll(/^\s*listen\s+([^;]+);/gm)) {
    assert.match(match[1], /^127\.0\.0\.1:\d+(?:\s|$)/, 'Isolated Nginx must bind only explicit loopback ports');
  }
  const configuration = `worker_processes auto;\npid /tmp/openpbl-ingress.pid;\nerror_log stderr warn;\nevents { worker_connections 1024; }\nhttp { access_log off;\n${rendered}\n}\n`;
  await writeFile(path.join(directory, 'nginx.conf'), configuration, { mode: 0o600 });
  await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(directory, 'key.pem'),
    '-out', path.join(directory, 'cert.pem'), '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost']);
  const name = `openpbl-ingress-${randomUUID()}`; let inner; let outer; let created = false; let closePromise;
  const close = () => closePromise ??= (async () => {
    const closed = await Promise.allSettled([outer?.close(), inner?.close()]);
    if (created) {
      const logs = await run('docker', ['logs', name]).catch(() => ({ stdout: '', stderr: '' }));
      await writeFile(path.join(output, 'isolated-nginx.log'), `${logs.stdout}${logs.stderr}`, { mode: 0o600 });
      await run('docker', ['rm', '--force', name]);
    }
    const failure = closed.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  })();
  try {
    if (diagnosticHop) inner = await startPrelaunchProxy({ port: diagnosticPort, appPort, websocketPort, tracePath });
    await run('docker', ['create', '--name', name, '--network', 'host', '--volume', `${directory}:/tmp/openpbl-ingress:ro`,
      '--entrypoint', 'nginx', image, '-c', '/tmp/openpbl-ingress/nginx.conf', '-g', 'daemon off;']); created = true;
    await run('docker', ['start', name]);
    let ready = false;
    for (let i = 0; i < 100; i++) {
      const session = connectHttp2(`https://127.0.0.1:${nginxPort}`, { rejectUnauthorized: false });
      try {
        await new Promise((resolve, reject) => { session.once('connect', resolve); session.once('error', reject); session.setTimeout(1000, () => reject(new Error('Nginx TLS handshake timeout'))); });
        assert.equal(session.alpnProtocol, 'h2'); ready = true; break;
      } catch { await delay(100); }
      finally { session.destroy(); }
    }
    assert.ok(ready, 'Real isolated Nginx TLS/HTTP2 did not start');
    outer = await startPrelaunchProxy({ port, appPort: nginxPort, websocketPort, transport: 'tls-tcp', networkProfile });
    const evidence = { image, productionTemplate: 'deploy/nginx/openpbl.conf.template', templateSha256: createHash('sha256').update(template).digest('hex'),
      configurationSha256: createHash('sha256').update(configuration).digest('hex'), tls: true, alpn: 'h2', compression: 'production-template-gzip',
      linkAccounting: 'Global encrypted TLS wire bytes, including HTTP2 headers and records',
      adaptations: ['Loopback ports and certificate', 'Host preserves non-default loopback port', 'TLS certificate trusted only by disposable browser contexts'],
      container: name, driverPid: process.pid, diagnosticHop, diagnosticProxyPid: inner?.pid ?? null, linkProxyPid: outer.pid };
    await writeFile(path.join(output, 'isolated-nginx-ingress.json'), JSON.stringify(evidence, null, 2), { mode: 0o600 });
    return { port, pid: outer.pid, close, evidence,
      setNetworkBlocked: value => outer.setNetworkBlocked(value),
      networkSnapshot: async () => ({ ...await outer.networkSnapshot(), ingress: evidence }),
      disconnectWebSockets: () => inner ? inner.disconnectWebSockets() : Promise.reject(new Error('WS-only fault requires the explicit diagnostic-hop variant')),
      setWebSocketsBlocked: value => inner ? inner.setWebSocketsBlocked(value) : Promise.reject(new Error('WS-only fault requires the explicit diagnostic-hop variant')) };
  } catch (error) { await close(); throw error; }
}
