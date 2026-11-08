// @vitest-environment node
import { once } from 'node:events';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateOpenAIRealtimePcm } from '../audio/openai-realtime-tts';
import { proxyFetch } from './proxy-fetch';
import { resolveServerProxyUrl } from './provider-proxy';

const mocks = vi.hoisted(() => ({ resolveProxy: vi.fn() }));
vi.mock('./provider-config', () => ({ resolveProxy: mocks.resolveProxy }));
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

describe('shared OpenAI proxy routing', () => {
  function deploymentProxy() {
    vi.stubEnv('OPENPBL_OUTBOUND_PROXY', 'http://deployment.test:19999');
    vi.stubEnv('NO_PROXY', ''); vi.stubEnv('no_proxy', '');
    mocks.resolveProxy.mockReturnValue('http://openai.test:17890');
  }

  it.each(['/v1/audio/speech', '/v1/realtime?model=gpt-realtime-2.1-mini', '/v1/responses'])(
    'shares the text provider proxy for %s', async path => {
      deploymentProxy();
      expect(await resolveServerProxyUrl(new URL('https://api.openai.com' + path)))
        .toBe('http://openai.test:17890');
      expect(mocks.resolveProxy).toHaveBeenCalledWith('openai');
    },
  );

  it('preserves explicit provider overrides', async () => {
    deploymentProxy();
    expect(await resolveServerProxyUrl(new URL('https://api.openai.com/v1'), ' http://override.test:80 '))
      .toBe('http://override.test:80');
    expect(mocks.resolveProxy).not.toHaveBeenCalled();
  });

  it.each(['https://api.deepseek.com/v1', 'https://api.openai.com.other.test/v1'])(
    'keeps other hosts on their deployment route: %s', async url => {
      deploymentProxy();
      expect(await resolveServerProxyUrl(new URL(url))).toBe('http://deployment.test:19999');
      expect(mocks.resolveProxy).not.toHaveBeenCalled();
    },
  );

  it('retains deployment fallback if OpenAI has no dedicated proxy', async () => {
    deploymentProxy(); mocks.resolveProxy.mockReturnValue(undefined);
    expect(await resolveServerProxyUrl(new URL('https://api.openai.com/v1')))
      .toBe('http://deployment.test:19999');
  });

  it.each(['http://127.0.0.1/v1', 'https://api.openai.com/v1'])(
    'honors local and NO_PROXY exclusions before provider configuration: %s', async url => {
      deploymentProxy(); vi.stubEnv('NO_PROXY', 'api.openai.com');
      expect(await resolveServerProxyUrl(new URL(url), 'http://override.test:80')).toBeUndefined();
      expect(mocks.resolveProxy).not.toHaveBeenCalled();
    },
  );

  it('routes real WebSocket and Speech HTTP connections through the same CONNECT proxy', async () => {
    deploymentProxy();
    const pcm = Buffer.from([1, 0, 2, 0]);
    const upstream = createServer((_req, res) => res.end(pcm));
    const ws = new WebSocketServer({ server: upstream });
    const authorizations: Array<string | undefined> = [];
    ws.on('connection', (socket, request) => {
      authorizations.push(request.headers.authorization);
      socket.on('message', data => {
        const event = JSON.parse(String(data));
        if (event.type === 'session.update') socket.send(JSON.stringify({ type: 'session.updated' }));
        if (event.type === 'response.create') {
          socket.send(JSON.stringify({ type: 'response.output_audio.delta', delta: pcm.toString('base64') }));
          socket.send(JSON.stringify({ type: 'response.done', response: { status: 'completed' } }));
        }
      });
    });
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    const upstreamAddress = upstream.address();
    if (!upstreamAddress || typeof upstreamAddress === 'string') throw new Error('Expected TCP address');
    const tunnels: string[] = [];
    const connections = new Set<Duplex>();
    const proxy = createServer();
    proxy.on('connect', (req, client, head) => {
      tunnels.push(req.url || '');
      const remote = connect(upstreamAddress.port, '127.0.0.1');
      for (const socket of [client, remote]) {
        connections.add(socket);
        socket.on('error', () => socket.destroy());
        socket.on('close', () => connections.delete(socket));
      }
      remote.on('connect', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) remote.write(head);
        client.pipe(remote); remote.pipe(client);
      });
    });
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    const proxyAddress = proxy.address();
    if (!proxyAddress || typeof proxyAddress === 'string') throw new Error('Expected proxy TCP address');
    mocks.resolveProxy.mockReturnValue(`http://127.0.0.1:${proxyAddress.port}`);
    try {
      expect(await generateOpenAIRealtimePcm({
        providerId: 'openai-tts', apiKey: 'test-key', voice: 'marin', signal: AbortSignal.timeout(3000),
      }, '原文', 'http://api.openai.com/v1', 'gpt-realtime-2.1-mini')).toEqual(new Uint8Array(pcm));
      const response = await proxyFetch('http://api.openai.com/v1/audio/speech', {
        method: 'POST', body: '{}', signal: AbortSignal.timeout(3000),
      });
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array(pcm));
      expect(authorizations).toEqual(['Bearer test-key']);
      expect(tunnels).toEqual(['api.openai.com:80', 'api.openai.com:80']);
    } finally {
      for (const socket of ws.clients) socket.terminate();
      for (const socket of connections) socket.destroy();
      upstream.closeAllConnections();
      await Promise.all([
        new Promise<void>(resolve => proxy.close(() => resolve())),
        new Promise<void>(resolve => upstream.close(() => resolve())),
      ]);
    }
  });
});
