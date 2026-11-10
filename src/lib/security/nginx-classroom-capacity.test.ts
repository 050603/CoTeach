// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('campus classroom connection budgets', () => {
  it('distributes TLS classroom connections across Nginx workers', () => {
    const template = readFileSync('deploy/nginx/openpbl.conf.template', 'utf8');
    expect(template).toContain('listen 443 ssl reuseport;');
    expect(template).toContain('http2 on;');
  });

  it.each(['openpbl.conf.template', 'openpbl-http.conf.template'])('separates persistent sockets from concurrent HTTP requests in %s', name => {
    const template = readFileSync(`deploy/nginx/${name}`, 'utf8');
    const websocket = template.match(/location \/ws \{([\s\S]*?)\n    \}/)?.[1];
    expect(websocket).toContain('limit_conn per_ip_websocket ${OPENPBL_WEBSOCKET_MAX_CONNECTIONS_PER_IP};');
    expect(websocket).not.toContain('limit_conn per_ip_application');
    expect(websocket).toMatch(/proxy_set_header Host \$(?:http_host|host);/);
    expect(websocket).toContain('proxy_set_header X-Real-IP $remote_addr;');
    expect(websocket).toContain('proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;');
    expect(websocket).toContain(`proxy_set_header X-Forwarded-Proto ${name === 'openpbl.conf.template' ? '$scheme' : 'http'};`);
    expect(template).toContain('limit_conn_zone $binary_remote_addr zone=per_ip_websocket:10m;');
    const ceiling = Number(template.match(/limit_conn per_ip_application (\d+);/)?.[1]);
    expect(ceiling).toBeGreaterThanOrEqual(42 * 20);
    expect(ceiling).toBeLessThanOrEqual(2048);
    expect(template).toContain('~^/(_next/static|brand)/ "";');
  });
});
