import { hyp } from '../math/exact.ts';
export interface PisteQuery {
  /** Distance along the run from the top, metres. */
  s: number;
  /** Signed lateral offset; positive is rider's right when facing downhill. */
  d: number;
  /** Unit downhill tangent (horizontal plane). */
  tx: number;
  tz: number;
  /** Only in a network of runs: metres by which the next nearest run is further from its edge. */
  seam?: number;
}

/** Sampled centreline, two metres apart. */
export interface Track { xs: Float32Array; zs: Float32Array; tx: Float32Array; tz: Float32Array; length: number; count: number }

const sq = (v: number) => v * v;
export const LINK_WIDTH = 7;

/** Catmull-Rom centreline resampled to an even arc-length polyline for fast projection queries. */
export class PisteSpline {
  static readonly STEP = 2;
  readonly xs: Float32Array;
  readonly zs: Float32Array;
  readonly tx: Float32Array;
  readonly tz: Float32Array;
  readonly length: number;
  readonly count: number;

  /** `links` are the lengths at each end that narrow down to a path joining the run to its lifts. */
  constructor(points: { x: number; z: number }[], readonly halfWidth: number, readonly links = { lead: 0, tail: 0 }, ready?: Track) {
    if (ready) {
      ({ xs: this.xs, zs: this.zs, tx: this.tx, tz: this.tz, length: this.length, count: this.count } = ready);
      return;
    }
    if (points.length < 2) throw new Error('A piste needs at least two points');
    const first = points[0];
    const last = points[points.length - 1];
    const p = [
      { x: 2 * first.x - points[1].x, z: 2 * first.z - points[1].z }, ...points,
      { x: 2 * last.x - points[points.length - 2].x, z: 2 * last.z - points[points.length - 2].z },
    ];
    const dense: { x: number; z: number; s: number }[] = [];
    let acc = 0;
    for (let i = 1; i < p.length - 2; i++) {
      const [a, b, c, d] = [p[i - 1], p[i], p[i + 1], p[i + 2]];
      const n = Math.max(2, Math.ceil(hyp(c.x - b.x, c.z - b.z)));
      for (let k = dense.length ? 1 : 0; k <= n; k++) {
        const t = k / n;
        const f = (q0: number, q1: number, q2: number, q3: number) =>
          0.5 * (2 * q1 + (q2 - q0) * t + (2 * q0 - 5 * q1 + 4 * q2 - q3) * t * t + (3 * q1 - q0 - 3 * q2 + q3) * t * t * t);
        const x = f(a.x, b.x, c.x, d.x);
        const z = f(a.z, b.z, c.z, d.z);
        const prev = dense[dense.length - 1];
        if (prev) acc += hyp(x - prev.x, z - prev.z);
        dense.push({ x, z, s: acc });
      }
    }
    this.length = acc;
    this.count = Math.floor(acc / PisteSpline.STEP) + 1;
    this.xs = new Float32Array(this.count);
    this.zs = new Float32Array(this.count);
    this.tx = new Float32Array(this.count);
    this.tz = new Float32Array(this.count);
    let j = 1;
    for (let i = 0; i < this.count; i++) {
      const s = i * PisteSpline.STEP;
      while (j < dense.length - 1 && dense[j].s < s) j++;
      const a = dense[j - 1];
      const b = dense[j];
      const t = b.s > a.s ? (s - a.s) / (b.s - a.s) : 0;
      this.xs[i] = a.x + (b.x - a.x) * t;
      this.zs[i] = a.z + (b.z - a.z) * t;
    }
    for (let i = 0; i < this.count; i++) {
      const a = Math.max(0, i - 2);
      const b = Math.min(this.count - 1, i + 2);
      const dx = this.xs[b] - this.xs[a];
      const dz = this.zs[b] - this.zs[a];
      const l = hyp(dx, dz) || 1;
      this.tx[i] = dx / l;
      this.tz[i] = dz / l;
    }
  }

  /** Half the groomed width at `s`: the full run, or the narrow path leading to a lift. */
  widthAt(s: number): number {
    const { lead, tail } = this.links;
    if (!lead && !tail) return this.halfWidth;
    const near = Math.min(lead ? (s - 30) / 70 : 1, tail ? (this.length - 25 - s) / 70 : 1);
    const t = Math.min(1, Math.max(0, near));
    return LINK_WIDTH + (this.halfWidth - LINK_WIDTH) * t * t * (3 - 2 * t);
  }

  /** Metres past the groomed edge for a place found with `nearest`, or negative on the run. Past either end counts too, after some grace. */
  beyond(q: PisteQuery): number { return hyp(q.d, Math.max(0, -q.s - 30, q.s - this.length - 60)) - this.widthAt(q.s); }

  /** Position, tangent and optional lateral offset at distance `s`. */
  at(s: number, lateral = 0): { x: number; z: number; tx: number; tz: number } {
    const f = Math.min(this.count - 1.001, Math.max(0, s / PisteSpline.STEP));
    const i = Math.floor(f);
    const t = f - i;
    let tx = this.tx[i] + (this.tx[i + 1] - this.tx[i]) * t;
    let tz = this.tz[i] + (this.tz[i + 1] - this.tz[i]) * t;
    const l = hyp(tx, tz) || 1;
    tx /= l;
    tz /= l;
    return {
      x: this.xs[i] + (this.xs[i + 1] - this.xs[i]) * t - tz * lateral,
      z: this.zs[i] + (this.zs[i + 1] - this.zs[i]) * t + tx * lateral,
      tx, tz,
    };
  }

  /** Project a point onto the centreline. */
  nearest(x: number, z: number, out: PisteQuery): PisteQuery {
    const COARSE = 8;
    let best = 0;
    let bd = Infinity;
    for (let i = 0; i < this.count; i += COARSE) {
      const q = sq(this.xs[i] - x) + sq(this.zs[i] - z);
      if (q < bd) { bd = q; best = i; }
    }
    const lo = Math.max(0, best - COARSE);
    const hi = Math.min(this.count - 1, best + COARSE);
    for (let i = lo; i <= hi; i++) {
      const q = sq(this.xs[i] - x) + sq(this.zs[i] - z);
      if (q < bd) { bd = q; best = i; }
    }
    const ax = x - this.xs[best];
    const az = z - this.zs[best];
    let along = ax * this.tx[best] + az * this.tz[best];
    if (best > 0 && best < this.count - 1) along = Math.min(PisteSpline.STEP, Math.max(-PisteSpline.STEP, along));
    // Interpolate the tangent so the lateral coordinate stays smooth between samples.
    const nb = Math.min(this.count - 1, Math.max(0, best + (along >= 0 ? 1 : -1)));
    const t = Math.min(1, Math.abs(along) / PisteSpline.STEP);
    let tx = this.tx[best] + (this.tx[nb] - this.tx[best]) * t;
    let tz = this.tz[best] + (this.tz[nb] - this.tz[best]) * t;
    const l = hyp(tx, tz) || 1;
    tx /= l;
    tz /= l;
    out.s = best * PisteSpline.STEP + along;
    out.d = -ax * tz + az * tx;
    out.tx = tx;
    out.tz = tz;
    return out;
  }
}
