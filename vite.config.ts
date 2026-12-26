import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { bloodVersion, buildWasm, CORE, stale } from './scripts/build-wasm.ts';

const pose = JSON.parse(readFileSync(new URL('./node_modules/@mediapipe/tasks-vision/package.json', import.meta.url), 'utf8')) as { version: string };

/** Rebuild the WebAssembly simulation when its Blood sources change. Without the compiler the committed module is used. */
function blood(): Plugin {
  return {
    name: 'blood-wasm',
    apply: 'serve',
    async configureServer(server) {
      const { logger } = server.config;
      if (server.config.mode === 'test') return;
      if (!(await bloodVersion())) { if (stale()) logger.warn('sim-core/ is newer than the WebAssembly module, but Blood is not installed. Using the old module.'); return; }
      let busy: Promise<void> | null = null;
      let again = false;
      const build = async (): Promise<void> => {
        do {
          again = false;
          try { logger.info(`carve_sim.wasm rebuilt, ${await buildWasm()}`); server.ws.send({ type: 'full-reload' }); } catch (e) { logger.error((e as Error).message); }
        } while (again);
      };
      const queue = () => { if (busy) again = true; else busy = build().finally(() => { busy = null; }); };
      server.watcher.add(`${CORE}/src`);
      server.watcher.on('change', (f) => { if (f.startsWith(CORE) && f.endsWith('.blood')) queue(); });
      if (stale()) { queue(); await busy; }
    },
  };
}

export default defineConfig({
  define: { __POSE_VERSION__: JSON.stringify(pose.version) },
  plugins: [blood()],
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
  test: { include: ['tests/**/*.test.ts'], environment: 'node' },
});
