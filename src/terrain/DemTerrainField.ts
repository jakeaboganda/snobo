/** Regular grid of elevations in local metres. Row 0 is north; +row = +z = south. */
export interface HeightGrid {
  data: Float32Array;
  width: number;
  height: number;
  cellSize: number;
  originX: number;
  originZ: number;
}

export interface SurfaceSample { h: number; hx: number; hz: number }
export interface Vec3 { x: number; y: number; z: number }

const POLE = Math.sqrt(3) - 2;

/** In-place recursive prefilter turning samples into interpolating cubic B-spline coefficients. */
function prefilterLine(c: Float64Array, n: number): void {
  if (n < 2) return;
  let sum = 0;
  let zk = 1;
  const horizon = Math.min(n, 24);
  for (let k = 0; k < horizon; k++) {
    sum += c[k] * zk;
    zk *= POLE;
  }
  c[0] = 6 * sum;
  for (let k = 1; k < n; k++) c[k] = 6 * c[k] + POLE * c[k - 1];
  c[n - 1] = (POLE / (POLE * POLE - 1)) * (c[n - 1] + POLE * c[n - 2]);
  for (let k = n - 2; k >= 0; k--) c[k] = POLE * (c[k + 1] - c[k]);
}

/**
 * Interpolating bicubic B-spline surface. Like Catmull-Rom it passes through every DEM sample,
 * but it is C2 rather than C1, which is what makes the analytic *normal* C1-continuous.
 */
export class DemTerrainField {
  private readonly coef: Float32Array;
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
  private readonly tmp: SurfaceSample = { h: 0, hx: 0, hz: 0 };

  constructor(readonly grid: HeightGrid) {
    const { width: w, height: h, data } = grid;
    if (w < 4 || h < 4 || data.length !== w * h) throw new Error(`Invalid height grid ${w}x${h} with ${data.length} samples`);
    this.minX = grid.originX;
    this.minZ = grid.originZ;
    this.maxX = grid.originX + (w - 1) * grid.cellSize;
    this.maxZ = grid.originZ + (h - 1) * grid.cellSize;
    this.coef = new Float32Array(w * h);
    const line = new Float64Array(Math.max(w, h));
    for (let r = 0; r < h; r++) {
      for (let c = 0; c < w; c++) line[c] = data[r * w + c];
      prefilterLine(line, w);
      for (let c = 0; c < w; c++) this.coef[r * w + c] = line[c];
    }
    for (let c = 0; c < w; c++) {
      for (let r = 0; r < h; r++) line[r] = this.coef[r * w + c];
      prefilterLine(line, h);
      for (let r = 0; r < h; r++) this.coef[r * w + c] = line[r];
    }
  }

  contains(x: number, z: number, margin = 0): boolean {
    return x >= this.minX + margin && x <= this.maxX - margin && z >= this.minZ + margin && z <= this.maxZ - margin;
  }

  /** Height and its analytic world-space partial derivatives. Positions are clamped to the grid. */
  sample(x: number, z: number, out: SurfaceSample): SurfaceSample {
    const { width: w, height: h, cellSize } = this.grid;
    const gx = Math.min(w - 1, Math.max(0, (x - this.minX) / cellSize));
    const gz = Math.min(h - 1, Math.max(0, (z - this.minZ) / cellSize));
    const ix = Math.min(w - 2, Math.floor(gx));
    const iz = Math.min(h - 2, Math.floor(gz));
    const u = gx - ix;
    const v = gz - iz;
    const u1 = 1 - u;
    const wx0 = (u1 * u1 * u1) / 6;
    const wx1 = (3 * u * u * u - 6 * u * u + 4) / 6;
    const wx3 = (u * u * u) / 6;
    const wx2 = 1 - wx0 - wx1 - wx3;
    const dx0 = -0.5 * u1 * u1;
    const dx1 = 1.5 * u * u - 2 * u;
    const dx3 = 0.5 * u * u;
    const dx2 = -(dx0 + dx1 + dx3);
    const v1 = 1 - v;
    let hh = 0;
    let hx = 0;
    let hz = 0;
    const c0 = ix === 0 ? 1 : ix - 1; // mirrored boundary, matching the prefilter
    const c3 = ix + 2 >= w ? w - 2 : ix + 2;
    for (let j = 0; j < 4; j++) {
      let r = iz - 1 + j;
      if (r < 0) r = 1;
      else if (r >= h) r = h - 2;
      const o = r * w;
      const a = this.coef[o + c0];
      const b = this.coef[o + ix];
      const c = this.coef[o + ix + 1];
      const d = this.coef[o + c3];
      const row = a * wx0 + b * wx1 + c * wx2 + d * wx3;
      const drow = a * dx0 + b * dx1 + c * dx2 + d * dx3;
      let wz: number;
      let dz: number;
      if (j === 0) { wz = (v1 * v1 * v1) / 6; dz = -0.5 * v1 * v1; }
      else if (j === 1) { wz = (3 * v * v * v - 6 * v * v + 4) / 6; dz = 1.5 * v * v - 2 * v; }
      else if (j === 2) { wz = (3 * v1 * v1 * v1 - 6 * v1 * v1 + 4) / 6; dz = -(1.5 * v1 * v1 - 2 * v1); }
      else { wz = (v * v * v) / 6; dz = 0.5 * v * v; }
      hh += row * wz;
      hx += drow * wz;
      hz += row * dz;
    }
    out.h = hh;
    out.hx = hx / cellSize;
    out.hz = hz / cellSize;
    return out;
  }

  getHeightAt(x: number, z: number): number {
    return this.sample(x, z, this.tmp).h;
  }

  getNormalAt(x: number, z: number, out: Vec3 = { x: 0, y: 1, z: 0 }): Vec3 {
    const s = this.sample(x, z, this.tmp);
    const inv = 1 / Math.hypot(s.hx, 1, s.hz);
    out.x = -s.hx * inv;
    out.y = inv;
    out.z = -s.hz * inv;
    return out;
  }
}
