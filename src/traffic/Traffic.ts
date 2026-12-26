import { atan, atan2, cos, exp, hyp, sin } from '../math/exact.ts';
import type { SnowField } from '../snow/SnowField.ts';
import type { SurfaceSample } from '../terrain/DemTerrainField.ts';
import type { PisteNetwork } from '../terrain/PisteNetwork.ts';
import type { PisteQuery, PisteSpline } from '../terrain/PisteSpline.ts';
import { noRelief, type Relief } from '../terrain/micro.ts';
import { meanPitch, strike } from './pose.ts';
import { BY_SKILL, bySkill, kindOf, noPose, SITTING, skillAt, SKIERS, type Agent } from './riders.ts';

/** How many people share the run. */
export const DENSITY = { quiet: 40, normal: 90, busy: 160, benchmark: 250 } as const;
export type Density = keyof typeof DENSITY;
/** Newcomers never appear within this stretch around the player, metres up and down the run. */
export const HIDDEN = { up: 90, down: 320 };
/** Metres between anybody arriving and everyone else: the wish, and the least when it is crowded. */
export const SPACING = { wish: 12, least: 8 };
/** People sit in the outer part of the run only, as a share of its half width, and not just below a crest. */
export const SHOULDER = 0.72;
export const BLIND = 25;
/** On an open mountain people live within this distance of the player; past the second they are moved, metres. */
export const BUBBLE = { fill: 600, leave: 760 };
/** Nearest that somebody may appear there, ahead of the player and behind them. */
const APPEAR = { ahead: 330, behind: 150 };
/** Stretch of a run that people are handed out to, metres. */
const BLOCK = 40;
/** Skill that belongs on each difficulty, novice to freeride. */
const BELONGS = [0.08, 0.28, 0.5, 0.75, 0.9, 0.86];
/** Skis point the way they go; boards can be thrown sideways. Degrees. */
const SKI_SLIP = 8;
const LOOK = 6; // ticks between glances
const FEEL = 4; // ticks between touches of the snow
const CONE = cos((52 * Math.PI) / 180);
/** Close by, the corner of the eye counts too. */
const NEAR_CONE = cos((80 * Math.PI) / 180);
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

/** What the traffic needs to know about the player. */
export interface Subject { s: number; d: number; x: number; z: number; vs: number; vd: number; /** Riding, so others must steer round them. */ onSnow: boolean; /** Velocity, and the way down the run. */ vx: number; vz: number; tx: number; tz: number }

interface Block { s: number; x: number; z: number; half: number; level: number; share: number }

interface Hill {
  spline: PisteSpline;
  /** All runs of an open mountain, when `spline` holds more than one. */
  net?: PisteNetwork | null;
  /** Average pitch of the mountain, degrees; measured along the run when left out. */
  pitch?: number;
  /** First and last metre riders use, clear of the lift stations. */
  from: number;
  to: number;
  sample(x: number, z: number, out: SurfaceSample): SurfaceSample;
  /** Bumps, piles and ice on top of it. */
  relief(x: number, z: number, s: number, d: number, out: Relief): Relief;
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
  private readonly under = noRelief();
  /** Average pitch of the run, degrees. */
  readonly pitch: number;
  private readonly q: PisteQuery = { s: 0, d: 0, tx: 0, tz: 0 };
  /** Places where the hill drops away and hides what sits below. */
  readonly crests: number[] = [];
  private readonly blocks: Block[] = [];
  private readonly odds: Float64Array;
  private readonly choice: Int32Array;

  constructor(private readonly hill: Hill, private readonly count: number = DENSITY.normal) {
    const { spline, from, to } = hill;
    const h = (s: number) => { const p = spline.at(s); return hill.sample(p.x, p.z, this.tmp).h; };
    this.pitch = hill.pitch ?? meanPitch(h(from) - h(to), to - from);
    let last = -1e9;
    for (let s = from + 60; s < to - 60; s += 5) {
      const above = (h(s - 30) - h(s)) / 30;
      const below = (h(s) - h(s + 30)) / 30;
      if (below - above > 0.07 && s - last > 90) { this.crests.push(s); last = s; }
    }
    for (const p of hill.net?.pieces ?? []) {
      for (let s = p.s0 + 16; s < p.s1 - 30; s += BLOCK) {
        const c = spline.at(s + BLOCK / 2);
        this.blocks.push({ s, x: c.x, z: c.z, half: p.half, level: p.level, share: p.link ? 0.1 : 1 });
      }
    }
    this.odds = new Float64Array(this.blocks.length);
    this.choice = new Int32Array(this.blocks.length);
  }

