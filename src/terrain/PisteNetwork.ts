import { hyp } from '../math/exact.ts';
import type { RunRecord } from '../resorts/types.ts';
import { LINK_WIDTH, PisteSpline, type PisteQuery, type Track } from './PisteSpline.ts';

interface Point { x: number; z: number }

/** One run, or a narrow path joining runs and lifts. */
export interface PieceSpec {
  id: string;
  line: Point[];
  /** Half the groomed width, metres. */
  half: number;
  /** 0 novice to 5 freeride: decides who rides here. */
  level: number;
  /** 0 groomed, 1 moguls, 2 never groomed. */
  snow: 0 | 1 | 2;
  link: boolean;
  run: RunRecord | null;
}

export interface Piece extends Omit<PieceSpec, 'line'> {
  /** First and last sample in the shared arrays, and their distance coordinates. */
  lo: number;
  hi: number;
  s0: number;
  s1: number;
  /** Where riders who reach the end carry on, as a distance coordinate, or -1 if they stop there. */
  next: number;
}

/** Empty samples between pieces, so nothing on one looks close to anything on the next. */
const GAP = 32;
/** Metres per cell of the lookup map, and samples searched either side of its answer. */
const CELL = 10;
const REFINE = 12;
/** A second run further from its edge than this cannot matter. */
const RIVAL = 30;

/**
 * All runs of a mountain as one long centreline. Every run keeps its own stretch of the distance coordinate `s`,
 * so whatever works along one run works anywhere on the mountain. A map of the hill says which run any place
 * belongs to, which keeps `nearest` as quick here as on a single slope. Mirrored by sim-core/src/terrain.blood.
 */
export class PisteNetwork extends PisteSpline {
  readonly pieces: Piece[];
  /** Half width at every sample. */
  readonly wide: Float32Array;
  /** Which piece every sample belongs to; -1 in the gaps. */
  readonly owner: Int32Array;
  readonly map: { x0: number; z0: number; cell: number; w: number; h: number; first: Int32Array; second: Int32Array };

  constructor(specs: PieceSpec[], box: { minX: number; minZ: number; maxX: number; maxZ: number }) {
    const parts = specs.map((p) => new PisteSpline(p.line, p.half));
    const count = parts.reduce((n, p) => n + p.count, 0) + GAP * Math.max(0, parts.length - 1);
    const t: Track = { xs: new Float32Array(count), zs: new Float32Array(count), tx: new Float32Array(count), tz: new Float32Array(count), length: (count - 1) * PisteSpline.STEP, count };
    const wide = new Float32Array(count);
    const owner = new Int32Array(count).fill(-1);
    const pieces: Piece[] = [];
    let at = 0;
    parts.forEach((p, k) => {
      for (const key of ['xs', 'zs', 'tx', 'tz'] as const) t[key].set(p[key], at);
      wide.fill(p.halfWidth, at, at + p.count);
      owner.fill(k, at, at + p.count);
      const hi = at + p.count - 1;
      const { line: _, ...rest } = specs[k];
      pieces.push({ ...rest, lo: at, hi, s0: at * PisteSpline.STEP, s1: hi * PisteSpline.STEP, next: -1 });
      if (k < parts.length - 1) {
        // The gap repeats the end of one run, then the start of the next.
        for (let i = 1; i <= GAP; i++) {
          const from = i <= GAP / 2 ? [p, p.count - 1] as const : [parts[k + 1], 0] as const;
          for (const key of ['xs', 'zs', 'tx', 'tz'] as const) t[key][hi + i] = from[0][key][from[1]];
          wide[hi + i] = from[0].halfWidth;
        }
      }
      at = hi + 1 + GAP;
    });
    super([], Math.max(...specs.map((p) => p.half)), undefined, t);
    this.pieces = pieces;
    this.wide = wide;
    this.owner = owner;
    const w = Math.ceil((box.maxX - box.minX) / CELL) + 1;
    const h = Math.ceil((box.maxZ - box.minZ) / CELL) + 1;
    this.map = { x0: box.minX, z0: box.minZ, cell: CELL, w, h, first: new Int32Array(w * h).fill(-1), second: new Int32Array(w * h).fill(-1) };
    this.chart();
  }

  /** Fill the map: every run's samples spread outwards from cell to cell, keeping the best two runs in each. */
  private chart(): void {
    const { x0, z0, w, h, first, second } = this.map;
    const m1 = new Float32Array(w * h).fill(Infinity);
    const m2 = new Float32Array(w * h).fill(Infinity);
    const { xs, zs, wide, owner } = this;
    const offer = (c: number, x: number, z: number, i: number): void => {
      if (i < 0) return;
      const m = Math.hypot(xs[i] - x, zs[i] - z) - wide[i];
      const a = first[c];
      if (a >= 0 && owner[a] === owner[i]) { if (m < m1[c]) { m1[c] = m; first[c] = i; } return; }
      if (m < m1[c]) { m2[c] = m1[c]; second[c] = a; m1[c] = m; first[c] = i; }
      else if (m < m2[c]) { m2[c] = m; second[c] = i; }
    };
    for (let i = 0; i < this.count; i++) {
      if (owner[i] < 0) continue;
      const c = Math.min(w - 1, Math.max(0, Math.floor((xs[i] - x0) / CELL)));
      const r = Math.min(h - 1, Math.max(0, Math.floor((zs[i] - z0) / CELL)));
      offer(r * w + c, x0 + (c + 0.5) * CELL, z0 + (r + 0.5) * CELL, i);
    }
    const spread = (r: number, c: number, dr: number, dc: number) => {
      const r2 = r + dr;
      const c2 = c + dc;
      if (r2 < 0 || c2 < 0 || r2 >= h || c2 >= w) return;
      const x = x0 + (c + 0.5) * CELL;
      const z = z0 + (r + 0.5) * CELL;
      offer(r * w + c, x, z, first[r2 * w + c2]);
      offer(r * w + c, x, z, second[r2 * w + c2]);
    };
    for (let pass = 0; pass < 2; pass++) {
      for (let r = 0; r < h; r++) {
        for (let c = 0; c < w; c++) { spread(r, c, -1, -1); spread(r, c, -1, 0); spread(r, c, -1, 1); spread(r, c, 0, -1); }
        for (let c = w - 1; c >= 0; c--) spread(r, c, 0, 1);
      }
      for (let r = h - 1; r >= 0; r--) {
        for (let c = w - 1; c >= 0; c--) { spread(r, c, 1, 1); spread(r, c, 1, 0); spread(r, c, 1, -1); spread(r, c, 0, 1); }
        for (let c = 0; c < w; c++) spread(r, c, 0, -1);
      }
    }
    for (let c = 0; c < w * h; c++) if (m2[c] - m1[c] > RIVAL) second[c] = -1;
  }

