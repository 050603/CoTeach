import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const COMMAND_TIMEOUT = 30_000;
const docker = (args, options = {}) => run('docker', args, { timeout: COMMAND_TIMEOUT, ...options });
const root = fileURLToPath(new URL('../../', import.meta.url));
const image = 'nginx:1.28.0-alpine';
const campus = 'campus.coteach.cn';
const apex = 'coteach.cn';
const independent = 'independent.example.test';
const mountedDirectory = '/tmp/openpbl-domain-test';
const resources = ['/', '/api/courses', '/api/health/live',
  '/_next/static/chunks/fixture.js', '/vendor/fixture.mjs', '/_next/image?url=fixture',
  '/api/openmaic/classroom-media/fixture/audio/fixture.wav',
  '/api/uploads/11111111-1111-1111-1111-111111111111', '/ws'];

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function unusedPort() {
  const server = createServer();
  const port = await listen(server);
  await new Promise(resolve => server.close(resolve));
  return port;
}

function get(port, resource, { tls = false, host = campus, servername = host, websocket = false } = {}) {
  return new Promise((resolve, reject) => {
    const outgoing = (tls ? httpsRequest : httpRequest)({ hostname: '127.0.0.1', port,
      path: resource, agent: false, ...(tls ? { servername, rejectUnauthorized: false } : {}),
      headers: { Host: host, 'X-Forwarded-Host': 'forged.example.test',
        'X-Forwarded-Proto': 'https://forged.example.test',
        ...(websocket ? { Upgrade: 'websocket', Connection: 'Upgrade',
          'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' } : {}) },
    }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; });
      response.once('end', () => resolve({ status: response.statusCode, headers: response.headers, body }));
      response.once('error', reject);
    });
    outgoing.once('upgrade', (response, socket) => {
      socket.destroy();
      resolve({ status: response.statusCode, headers: response.headers, body: '' });
    });
    outgoing.setTimeout(5000, () => outgoing.destroy(new Error('Isolated Nginx request timed out')));
    outgoing.once('error', reject);
    outgoing.end();
  });
}

async function removeFixture(name) {
  const deadline = Date.now() + COMMAND_TIMEOUT;
  for (;;) {
    try { await docker(['rm', '--force', name]); return; }
    catch (error) {
      if (/No such container/i.test(error.stderr ?? '')) return;
      if (Date.now() >= deadline) throw error;
      await delay(250);
    }
  }
}

async function startGateway(t, directory, templateName, upstreamPort) {
  const [httpPort, httpsPort, monitorPort] = await Promise.all([unusedPort(), unusedPort(), unusedPort()]);
  const name = `openpbl-domain-test-${randomUUID()}`;
  t.after(() => removeFixture(name));
  const variables = { PUBLIC_HOST: campus, OPENPBL_UPSTREAM_HOST: '127.0.0.1',
    NGINX_INTERNAL_LISTEN: `127.0.0.1:${monitorPort}`, OPENPBL_WEBSOCKET_MAX_CONNECTIONS_PER_IP: '1000' };
  let template = await readFile(path.join(root, 'deploy/nginx', templateName), 'utf8');
  template = template.replace(/\$\{([A-Z_]+)\}/g, (match, key) => {
    assert.ok(Object.hasOwn(variables, key), `Unknown template variable ${match}`);
    return variables[key];
  }).replace(/listen 80( default_server)?;/g, (_, suffix = '') => `listen 127.0.0.1:${httpPort}${suffix};`)
    .replace('listen 443 ssl reuseport;', `listen 127.0.0.1:${httpsPort} ssl reuseport;`)
    .replaceAll('server 127.0.0.1:3000;', `server 127.0.0.1:${upstreamPort};`)
    .replaceAll('server 127.0.0.1:3001;', `server 127.0.0.1:${upstreamPort};`)
    .replaceAll(`/etc/letsencrypt/live/${campus}/`, `${mountedDirectory}/`)
    .replaceAll('root /var/www/acme;', `root ${mountedDirectory}/acme;`);
  const hasTls = templateName === 'openpbl.conf.template';
  const independentSites = `server { listen 127.0.0.1:${httpPort}; server_name ${independent};
    location / { return 200 "independent fixture"; } }
${hasTls ? `server { listen 127.0.0.1:${httpsPort} ssl; server_name ${independent};
    ssl_certificate ${mountedDirectory}/fullchain.pem;
    ssl_certificate_key ${mountedDirectory}/privkey.pem;
    location / { return 200 "independent fixture"; } }` : ''}`;
  const configName = `${templateName}.conf`;
  await writeFile(path.join(directory, configName), `pid /tmp/nginx-domain-test.pid;
error_log stderr; events { worker_connections 64; }
http { access_log off;
${template}
${independentSites}
}`);
  // Only fixture ports bind loopback. Never publish a port, reuse a running
  // gateway, invoke Compose, or allow Docker to download a missing image.
  await docker(['create', '--pull', 'never', '--name', name, '--network', 'host',
    '--volume', `${directory}:${mountedDirectory}:ro`, '--entrypoint', 'nginx', image,
    '-c', `${mountedDirectory}/${configName}`, '-g', 'daemon off;'], { timeout: 60_000, signal: t.signal });
  await docker(['start', name], { timeout: 60_000, signal: t.signal });
  const deadline = Date.now() + COMMAND_TIMEOUT;
  while (Date.now() < deadline && !t.signal.aborted) {
    try {
      if ((await get(httpPort, '/healthz')).status === 200) return { httpPort, httpsPort };
    } catch { /* Container startup can queue behind other release fixtures. */ }
    await delay(100);
  }
  const logs = await docker(['logs', name]).catch(() => ({ stdout: '', stderr: '' }));
  assert.fail(`Isolated Nginx did not start: ${logs.stdout}${logs.stderr}`);
}

