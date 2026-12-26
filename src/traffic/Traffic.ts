import type { SnowField } from '../snow/SnowField.ts';
import type { SurfaceSample } from '../terrain/DemTerrainField.ts';
import type { PisteQuery, PisteSpline } from '../terrain/PisteSpline.ts';
import { ARCHETYPES, type Agent, type RiderKind } from './riders.ts';

/** Riders are kept within this stretch of the run around the player, metres up and down it. */
export const STREAM = { up: 150, down: 260 };
const LOOK = 6; // ticks between glances
const CONE = Math.cos((52 * Math.PI) / 180);
/** Close by, the corner of the eye counts too. */
const NEAR_CONE = Math.cos((80 * Math.PI) / 180);
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

/** What the traffic needs to know about the player. */
export interface Subject { s: number; d: number; x: number; z: number; vs: number; vd: number; /** Riding, so others must steer round them. */ onSnow: boolean }

interface Hill {
  spline: PisteSpline;
  /** First and last metre riders use, clear of the lift stations. */
  from: number;
  to: number;
  sample(x: number, z: number, out: SurfaceSample): SurfaceSample;
}

/**
 * Everyone else on the run. Riders live in run coordinates, so they follow the groomed width and the
 * real surface by construction. All randomness comes from one seeded stream stored with the state:
 * the same seed and the same player input give the same traffic, tick for tick.
 */
export class Traffic {
  /** Always the same array, so others can hold on to it. */
  readonly agents: Agent[] = [];
  private rng = 1;
  private tick = 0;
  private readonly tmp: SurfaceSample = { h: 0, hx: 0, hz: 0 };
  private readonly q: PisteQuery = { s: 0, d: 0, tx: 0, tz: 0 };
  /** Places where the hill drops away and hides what sits below. */
  readonly crests: number[] = [];

  constructor(private readonly hill: Hill, private readonly count = Traffic.sizeFor(hill.spline.halfWidth)) {
    const { spline, from, to } = hill;
    const h = (s: number) => { const p = spline.at(s); return hill.sample(p.x, p.z, this.tmp).h; };
    let last = -1e9;
    for (let s = from + 60; s < to - 60; s += 5) {
      const above = (h(s - 30) - h(s)) / 30;
      const below = (h(s) - h(s + 30)) / 30;
      if (below - above > 0.07 && s - last > 90) { this.crests.push(s); last = s; }
    }
  }

  /** Wider runs carry more people, 25 to 45 of them. */
  static sizeFor(halfWidth: number): number { return Math.round(clamp(halfWidth * 1.5, 25, 45)); }

