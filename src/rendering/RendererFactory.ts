import * as THREE from 'three/webgpu';
import { LampLighting } from './LampLighting';

export type Backend = 'WebGPU' | 'WebGL2';

export interface Made { renderer: THREE.WebGPURenderer; backend: Backend }

/** Force one backend with `?gpu=webgl` or `?gpu=webgpu`. */
const asked = () => new URLSearchParams(globalThis.location?.search ?? '').get('gpu');

/** Asks the way three.js will. The first request after the browser starts can come back empty while its GPU process wakes up. */
async function adapter(): Promise<boolean> {
  const gpu = (navigator as { gpu?: { requestAdapter(o: object): Promise<unknown> } }).gpu;
  if (!gpu) return false;
  for (const wait of [0, 150, 400]) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    try { if (await gpu.requestAdapter({ powerPreference: 'high-performance', featureLevel: 'compatibility' })) return true; } catch { return false; }
  }
  return false;
}

/** WebXR can only be drawn by WebGPU where the browser has the binding for it. No standalone headset does yet. */
export const xrNeedsWebGL = (): boolean => !('XRGPUBinding' in globalThis);

/** WebGPU where there is one, otherwise the same node shaders on WebGL2. `forXr` asks for a renderer a headset can use. */
export async function createRenderer(canvas: HTMLCanvasElement, forXr = false, onLost?: () => void): Promise<Made> {
  const webgl = asked() === 'webgl' || (forXr && xrNeedsWebGL()) || !(await adapter());
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: forXr, powerPreference: 'high-performance', forceWebGL: webgl });
  await renderer.init();
  // Unlike the old renderer this one does not pick itself up after the GPU resets, so whoever owns it must start again.
  const report = renderer.onDeviceLost.bind(renderer);
  renderer.onDeviceLost = (info) => { report(info); onLost?.(); };
  renderer.lighting = new LampLighting(8);
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 0.98;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.info.autoReset = false;
  if (forXr) { renderer.xr.enabled = true; renderer.xr.setFoveation(0.85); }
  const backend: Backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'WebGPU' : 'WebGL2';
  return { renderer, backend };
}
