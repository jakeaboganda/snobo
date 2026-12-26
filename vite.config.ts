import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

const pose = JSON.parse(readFileSync(new URL('./node_modules/@mediapipe/tasks-vision/package.json', import.meta.url), 'utf8')) as { version: string };

export default defineConfig({
  define: { __POSE_VERSION__: JSON.stringify(pose.version) },
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
  test: { include: ['tests/**/*.test.ts'], environment: 'node' },
});
