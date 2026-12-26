import { readFileSync } from 'node:fs';
import basicSsl from '@vitejs/plugin-basic-ssl';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { lanAddresses, lanSignal } from './vite-plugin-lan-signal.ts';
import { resortDem } from './vite-plugin-resort-dem.ts';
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

/** Say which address to type into the headset. WebXR needs HTTPS, so the certificate is self-signed. */
function lanAddress(): Plugin {
  return {
    name: 'lan-address',
    configureServer(server) {
      server.httpServer?.once('listening', () => setTimeout(() => {
        const at = server.httpServer!.address();
        const port = typeof at === 'object' && at ? at.port : 5173;
        for (const h of lanAddresses()) server.config.logger.info(`  Pico 4 browser: https://${h}:${port}/   (accept the certificate warning once)`);
      }, 50));
    },
  };
}

export default defineConfig(({ mode }) => ({
  define: { __POSE_VERSION__: JSON.stringify(pose.version) },
  plugins: [blood(), lanSignal(), resortDem(), ...(mode === 'vr' ? [basicSsl(), lanAddress()] : [])],
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 1200, rolldownOptions: { input: ['index.html', 'phone-cam.html'] } },
  test: { include: ['tests/**/*.test.ts'], environment: 'node' },
}));
