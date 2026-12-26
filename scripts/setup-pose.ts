/** Copy the MediaPipe runtime next to the app and fetch the pose model, so webcam mode works offline. */
import { access, cp, mkdir, rename, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

net.setDefaultAutoSelectFamilyAttemptTimeout(5000);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public/mediapipe');
const MODEL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

await mkdir(path.join(OUT, 'wasm'), { recursive: true });
for (const f of ['vision_wasm_module_internal.js', 'vision_wasm_module_internal.wasm']) {
  await cp(path.join(ROOT, 'node_modules/@mediapipe/tasks-vision/wasm', f), path.join(OUT, 'wasm', f));
}
const file = path.join(OUT, 'pose_landmarker_lite.task');
if (!(await access(file).then(() => true, () => false))) {
  try {
    const res = await fetch(MODEL, { signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await writeFile(`${file}.tmp`, Buffer.from(await res.arrayBuffer()));
    await rename(`${file}.tmp`, file);
    console.log('Pose model ready.');
  } catch (err) {
    console.warn(`Pose model not downloaded (${(err as Error).message}); webcam mode will use the CDN.`);
  }
}
