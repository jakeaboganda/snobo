import type { HeightGrid } from './DemTerrainField.ts';
import type { PisteSpline } from './PisteSpline.ts';

function hash(ix: number, iz: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/** Value noise in -1..1 with a quintic fade. */
export function noise2(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const f = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const u = f(x - ix);
  const v = f(z - iz);
  const a = hash(ix, iz) + (hash(ix + 1, iz) - hash(ix, iz)) * u;
  const b = hash(ix, iz + 1) + (hash(ix + 1, iz + 1) - hash(ix, iz + 1)) * u;
  return (a + (b - a) * v) * 2 - 1;
}

/** Least-squares plane h = a + b x + c z. */
function fitPlane(p: { x: number; z: number; h: number }[]): (x: number, z: number) => number {
  const n = p.length;
  const mx = p.reduce((s, q) => s + q.x, 0) / n;
  const mz = p.reduce((s, q) => s + q.z, 0) / n;
  const mh = p.reduce((s, q) => s + q.h, 0) / n;
  let xx = 1; let zz = 1; let xz = 0; let xh = 0; let zh = 0;
  for (const q of p) {
    const dx = q.x - mx; const dz = q.z - mz; const dh = q.h - mh;
    xx += dx * dx; zz += dz * dz; xz += dx * dz; xh += dx * dh; zh += dz * dh;
  }
  // Ridge term: near-straight runs leave the cross-slope direction almost undetermined.
  const ridge = 0.15 * (xx + zz);
  xx += ridge; zz += ridge;
  const det = xx * zz - xz * xz;
  const b = (xh * zz - zh * xz) / det;
  const c = (zh * xx - xh * xz) / det;
  return (x, z) => mh + b * (x - mx) + c * (z - mz);
}

/**
 * Procedural mountain used when no baked DEM is present: a noisy flank fitted to the run, with the
 * run's surveyed elevation profile carved into a wide corridor so pitch grades still match reality.
 */
export function proceduralGrid(
  extent: { minX: number; minZ: number; maxX: number; maxZ: number }, cellSize: number,
  run: { x: number; z: number; h: number }[], spline: PisteSpline,
): HeightGrid {
  const width = Math.floor((extent.maxX - extent.minX) / cellSize) + 1;
  const height = Math.floor((extent.maxZ - extent.minZ) / cellSize) + 1;
  const data = new Float32Array(width * height);
  const plane = fitPlane(run);
  const top = Math.max(...run.map((p) => p.h));
  const bottom = Math.min(...run.map((p) => p.h));

  const profile = new Float32Array(spline.count);
  const q = { s: 0, d: 0, tx: 0, tz: 0 };
  const keys = run.map((p) => ({ s: spline.nearest(p.x, p.z, q).s, h: p.h }));
  for (let i = 0; i < spline.count; i++) {
    const s = i * 2;
    let k = 1;
    while (k < keys.length - 1 && keys[k].s < s) k++;
    const t = Math.min(1, Math.max(0, (s - keys[k - 1].s) / Math.max(1, keys[k].s - keys[k - 1].s)));
    profile[i] = keys[k - 1].h + (keys[k].h - keys[k - 1].h) * t;
  }
  // Round off the piecewise-linear knots.
  const smooth = new Float32Array(spline.count);
  for (let i = 0; i < spline.count; i++) {
    let sum = 0;
    let w = 0;
    for (let j = -14; j <= 14; j++) {
      const g = Math.exp(-(j * j) / 72);
      const at = i + j;
      const c = Math.min(spline.count - 1, Math.max(0, at));
      const edge = c === 0 ? profile[0] - profile[1] : profile[spline.count - 2] - profile[spline.count - 1];
      sum += (profile[c] - (at - c) * edge) * g;
      w += g;
    }
    smooth[i] = sum / w;
  }

  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      const x = extent.minX + c * cellSize;
      const z = extent.minZ + r * cellSize;
      const rough = 26 * noise2(x / 420, z / 420) + 9 * noise2(x / 150 + 31, z / 150) + 2.5 * noise2(x / 55, z / 55 + 17);
      const flank = Math.min(top + 600, Math.max(bottom - 120, plane(x, z))) + rough;
      spline.nearest(x, z, q);
      const dist = Math.hypot(q.d, Math.max(0, -q.s, q.s - spline.length));
      const t = Math.min(1, Math.max(0, (dist - spline.halfWidth - 12) / 170));
      const f = t * t * (3 - 2 * t);
      const i = Math.min(spline.count - 1.001, Math.max(0, q.s / 2));
      const i0 = Math.floor(i);
      const p = smooth[i0] + (smooth[i0 + 1] - smooth[i0]) * (i - i0) + 0.35 * noise2(x / 45, z / 45);
      data[r * width + c] = p + (flank - p) * f;
    }
  }
  return { data, width, height, cellSize, originX: extent.minX, originZ: extent.minZ };
}
