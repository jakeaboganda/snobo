import { atan2, hyp } from '../math/exact.ts';
import type { HeightGrid } from '../terrain/DemTerrainField.ts';

export interface Lift { /** Catalog id, for lifts that come from it. */ id?: string; name: string; type: string; points: { x: number; z: number }[] }
interface Point { x: number; z: number }

/** Half the distance between the uphill and downhill cables, metres. */
export const GAUGE = 2.1;
/** Height of the unloading deck over the strap-in area. */
export const DECK = 1.5;
/** Where the rider stands to be picked up, and where the seat lets go, metres along the lift. */
export const LOAD_A = 4.5;
export const UNLOAD_A = -6;
/** The ramp runs from the deck down to the flat between these distances past the top wheel. */
export const RAMP = { from: -4, to: 7 };

const ease = (t: number) => { const k = Math.min(1, Math.max(0, t)); return k * k * (3 - 2 * k); };

/** One end of a lift: `a` metres up the line from the wheel, `r` metres to the right of it. The uphill chairs run at r = +GAUGE. */
export class Station {
  constructor(readonly end: 'base' | 'top', readonly x: number, readonly z: number, readonly ux: number, readonly uz: number, /** Side the riders leave on: +1 right, -1 left, 0 = moves on to the next lift. */ readonly exit: number) {}
  at(a: number, r: number): Point { return { x: this.x + this.ux * a - this.uz * r, z: this.z + this.uz * a + this.ux * r }; }
  local(x: number, z: number): { a: number; r: number } {
    const dx = x - this.x;
    const dz = z - this.z;
    return { a: dx * this.ux + dz * this.uz, r: -dx * this.uz + dz * this.ux };
  }
  get yaw(): number { return atan2(this.ux, -this.uz); }
  /** The groomed platform, in (a, r). */
  get pad(): { a0: number; a1: number; r0: number; r1: number } {
    if (this.end === 'base') return { a0: -17, a1: 11, r0: -5, r1: 11 };
    return { a0: -9, a1: 20, r0: this.exit < 0 ? -18 : -8, r1: this.exit > 0 ? 18 : 11 };
  }
  /** On the platform, grown by `margin`. */
  covers(x: number, z: number, margin = 0): boolean {
    const { a, r } = this.local(x, z);
    const p = this.pad;
    return a > p.a0 - margin && a < p.a1 + margin && r > p.r0 - margin && r < p.r1 + margin;
  }
  /** Metres beyond the platform's edge, below 0 on it. Corners are rounded, so its groomed snow runs out softly. For drawing only. */
  beyond(x: number, z: number): number {
    const { a, r } = this.local(x, z);
    const p = this.pad;
    const round = 4;
    const da = Math.abs(a - (p.a0 + p.a1) / 2) - (p.a1 - p.a0) / 2 - 2 + round;
    const dr = Math.abs(r - (p.r0 + p.r1) / 2) - (p.r1 - p.r0) / 2 - 2 + round;
    return Math.hypot(Math.max(0, da), Math.max(0, dr)) + Math.min(0, Math.max(da, dr)) - round;
  }
  /** Where riders strap in, clear of the ramp. */
  get bench(): Point { return this.at(14, (this.exit || 1) * 10); }
}

/** Lifts that carry a rider from the bottom of each run back to its top, in riding order. */
const ROUTES: Record<string, string[]> = {
  'joshi-hotel-main': ['ホテル第2クワッド', 'ホテル第3クワッド'],
  'champion-a': ['チャンピオン第3クワッド'],
  'riesen-slalom': ['Happo Riesen Quad', 'Alpen Quad'],
  'madarao-giant': ['Super Quad'],
};

export interface RoutePlan {
  lifts: { lift: Lift; base: Station; top: Station }[];
  /** The run joined to the lifts at both ends. */
  path: (Point & { h: number })[];
  /** Metres of `path` before the surveyed run starts and after it ends. */
  lead: number;
  tail: number;
}