  /** Average pitch of all runs, degrees, from the pitch at every sample. */
  meanOf(pitches: ArrayLike<number>): number {
    let sum = 0;
    let n = 0;
    for (let i = 0; i < this.count; i++) if (this.owner[i] >= 0) { sum += pitches[i]; n++; }
    return sum / n;
  }

  pieceAt(s: number): Piece { return this.pieces[Math.max(0, this.owner[Math.min(this.count - 1, Math.max(0, Math.floor(s / PisteSpline.STEP)))])]; }

  override widthAt(s: number): number {
    const f = Math.min(this.count - 1.001, Math.max(0, s / PisteSpline.STEP));
    const i = Math.floor(f);
    return this.wide[i] + (this.wide[i + 1] - this.wide[i]) * (f - i);
  }

  /** `nearest` already counts the way past an end into `d`. */
  override beyond(q: PisteQuery): number { return Math.abs(q.d) - this.widthAt(q.s); }

  private best = 0;
  /** Closest sample to a point near sample `i`, on the same piece; its squared distance is returned. */
  private refine(i: number, x: number, z: number): number {
    const p = this.pieces[this.owner[i]];
    const lo = Math.max(p.lo, i - REFINE);
    const hi = Math.min(p.hi, i + REFINE);
    let bd = Infinity;
    for (let k = lo; k <= hi; k++) {
      const dx = this.xs[k] - x;
      const dz = this.zs[k] - z;
      const q = dx * dx + dz * dz;
      if (q < bd) { bd = q; this.best = k; }
    }
    return bd;
  }

  override nearest(x: number, z: number, out: PisteQuery): PisteQuery {
    const { map } = this;
    const c = Math.min(map.w - 1, Math.max(0, Math.floor((x - map.x0) / map.cell)));
    const r = Math.min(map.h - 1, Math.max(0, Math.floor((z - map.z0) / map.cell)));
    const at = r * map.w + c;
    let m = Math.sqrt(this.refine(map.first[at], x, z)) - this.wide[this.best];
    let i = this.best;
    let seam = 1000;
    if (map.second[at] >= 0) {
      const n = Math.sqrt(this.refine(map.second[at], x, z)) - this.wide[this.best];
      seam = Math.abs(n - m);
      if (n < m) { m = n; i = this.best; }
    }
    this.project(i, x, z, out);
    out.seam = seam;
    return out;
  }

  /** The nearest place on one particular piece, wherever it is. */
  nearestOn(p: Piece, x: number, z: number, out: PisteQuery): PisteQuery {
    let bd = Infinity;
    let best = p.lo;
    for (let k = p.lo; k <= p.hi; k++) {
      const dx = this.xs[k] - x;
      const dz = this.zs[k] - z;
      const q = dx * dx + dz * dz;
      if (q < bd) { bd = q; best = k; }
    }
    return this.project(best, x, z, out);
  }

  /** The nearest place on the piece that holds `s`, within a few metres of it. */
  nearestNear(s: number, x: number, z: number, out: PisteQuery): PisteQuery {
    this.refine(Math.min(this.count - 1, Math.max(0, Math.floor(s / PisteSpline.STEP))), x, z);
    return this.project(this.best, x, z, out);
  }

  private project(i: number, x: number, z: number, out: PisteQuery): PisteQuery {
    const p = this.pieces[this.owner[i]];
    const STEP = PisteSpline.STEP;
    const ax = x - this.xs[i];
    const az = z - this.zs[i];
    let along = ax * this.tx[i] + az * this.tz[i];
    let past = 0;
    if (i === p.lo && along < 0) { past = -along; along = 0; } else if (i === p.hi && along > 0) { past = along; along = 0; }
    along = Math.min(STEP, Math.max(-STEP, along));
    const nb = Math.min(p.hi, Math.max(p.lo, i + (along >= 0 ? 1 : -1)));
    const t = Math.min(1, Math.abs(along) / STEP);
    let tx = this.tx[i] + (this.tx[nb] - this.tx[i]) * t;
    let tz = this.tz[i] + (this.tz[nb] - this.tz[i]) * t;
    const l = hyp(tx, tz) || 1;
    tx /= l;
    tz /= l;
    const d = -ax * tz + az * tx;
    out.s = i * STEP + along;
    // Past an end the distance is measured straight to it, so the edge of the run is round there.
    out.d = past > 0 ? (d < 0 ? -1 : 1) * hyp(d, past) : d;
    out.tx = tx;
    out.tz = tz;
    return out;
  }
}

/** Half width of a connecting path. */
export const PATH = LINK_WIDTH;