test('real Nginx isolates campus hosts, TLS names and forwarded origins across all gateway templates',
  { timeout: 180_000 }, async t => {
    try { await docker(['image', 'inspect', image], { signal: t.signal }); }
    catch (error) {
      if (error.killed || error.name === 'AbortError') throw error;
      t.skip(`Requires Docker and locally cached ${image}; no image is downloaded`); return;
    }
    await mkdir(path.join(root, '.cache'), { recursive: true });
    const directory = await mkdtemp(path.join(root, '.cache/nginx-domain-test-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    // The container's unprivileged workers serve only this synthetic ACME file.
    await chmod(directory, 0o755);
    await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', `/CN=${campus}`, '-addext', `subjectAltName=DNS:${campus}`,
      '-keyout', path.join(directory, 'privkey.pem'), '-out', path.join(directory, 'fullchain.pem')],
    { timeout: COMMAND_TIMEOUT, signal: t.signal });
    await mkdir(path.join(directory, 'acme/.well-known/acme-challenge'), { recursive: true });
    await writeFile(path.join(directory, 'acme/.well-known/acme-challenge/fixture'), 'campus challenge');

    const received = [];
    const sockets = new Set();
    const upstream = createServer((req, res) => {
      received.push({ url: req.url, headers: req.headers });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ fixture: 'campus', url: req.url }));
    });
    upstream.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
    upstream.on('upgrade', (req, socket) => {
      received.push({ url: req.url, headers: req.headers });
      const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
      socket.end(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    });
    const upstreamPort = await listen(upstream);
    t.after(async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise(resolve => upstream.close(resolve));
    });

    for (const templateName of ['openpbl.conf.template', 'openpbl-http.conf.template', 'bootstrap.conf.template']) {
      await t.test(templateName, async t => {
        const { httpPort, httpsPort } = await startGateway(t, directory, templateName, upstreamPort);
        const tls = templateName === 'openpbl.conf.template';
        const bootstrap = templateName === 'bootstrap.conf.template';
        const port = tls ? httpsPort : httpPort;
        if (!bootstrap) {
          for (const resource of resources) {
            const before = received.length;
            const websocket = resource === '/ws';
            const response = await get(port, resource, { tls, websocket });
            assert.equal(response.status, websocket ? 101 : 200, `${templateName} ${resource}`);
            assert.equal(received.length, before + 1, 'Each valid request reaches the fixture exactly once');
            const forwarded = received.at(-1);
            assert.equal(forwarded.url, resource);
            assert.equal(forwarded.headers.host, campus, `${resource} upstream Host`);
            assert.equal(forwarded.headers['x-forwarded-host'], campus, `${resource} overrides forged forwarded host`);
            assert.equal(forwarded.headers['x-forwarded-proto'], tls ? 'https' : 'http', `${resource} forwarded protocol`);
          }
        } else {
          assert.equal((await get(port, '/')).status, 503);
        }
        const invalidNames = tls
          ? [{ host: apex, servername: apex }, { host: 'unknown.example.test', servername: 'unknown.example.test' },
            { host: apex, servername: campus }, { host: campus, servername: apex }]
          : [{ host: apex }, { host: 'unknown.example.test' }];
        for (const names of invalidNames) {
          for (const resource of [...resources, '/healthz', '/.well-known/acme-challenge/fixture']) {
            const before = received.length;
            const response = await get(port, resource, { tls, ...names, websocket: resource === '/ws' });
            assert.equal(response.status, 421, `${templateName} ${JSON.stringify(names)} ${resource}`);
            assert.equal(received.length, before, 'Rejected hostname must never reach the campus upstream');
          }
        }
        assert.equal((await get(httpPort, '/healthz')).status, 200);
        if (tls || bootstrap) {
          assert.equal((await get(httpPort, '/.well-known/acme-challenge/fixture')).body, 'campus challenge');
        }
        if (tls) {
          for (const resource of ['/', '/student/login?from=campus', '/api/courses', '/vendor/fixture.mjs', '/ws']) {
            const before = received.length;
            const response = await get(httpPort, resource, { host: `${campus}:${httpPort}` });
            assert.equal(response.status, 308);
            assert.equal(response.headers.location, `https://${campus}${resource}`);
            assert.equal(received.length, before, 'HTTP redirects must not reach the campus upstream');
          }
          for (const host of [apex, 'unknown.example.test']) {
            const before = received.length;
            assert.equal((await get(httpPort, '/', { host })).status, 421);
            assert.equal(received.length, before);
          }
        }
        for (const options of [{ port: httpPort }, ...(tls ? [{ port: httpsPort, tls: true }] : [])]) {
          const before = received.length;
          const response = await get(options.port, '/', { tls: options.tls, host: independent });
          assert.equal(response.status, 200);
          assert.equal(response.body, 'independent fixture');
          assert.equal(received.length, before, 'Independent site must remain separate from campus data');
        }
      });
    }
  });
