import * as THREE from 'three/webgpu';
import { camberAt, halfWidth, type BoardConfig, type Shape } from './config.ts';

/** Every template is flat, 1.60 m long and 0.30 m wide; the app gives it its real dimensions. */
const TEMPLATE_HALF = 0.8;
const TEMPLATE_WIDE = 0.15;
export const TEMPLATE: Record<Shape, string> = { true_twin: 'snowboard_twin', directional_twin: 'snowboard_twin', directional: 'snowboard_directional', swallowtail: 'snowboard_swallowtail', alpine_carve: 'snowboard_alpine' };

/** Height of the topsheet above the base underfoot, metres. */
export const DECK_THICK = 0.0104;

/**
 * Bend a template into a board: length, waist, sidecut, taper and camber all come from the numbers the physics uses.
 * `from` holds the template's own vertices; `g` is rewritten in place, so sliders can drag it every frame.
 * `drama` exaggerates the camber, which on a real board is only a few millimetres.
 */
export function shapeDeck(g: THREE.BufferGeometry, from: Float32Array, c: BoardConfig, drama = 1): void {
  const pos = g.getAttribute('position') as THREE.BufferAttribute;
  const uv = g.getAttribute('uv') as THREE.BufferAttribute | undefined;
  const half = c.lengthCm / 200;
  for (let i = 0; i < pos.count; i++) {
    const across = from[i * 3] / TEMPLATE_WIDE;
    const along = from[i * 3 + 2] / TEMPLATE_HALF;
    const z = along * half;
    pos.setXYZ(i, across * halfWidth(c, z), from[i * 3 + 1] + camberAt(c, z) * drama, z);
    uv?.setXY(i, across * 0.5 + 0.5, along * 0.5 + 0.5);
  }
  pos.needsUpdate = true;
  if (uv) uv.needsUpdate = true;
  g.computeVertexNormals();
  g.computeBoundingSphere();
}

/** Where a boot stands along the board, metres behind its middle, and how far it is turned, radians. Front first. */
export function mounts(c: BoardConfig): readonly { z: number; turn: number }[] {
  const back = c.setbackMm / 1000;
  const half = c.stanceWidthCm / 200;
  const side = c.stance === 'regular' ? 1 : -1;
  const rad = Math.PI / 180;
  // Positive angles point the toes toward the nose.
  return [{ z: back - half, turn: c.frontBindingDeg * rad * side }, { z: back + half, turn: c.rearBindingDeg * rad * side }];
}

const px = (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, c: string) => { ctx.fillStyle = c; ctx.fillRect(x, y, w, h); };
const rand = (seed: number) => () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };

/**
 * Heights of the volcano in contour steps, one row and column more than the picture. Every term is something of x times
 * something of y, so the slow functions are only worked out along the two edges.
 */
function volcano(w: number, h: number): Float32Array {
  const along = (n: number, f: (t: number) => number) => Float64Array.from({ length: n + 1 }, (_, i) => f(i / n));
  const terms: [Float64Array, Float64Array][] = [
    [along(w, (x) => Math.exp(-((x - 0.62) ** 2) * 5)), along(h, (y) => Math.exp(-(((y - 0.24) * 4) ** 2) * 0.9))],
    [along(w, (x) => 0.55 * Math.exp(-((x - 0.2) ** 2) * 7)), along(h, (y) => Math.exp(-(((y - 0.72) * 4) ** 2) * 0.8))],
    [along(w, (x) => 0.07 * Math.sin(x * 9)), along(h, (y) => Math.cos(y * 21))], [along(w, (x) => 0.07 * Math.cos(x * 9)), along(h, (y) => Math.sin(y * 21))],
    [along(w, (x) => 0.05 * Math.cos(x * 6)), along(h, (y) => Math.sin(y * 47))], [along(w, (x) => -0.05 * Math.sin(x * 6)), along(h, (y) => Math.cos(y * 47))],
  ];
  const out = new Float32Array((w + 1) * (h + 1));
  for (const [across, down] of terms) for (let y = 0, i = 0; y <= h; y++) { const k = down[y] * 17; for (let x = 0; x <= w; x++) out[i++] += across[x] * k; }
  return out;
}

