// vite.sw-plugin.ts
//
// Builds the service workers that must be real, standalone, root-served
// files (not hashed app chunks). No extra dependencies: it re-invokes
// Vite's own build in library mode with an IIFE output, which is the
// classic-script format every browser accepts for service workers
// (module workers are not supported in Firefox).
import path from 'path';
import type { Plugin, Rollup } from 'vite';
import { build } from 'vite';

interface SwEntry {
  /** Source file, relative to the frontend root. */
  entry: string;
  /** Output file name, served from the site root. */
  fileName: string;
}

const FIREBASE_SW: SwEntry = { entry: 'src/sw/firebase-messaging-sw.ts', fileName: 'firebase-messaging-sw.js' };
const APP_SW: SwEntry = { entry: 'src/sw/app-sw.ts', fileName: 'sw.js' };

/** Static files from public/ that the app shell needs to open offline. */
const PUBLIC_PRECACHE = ['/manifest.webmanifest', '/favicon.svg', '/icons/icon-192.png', '/icons/icon-512.png'];

/**
 * The files needed to boot the app: the entry chunk, everything it statically
 * imports, and its CSS. Lazy route chunks are deliberately not precached; they
 * are cached on first use.
 */
export function collectPrecache(bundle: Rollup.OutputBundle): string[] {
  const files = new Set<string>();
  const visit = (name: string) => {
    if (files.has(name)) return;
    const item = bundle[name];
    if (!item || item.type !== 'chunk') return;
    files.add(name);
    item.imports.forEach(visit);
    item.viteMetadata?.importedCss.forEach((css) => files.add(css));
  };
  for (const item of Object.values(bundle)) {
    if (item.type === 'chunk' && item.isEntry) visit(item.fileName);
  }
  return Array.from(files).sort().map((f) => `/${f}`);
}

async function bundleWorker(root: string, sw: SwEntry, opts: { write: boolean; outDir?: string; define?: Record<string, string> }): Promise<string> {
  const result = await build({
    root,
    configFile: false,
    logLevel: 'warn',
    publicDir: false,
    // The SDK reads process.env.NODE_ENV; library mode does not define it.
    define: { 'process.env.NODE_ENV': JSON.stringify('production'), ...opts.define },
    build: {
      write: opts.write,
      outDir: opts.outDir,
      emptyOutDir: false, // never wipe the main build's output
      minify: true,
      target: 'es2020',
      sourcemap: false,
      lib: {
        entry: path.resolve(root, sw.entry),
        formats: ['iife'],
        name: 'KithSw',
        fileName: () => sw.fileName,
      },
      rollupOptions: { output: { inlineDynamicImports: true } },
    },
  });
  if (!opts.write) {
    const out = (Array.isArray(result) ? result[0] : result) as { output: { code?: string }[] };
    return out.output[0].code ?? '';
  }
  return '';
}

export function serviceWorkers(): Plugin {
  let root = process.cwd();
  let outDir = 'dist';
  let precache: string[] = [];
  let isBuild = false;

  return {
    name: 'kith-service-workers',

    configResolved(config) {
      root = config.root;
      outDir = path.resolve(config.root, config.build.outDir);
      isBuild = config.command === 'build';
    },

    // Production: note which files boot the app (see collectPrecache).
    generateBundle(_options, bundle) {
      precache = [...collectPrecache(bundle), ...PUBLIC_PRECACHE];
    },

    // Dev: serve both workers. The FCM worker so push can be exercised on localhost, and
    // the app-shell worker for `npm run dev:pwa` (it is only REGISTERED when asked for; see
    // src/pwa/pwa.ts). Rebuilt per request so edits show up on the next worker update check.
    configureServer(server) {
      server.middlewares.use(`/${APP_SW.fileName}`, async (_req, res) => {
        try {
          // The dev server has no hashed bundle to precache; the shell, offline page and
          // public files are enough to exercise install, update and offline behaviour.
          const code = await bundleWorker(root, APP_SW, {
            write: false,
            define: { __KITH_BUILD_ID__: JSON.stringify('dev'), __KITH_PRECACHE__: JSON.stringify(PUBLIC_PRECACHE) },
          });
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache');
          res.end(code);
        } catch (err) {
          res.statusCode = 500;
          res.end(`// failed to build service worker: ${(err as Error).message}`);
        }
      });

      server.middlewares.use(`/${FIREBASE_SW.fileName}`, async (_req, res) => {
        try {
          const code = await bundleWorker(root, FIREBASE_SW, { write: false });
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache');
          res.end(code);
        } catch (err) {
          res.statusCode = 500;
          res.end(`// failed to build service worker: ${(err as Error).message}`);
        }
      });
    },

    // Production: emit the worker next to index.html after the main build.
    async closeBundle() {
      // Vite also calls closeBundle when the dev server shuts down; only a real build emits workers.
      if (!isBuild) return;
      await bundleWorker(root, FIREBASE_SW, { write: true, outDir });
      // A new build id (and new asset hashes) changes sw.js's bytes on every
      // deploy, which is what makes browsers notice there is an update.
      const buildId = (process.env.VERCEL_GIT_COMMIT_SHA || process.env.GITHUB_SHA || Date.now().toString(36)).slice(0, 12);
      await bundleWorker(root, APP_SW, {
        write: true,
        outDir,
        define: { __KITH_BUILD_ID__: JSON.stringify(buildId), __KITH_PRECACHE__: JSON.stringify(precache) },
      });
    },
  };
}
