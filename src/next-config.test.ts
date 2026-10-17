// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import nextConfig from '../next.config';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);

describe('Content Security Policy', () => {
  it('excludes private diagnostic files from actual entry tracing and final packaging', async () => {
    const { nodeFileTrace } = require('next/dist/compiled/@vercel/nft');
    const picomatch = require('next/dist/compiled/picomatch');
    class TraceEntryPointsPlugin { traceIgnores: string[] = []; }
    const plugin = new TraceEntryPointsPlugin();
    nextConfig.webpack?.({ plugins: [plugin] }, { dev: false, nextRuntime: 'nodejs' } as Parameters<NonNullable<typeof nextConfig.webpack>>[1]);
    const root = await mkdtemp(path.join(tmpdir(), 'openpbl-trace-isolation-'));
    try {
      await mkdir(path.join(root, '.cache', 'diagnostic'), { recursive: true });
      await writeFile(path.join(root, '.cache/diagnostic/private.json'), '{}');
      await writeFile(path.join(root, 'public.json'), '{}');
      const entry = path.join(root, 'entry.js');
      await writeFile(entry, "const fs=require('node:fs');const path=require('node:path');fs.readFileSync(path.join(process.cwd(),'.cache/diagnostic/private.json'));fs.readFileSync(path.join(process.cwd(),'public.json'));");
      const baseline = await nodeFileTrace([entry], { base: root, processCwd: root });
      expect(baseline.fileList.has('.cache/diagnostic/private.json')).toBe(true);
      const traced = await nodeFileTrace([entry], { base: root, processCwd: root,
        ignore: picomatch(plugin.traceIgnores, { contains: true, dot: true }) });
      expect(traced.fileList.has('.cache/diagnostic/private.json')).toBe(false);
      expect(traced.fileList.has('public.json')).toBe(true);
      const finalExcludes = picomatch((nextConfig.outputFileTracingExcludes?.['/**'] ?? []).map(glob => path.join(root, glob)), { dot: true, contains: true });
      expect(finalExcludes(path.join(root, '.cache/diagnostic/private.json'))).toBe(true);
      expect(finalExcludes(path.join(root, 'public.json'))).toBe(false);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('does not glob the project root for explicitly published Monaco assets in the real helper', async () => {
    const { nodeFileTrace } = require('next/dist/compiled/@vercel/nft');
    const picomatch = require('next/dist/compiled/picomatch');
    const ts = require('typescript');
    class TraceEntryPointsPlugin { traceIgnores: string[] = []; }
    const plugin = new TraceEntryPointsPlugin();
    nextConfig.webpack?.({ plugins: [plugin] }, { dev: false, nextRuntime: 'nodejs' } as Parameters<NonNullable<typeof nextConfig.webpack>>[1]);
    const root = await mkdtemp(path.join(tmpdir(), 'openpbl-monaco-trace-'));
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      // Transpile the actual entry, preserving its path expressions. NFT parses
      // this file; it never executes runtime imports, starts a server or reads
      // the real workspace. Both tracing base and processCwd are this tiny root.
      const source = await readFile(new URL('./lib/openmaic/server/encoded-monaco-runtime.ts', import.meta.url), 'utf8');
      const entry = path.join(root, 'entry.js');
      await writeFile(entry, ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText);
      const baseline = plugin.traceIgnores.filter(pattern => !pattern.includes('/static/openpbl-runtime/monaco'));
      await nodeFileTrace([entry], { base: root, processCwd: root, log: true,
        ignore: picomatch(baseline, { contains: true, dot: true }) });
      expect(log.mock.calls.some(([message]) => String(message).includes(`${root}/**/*/static/openpbl-runtime/monaco`))).toBe(true);
      log.mockClear();
      const traced = await nodeFileTrace([entry], { base: root, processCwd: root, log: true,
        ignore: picomatch(plugin.traceIgnores, { contains: true, dot: true }) });
      expect(log.mock.calls.some(([message]) => String(message).startsWith('Globbing '))).toBe(false);
      expect(traced.fileList.has('entry.js')).toBe(true);
    } finally { log.mockRestore(); await rm(root, { recursive: true, force: true }); }
  });

  it('allows the WebAssembly compilation required by Python interactions', async () => {
    const routeHeaders = await nextConfig.headers?.();
    const contentSecurityPolicy = routeHeaders
      ?.flatMap((route) => route.headers)
      .find((header) => header.key === 'Content-Security-Policy')?.value;

    expect(contentSecurityPolicy).toContain("script-src 'self' 'unsafe-inline'");
    expect(contentSecurityPolicy).toContain("'wasm-unsafe-eval'");
  });

  it('traces all nested interactive runtime assets into standalone builds', () => {
    expect(nextConfig.outputFileTracingIncludes).toMatchObject({
      '/api/openmaic/interactive-runtime/**': expect.arrayContaining([
        './node_modules/codemirror/**/*',
        './node_modules/katex/dist/**/*',
        './node_modules/pyodide/**/*',
      ]),
    });
  });

  it('traces runtime prompt templates into standalone builds', () => {
    expect(nextConfig.outputFileTracingIncludes).toMatchObject({
      '/**': expect.arrayContaining([
        './src/lib/openmaic/prompts/**/*',
      ]),
    });
  });
});
