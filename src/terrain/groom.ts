import type { HeightGrid } from './DemTerrainField.ts';
import type { PisteSpline } from './PisteSpline.ts';

export const GROOM_RADIUS = 7;

/**
 * Gaussian-smooth only the groomed corridor (feathered over 10 m past its edge). The kernel is small
 * against rollers and pitch changes, so grades survive while LiDAR micro-noise does not.
 */
export function groomCorridor(grid: HeightGrid, spline: PisteSpline, radius = GROOM_RADIUS): HeightGrid {
  const { data, width: w, height: h, cellSize } = grid;
  const out = new Float32Array(data);
  const reach = Math.max(1, Math.ceil((radius * 1.5) / cellSize));
  const sigma = radius / 2;
  const kernel: { dx: number; dz: number; g: number }[] = [];
  for (let dz = -reach; dz <= reach; dz++) {
    for (let dx = -reach; dx <= reach; dx++) {
      kernel.push({ dx, dz, g: Math.exp(-((dx * dx + dz * dz) * cellSize * cellSize) / (2 * sigma * sigma)) });
    }
  }
  const q = { s: 0, d: 0, tx: 0, tz: 0 };
  const done = new Uint8Array(w * h);
  const pad = Math.ceil((spline.halfWidth + 12) / cellSize);
  for (let i = 0; i < spline.count; i += 2) {
    const ci = Math.round((spline.xs[i] - grid.originX) / cellSize);
    const ri = Math.round((spline.zs[i] - grid.originZ) / cellSize);
    for (let r = Math.max(reach, ri - pad); r <= Math.min(h - 1 - reach, ri + pad); r++) {
      for (let c = Math.max(reach, ci - pad); c <= Math.min(w - 1 - reach, ci + pad); c++) {
        const k = r * w + c;
        if (done[k]) continue;
        done[k] = 1;
        spline.nearest(grid.originX + c * cellSize, grid.originZ + r * cellSize, q);
        const blend = Math.min(1, Math.max(0, (spline.widthAt(q.s) + 10 - Math.abs(q.d)) / 10));
        if (blend === 0) continue;
        let sum = 0;
        let weight = 0;
        for (const e of kernel) {
          sum += data[(r + e.dz) * w + c + e.dx] * e.g;
          weight += e.g;
        }
        out[k] = data[k] + (sum / weight - data[k]) * blend;
      }
    }
  }
  return { ...grid, data: out };
}
