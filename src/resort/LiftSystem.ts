import { cos, hyp, hyp3, sin } from '../math/exact.ts';
import { GAUGE, LOAD_A, UNLOAD_A, type Lift, type Station } from './stations.ts';

/** Cable to seat, metres, and cable height over the snow inside a station. */
export const HANGER = 3;
export const STATION_CABLE = 3.5;
export const LINE_SPEED = 5;
export const STATION_SPEED = 1;
const INTERVAL = 9;
const TOWER = 10;
const STEP = 0.5;

export interface CablePoint { x: number; y: number; z: number; /** Unit direction of travel. */ tx: number; ty: number; tz: number }
export interface Tower { x: number; z: number; ground: number; top: number; /** Cable distance from the base wheel. */ s: number }

/** Remainder that is never negative. */
const wrap = (v: number, m: number) => v - Math.floor(v / m) * m;

/** Mixes integers into 0..1. */
export function roll(...n: number[]): number {
  let h = 0x9e3779b9;
  for (const v of n) { h = Math.imul(h ^ (v | 0), 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16; }
  return (h >>> 0) / 4294967296;
}

/**
 * One detachable quad. Everything about it is a function of time: chair number k passes the loading
 * line at k * interval, so any moment of a run can be drawn or replayed without stored state.
 */
export class LiftLine {
  readonly towers: Tower[] = [];
  /** Cable length one way, and all the way round. */
  readonly length: number;
  readonly loop: number;
  /** Seconds for one full circuit, chairs on the line, and seconds between them. */
  readonly period: number;
  readonly count: number;
  readonly interval: number;
  /** Seconds from the loading line to the point where the seat lets go. */
  readonly rideTime: number;
  readonly loadS: number;
  readonly unloadS: number;
  readonly px: number[] = [];
  readonly py: number[] = [];
  readonly pz: number[] = [];
  readonly cum: number[] = [0];
  /** Seconds since the loading line at each STEP of the loop. */
  readonly clock: Float64Array;
  readonly loadClock: number;

  constructor(readonly lift: Lift, readonly base: Station, readonly top: Station, height: (x: number, z: number) => number) {
    const span = hyp(top.x - base.x, top.z - base.z);
    // Crowded survey points are dropped so towers stay plausibly spaced. All are laid onto the straight line.
    const along = [0];
    for (const p of lift.points.slice(1, -1)) {
      const { a } = base.local(p.x, p.z);
      if (a - along[along.length - 1] > 28 && span - a > 28) along.push(a);
    }
    const on = (a: number) => ({ x: base.x + base.ux * a, z: base.z + base.uz * a });
    const h0 = height(base.at(LOAD_A, GAUGE).x, base.at(LOAD_A, GAUGE).z) + STATION_CABLE;
    const deck = top.at(UNLOAD_A, GAUGE);
    const h1 = height(deck.x, deck.z) + STATION_CABLE;
    const posts = [{ a: 0, y: h0 }, { a: 9, y: h0 }, ...along.slice(1).map((a) => ({ a, y: height(on(a).x, on(a).z) + TOWER })), { a: span - 9, y: h1 }, { a: span, y: h1 }];
    const add = (a: number, y: number) => {
      const p = on(a);
      const i = this.px.length;
      this.px.push(p.x); this.py.push(y); this.pz.push(p.z);
      if (i) this.cum.push(this.cum[i - 1] + hyp3(p.x - this.px[i - 1], y - this.py[i - 1], p.z - this.pz[i - 1]));
    };
    for (let i = 1; i < posts.length; i++) {
      const p = posts[i - 1];
      const q = posts[i];
      const run = q.a - p.a;
      // A cable hanging between two towers: y = c cosh(x / c), sagging about 1.8% of the span.
      const c = run / (8 * 0.018);
      const n = i === 1 || i === posts.length - 1 ? 1 : Math.max(2, Math.ceil(run / 4));
      for (let k = i === 1 ? 0 : 1; k <= n; k++) {
        const t = k / n;
        const a = p.a + run * t;
        const sag = n === 1 ? 0 : c * (Math.cosh((run * (t - 0.5)) / c) - Math.cosh(run / 2 / c));
        const g = on(a);
        const clear = 3.7 + 2.8 * Math.min(1, Math.max(0, Math.min(a, span - a) - 9) / 35);
        const y = p.y + (q.y - p.y) * t + sag;
        add(a, n === 1 ? y : Math.max(y, height(g.x, g.z) + clear));
      }
      if (i > 1 && i < posts.length - 1 && q.a < span - 9.5) this.towers.push({ ...on(q.a), ground: height(on(q.a).x, on(q.a).z), top: q.y, s: this.cum[this.cum.length - 1] });
    }
    this.length = this.cum[this.cum.length - 1];
    this.loop = 2 * this.length + 2 * Math.PI * GAUGE;
    this.loadS = LOAD_A;
    this.unloadS = this.length + UNLOAD_A;
    const cells = Math.ceil(this.loop / STEP);
    this.clock = new Float64Array(cells + 1);
    for (let i = 1; i <= cells; i++) this.clock[i] = this.clock[i - 1] + STEP / this.speedAt((i - 0.5) * STEP);
    this.period = this.clock[cells];
    this.count = Math.max(4, Math.round(this.period / INTERVAL));
    this.interval = this.period / this.count;
    this.loadClock = this.timeAt(this.loadS);
    this.rideTime = this.timeAt(this.unloadS) - this.loadClock;
  }

  /** Chairs detach and crawl through the stations. */
  speedAt(s: number): number {
    const { length: L } = this;
    const half = L + Math.PI * GAUGE;
    const u = wrap(s, half); // both stations look the same from the cable
    // Distance beyond the slow zone, which covers 14 m of line either side of the wheel.
    const out = Math.max(0, Math.min(u - 14, L - 14 - u));
    return Math.min(LINE_SPEED, Math.sqrt(STATION_SPEED * STATION_SPEED + 2 * 0.9 * out));
  }

  private timeAt(s: number): number {
    const f = Math.min(this.clock.length - 1.0001, Math.max(0, s / STEP));
    const i = Math.floor(f);
    return this.clock[i] + (this.clock[i + 1] - this.clock[i]) * (f - i);
  }

  /** Cable distance from the base wheel, `age` seconds after a chair passed the loading line. */
  distanceAt(age: number): number {
    const t = wrap(age + this.loadClock, this.period);
    let lo = 0;
    let hi = this.clock.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (this.clock[m] <= t) lo = m; else hi = m; }
    return (lo + (t - this.clock[lo]) / (this.clock[hi] - this.clock[lo])) * STEP;
  }

  /** Grip position on the loop: up the right-hand cable, round the wheel, down the other, and round again. */
  gripAt(s: number, out: CablePoint = { x: 0, y: 0, z: 0, tx: 0, ty: 0, tz: 0 }): CablePoint {
    const { length: L, base, top } = this;
    const arc = Math.PI * GAUGE;
    const { ux, uz } = base;
    let u = wrap(s, this.loop);
    const wheel = (st: Station, y: number, angle: number) => {
      // From the uphill side round the outside of the wheel to the downhill side, or back again.
      const dir = st.end === 'top' ? 1 : -1;
      const a = sin(angle) * GAUGE * dir;
      const r = cos(angle) * GAUGE * dir;
      const p = st.at(a, r);
      const ta = cos(angle) * dir;
      const tr = -sin(angle) * dir;
      out.x = p.x; out.y = y; out.z = p.z;
      out.tx = ux * ta - uz * tr; out.ty = 0; out.tz = uz * ta + ux * tr;
      return out;
    };
    if (u > L && u < L + arc) return wheel(top, this.py[this.py.length - 1], (u - L) / GAUGE);
    if (u >= 2 * L + arc) return wheel(base, this.py[0], (u - 2 * L - arc) / GAUGE);
    const down = u > L;
    if (down) u = 2 * L + arc - u;
    const { cum } = this;
    let lo = 0;
    let hi = cum.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= u) lo = m; else hi = m; }
    const len = cum[hi] - cum[lo] || 1;
    const t = (u - cum[lo]) / len;
    const side = down ? -GAUGE : GAUGE;
    out.x = this.px[lo] + (this.px[hi] - this.px[lo]) * t - uz * side;
    out.y = this.py[lo] + (this.py[hi] - this.py[lo]) * t;
    out.z = this.pz[lo] + (this.pz[hi] - this.pz[lo]) * t + ux * side;
    const k = down ? -1 : 1;
    out.tx = ((this.px[hi] - this.px[lo]) / len) * k;
    out.ty = ((this.py[hi] - this.py[lo]) / len) * k;
    out.tz = ((this.pz[hi] - this.pz[lo]) / len) * k;
    return out;
  }

  /** Points of one cable, for drawing. */
  cable(side: 1 | -1): { x: number; y: number; z: number }[] {
    return this.px.map((x, i) => ({ x: x - this.base.uz * GAUGE * side, y: this.py[i], z: this.pz[i] + this.base.ux * GAUGE * side }));
  }

  /** Number of the last chair to pass the loading line. */
  lastChair(time: number): number { return Math.floor(time / this.interval + 1e-9); }
  /** Seconds until the next chair reaches the loading line. */
  untilNext(time: number): number { return (this.lastChair(time) + 1) * this.interval - time; }
  /** Seats taken on departure `k` (bit mask over four seats). Mostly couples and small groups; some go up empty. */
  passengers(seed: number, k: number): number {
    const v = roll(seed, k, 77);
    return v < 0.42 ? 0 : v < 0.62 ? 0b1100 : v < 0.8 ? 0b1000 : v < 0.93 ? 0b0100 : 0b1101;
  }
  /** One group in seven tangles on the ramp and has to be steered around. */
  stumbles(seed: number, k: number): boolean { return roll(seed, k, 91) < 0.15; }

  /** Sheave trains passed between two cable distances on the uphill side. */
  towersBetween(a: number, b: number): number {
    let n = 0;
    for (const t of this.towers) if (t.s > a && t.s <= b) n++;
    return n;
  }
}
/** Seat positions across the chair, metres to the right of its centre. The player takes seat 1. */
export const SEATS = [-0.84, -0.28, 0.28, 0.84];
export const PLAYER_SEAT = 1;
