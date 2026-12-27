import * as THREE from 'three/webgpu';

/** Lettering on signs. */
export const FONT = '"Barlow Semi Condensed", "Noto Sans CJK JP", "Hiragino Sans", "Yu Gothic", sans-serif';

export function tint(g: THREE.BufferGeometry, color: string | ((x: number, y: number, z: number) => THREE.Color)): THREE.BufferGeometry {
  const flat = g.index ? g.toNonIndexed() : g;
  flat.deleteAttribute('uv');
  const p = flat.getAttribute('position');
  const out = new Float32Array(p.count * 3);
  const fixed = typeof color === 'string' ? new THREE.Color(color) : null;
  for (let i = 0; i < p.count; i++) (fixed ?? (color as (x: number, y: number, z: number) => THREE.Color)(p.getX(i), p.getY(i), p.getZ(i))).toArray(out, i * 3);
  flat.setAttribute('color', new THREE.BufferAttribute(out, 3));
  return flat;
}
export const box = (w: number, h: number, d: number, x: number, y: number, z: number, color: string) => tint(new THREE.BoxGeometry(w, h, d).translate(x, y, z), color);