  private random(): number {
    this.rng = (this.rng + 0x6d2b79f5) | 0;
    let t = Math.imul(this.rng ^ (this.rng >>> 15), 1 | this.rng);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  private between([a, b]: [number, number]): number { return a + (b - a) * this.random(); }

  reset(seed: number, player: Subject): void {
    this.rng = seed | 0;
    this.tick = 0;
    this.agents.length = 0;
    const kinds: RiderKind[] = [];
    // Largest-remainder split, so the mix is the same for every crowd size.
    const parts = (Object.keys(ARCHETYPES) as RiderKind[]).map((k) => ({ k, want: ARCHETYPES[k].share * this.count }));
    for (const p of parts) for (let i = 0; i < Math.floor(p.want); i++) kinds.push(p.k);
    for (const p of parts.sort((a, b) => (b.want % 1) - (a.want % 1))) if (kinds.length < this.count) kinds.push(p.k);
    kinds.forEach((kind, id) => {
      const a = this.make(id, kind);
      this.agents.push(a);
      this.spawn(a, player, true);
    });
  }

  private make(id: number, kind: RiderKind): Agent {
    const t = ARCHETYPES[kind];
    return {
      id, kind, ski: t.ski, act: 'ride', t: 0, until: 0, s: 0, d: 0, rel: 0, board: 0, speed: 0, lean: 0, side: 1, hold: 0, slip: 0, scrub: 0,
      target: this.between(t.speed), swing: this.between(t.swing), radius: this.between(t.radius), mass: this.between(t.mass),
      react: 0.2 + 0.15 * this.random(), seen: 0, avoid: null, startle: 0, pole: 0, grade: 0.25,
      x: 0, z: 0, vx: 0, vz: 0, tx: 0, tz: 1, hue: this.random(), pass: { side: 0, near: 99, close: false, hit: false }, last: null,
    };
  }

  /** Bring a rider into the streaming window, out of the player's way. */
  private spawn(a: Agent, player: Subject, initial = false): void {
    const { spline, from, to } = this.hill;
    const type = ARCHETYPES[a.kind];
    a.target = this.between(type.speed);
    a.swing = this.between(type.swing);
    a.radius = this.between(type.radius);
    a.hue = this.random();
    a.act = 'ride';
    a.t = a.until = a.hold = a.seen = a.lean = a.scrub = a.slip = a.startle = a.pole = 0;
    a.avoid = a.last = null;
    a.pass = { side: 0, near: 99, close: false, hit: false };
    a.side = this.random() < 0.5 ? -1 : 1;
    const lo = Math.max(from, player.s - STREAM.up);
    const hi = Math.min(to - 25, player.s + STREAM.down);
    for (let tries = 0; tries < 12; tries++) {
      // Fast riders mostly come from behind; everyone slower waits further down.
      const behind = a.kind === 'carver' ? 0.6 : 0.12;
      let s = initial ? lo + this.random() * (hi - lo)
        : this.random() < behind ? player.s - 85 - this.random() * 60 : player.s + 130 + this.random() * 125;
      if (s < from || s > hi) s = s < from ? player.s + 130 + this.random() * 125 : player.s - 85 - this.random() * 60;
      s = clamp(s, Math.max(from, lo), Math.max(from + 1, hi));
      let d = (this.random() * 2 - 1) * (spline.widthAt(s) - 4);
      if (a.kind === 'sitter') {
        const mate = this.agents.find((o) => o.id === a.id - 1 && o.kind === 'sitter' && a.id % 2 === 1);
        const crest = this.crests.filter((c) => c + 10 > lo && c + 10 < hi);
        if (mate && Math.abs(mate.s - player.s) > 20) { s = mate.s + 0.7 * this.random(); d = mate.d + (mate.d > 0 ? -1.5 : 1.5); }
        // A third of the groups stop where they cannot be seen from above.
        else if (crest.length && this.random() < 0.34) { s = crest[Math.floor(this.random() * crest.length)] + 7 + 5 * this.random(); d *= 0.7; }
        else d = Math.sign(d || 1) * (spline.widthAt(s) - 1.8 - this.random());
      }
      const crowded = this.agents.some((o) => o !== a && Math.abs(o.s - s) < 5 && Math.abs(o.d - d) < (a.kind === 'sitter' ? 1 : 4));
      if (tries < 11 && (crowded || Math.abs(s - player.s) < (initial ? 28 : 70))) continue;
      a.s = s;
      a.d = d;
      break;
    }
    a.speed = a.target;
    a.rel = 0;
    if (a.kind === 'sitter') { a.act = 'parked'; a.speed = 0; a.board = (a.side * Math.PI) / 2; a.until = 1e9; }
    if (a.kind === 'beginner') { a.rel = a.side * a.swing; a.board = Math.PI / 2; a.until = 3 + 4 * this.random(); a.t = this.random() * 2; }
    this.locate(a);
  }

  private locate(a: Agent): void {
    const p = this.hill.spline.at(a.s, a.d);
    a.x = p.x; a.z = p.z; a.tx = p.tx; a.tz = p.tz;
    const c = Math.cos(a.rel) * a.speed;
    const n = Math.sin(a.rel) * a.speed;
    a.vx = p.tx * c - p.tz * n;
    a.vz = p.tz * c + p.tx * n;
  }

  step(dt: number, player: Subject): void {
    this.tick++;
    const { from, to } = this.hill;
    for (const a of this.agents) {
      const ds = a.s - player.s;
      // Riders waiting at the bottom stay until the player has gone back up.
      if (ds > STREAM.down + 15 || ds < -STREAM.up - 15 || (a.s > to - 1 && a.act !== 'rest')) this.spawn(a, player);
      if ((this.tick + a.id) % LOOK === 0) this.glance(a, player, dt * LOOK);
      if ((this.tick + a.id) % 8 === 0) {
        const m = this.hill.sample(a.x, a.z, this.tmp);
        const slope = -(m.hx * a.tx + m.hz * a.tz);
        a.grade = slope / Math.hypot(1, slope);
      }
      a.t += dt;
      a.startle = Math.max(0, a.startle - dt);
      a.pole = Math.max(0, a.pole - dt * 3.2);
      if (a.act === 'ride') {
        if (a.kind === 'beginner') this.leaf(a, dt);
        else this.turns(a, dt);
      } else this.idle(a, dt);
      const k = this.curvature(a.s);
      a.s = clamp(a.s + (Math.cos(a.rel) * a.speed * dt) / Math.max(0.4, 1 - k * a.d), from, to);
      const w = this.hill.spline.widthAt(a.s) - 0.8;
      a.d = clamp(a.d + Math.sin(a.rel) * a.speed * dt, -w, w);
      this.locate(a);
    }
  }

  /** Positive when the run bends right. */
  private curvature(s: number): number {
    const { spline } = this.hill;
    const i = clamp(Math.floor(s / 2), 1, spline.count - 2);
    return (spline.tx[i - 1] * spline.tz[i + 1] - spline.tz[i - 1] * spline.tx[i + 1]) / 4;
  }

  /** Gravity down the line of travel, less snow and air drag. */
  private accelerate(a: Agent, dt: number, brake: number): void {
    const pull = 9.81 * a.grade * Math.cos(a.rel) - 0.35 - 0.0048 * a.speed * a.speed;
    const over = Math.max(0, a.speed - a.target);
    const scrub = Math.min(7.5, over * 1.4 + brake);
    a.scrub += (scrub - a.scrub) * Math.min(1, dt / 0.15);
    a.speed = Math.max(0, a.speed + (pull - a.scrub) * dt);
    // Nobody stands still on the flat by accident: they push along.
    if (a.speed < 2 && a.act === 'ride' && !brake) a.speed = Math.min(2, a.speed + 1.4 * dt);
  }

  /** Linked turns: skiers, cruisers and carvers differ in speed, radius and how far they come across. */
  private turns(a: Agent, dt: number): void {
    const width = this.hill.spline.widthAt(a.s) - 2.2;
    a.hold += dt;
    // Leaving through the bottom: straighten out and stop at the side.
    const last = this.hill.to - a.s;
    if (last < 28) {
      const berth = (a.id % 2 ? 1 : -1) * Math.min(width, 4 + (a.id % 5) * 0.8);
      a.rel += (clamp((berth - a.d) * 0.12, -0.7, 0.7) - a.rel) * Math.min(1, dt * 2);
      a.target = Math.max(0, last - 3 - (a.id % 7) * 2) * 0.35;
      this.accelerate(a, dt, 0);
      a.board = a.rel;
      a.lean *= Math.exp(-dt / 0.3);
      if (a.target < 0.4) { a.act = 'rest'; a.t = 0; a.until = 1e9; a.speed = 0; }
      return;
    }
    let swing = a.swing;
    let hurry = 1;
    if (a.avoid) {
      a.avoid.t -= dt;
      a.side = a.avoid.side;
      hurry = a.avoid.brake ? 2.1 : 1.5;
      swing = Math.min(swing, 0.95);
      if (a.avoid.t <= 0) a.avoid = null;
    }
    // Never aim off the groomed snow.
    const soon = a.d + Math.sin(a.rel) * a.speed * 0.9;
    if (Math.abs(soon) > width && Math.sign(soon) === a.side && a.side * a.rel > -0.2) this.change(a);
    const rate = (Math.max(2.5, a.speed) / a.radius) * hurry;
    if (a.rel * a.side < swing) a.rel += a.side * Math.min(2.4, rate) * dt;
    else if (a.hold > 0.6 && !a.avoid) this.change(a);
    const want = a.side * Math.min(1.05, Math.atan((a.speed * a.speed) / (a.radius * 9.81))) * (a.rel * a.side < swing ? 1 : 0.4);
    a.lean += (want - a.lean) * (1 - Math.exp(-dt / 0.22));
    this.accelerate(a, dt, a.avoid?.brake ? 6.5 : 0);
    // Scrubbing speed swings the tails out.
    const skid = clamp(a.scrub * (a.kind === 'carver' ? 3 : 7), 0, 40);
    a.slip += (skid - a.slip) * Math.min(1, dt / 0.12);
    a.board = a.rel + a.side * a.slip * 0.0175;
  }

  private change(a: Agent): void {
    a.side = -a.side;
    a.hold = 0;
    if (a.ski) a.pole = 1;
  }

  /** Falling leaf: the board stays across the hill and slides one way, then the other, with stops between. */
  private leaf(a: Agent, dt: number): void {
    const width = this.hill.spline.widthAt(a.s) - 2.5;
    const out = Math.abs(a.d) > width && Math.sign(a.d) === a.side;
    const avoid = a.avoid;
    if (avoid && (avoid.t -= dt) <= 0) a.avoid = null;
    const turn = out || (avoid && avoid.side !== a.side);
    // Each change of direction starts by coming almost to a stop.
    const slow = a.t > a.until || turn ? 0.25 : 1;
    const goal = a.side * a.swing;
    a.rel += (goal - a.rel) * Math.min(1, dt / 0.5);
    a.speed += clamp(a.target * slow - a.speed, -2.2 * dt, 1.1 * dt);
    if (this.hill.to - a.s < 12) { a.act = 'rest'; a.t = 0; a.until = 1e9; return; }
    if (slow < 1 && a.speed < 0.9) {
      a.side = turn ? -Math.sign(a.d || a.side) : -a.side;
      a.t = 0;
      a.until = 3 + 4 * this.random();
      if (this.random() < 0.35) { a.act = 'rest'; a.until = 1 + 3.5 * this.random(); }
    }
    a.board += (Math.PI / 2 - 0.28 * a.side - a.board) * Math.min(1, dt / 0.4);
    a.lean += (-0.2 * Math.cos(a.board - Math.PI / 2) - a.lean) * Math.min(1, dt / 0.3);
    a.slip = 38;
    a.scrub = 2 + a.speed * 0.6;
  }

  /** Not riding: standing about, sitting at the edge, or working through a fall. */
  private idle(a: Agent, dt: number): void {
    a.scrub = 0;
    a.lean *= Math.exp(-dt / 0.25);
    if (a.act === 'tumble') {
      // Sliding on clothes: friction always beats the slope in the end.
      a.speed = Math.max(0, a.speed - 9.81 * Math.max(0.12, 0.5 - a.grade * Math.cos(a.rel)) * dt);
      if (a.speed < 0.2 && a.t > 0.9) this.become(a, 'sit', 1.6 + this.random());
      return;
    }
    a.speed = Math.max(0, a.speed - 4 * dt);
    if (a.t < a.until) return;
    if (a.act === 'sit') this.become(a, 'dust', 1.6);
    else if (a.kind === 'sitter') this.become(a, 'parked', 1e9);
    else {
      this.become(a, 'ride', 3 + 4 * this.random());
      a.hold = 0;
      if (a.kind !== 'beginner') a.rel = 0;
    }
  }

  private become(a: Agent, act: Agent['act'], until: number): void {
    a.act = act;
    a.t = 0;
    a.until = until;
  }

  /**
   * Right of way: the rider above gives way. Each looks down the hill inside a cone, takes a moment to
   * react, then turns away early or brakes. Nobody looks behind them.
   */
  private glance(a: Agent, player: Subject, dt: number): void {
    if (a.act !== 'ride') { a.seen = 0; return; }
    const vs = Math.cos(a.rel) * a.speed;
    const vd = Math.sin(a.rel) * a.speed;
    const reach = 7 + a.speed * 2.3;
    let worst = Infinity;
    let away = 0;
    const consider = (s: number, d: number, os: number, od: number, berth: number) => {
      const ds = s - a.s;
      const dd = d - a.d;
      const dist = Math.hypot(ds, dd);
      if (ds < 0.4 || dist > reach || ds / dist < (dist < 11 ? NEAR_CONE : CONE)) return;
      const closing = vs - os;
      const t = closing > 0.3 ? ds / closing : 9;
      // Where they will be beside each other: this turn will not last, so only trust it so far.
      const gap = dd + (od - vd) * Math.min(t, 1.1);
      if (t > berth || (Math.abs(gap) > berth && Math.abs(dd) > berth)) return;
      if (t < worst) { worst = t; away = gap >= 0 ? -1 : 1; }
    };
    for (const o of this.agents) if (o !== a) consider(o.s, o.d, Math.cos(o.rel) * o.speed, Math.sin(o.rel) * o.speed, 2.8);
    // The player turns harder and less predictably than the crowd, so they get more room.
    if (player.onSnow) consider(player.s, player.d, player.vs, player.vd, 4.2);
    if (worst === Infinity) { a.seen = 0; return; }
    // The clock starts at first sight.
    a.seen = a.seen ? a.seen + dt : 1e-6;
    if (a.seen < a.react) return;
    const room = this.hill.spline.widthAt(a.s) - 3;
    if (Math.abs(a.d) > room && Math.sign(a.d) === away) away = -away;
    a.avoid = { side: away, t: 0.7, brake: worst < 1.9 };
  }

  /** Flinch away from someone passing too close. */
  startle(a: Agent, playerD: number): void {
    a.startle = 1.1;
    if (a.act === 'ride') a.avoid = { side: a.d >= playerD ? 1 : -1, t: 0.6, brake: false };
  }

  /** Change a rider's velocity in world axes. */
  shove(a: Agent, dvx: number, dvz: number, down: boolean): void {
    const vx = a.vx + dvx;
    const vz = a.vz + dvz;
    a.speed = Math.min(16, Math.hypot(vx, vz));
    if (a.speed > 0.05) a.rel = Math.atan2(-vx * a.tz + vz * a.tx, vx * a.tx + vz * a.tz);
    if (down && a.act !== 'tumble') { this.become(a, 'tumble', 0); a.last = null; a.avoid = null; }
    else a.startle = 1.1;
    this.locate(a);
  }

  /** Cut everyone's tracks into the snow around the player. */
  mark(field: SnowField): void {
    for (const a of this.agents) {
      if (a.act === 'parked' || a.act === 'rest' || a.speed < 0.3 || !field.near(a.x, a.z)) { a.last = null; continue; }
      const heading = a.act === 'tumble' ? a.rel + Math.PI / 2 : a.board;
      const c = Math.cos(heading);
      const n = Math.sin(heading);
      const half = a.act === 'tumble' ? 0.45 : a.ski ? 0.8 : 0.58;
      const ax = (a.tx * c - a.tz * n) * half;
      const az = (a.tz * c + a.tx * n) * half;
      const skid = a.act === 'tumble' ? 1 : clamp((a.slip - 6) / 14, 0, 1);
      // Stand on the working edge, a little inside the body.
      const off = a.ski ? 0 : clamp(a.lean * 2, -1, 1) * 0.12;
      const x = a.x + (-az / half) * off;
      const z = a.z + (ax / half) * off;
      a.last = field.trace(a.id + 1, a.last, { x, z, ax, az }, skid, a.ski ? 0.17 : 0, Math.abs(a.lean) > 0.12 ? 1 : 0.3);
    }
  }

  /** Run position of a world point, for tests and tools. */
  project(x: number, z: number): PisteQuery { return this.hill.spline.nearest(x, z, this.q); }

  save() { return { agents: structuredClone(this.agents), rng: this.rng, tick: this.tick }; }
  restore(s: ReturnType<Traffic['save']>): void {
    this.agents.splice(0, this.agents.length, ...structuredClone(s.agents));
    this.rng = s.rng;
    this.tick = s.tick;
  }
}
