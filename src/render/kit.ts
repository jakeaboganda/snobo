import * as THREE from 'three/webgpu';
import type { ModelRegistry } from '../assets/ModelRegistry.ts';
import { fuse } from './bake.ts';
import { tint } from './shapes.ts';

/** What the named surfaces of the resort models are painted with. All of it is one material, so a station is one draw call. */
const PAINT: Record<string, string> = {
  steel: '#8b98a4', dark: '#2a323a', concrete: '#a3a29c', pad: '#e8751c', rubber: '#1a1c1f', panel: '#e8edf1', glass: '#1d2f3b', accent: '#c23a2b', bullwheel: '#d8a51e', reader: '#1c5f9e', leg: '#8793a0',
  bar: '#d8a51e', cushion: '#2b3f5c', cabin: '#c8352b', cabin_white: '#f2f5f8', rack: '#9aa4ae', roof: '#b3271e', snow: '#f4f8fb', stone: '#a59c90', wall: '#efe6d6', trim: '#8a3b2c', window: '#31465c',
  planks: '#7c4a30', timber: '#5f4530', red: '#e8462f', yellow: '#f3d36a', sign_face: '#eef2f5',
};
const PARTS: Record<string, readonly string[]> = {
  lift_terminal: ['wheel', 'booth', 'post', 'legs'], lift_tower: [], chair_quad: ['safety_bar'], gondola_cabin: [], akakan_hotel: ['windows'], alpine_lodge: ['windows'], trail_signpost: [], boundary_pole: [],
};

export interface KitPart { geometry: THREE.BufferGeometry; pivot: THREE.Vector3 }
const shelf = new Map<string, KitPart>();

/** Fetch the resort models. Whatever fails to load is drawn with the plain shapes instead. */
export async function openKit(models: ModelRegistry): Promise<void> {
  await Promise.all(Object.entries(PARTS).map(async ([name, parts]) => {
    try {
      for (const [part, { surfaces, pivot }] of await models.get(name, parts)) {
        const painted = [...surfaces].map(([m, g]) => ({ geometry: tint(g.clone(), PAINT[m] ?? '#888888') }));
        const joined = fuse(painted).toNonIndexed();
        for (const p of painted) p.geometry.dispose();
        shelf.set(`${name}/${part}`, { geometry: joined, pivot });
      }
    } catch (e) { console.warn(`Drawing ${name} with plain shapes: ${(e as Error).message}`); }
  }));
}

/** A copy to move about and dispose of, or null when the model is not there. */
export function kit(name: string, part = ''): KitPart | null {
  const k = shelf.get(`${name}/${part}`);
  return k ? { geometry: k.geometry.clone(), pivot: k.pivot } : null;
}

/** Move the heights of a shape, to fit a mast or a leg to its place. */
export function restretch(g: THREE.BufferGeometry, y: (y: number) => number, from: THREE.BufferGeometry = g): THREE.BufferGeometry {
  const a = from.getAttribute('position'); const b = g.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < a.count; i++) b.setY(i, y(a.getY(i)));
  b.needsUpdate = true;
  return g;
}
