import { resolveProxyUrl, shouldBypassProxy } from '@/lib/network/proxy-routing';

/** Share the operator's OpenAI proxy with HTTP audio/media and Realtime WS.
 * Keep other vendors on their existing deployment route, and never proxy
 * loopback or NO_PROXY targets. No host-specific ports are hardcoded here.
 */
export async function resolveServerProxyUrl(
  target: URL,
  explicitProxy?: string,
): Promise<string | undefined> {
  if (shouldBypassProxy(target)) return undefined;
  if (explicitProxy?.trim()) return explicitProxy.trim();
  if (target.hostname === 'api.openai.com') {
    // Lazy loading keeps the shared transport independent of provider config
    // initialization and avoids loading database credentials for other hosts.
    const { resolveProxy } = await import('./provider-config');
    const openaiProxy = resolveProxy('openai');
    if (openaiProxy) return openaiProxy;
  }
  return resolveProxyUrl();
}