/** Join the run to its lifts: from the top bench onto the run, and off its end to the bottom corral. */
export function planRoute(courseId: string, lifts: Lift[], run: { at(s: number): Point; readonly length: number }, heightAlong: (s: number) => number): RoutePlan | null {
  const names = ROUTES[courseId];
  const chosen = names?.map((n) => lifts.find((l) => l.name === n));
  if (!chosen?.length || chosen.some((l) => !l)) return null;
  const legs = (chosen as Lift[]).map((lift, i) => {
    const from = lift.points[0];
    const to = lift.points[lift.points.length - 1];
    const l = hyp(to.x - from.x, to.z - from.z);
    const ux = (to.x - from.x) / l;
    const uz = (to.z - from.z) / l;
    let exit = 0;
    if (i === chosen.length - 1) {
      const p = run.at(60);
      exit = -(p.x - to.x) * uz + (p.z - to.z) * ux >= 0 ? 1 : -1;
    }
    return { lift, base: new Station('base', from.x, from.z, ux, uz, 0), top: new Station('top', to.x, to.z, ux, uz, exit) };
  });
  const { top } = legs[legs.length - 1];
  const { base } = legs[0];
  // Keep the part of the run that lies clear of both stations.
  let first = 0;
  while (first < run.length / 3 && top.local(run.at(first).x, run.at(first).z).a > -55) first += 5;
  let last = run.length - 40;
  while (last > run.length * 0.6 && base.local(run.at(last).x, run.at(last).z).a < 75) last -= 5;
  const body: (Point & { h: number })[] = [];
  const n = Math.round((last - first) / 25);
  for (let i = 0; i <= n; i++) { const s = first + ((last - first) * i) / n; body.push({ ...run.at(s), h: heightAlong(s) }); }
  const link = (pts: Point[]): Point[] => {
    const out = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const k = Math.max(1, Math.round(hyp(b.x - a.x, b.z - a.z) / 40));
      for (let j = 1; j <= k; j++) out.push({ x: a.x + ((b.x - a.x) * j) / k, z: a.z + ((b.z - a.z) * j) / k });
    }
    return out;
  };
  const measure = (pts: Point[]) => pts.slice(1).reduce((s, p, i) => s + hyp(p.x - pts[i].x, p.z - pts[i].z), 0);
  const side = top.exit;
  const above = link([top.bench, top.at(2, side * 15), top.at(-22, side * 15), body[0]]);
  const below = link([body[body.length - 1], base.at(34, 17), base.at(-6, 15)]);
  const lead = measure(above);
  const tail = measure(below);
  let d = lead;
  const headed = above.slice(0, -1).map((p, i) => { if (i) d -= hyp(p.x - above[i - 1].x, p.z - above[i - 1].z); return { ...p, h: body[0].h + d * 0.2 }; });
  d = 0;
  const footed = below.slice(1).map((p, i) => { d += hyp(p.x - below[i].x, p.z - below[i].z); return { ...p, h: body[body.length - 1].h - d * 0.12 }; });
  return { lifts: legs, path: [...headed, ...body, ...footed], lead, tail };
}

