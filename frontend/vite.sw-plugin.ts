// vite.sw-plugin.ts
//
// Builds the service workers that must be real, standalone, root-served
// files (not hashed app chunks). No extra dependencies: it re-invokes
// Vite's own build in library mode with an IIFE output, which is the
// classic-script format every browser accepts for service workers
// (module workers are not supported in Firefox).
import path from 'path';
import type { Plugin } from 'vite';
import { build } from 'vite';

interface SwEntry {
  /** Source file, relative to the frontend root. */
  entry: string;
  /** Output file name, served from the site root. */
  fileName: string;
}

const FIREBASE_SW: SwEntry = { entry: 'src/sw/firebase-messaging-sw.ts', fileName: 'firebase-messaging-sw.js' };

async function bundleWorker(root: string, sw: SwEntry, opts: { write: boolean; outDir?: string }): Promise<string> {
  const result = await build({
    root,
    configFile: false,
    logLevel: 'warn',
    publicDir: false,
    // The SDK reads process.env.NODE_ENV; library mode does not define it.
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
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

  return {
    name: 'kith-service-workers',

    configResolved(config) {
      root = config.root;
      outDir = path.resolve(config.root, config.build.outDir);
    },

    // Dev: serve the FCM worker so push can be exercised on localhost.
    // Rebuilt per request so edits show up on the next worker update.
    configureServer(server) {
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
      // closeBundle also fires for the nested builds above; only the
      // primary app build (which has an index.html) should emit workers.
      if (this.environment?.mode === 'dev') return;
      if (process.env.KITH_SW_NESTED === '1') return;
      process.env.KITH_SW_NESTED = '1';
      try {
        await bundleWorker(root, FIREBASE_SW, { write: true, outDir });
      } finally {
        delete process.env.KITH_SW_NESTED;
      }
    },
  };
}
