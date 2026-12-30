import type { NextConfig } from "next";
import type { webpack as Webpack } from "next/dist/compiled/webpack/webpack";
import { contentSecurityPolicy } from "./src/lib/security/content-security-policy";
import { defaultHttpResponseHeaders } from "./src/lib/security/response-headers";
import { MONACO_STATIC_RUNTIME_BASE, MONACO_BUNDLE_RUNTIME_BASE } from "./src/lib/browser/runtime-asset-versions";

const monacoRewrites = [`${MONACO_STATIC_RUNTIME_BASE}/:path*`, `${MONACO_BUNDLE_RUNTIME_BASE}/editor.main.js`]
  .flatMap(source => {
    const previousSource = source.replace('/monaco/http-v2/', '/monaco/');
    const destination = previousSource.replace('/_next/static/openpbl-runtime/', '/api/openmaic/interactive-runtime/');
    return [{ source, destination }, { source: previousSource, destination }];
  });

const nextConfig: NextConfig = {
  compress: true,
  experimental: {
    // Next sizes its page-data worker pool from host CPUs, independent of the
    // serving host's 6–8 GiB build cgroup. Each worker loads the server bundle.
    ...(process.env.OPENPBL_SCOPED_BUILD === "1" ? { cpus: 2 } : {}),
    webpackBuildWorker: true,
    webpackMemoryOptimizations: true,
  },
  webpack(config, { dev, nextRuntime, isServer, webpack }) {
    // Hydrating multi-GiB filesystem packs can exhaust RAM before Webpack
    // starts useful compilation on a serving host. Production is a cold build;
    // development keeps Next's incremental cache.
    if (!dev) config.cache = false;
    if (!dev && !isServer) {
      // Relative references resolve to exactly the same static/media files
      // on campus and retain a gateway prefix when CSS is served under one.
      const name = "RelativeStylesheetMedia";
      config.plugins.push({
        apply(compiler: Webpack.Compiler) {
          compiler.hooks.thisCompilation.tap(name, (compilation: Webpack.Compilation) => {
            compilation.hooks.processAssets.tap({
              name, stage: webpack.Compilation.PROCESS_ASSETS_STAGE_OPTIMIZE_SIZE + 1,
            }, () => {
              for (const asset of compilation.getAssets()) {
                if (!/^static\/css\/[^/]+\.css$/.test(asset.name)) continue;
                const css = asset.source.source().toString();
                const mapped = css.replace(/(url\(\s*["']?)\/_next\/static\/media\//g, "$1../media/");
                if (mapped !== css) compilation.updateAsset(asset.name, new webpack.sources.RawSource(mapped));
              }
            });
          });
        },
      });
    }
    if (!dev && nextRuntime === "nodejs") {
      // Next 16 applies outputFileTracingExcludes after compilation. Its
      // entry trace must also avoid traversing mutable data and old releases.
      // Keep this version-sensitive integration explicit on framework upgrades.
      const tracePlugin = config.plugins?.find(
        (plugin: { constructor?: { name?: string } }) =>
          plugin?.constructor?.name === "TraceEntryPointsPlugin",
      );
      if (!tracePlugin || !Array.isArray(tracePlugin.traceIgnores)) {
        throw new Error("Next.js entry tracing changed; review runtime-data exclusions before building.");
      }
      tracePlugin.traceIgnores.push(
        "**/.openpbl-data/**",
        "**/.openpbl-runtime/**",
        "**/.cache/**",
        // These immutable assets are published, copied and hash-verified by
        // monaco-static-runtime.mjs after compilation. Exclude the directory
        // itself too: NFT checks a dynamic directory glob before traversing.
        "**/static/openpbl-runtime/monaco",
        "**/static/openpbl-runtime/monaco/**",
        "**/.next*/**",
        "**/test-results/**",
        "**/core.*",
        "**/deploy/secrets/**",
      );
    }
    return config;
  },
  // Turbopack chunk names can remain stable across releases. Stamp asset URLs
  // with the build's deployment id so immutable browser caches cannot keep an
  // older application bundle after a server update.
  deploymentId: process.env.NEXT_DEPLOYMENT_ID?.trim() || undefined,
  // Local production commands set NEXT_DIST_DIR=.next-build so `next build`
  // cannot remove chunks owned by a concurrently running `.next/dev` server.
  // Containers explicitly keep `.next` because their copy paths use it.
  distDir: process.env.NEXT_DIST_DIR?.trim() || ".next",
  // A stopped dev server may still have validators for routes since removed.
  // Check this build's generated routes with the same strict project as typecheck.
  ...(process.env.NEXT_DIST_DIR?.trim() === ".next-build"
    ? { typescript: { tsconfigPath: "tsconfig.check.json" } }
    : {}),
  // Uploads live on a runtime volume and must never be copied into the
  // standalone image. Node file tracing cannot infer this from a dynamic
  // stored filename, so keep project/runtime data out of these route traces.
  outputFileTracingExcludes: {
    // All routes use runtime volumes, including adaptive lessons and audit
    // recovery. Never package classroom records, backups or deployment keys.
    "/**": [
      "./.openpbl-data/**/*",
      "./.openpbl-runtime/**/*",
      "./.cache/**/*",
      "./data/classrooms/**/*",
      "./deploy/secrets/**/*",
      "./deploy/.deploy.env",
      "./test-results/**/*",
    ],
    "/api/uploads": [
      "./.openpbl-data/**/*",
      "./coverage/**/*",
      "./deploy/**/*",
      "./docs/**/*",
      "./e2e/**/*",
      "./output/**/*",
      "./packages/**/*",
      "./public/**/*",
      "./src/**/*",
      "./tests/**/*",
      "./*.md",
      "./*.ts",
      "./*.yml",
      "./*.yaml",
    ],
    "/api/uploads/[id]": [
      "./.openpbl-data/**/*",
      "./coverage/**/*",
      "./deploy/**/*",
      "./docs/**/*",
      "./e2e/**/*",
      "./output/**/*",
      "./packages/**/*",
      "./public/**/*",
      "./src/**/*",
      "./tests/**/*",
      "./*.md",
      "./*.ts",
      "./*.yml",
      "./*.yaml",
    ],
  },
  // Interactive Python scenes load these executable assets through a
  // same-origin route. They are read with fs at request time, so explicitly
  // retain them in the standalone image.
  outputFileTracingIncludes: {
    "/api/uploads": ["./scripts/prepare-pptx-preview.py"],
    "/api/platform/assignment-files": ["./scripts/prepare-pptx-preview.py"],
    // Local playback encoder is invoked as a subprocess at request time.
    "/api/openmaic/classroom-media/**": ["./scripts/encode-classroom-audio.py"],
    // file-type loads strtok3's Node entry dynamically when detecting staged
    // uploads. NFT sees its static core import, but misses FileTokenizer and
    // the Node entry; retain them for both pnpm and flat standalone layouts.
    "/api/courses/*/showcase/artifacts/pdf": [
      "./node_modules/strtok3/**/*",
      "./node_modules/.pnpm/strtok3@*/node_modules/strtok3/**/*",
    ],
    "/api/openmaic/interactive-runtime/**": [
      "./node_modules/codemirror/**/*",
      "./node_modules/katex/dist/**/*",
      "./node_modules/monaco-editor/min/vs/**/*",
      "./node_modules/pyodide/**/*",
      "./node_modules/three/build/*.js",
      "./node_modules/three/examples/jsm/**/*.js",
    ],
    // sharp 的 prebuilt 二进制在运行时 dlopen vendored libvips 共享库,
    // NFT 追踪不到这些 .so(只带上了 .node 本体),导致 standalone 镜像里
    // 图像处理报 ERR_DLOPEN_FAILED。显式包含整个 @img 目录。
    "/**": [
      "./workers/docx-converter.cjs",
      "./workers/docx-converter-manifest.json",
      "./workers/course-read-worker.cjs",
      "./workers/course-read-worker-manifest.json",
      "./workers/course-generation-worker.mjs",
      "./workers/course-generation-worker-manifest.json",
      // The read worker retains Prisma externally. Its generated client/native
      // engine are dynamic dependencies; preserve both pnpm and flat layouts.
      "./node_modules/@prisma/client/**/*",
      "./node_modules/.prisma/client/**/*",
      "./node_modules/.pnpm/@prisma+client@*/node_modules/@prisma/client/**/*",
      "./node_modules/.pnpm/@prisma+client@*/node_modules/.prisma/client/**/*",
      "./node_modules/@img/**",
      // PromptLoader reads the Markdown prompt templates with fs at runtime.
      // Keep them in every standalone production build.
      "./src/lib/openmaic/prompts/**/*",
      "./packages/@openmaic/generation/templates/openmaic/**/*",
      "./packages/@openmaic/generation/snippets/openmaic/**/*",
      "./node_modules/@fontsource/noto-sans-sc/**/*",
      "./node_modules/katex/dist/**/*",
      "./packages/@openmaic/renderer/src/styles.ts",
      "./node_modules/elkjs/LICENSE.md",
      "./node_modules/playwright/LICENSE",
      "./node_modules/playwright/NOTICE",
      // Spatial planning imports playwright-core at runtime. Next.js keeps
      // Playwright external, so standalone tracing must copy its executable
      // JavaScript instead of retaining only license files.
      "./node_modules/playwright-core/**/*",
    ],
  },
  // Stage 9: standalone output for minimal Docker images.
  // Produces `.next/standalone` with only the files needed to run the
  // production server (no `node_modules` install required at runtime).
  output: "standalone",
  // Keep React lifecycle checks enabled in development.
  reactStrictMode: true,
  transpilePackages: [
    "@openmaic/dsl",
    "@openmaic/importer",
    "@openmaic/renderer",
    "mathml2omml",
    "pptxgenjs",
  ],
  serverExternalPackages: [
    "sharp",
    // file-type's Node file reader uses runtime imports. Bundling replaces
    // them with an empty import context and rejects valid staged uploads.
    "file-type",
    "playwright",
    "playwright-core",
    "elkjs",
    "unpdf",
    "undici",
    "jszip",
    "@earendil-works/pi-ai",
    "@earendil-works/pi-agent-core",
    "pino",
    "pino-pretty",
    "prom-client",
    "redis",
    "ws",
  ],
  images: {
    // Prefer AVIF, fall back to WebP for browsers that don't support AVIF.
    formats: ["image/avif", "image/webp"],
    // Cache optimized images for up to 24 hours on the server.
    minimumCacheTTL: 86400,
  },
  async rewrites() {
    return {
      beforeFiles: monacoRewrites,
      afterFiles: [
        {
          source: "/logos/:path*",
          destination: "/openmaic/logos/:path*",
        },
        {
          source: "/avatars/:path*",
          destination: "/openmaic/avatars/:path*",
        },
        {
          source: "/logo-horizontal.png",
          destination: "/openmaic/logo-horizontal.png",
        },
        {
          source: "/openmaic-mark.png",
          destination: "/openmaic/openmaic-mark.png",
        },
      ],
      fallback: [],
    };
  },
  async headers() {
    return [
      {
        // Expose the request id on every response so clients can correlate
        // logs with a request. The static placeholder here guarantees the
        // header is always present; per-request UUIDs are stamped by route
        // handlers via `setRequestContext` / middleware (when present), and
        // any value set on the Response by a handler overrides this default.
        source: "/:path*",
        headers: defaultHttpResponseHeaders(),
      },
      {
        // Only the embedded resource runtime may be framed, and only by this app.
        source: "/internal/resource-player",
        headers: [
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Content-Security-Policy", value: contentSecurityPolicy().replace("frame-ancestors 'none'", "frame-ancestors 'self'") },
        ],
      },
      // Only the pinned resources receive these cross-origin headers.
      ...[...monacoRewrites, { source: "/vendor/interactive/:path*" }].map(({ source }) => ({
        source,
        headers: [
          { key: "Access-Control-Allow-Origin", value: "*" },
          { key: "Cross-Origin-Resource-Policy", value: "cross-origin" },
        ],
      })),
    ];
  },
};

export default nextConfig;