  private random(): number {
    this.rng = (this.rng + 0x6d2b79f5) | 0;
    let t = Math.imul(this.rng ^ (this.rng >>> 15), 1 | this.rng);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  private between(a: number, b: number): number { return a + (b - a) * this.random(); }

  reset(seed: number, player: Subject): void {
    this.rng = seed | 0;
    this.tick = 0;
    this.agents.length = 0;
    // Those sitting at the side first, then everyone else spread evenly over the skill scale.
    const sitting = Math.floor(SITTING * this.count + 0.5);
    const offset = this.random();
    const riding = this.count - sitting;
    for (let id = 0; id < this.count; id++) {
      const u = id < sitting ? 0.1 + 0.5 * this.random() : (id - sitting + this.random()) / riding;
      const skill = skillAt(u, this.pitch);
      const a: Agent = {
        id, kind: id < sitting ? 'sitter' : kindOf(skill), skill, ski: this.random() < SKIERS, stance: this.random() < 0.3 ? -1 : 1, caution: this.random(), stamina: this.between(0.3, 1),
        act: 'ride', t: 0, until: 0, s: 0, d: 0, rel: 0, board: 0, speed: 0, lean: 0, side: 1, hold: 0, slip: 0, scrub: 0,
        target: 0, swing: 0, radius: 1, mass: this.between(52, 88), line: 0, react: 0.2 + 0.15 * this.random(), seen: 0, avoid: null, startle: 0, pole: 0, grade: 0.25,
        bump: 0, crud: 0, ice: 0, body: 0, bodyVel: 0, dip: 0, lift: 0, liftVel: 0,
        x: 0, z: 0, vx: 0, vz: 0, tx: 0, tz: 1, hue: 0, pose: noPose(), pass: { side: 0, near: 99, close: false, hit: false }, last: null,
      };
      this.agents.push(a);
      this.spawn(a, player, offset);
    }
  }

  /**
   * Put a rider somewhere on the run with room around them. At the start (`offset` 0..1) people are spread
   * over its whole length; later (`offset` -1) they arrive where the player cannot see it.
   */
  private spawn(a: Agent, player: Subject, offset = -1): void {
    const { spline, from, to, net } = this.hill;
    const initial = offset >= 0;
    a.target = bySkill(BY_SKILL.speed, a.skill) * this.between(0.92, 1.08);
    a.swing = bySkill(a.ski ? BY_SKILL.skiSwing : BY_SKILL.boardSwing, a.skill) * this.between(0.92, 1.05);
    a.radius = bySkill(BY_SKILL.radius, a.skill) * this.between(0.88, 1.12);
    a.line = this.between(-1, 1);
    a.hue = this.random();
    a.act = 'ride';
    a.t = a.until = a.hold = a.seen = a.lean = a.scrub = a.slip = a.startle = a.pole = 0;
    a.bump = a.crud = a.ice = a.body = a.bodyVel = a.dip = a.lift = a.liftVel = 0;
    a.avoid = a.last = null;
    a.pass = { side: 0, near: 99, close: false, hit: false };
    a.side = this.random() < 0.5 ? -1 : 1;
    const long = to - 30 - from;
    let best = -1e9;
    if (net) this.settle(a, player, initial);
    else for (let tries = 0; tries < 24; tries++) {
      // Steps of the golden ratio cover the run evenly whatever the number of people.
      const even = a.id * 0.6180339887498949 + offset;
      const s = from + (initial && tries === 0 ? even - Math.floor(even) : this.random()) * long;
      const width = spline.widthAt(s);
      let d = (this.random() * 2 - 1) * (width - 4);
      let room = 1e9;
      if (a.kind === 'sitter') {
        d = (d < 0 ? -1 : 1) * width * (0.75 + 0.13 * this.random());
        // Not on the narrow paths to the lifts, nor where those above see them too late.
        if (width < 0.8 * spline.halfWidth || this.crests.some((c) => s > c - 3 && s < c + BLIND)) room = -1000;
      }
      const ds = s - player.s;
      if (initial ? Math.abs(ds) < 28 : ds > -HIDDEN.up && ds < HIDDEN.down) room = Math.min(room, -500);
      let gap = 1e9;
      for (const o of this.agents) if (o !== a) gap = Math.min(gap, hyp(o.s - s, o.d - d));
      room = Math.min(room, 0) + Math.min(gap, SPACING.wish);
      if (room > best) { best = room; a.s = s; a.d = d; }
      if (room >= SPACING.wish - ((SPACING.wish - SPACING.least) * tries) / 23) break;
    }
    a.speed = a.target;
    a.rel = 0;
    if (a.kind === 'sitter') { a.act = 'parked'; a.speed = 0; a.board = (a.side * Math.PI) / 2; a.until = 1e9; }
    if ((a.act as Agent['act']) === 'rest') a.speed = 0;
    else if (this.leafing(a)) { a.rel = a.side * a.swing; a.board = Math.PI / 2; a.until = 3 + 4 * this.random(); a.t = this.random() * 2; }
    this.locate(a);
  }

  /** Find a place on an open mountain: near the player but out of sight, on runs that suit the rider. */
  private settle(a: Agent, player: Subject, initial: boolean): void {
    const { spline } = this.hill;
    let n = 0;
    let sum = 0;
    for (let i = 0; i < this.blocks.length; i++) {
      const b = this.blocks[i];
      const dx = b.x - player.x;
      const dz = b.z - player.z;
      const away = hyp(dx, dz);
      if (away > BUBBLE.fill || away < (initial ? 48 : dx * player.tx + dz * player.tz > 0 ? APPEAR.ahead : APPEAR.behind)) continue;
      if (a.kind === 'sitter' && b.half < 12) continue;
      sum += b.share * Math.max(0.03, 1 - 2.2 * Math.abs(a.skill - BELONGS[b.level]));
      this.odds[n] = sum;
      this.choice[n++] = i;
    }
    if (n === 0) {
      // Nothing suitable around here just now: wait out of the way and try again.
      if (a.s === 0) { a.s = this.blocks[a.id % this.blocks.length].s; a.d = 0; }
      a.act = 'rest';
      a.until = 1e9;
      return;
    }
    let best = -1e9;
    for (let tries = 0; tries < 12; tries++) {
      const r = this.random() * sum;
      let lo = 0;
      let hi = n - 1;
      while (lo < hi) { const m = (lo + hi) >> 1; if (this.odds[m] > r) hi = m; else lo = m + 1; }
      const s = this.blocks[this.choice[lo]].s + this.random() * BLOCK;
      const width = spline.widthAt(s);
      let d = (this.random() * 2 - 1) * (width - 4);
      let room = 0;
      if (a.kind === 'sitter') {
        d = (d < 0 ? -1 : 1) * width * (0.75 + 0.13 * this.random());
        if (this.crests.some((c) => s > c - 3 && s < c + BLIND)) room = -1000;
      }
      const p = spline.at(s, d);
      let gap = 1e9;
      for (const o of this.agents) if (o !== a) gap = Math.min(gap, hyp(o.x - p.x, o.z - p.z));
      room += Math.min(gap, SPACING.wish);
      if (room > best) { best = room; a.s = s; a.d = d; }
      if (room >= SPACING.wish) break;
    }
  }

  /** At the end of a run: onto the one that carries on from it. */
  private follow(a: Agent, next: number): void {
    const { net } = this.hill;
    const x = a.x;
    const z = a.z;
    const q = net!.nearestNear(next, x, z, this.q);
    const width = net!.widthAt(q.s) - 0.8;
    a.s = q.s;
    a.d = clamp(q.d, -width, width);
    if (a.speed > 0.05) a.rel = clamp(atan2(-a.vx * q.tz + a.vz * q.tx, a.vx * q.tx + a.vz * q.tz), -1.4, 1.4);
  }

  /** First days on a snowboard are spent on the heel edge. */
  private leafing(a: Agent): boolean { return a.kind === 'novice' && !a.ski; }

  private locate(a: Agent): void {
    const p = this.hill.spline.at(a.s, a.d);
    a.x = p.x; a.z = p.z; a.tx = p.tx; a.tz = p.tz;
    const c = cos(a.rel) * a.speed;
    const n = sin(a.rel) * a.speed;
    a.vx = p.tx * c - p.tz * n;
    a.vz = p.tz * c + p.tx * n;
  }

  step(dt: number, player: Subject): void {
    this.tick++;
    const { net } = this.hill;
    for (const a of this.agents) {
      // Whoever has stopped at the bottom takes the lift after a moment and comes down again.
      const done = a.act === 'rest' && a.until > 1e8 && a.t > 8;
      if (net) {
        // Spread the search for new places over time: it looks at the whole mountain.
        if ((this.tick + a.id) % 48 === 0) {
          const away = hyp(a.x - player.x, a.z - player.z);
          if (away > BUBBLE.leave || (done && away > 60)) this.spawn(a, player);
        }
      } else if (done && Math.abs(a.s - player.s) > 25) this.spawn(a, player);
      if ((this.tick + a.id) % LOOK === 0) this.glance(a, player, dt * LOOK);
      if ((this.tick + a.id) % 8 === 0) {
        const m = this.hill.sample(a.x, a.z, this.tmp);
        const slope = -(m.hx * a.tx + m.hz * a.tz);
        a.grade = slope / hyp(1, slope);
      }
      if ((this.tick + a.id) % FEEL === 0) this.feel(a, dt * FEEL);
      this.spring(a, dt);
      a.t += dt;
      a.startle = Math.max(0, a.startle - dt);
      a.pole = Math.max(0, a.pole - dt * 3.2);
      if (a.act === 'ride') {
        if (this.leafing(a)) this.leaf(a, dt);
        else this.turns(a, dt);
      } else this.idle(a, dt);
      const k = this.curvature(a.s);
      const { from, to } = net ? this.stretch(a.s) : this.hill;
      a.s = clamp(a.s + (cos(a.rel) * a.speed * dt) / Math.max(0.4, 1 - k * a.d), from, to);
      const w = this.hill.spline.widthAt(a.s) - 0.8;
      a.d = clamp(a.d + sin(a.rel) * a.speed * dt, -w, w);
      this.locate(a);
      if (net && a.s >= to && a.act === 'ride') {
        const { next } = net.pieceAt(a.s);
        if (next >= 0) { this.follow(a, next); this.locate(a); }
      }
    }
  }

  private readonly span = { from: 0, to: 0 };
  /** The part of its run that a rider at `s` may use. */
  private stretch(s: number): { from: number; to: number } {
    const p = this.hill.net!.pieceAt(s);
    this.span.from = p.s0 + 1;
    this.span.to = p.s1 - 1.5;
    return this.span;
  }
  /** Metres left before a rider has to stop; endless where another run carries on. */
  private left(s: number): number {
    const { net, to } = this.hill;
    if (!net) return to - s;
    const p = net.pieceAt(s);
    return p.next >= 0 ? 1e9 : p.s1 - 1.5 - s;
  }

  /** What the snow does to a rider: piles and ice, bumps under the legs, jumps, and now and then a fall. */
  private feel(a: Agent, dt: number): void {
    if (a.act === 'parked') return;
    const m = this.hill.relief(a.x, a.z, a.s, a.d, this.under);
    const drop = a.bump - m.h;
    a.bump = m.h; a.crud = m.crud; a.ice = m.ice;
    if (a.act !== 'ride') return;
    const green = 1 - a.skill;
    a.stamina = Math.max(0, a.stamina - dt * (0.004 + 0.008 * green));
    if (a.lift === 0) {
      // Good riders pop off the backs of bumps; stiff legs are simply thrown.
      if (a.skill > 0.7 && drop > 0.04 && a.speed > 6 && this.random() < 0.3) a.liftVel = 1 + 1.4 * this.random();
      else if (a.skill < 0.45 && drop > 0.07 && a.speed > 3.5) a.liftVel = 0.5 + 2 * drop;
    }
    // About one fall in a minute or two of rough snow for a beginner, hardly ever for an expert.
    const risk = dt * green * green * (0.004 + 0.08 * (a.crud * 0.5 + a.ice * 0.9) * Math.min(2, a.speed / 5));
    if (this.random() < risk) this.tip(a);
  }

  /** The legs: a spring between the hips and the snow, soft for good riders. */
  private spring(a: Agent, dt: number): void {
    const k = 190 - 150 * a.skill;
    a.bodyVel += (k * (a.bump - a.body) - 1.5 * Math.sqrt(k) * a.bodyVel) * dt;
    a.body += a.bodyVel * dt;
    a.dip += (clamp(a.bump - a.body, -0.3, 0.3) - a.dip) * Math.min(1, dt / 0.05);
    if (a.lift > 0 || a.liftVel > 0) {
      a.liftVel -= 9.81 * dt;
      a.lift = Math.max(0, a.lift + a.liftVel * dt);
      if (a.lift === 0) a.liftVel = 0;
    }
  }

  /** Go down. */
  private tip(a: Agent): void {
    this.become(a, 'tumble', 0);
    a.last = null;
    a.avoid = null;
    a.stamina = Math.max(0, a.stamina - 0.15);
  }

  /** Positive when the run bends right. */
  private curvature(s: number): number {
    const { spline } = this.hill;
    const i = clamp(Math.floor(s / 2), 1, spline.count - 2);
    return (spline.tx[i - 1] * spline.tz[i + 1] - spline.tz[i - 1] * spline.tx[i + 1]) / 4;
  }

  /** Gravity down the line of travel, less snow and air drag. */
  private accelerate(a: Agent, dt: number, brake: number): void {
    const pull = 9.81 * a.grade * cos(a.rel) - 0.35 - 0.0048 * a.speed * a.speed - 0.5 * a.crud;
    // Rough snow slows the careful and the unsure.
    const goal = a.target * (1 - (0.35 * a.crud + 0.4 * a.ice) * (0.3 + 0.7 * a.caution) * (1 - 0.6 * a.skill));
    const over = Math.max(0, a.speed - goal);
    const scrub = Math.min(7.5, over * (1.4 + 1.5 * (1 - a.skill) * (1 - a.skill)) + brake);
    a.scrub += (scrub - a.scrub) * Math.min(1, dt / 0.15);
    a.speed = Math.max(0, a.speed + (pull - a.scrub) * dt);
    // Nobody stands still on the flat by accident: they push along.
    if (a.speed < 2 && a.act === 'ride' && !brake) a.speed = Math.min(2, a.speed + 1.4 * dt);
  }

  /** Linked turns: skill sets the speed, the radius, how far they come across and how much the tails slide. */
  private turns(a: Agent, dt: number): void {
    const width = this.hill.spline.widthAt(a.s) - 2.2;
    a.hold += dt;
    // Leaving through the bottom: straighten out and stop at the side.
    const last = this.left(a.s);
    if (last < 28) {
      const berth = (a.id % 2 ? 1 : -1) * Math.min(width, 4 + (a.id % 5) * 0.8);
      a.rel += (clamp((berth - a.d) * 0.12, -0.7, 0.7) - a.rel) * Math.min(1, dt * 2);
      a.target = Math.max(0, last - 3 - (a.id % 7) * 2) * 0.35;
      this.accelerate(a, dt, 0);
      a.board = a.rel;
      a.lean *= exp(-dt / 0.3);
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
    // Out of breath: work over to the nearer edge and stop on the feet there, between turns.
    const tired = a.stamina < 0.15;
    if (tired && !a.avoid && a.hold > 0.6 && (Math.abs(a.d) > 0.6 * width || a.stamina < 0.02)) { this.become(a, 'rest', 4 + 6 * this.random()); return; }
    // Come round further on the side of the run they like.
    if (!a.avoid) swing *= 1 + (tired ? 0.35 * (a.d < 0 ? -1 : 1) : 0.2 * a.line) * a.side;
    // Never aim off the groomed snow.
    const soon = a.d + sin(a.rel) * a.speed * 0.9;
    if (Math.abs(soon) > width && Math.sign(soon) === a.side && a.side * a.rel > -0.2) this.change(a);
    if (a.act !== 'ride') return;
    const rate = (Math.max(2.5, a.speed) / a.radius) * hurry;
    if (a.rel * a.side < swing) a.rel += a.side * Math.min(2.4, rate) * dt;
    else if (a.hold > 0.6 && !a.avoid) this.change(a);
    if (a.act !== 'ride') return;
    const want = a.side * Math.min(1.05, atan((a.speed * a.speed) / (a.radius * 9.81))) * (a.rel * a.side < swing ? 1 : 0.4);
    a.lean += (want - a.lean) * (1 - exp(-dt / 0.22));
    this.accelerate(a, dt, a.avoid?.brake ? 6.5 : 0);
    // Scrubbing speed swings the tails out.
    const skid = clamp(bySkill(BY_SKILL.slide, a.skill) + a.scrub * bySkill(BY_SKILL.tail, a.skill), 0, a.ski ? SKI_SLIP : 40);
    a.slip += (skid - a.slip) * Math.min(1, dt / 0.12);
    a.board = a.rel + a.side * a.slip * 0.0175;
  }

  private change(a: Agent): void {
    a.side = -a.side;
    a.hold = 0;
    if (a.ski && a.skill >= 0.4) a.pole = 1;
    // The moment between two edges is where the unsure catch one.
    if (!a.ski && a.skill < 0.5 && this.random() < 0.03 * (1 - a.skill) * (0.3 + a.crud + a.ice)) this.tip(a);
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
    if (this.left(a.s) < 12) { a.act = 'rest'; a.t = 0; a.until = 1e9; return; }
    if (slow < 1 && a.speed < 0.9) {
      a.side = turn ? -Math.sign(a.d || a.side) : -a.side;
      a.t = 0;
      a.until = 3 + 4 * this.random();
      if (this.random() < 0.35) { a.act = 'rest'; a.until = 1 + 3.5 * this.random(); }
    }
    a.board += (Math.PI / 2 - 0.28 * a.side - a.board) * Math.min(1, dt / 0.4);
    a.lean += (-0.2 * cos(a.board - Math.PI / 2) - a.lean) * Math.min(1, dt / 0.3);
    a.slip = 38;
    a.scrub = 2 + a.speed * 0.6;
  }

  /** Not riding: standing about, sitting at the edge, or working through a fall. */
  private idle(a: Agent, dt: number): void {
    a.scrub = 0;
    a.lean *= exp(-dt / 0.25);
    if (a.act === 'tumble') {
      // Sliding on clothes: friction always beats the slope in the end.
      a.speed = Math.max(0, a.speed - 9.81 * Math.max(0.12, 0.5 - a.grade * cos(a.rel)) * dt);
      if (a.speed < 0.2 && a.t > 0.9) this.become(a, 'sit', 1.4 + (1 + 2.5 * (1 - a.skill)) * this.random());
      return;
    }
    a.speed = Math.max(0, a.speed - 4 * dt);
    if (a.t < a.until) return;
    if (a.act === 'sit') this.become(a, 'rise', 1.1);
    else if (a.act === 'rise') this.become(a, 'dust', 1.6);
    else if (a.kind === 'sitter') this.become(a, 'parked', 1e9);
    else {
      this.become(a, 'ride', 3 + 4 * this.random());
      a.hold = 0;
      if (a.stamina < 0.3) a.stamina = 0.6 + 0.4 * this.random();
      // Set off the way the board or skis already point, and turn down the hill from there.
      if (!this.leafing(a)) { a.rel = clamp(a.board, -1.3, 1.3); a.side = a.rel > 0 ? -1 : 1; }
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
    const vs = cos(a.rel) * a.speed;
    const vd = sin(a.rel) * a.speed;
    const reach = 7 + a.speed * 2.3;
    let worst = Infinity;
    let away = 0;
    const consider = (s: number, d: number, os: number, od: number, berth: number) => {
      const ds = s - a.s;
      const dd = d - a.d;
      const dist = hyp(ds, dd);
      if (ds < 0.4 || dist > reach || ds / dist < (dist < 11 ? NEAR_CONE : CONE)) return;
      const closing = vs - os;
      const t = closing > 0.3 ? ds / closing : 9;
      // Where they will be beside each other: this turn will not last, so only trust it so far.
      const gap = dd + (od - vd) * Math.min(t, 1.1);
      if (t > berth || (Math.abs(gap) > berth && Math.abs(dd) > berth)) return;
      if (t < worst) { worst = t; away = gap >= 0 ? -1 : 1; }
    };
    // On an open mountain runs meet, so places are compared on the ground, in the direction this rider's run goes.
    const seen = (x: number, z: number, vx: number, vz: number, berth: number) => {
      const dx = x - a.x;
      const dz = z - a.z;
      if (Math.abs(dx) > reach || Math.abs(dz) > reach) return;
      consider(a.s + (dx * a.tx + dz * a.tz), a.d + (-dx * a.tz + dz * a.tx), vx * a.tx + vz * a.tz, -vx * a.tz + vz * a.tx, berth);
    };
    if (this.hill.net) for (const o of this.agents) { if (o !== a) seen(o.x, o.z, o.vx, o.vz, 2.8); }
    else for (const o of this.agents) if (o !== a) consider(o.s, o.d, cos(o.rel) * o.speed, sin(o.rel) * o.speed, 2.8);
    // The player turns harder and less predictably than the crowd, so they get more room.
    if (this.hill.net) { if (player.onSnow) seen(player.x, player.z, player.vx, player.vz, 4.2); }
    else if (player.onSnow) consider(player.s, player.d, player.vs, player.vd, 4.2);
    if (worst === Infinity) { a.seen = 0; return; }
    // The clock starts at first sight.
    a.seen = a.seen ? a.seen + dt : 1e-6;
    if (a.seen < a.react) return;
    const room = this.hill.spline.widthAt(a.s) - 3;
    if (Math.abs(a.d) > room && Math.sign(a.d) === away) away = -away;
    a.avoid = { side: away, t: 0.7, brake: worst < 1.9 };
  }

  /** How far ahead of the player and to their right somebody is, metres along the run. */
  relation(a: Agent, player: Subject): { ahead: number; right: number; speed: number } {
    if (!this.hill.net) return { ahead: a.s - player.s, right: a.d - player.d, speed: cos(a.rel) * a.speed };
    const dx = a.x - player.x;
    const dz = a.z - player.z;
    return { ahead: dx * player.tx + dz * player.tz, right: -dx * player.tz + dz * player.tx, speed: a.vx * player.tx + a.vz * player.tz };
  }

  /** Flinch away from someone passing too close, who is on the left when `right` is positive. */
  startle(a: Agent, right: number): void {
    a.startle = 1.1;
    if (a.act === 'ride') a.avoid = { side: right >= 0 ? 1 : -1, t: 0.6, brake: false };
  }

  /** Change a rider's velocity in world axes. */
  shove(a: Agent, dvx: number, dvz: number, down: boolean): void {
    const vx = a.vx + dvx;
    const vz = a.vz + dvz;
    a.speed = Math.min(16, hyp(vx, vz));
    if (a.speed > 0.05) a.rel = atan2(-vx * a.tz + vz * a.tx, vx * a.tx + vz * a.tz);
    if (down && a.act !== 'tumble') this.tip(a);
    else a.startle = 1.1;
    this.locate(a);
  }

  /** Cut everyone's tracks into the snow around the player. */
  mark(field: SnowField): void {
    for (const a of this.agents) {
      if (a.act === 'parked' || a.act === 'rest' || a.speed < 0.3 || a.lift > 0.03 || !field.near(a.x, a.z)) { a.last = null; continue; }
      const heading = a.act === 'tumble' ? a.rel + Math.PI / 2 : a.board;
      const c = cos(heading);
      const n = sin(heading);
      const half = a.act === 'tumble' ? 0.45 : a.ski ? 0.8 : 0.58;
      const ax = (a.tx * c - a.tz * n) * half;
      const az = (a.tz * c + a.tx * n) * half;
      // A snowplough scrapes with both edges.
      const skid = a.act === 'tumble' ? 1 : clamp((a.slip - 6) / 14, a.ski && a.skill < 0.28 ? 0.6 : 0, 1);
      // Stand on the working edge, a little inside the body.
      const off = a.ski ? 0 : clamp(a.lean * 2, -1, 1) * 0.12;
      const x = a.x + (-az / half) * off;
      const z = a.z + (ax / half) * off;
      a.last = field.trace(a.id + 1, a.last, { x, z, ax, az }, skid, a.ski ? 0.17 : 0, Math.abs(a.lean) > 0.12 ? 1 : 0.3, Math.abs(a.lean) > 0.2 ? (a.lean > 0 ? -1 : 1) * (a.ski ? 0.27 : 0.1) : 0);
    }
  }

  /** Run position of a world point, for tests and tools. */
  project(x: number, z: number): PisteQuery { return this.hill.spline.nearest(x, z, this.q); }

  /** Work out how everyone stands, for drawing. */
  strike(): void { for (const a of this.agents) strike(a, this.hill); }

  save() { return { agents: this.agents.map((a) => structuredClone({ ...a, pose: noPose() })), rng: this.rng, tick: this.tick }; }
  restore(s: ReturnType<Traffic['save']>): void {
    this.agents.splice(0, this.agents.length, ...structuredClone(s.agents));
    this.rng = s.rng;
    this.tick = s.tick;
  }
}