/** Level the snow around each station, and build the unloading ramp, straight into the elevation grid. `levels` is where platform heights are read. */
export function gradeStations(grid: HeightGrid, stations: Station[], levels = grid): HeightGrid {
  const data = new Float32Array(grid.data);
  const out = { ...grid, data };
  const { width: w, height: h, cellSize, originX, originZ } = grid;
  // On the second pass the links already lead in and out, so only a narrow seam is blended.
  const FEATHER = levels === grid ? 16 : 6;
  for (const st of stations) {
    const p = st.pad;
    const ref = st.end === 'base' ? st.at(-2, 5) : st.at(5, 3);
    const read = (x: number, z: number) => {
      const c = Math.min(w - 1.001, Math.max(0, (x - originX) / cellSize));
      const r = Math.min(h - 1.001, Math.max(0, (z - originZ) / cellSize));
      const i = Math.floor(c); const j = Math.floor(r); const u = c - i; const v = r - j;
      const k = j * w + i;
      const src = levels.data;
      return (src[k] * (1 - u) + src[k + 1] * u) * (1 - v) + (src[k + w] * (1 - u) + src[k + w + 1] * u) * v;
    };
    const level = read(ref.x, ref.z);
    const reach = 60;
    const c0 = Math.max(0, Math.floor((st.x - reach - originX) / cellSize));
    const c1 = Math.min(w - 1, Math.ceil((st.x + reach - originX) / cellSize));
    const r0 = Math.max(0, Math.floor((st.z - reach - originZ) / cellSize));
    const r1 = Math.min(h - 1, Math.ceil((st.z + reach - originZ) / cellSize));
    for (let j = r0; j <= r1; j++) {
      for (let i = c0; i <= c1; i++) {
        const { a, r } = st.local(originX + i * cellSize, originZ + j * cellSize);
        const off = hyp(Math.max(0, p.a0 - a, a - p.a1), Math.max(0, p.r0 - r, r - p.r1));
        const blend = 1 - ease(off / FEATHER);
        if (blend === 0) continue;
        let want = level;
        if (st.end === 'top') want += DECK * (1 - ease((a - RAMP.from) / (RAMP.to - RAMP.from))) * (1 - ease((Math.abs(r - GAUGE) - 6) / 6));
        // Tilted toward the way out, so riders roll off the bench instead of pushing.
        if (st.exit) want -= 0.1 * Math.max(0, 16 - Math.max(a, p.a0)) * ease((st.exit * r - 9) / 5);
        data[j * w + i] += (want - data[j * w + i]) * blend;
      }
    }
  }
  return out;
}

/** Shape the narrow links at both ends of the run into one even slope, so riders roll out of the top and into the corral without a drop. */
export function gradeLinks(grid: HeightGrid, spline: { at(s: number, d?: number): Point; nearest(x: number, z: number, q: { s: number; d: number; tx: number; tz: number }): { s: number; d: number }; readonly length: number }, read: (x: number, z: number) => number): HeightGrid {
  const data = new Float32Array(grid.data);
  const { width: w, height: h, cellSize, originX, originZ } = grid;
  const q = { s: 0, d: 0, tx: 0, tz: 0 };
  const hs = (s: number) => { const p = spline.at(s); return read(p.x, p.z); };
  for (const [s0, s1] of [[6, 100], [spline.length - 115, spline.length - 14]]) {
    const y0 = hs(s0);
    const y1 = hs(s1);
    const L = s1 - s0;
    // Leave and arrive on the slope that is already there, but never climbing.
    const m0 = Math.min(0, (hs(s0 + 5) - hs(s0 - 5)) / 10) * L;
    const m1 = Math.min(0, (hs(s1 + 5) - hs(s1 - 5)) / 10) * L;
    const profile = (s: number) => {
      const t = (s - s0) / L;
      const t2 = t * t;
      const t3 = t2 * t;
      return (2 * t3 - 3 * t2 + 1) * y0 + (t3 - 2 * t2 + t) * m0 + (3 * t2 - 2 * t3) * y1 + (t3 - t2) * m1;
    };
    const done = new Set<number>();
    for (let s = s0; s <= s1; s += 4) {
      const p = spline.at(s);
      const ci = Math.round((p.x - originX) / cellSize);
      const cj = Math.round((p.z - originZ) / cellSize);
      const n = Math.ceil(24 / cellSize);
      for (let j = Math.max(0, cj - n); j <= Math.min(h - 1, cj + n); j++) {
        for (let i = Math.max(0, ci - n); i <= Math.min(w - 1, ci + n); i++) {
          const k = j * w + i;
          if (done.has(k)) continue;
          done.add(k);
          spline.nearest(originX + i * cellSize, originZ + j * cellSize, q);
          if (q.s < s0 || q.s > s1) continue;
          const blend = 1 - ease((Math.abs(q.d) - 6) / 14);
          if (blend > 0) data[k] += (profile(q.s) - data[k]) * blend;
        }
      }
    }
  }
  return { ...grid, data };
}