/** The graphic, nose at the top, and how rough each spot is. */
export function topsheet(c: BoardConfig, w = 512, h = 2048): { map: THREE.CanvasTexture; rough: THREE.CanvasTexture } {
  const paint = document.createElement('canvas');
  const matt = document.createElement('canvas');
  paint.width = matt.width = w; paint.height = matt.height = h;
  const a = paint.getContext('2d')!;
  const b = matt.getContext('2d')!;
  const r = rand(7);
  px(a, 0, 0, w, h, c.primary);
  px(b, 0, 0, w, h, '#fff');
  if (c.topsheetPattern === 'myoko_topo') {
    // Contour lines of an imagined volcano.
    const height = volcano(w, h);
    const image = a.getImageData(0, 0, w, h);
    const ink = new THREE.Color(c.accent);
    const [cr, cg, cb] = ink.getHex(THREE.SRGBColorSpace).toString(16).padStart(6, '0').match(/../g)!.map((v) => parseInt(v, 16));
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const at = y * (w + 1) + x; const v = height[at];
      const slope = Math.hypot(height[at + 1] - v, height[at + w + 1] - v) + 1e-6;
      const major = Math.round(v) % 5 === 0;
      const d = Math.abs(v - Math.round(v)) / slope;
      const k = Math.max(0, Math.min(1, (major ? 2.6 : 1.2) - d + 0.5)) * (major ? 0.95 : 0.6);
      if (k > 0) { const o = (y * w + x) * 4; image.data[o] += (cr - image.data[o]) * k; image.data[o + 1] += (cg - image.data[o + 1]) * k; image.data[o + 2] += (cb - image.data[o + 2]) * k; }
    }
    a.putImageData(image, 0, 0);
  } else if (c.topsheetPattern === 'wood_veneer') {
    for (let i = 0; i < 900; i++) {
      const x = r() * w; const dark = r() < 0.55;
      a.strokeStyle = dark ? 'rgba(25,12,4,0.16)' : 'rgba(255,214,160,0.13)'; a.lineWidth = 0.6 + r() * 2.2; a.beginPath();
      for (let y = -40; y <= h + 40; y += 40) a.lineTo(x + 11 * Math.sin(y * 0.0021 + x * 0.02) + 5 * Math.sin(y * 0.0083 + x * 0.05), y);
      a.stroke();
    }
    px(a, w * 0.47, 0, w * 0.06, h, c.accent); px(b, w * 0.47, 0, w * 0.06, h, '#777');
  } else if (c.topsheetPattern === 'alpine_stripes') {
    a.save(); a.translate(w / 2, h / 2); a.rotate(-0.5);
    [[-700, 150], [-480, 40], [140, 220], [420, 60], [540, 24]].forEach(([y, t], i) => px(a, -w * 2, y, w * 4, t, i % 2 ? '#f3f2ee' : c.accent));
    a.restore();
  } else if (c.topsheetPattern === 'carbon_weave') {
    const s = 8;
    for (let y = 0; y < h; y += s) for (let x = 0; x < w; x += s) { const over = ((x + y) / s) % 4 < 2; px(a, x, y, s, s, over ? '#23262b' : '#15171a'); px(b, x, y, s, s, over ? '#8a8a8a' : '#d0d0d0'); }
    px(a, w * 0.12, 0, w * 0.05, h, c.primary); px(a, w * 0.83, 0, w * 0.05, h, c.primary); px(a, 0, h * 0.86, w, h * 0.012, c.accent);
  } else {
    px(a, 0, h * 0.5 - 3, w, 6, c.accent);
  }
  // The name, once at the nose and once at the tail.
  a.fillStyle = c.accent; a.textAlign = 'center'; a.textBaseline = 'middle';
  a.font = `700 ${Math.round(w * 0.17)}px "Noto Sans CJK JP", "Noto Sans JP", system-ui, sans-serif`;
  for (const [y, turn] of [[h * 0.135, 0], [h * 0.865, Math.PI]] as const) { a.save(); a.translate(w / 2, y); a.rotate(turn); a.lineWidth = 10; a.strokeStyle = c.topsheetPattern === 'carbon_weave' ? '#15171a' : c.primary; a.strokeText('スノボー', 0, 0); a.fillText('スノボー', 0, 0); a.restore(); }
  const map = new THREE.CanvasTexture(paint);
  map.colorSpace = THREE.SRGBColorSpace;
  const rough = new THREE.CanvasTexture(matt);
  for (const t of [map, rough]) { t.flipY = false; t.anisotropy = 8; }
  return { map, rough };
}

export const FINISH = { matte: { roughness: 0.62, clearcoat: 0.08 }, gloss_clearcoat: { roughness: 0.34, clearcoat: 1 }, satin_carbon: { roughness: 0.42, clearcoat: 0.5 } } as const;
