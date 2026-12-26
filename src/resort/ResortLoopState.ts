import { atan2, cos, hyp, sin } from '../math/exact.ts';
import type { RiderControlFrame } from '../input/types.ts';
import { ONE_FOOT_EDGE, PHYSICS_DT, type Binding, type CarvingPhysics } from '../physics/CarvingPhysics.ts';
import { LANE_LENGTH, LANE_START, laneR, laneTurn, leaving } from './LiftCrowd.ts';
import type { Exit } from '../terrain/plan.ts';
import { HANGER, PLAYER_SEAT, SEATS, type CablePoint, type LiftLine } from './LiftSystem.ts';
import { LOAD_A, UNLOAD_A } from './stations.ts';

export type Phase = 'BASE_CORRAL_SKATE' | 'LIFT_LOAD' | 'LIFT_RIDE' | 'LIFT_UNLOAD_ONE_FOOT' | 'STRAP_IN' | 'RIDING';
export type UnloadGrade = 'clean' | 'shaky' | 'stumble';
export type LoopEvent = 'kick' | 'gate' | 'load' | 'bar' | 'sheave' | 'skip' | 'unload' | 'unloaded' | 'transfer' | 'click' | 'drop-in' | 'arrive';

/** Distance along the corral lane of the ticket gate, and of the line to wait at while a chair goes by. */
export const GATE_AT = 7;
export const WAIT_AT = LANE_LENGTH - 2.6;
const STRAP_TIME = 2.2;
const CLICKS = [0.7, 1.05, 1.4, 1.75];

interface Glide { x0: number; z0: number; x1: number; z1: number; mx0: number; mz0: number; mx1: number; mz1: number; yaw0: number; yaw1: number; t: number; time: number; binding: Binding; then: 'corral' | 'strap' | 'transfer' }

/** Everything that changes, as plain data, so a replay can store and restore it. */
export interface LoopData {
  phase: Phase;
  /** Seconds in this phase. */
  t: number;
  /** Which lift of the route. */
  leg: number;
  /** Lift clock, seconds. */
  time: number;
  along: number;
  v: number;
  sinceKick: number;
  pushing: boolean;
  kicks: number;
  /** Ticket gate flaps, 0 shut to 1 open. */
  gate: number;
  ticket: boolean;
  chair: number;
  /** Safety bar, 0 up to 1 down. */
  bar: number;
  /** Chair swing along and across the line, radians, with rates. */
  swing: { a: number; va: number; b: number; vb: number };
  lastS: number;
  lastV: number;
  glide: Glide | null;
  unload: { maxEdge: number; falls: number; down: boolean; hitChair: boolean };
  /** One per lift ridden since the last drop-in. */
  grades: UnloadGrade[];
  runs: number;
}

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const ease = (t: number) => { const k = clamp(t, 0, 1); return k * k * (3 - 2 * k); };

export function mayLoad(line: LiftLine, time: number): boolean {
  const next = line.untilNext(time);
  return next > 2.8 && line.interval - next > 0.4;
}

/**
 * The full resort day: push through the corral, ride up, get off on one foot, strap in, ride down, repeat.
 * While `RIDING`, the carving solver runs exactly as in quick mode.
 */
export class ResortLoop {
  data: LoopData;
  readonly events: LoopEvent[] = [];
  private readonly grip: CablePoint = { x: 0, y: 0, z: 0, tx: 0, ty: 0, tz: 0 };

  constructor(readonly route: LiftLine[], private readonly spline: { at(s: number): { x: number; z: number; tx: number; tz: number }; readonly length: number }, private readonly height: (x: number, z: number) => number, readonly seed: number,
    /** Where each lift lets people off. */ private readonly exits: readonly Exit[],
    /** On an open mountain any lift can be taken, from wherever it starts. */ readonly open = false) {
    this.data = ResortLoop.fresh();
  }

  private static fresh(): LoopData {
    return {
      phase: 'BASE_CORRAL_SKATE', t: 0, leg: 0, time: 0, along: 0, v: 0, sinceKick: 9, pushing: false, kicks: 0, gate: 0, ticket: false, chair: 0, bar: 0,
      swing: { a: 0, va: 0, b: 0, vb: 0 }, lastS: 0, lastV: 0, glide: null, unload: { maxEdge: 0, falls: 0, down: false, hitChair: false }, grades: [], runs: 0,
    };
  }

  get line(): LiftLine { return this.route[this.data.leg]; }
  /** Off the snow, or not yet strapped in, so traffic and collisions do not apply. */
  get riding(): boolean { return this.data.phase === 'RIDING'; }
  get onChair(): boolean { return this.data.phase === 'LIFT_LOAD' || this.data.phase === 'LIFT_RIDE'; }
  /** 0..1 up the current lift. */
  get climbed(): number { return clamp((this.data.time - this.data.chair * this.line.interval) / this.line.rideTime, 0, 1); }

  reset(physics: CarvingPhysics, phase: 'BASE_CORRAL_SKATE' | 'RIDING', leg = 0, s = 1): void {
    this.events.length = 0;
    this.data = ResortLoop.fresh();
    // Somewhere in the middle of the lift's day, different for every seed.
    this.data.time = 600 + (Math.abs(this.seed) % 97) * 1.7;
    this.data.leg = leg;
    if (phase === 'RIDING') this.dropIn(physics, s);
    else this.enterCorral(physics);
  }

  private go(phase: Phase): void { this.data.phase = phase; this.data.t = 0; }

  private enterCorral(physics: CarvingPhysics): void {
    const d = this.data;
    this.go('BASE_CORRAL_SKATE');
    Object.assign(d, { along: 0, v: 0.6, gate: 0, ticket: false, sinceKick: 9, pushing: false, glide: null, bar: 0 });
    const p = this.line.base.at(LANE_START, laneR(LANE_START));
    physics.place(p.x, p.z, this.line.base.yaw, 0, 'skate');
  }

  /** Coming off the hill into the corral area. */
  arrive(physics: CarvingPhysics, leg = 0): void {
    const d = this.data;
    d.leg = leg;
    d.runs++;
    d.grades = [];
    this.go('BASE_CORRAL_SKATE');
    const { base } = this.line;
    const p = base.at(LANE_START, laneR(LANE_START));
    this.glideTo(physics, p, base.yaw, 0.6, 'skate', 'corral');
    this.events.push('arrive');
  }

  /** The lift whose corral a rider has come to on an open mountain, or -1. Passing by at speed does not count. */
  reached(x: number, z: number, speed: number): number {
    if (!this.open || this.data.phase !== 'RIDING' || this.data.t < 5) return -1;
    let best = -1;
    let near = speed < 0.8 ? 60 : speed < 3 ? 30 : speed < 7 ? 15 : 0;
    for (let i = 0; i < this.route.length; i++) {
      const p = this.route[i].base.at(-10, 6.5);
      const d = hyp(p.x - x, p.z - z);
      if (d < near) { near = d; best = i; }
    }
    return best;
  }

  step(c: RiderControlFrame, physics: CarvingPhysics, dt = PHYSICS_DT): void {
    const d = this.data;
    d.t += dt;
    d.time += dt;
    if (d.glide) { this.stepGlide(d.glide, physics, dt); return; }
    switch (d.phase) {
      case 'BASE_CORRAL_SKATE': this.skate(c, physics, dt); break;
      case 'LIFT_LOAD': case 'LIFT_RIDE': this.ride(c, physics, dt); break;
      case 'LIFT_UNLOAD_ONE_FOOT': this.unload(c, physics, dt); break;
      case 'STRAP_IN': this.strap(physics, dt); break;
      case 'RIDING': physics.step(c, dt); break;
    }
  }

  /** Coast smoothly from here to somewhere, arriving with a heading and a speed. */
  private glideTo(physics: CarvingPhysics, p: { x: number; z: number }, yaw: number, speed: number, binding: Binding, then: Glide['then']): void {
    const s = physics.state;
    const dist = hyp(p.x - s.x, p.z - s.z);
    const time = clamp((2 * dist) / (s.speed + speed + 1.2), 1.2, this.open ? 5 + dist * 0.1 : 5);
    const k = Math.min(1, (1.3 * dist) / Math.max(0.1, s.speed * time));
    const turn = atan2(sin(yaw - s.yaw), cos(yaw - s.yaw));
    this.data.glide = {
      x0: s.x, z0: s.z, x1: p.x, z1: p.z, mx0: s.vx * time * k, mz0: s.vz * time * k, mx1: sin(yaw) * speed * time, mz1: -cos(yaw) * speed * time,
      yaw0: s.yaw, yaw1: s.yaw + turn, t: 0, time, binding, then,
    };
  }

  private stepGlide(g: Glide, physics: CarvingPhysics, dt: number): void {
    g.t = Math.min(g.time, g.t + dt);
    const t = g.t / g.time;
    const t2 = t * t;
    const t3 = t2 * t;
    const at = (a: number, ma: number, b: number, mb: number) => (2 * t3 - 3 * t2 + 1) * a + (t3 - 2 * t2 + t) * ma + (3 * t2 - 2 * t3) * b + (t3 - t2) * mb;
    const rate = (a: number, ma: number, b: number, mb: number) => ((6 * t2 - 6 * t) * a + (3 * t2 - 4 * t + 1) * ma + (6 * t - 6 * t2) * b + (3 * t2 - 2 * t) * mb) / g.time;
    physics.carry(at(g.x0, g.mx0, g.x1, g.mx1), at(g.z0, g.mz0, g.z1, g.mz1), g.yaw0 + (g.yaw1 - g.yaw0) * ease(t),
      rate(g.x0, g.mx0, g.x1, g.mx1), rate(g.z0, g.mz0, g.z1, g.mz1), 0, g.binding, 1, dt);
    if (t < 1) return;
    this.data.glide = null;
    if (g.then === 'corral') this.enterCorral(physics);
    else if (g.then === 'strap') this.go('STRAP_IN');
    else {
      this.data.leg = this.exits[this.data.leg].next;
      this.events.push('transfer');
      this.enterCorral(physics);
    }
  }

  /** Whether the way to the red line is clear: the last chair has gone and the next is not too close. */
  mayLoad(): boolean { return mayLoad(this.line, this.data.time); }

  private skate(c: RiderControlFrame, physics: CarvingPhysics, dt: number): void {
    const d = this.data;
    const { line } = this;
    // A push: weight driven forward over the front foot, or a sharp drive up from the knee.
    const want = c.foreAftWeight > 0.3 || c.verticalVelocity > 0.6;
    d.sinceKick += dt;
    if (want && d.sinceKick > (d.pushing ? 0.85 : 0.45)) {
      d.sinceKick = 0;
      d.kicks++;
      this.events.push('kick');
    }
    d.pushing = want;
    if (d.sinceKick < 0.32) d.v += 3.6 * dt;
    d.v = clamp(d.v - (0.42 + 0.12 * d.v) * dt, 0, 2.6);
    if (d.along < WAIT_AT + 0.05 && !this.mayLoad()) d.v = Math.min(d.v, Math.sqrt(2 * 2.2 * Math.max(0, WAIT_AT - d.along)));
    d.v = Math.min(d.v, Math.sqrt(2 * 2.2 * Math.max(0, LANE_LENGTH - d.along)) + 0.02);
    d.along = Math.min(LANE_LENGTH, d.along + d.v * dt);
    // The lane reads the pass through the jacket.
    if (!d.ticket && d.along > GATE_AT - 1.6) { d.ticket = true; this.events.push('gate'); }
    const open = d.ticket && d.along < GATE_AT + 1.4 ? 1 : 0;
    d.gate += clamp(open - d.gate, -4 * dt, 6 * dt);
    const a = LANE_START + d.along;
    const p = line.base.at(a, laneR(a));
    const yaw = line.base.yaw + laneTurn(a);
    physics.carry(p.x, p.z, yaw, sin(yaw) * d.v, -cos(yaw) * d.v, 0, 'skate', Math.min(1, d.sinceKick / 0.8), dt);
    const k = line.lastChair(d.time);
    if (line.lastChair(d.time - dt) !== k && d.along > WAIT_AT + 0.3) {
      d.chair = k;
      Object.assign(d.swing, { a: 0, va: 0.32, b: 0, vb: 0 });
      d.lastS = line.loadS;
      d.lastV = line.speedAt(line.loadS);
      this.go('LIFT_LOAD');
      this.events.push('load');
    }
  }

  /** Seat position now: the grip on the cable, and the chair hanging and swinging from it. */
  private ride(c: RiderControlFrame, physics: CarvingPhysics, dt: number): void {
    const d = this.data;
    const { line } = this;
    if (c.skip && d.phase === 'LIFT_RIDE') {
      const target = d.chair * line.interval + line.rideTime - 9;
      if (d.time < target) {
        d.time = target;
        Object.assign(d.swing, { a: 0, va: 0, b: 0, vb: 0 });
        d.lastS = line.distanceAt(d.time - d.chair * line.interval);
        d.lastV = line.speedAt(d.lastS);
        this.events.push('skip');
      }
    }
    const age = d.time - d.chair * line.interval;
    const s = line.distanceAt(age);
    const v = line.speedAt(s);
    const { swing } = d;
    // A pendulum on a 3 m hanger, driven by the line speeding up, sheaves going by, and the wind.
    const crossed = line.towersBetween(d.lastS, s);
    if (crossed) { swing.va += 0.13; swing.vb += 0.03; this.events.push('sheave'); }
    const up = ease((s - 20) / 60) * ease((line.length - s - 20) / 60);
    const w = d.time;
    const wind = up * (0.6 + 0.6 * this.climbed) * 0.05 * (sin(w * 0.37 + 1) + sin(w * 0.83) + 0.6 * sin(w * 2.1));
    const k = 9.81 / HANGER;
    const held = 1 - up;
    swing.va += (-k * swing.a - (0.55 + 3 * held) * swing.va - (v - d.lastV) / dt / HANGER + wind) * dt;
    swing.vb += (-k * swing.b - (0.5 + 3 * held) * swing.vb + 0.7 * wind) * dt;
    swing.a += swing.va * dt;
    swing.b += swing.vb * dt;
    d.lastS = s;
    d.lastV = v;
    const lowered = d.bar;
    const wanted = age > 3.4 && s < line.unloadS - 16 ? 1 : 0;
    d.bar = clamp(d.bar + Math.sign(wanted - d.bar) * dt * 1.1, 0, 1);
    if ((lowered < 1 && d.bar === 1) || (lowered > 0 && d.bar === 0)) this.events.push('bar');

    if (age >= line.rideTime) { this.release(physics); return; }
    const g = line.gripAt(s, this.grip);
    const { ux, uz } = line.base;
    const along = sin(swing.a) * HANGER;
    const across = sin(swing.b) * HANGER + SEATS[PLAYER_SEAT];
    const sit = ease(d.phase === 'LIFT_LOAD' ? age / 0.7 : 1);
    const x = g.x + ux * along - uz * across;
    const z = g.z + uz * along + ux * across;
    const seat = g.y - HANGER * cos(swing.a) * cos(swing.b);
    physics.carry(x, z, line.base.yaw, g.tx * v, g.tz * v, Math.max(0, seat - this.height(x, z)) * sit, 'seated', d.bar, dt);
    physics.state.vy = g.ty * v;
    if (d.phase === 'LIFT_LOAD' && age > 5) this.go('LIFT_RIDE');
  }

  /** Stand up off the seat at the top of the ramp. */
  private release(physics: CarvingPhysics): void {
    const { top } = this.line;
    const p = top.at(UNLOAD_A, 2.1 + SEATS[PLAYER_SEAT]);
    physics.place(p.x, p.z, top.yaw, 1.9, 'one-foot');
    this.data.unload = { maxEdge: 0, falls: 0, down: false, hitChair: false };
    this.go('LIFT_UNLOAD_ONE_FOOT');
    this.events.push('unload');
  }

  private unload(c: RiderControlFrame, physics: CarvingPhysics, dt: number): void {
    const d = this.data;
    const { line } = this;
    const { top } = line;
    physics.step(c, dt);
    const s = physics.state;
    const u = d.unload;
    if (s.fall && !u.down) u.falls++;
    u.down = s.fall !== null;
    if (!s.fall) u.maxEdge = Math.max(u.maxEdge, Math.abs(s.edgeAngle));
    const { a, r } = top.local(s.x, s.z);
    if (!s.fall) {
      const off = r - (2.1 + SEATS[PLAYER_SEAT]);
      const rightSide = Math.sign(off) || 1;
      if (a < 7 && Math.abs(off) > 3 && s.speed > 0.8 && u.falls < 2) physics.topple('ramp-edge', rightSide);
      else if (!u.hitChair && a < 0 && Math.abs(r - 2.1) < 1.8 && d.time > (d.chair + 1) * line.interval + line.rideTime) {
        u.hitChair = true;
        physics.topple('chair', 1);
      } else {
        for (const p of leaving(line, d.time, this.seed)) {
          if (p.chair !== d.chair && hyp(p.x - s.x, p.z - s.z) < 0.75 && s.speed > 0.8 && u.falls === 0) { physics.topple('bump', rightSide); break; }
        }
      }
    }
    // Clear of the ramp, or wandered off it altogether.
    if (!s.fall && (a > 10 || Math.abs(r) > 14 || a < -14 || d.t > 45)) {
      d.grades.push(u.falls > 0 ? 'stumble' : u.maxEdge > ONE_FOOT_EDGE * 0.75 ? 'shaky' : 'clean');
      this.events.push('unloaded');
      const exit = this.exits[d.leg];
      if (exit.next >= 0) this.glideTo(physics, top.at(19, 5), top.yaw, 1.5, 'one-foot', 'transfer');
      else {
        const p = this.spline.at(exit.s);
        this.glideTo(physics, p, atan2(p.tx, -p.tz), 0, 'one-foot', 'strap');
      }
    }
  }

  private strap(physics: CarvingPhysics, dt: number): void {
    const d = this.data;
    const s = physics.state;
    for (const t of CLICKS) if (d.t >= t && d.t - dt < t) this.events.push('click');
    physics.carry(s.x, s.z, s.yaw, 0, 0, 0, 'ratchet', Math.min(1, d.t / STRAP_TIME), dt);
    if (d.t >= STRAP_TIME) this.dropIn(physics, this.exits[d.leg].s);
  }

  private dropIn(physics: CarvingPhysics, s: number): void {
    const p = this.spline.at(s);
    this.data.glide = null;
    this.go('RIDING');
    physics.place(p.x, p.z, atan2(p.tx, -p.tz), 2.4);
    this.events.push('drop-in');
  }

  save(): LoopData { return structuredClone(this.data); }
  restore(d: LoopData): void { this.data = structuredClone(d); this.events.length = 0; }
}

/** What the app reads of the loop, whichever engine runs it. */
export interface LoopView {
  readonly data: Readonly<Pick<LoopData, 'phase' | 't' | 'leg' | 'time' | 'along' | 'v' | 'gate' | 'chair' | 'bar' | 'lastS' | 'grades' | 'runs' | 'unload'>> & { readonly swing: { readonly a: number; readonly b: number }; readonly glide: { readonly then: Glide['then'] } | null };
  readonly line: LiftLine;
  readonly riding: boolean;
  readonly onChair: boolean;
  readonly climbed: number;
  mayLoad(): boolean;
}

/** What the rider should do next, for the HUD. */
export function loopPrompt(loop: LoopView): { title: string; hint: string } {
  const d = loop.data;
  if (d.glide) return d.glide.then === 'strap' ? { title: 'Clear of the ramp', hint: 'Heading for the bench' } : d.glide.then === 'transfer' ? { title: 'Clear of the ramp', hint: 'Next lift ahead' } : { title: 'Back at the lift', hint: 'Back foot out' };
  switch (d.phase) {
    case 'BASE_CORRAL_SKATE': {
      if (d.along < GATE_AT) return { title: 'Push to the ticket gate', hint: 'Tap W, or drive your weight forward, to kick with your back foot' };
      if (d.along < WAIT_AT - 0.3) return { title: 'Push up to the wait line', hint: 'Tap W to kick' };
      if (d.along < LANE_LENGTH - 0.4) return loop.mayLoad() ? { title: 'Go! Push to the red line', hint: 'Tap W before the next chair comes' } : { title: 'Wait for the chair to pass', hint: '乗り場 Loading area' };
      return { title: 'Stay on the red line', hint: '停止位置 The chair picks you up here' };
    }
    case 'LIFT_LOAD': return { title: 'Sit back', hint: 'セーフティーバーを下げてください Lower the safety bar' };
    case 'LIFT_RIDE': {
      const line = loop.line;
      return d.lastS > line.unloadS - 30 ? { title: 'Tips up, get ready to stand', hint: '降り場注意 Unloading ahead' } : { title: line.lift.name, hint: 'Drag, press the arrow keys or turn your head to look around' };
    }
    case 'LIFT_UNLOAD_ONE_FOOT': return { title: 'Keep the board flat', hint: `Under ${ONE_FOOT_EDGE}° of edge. Back foot still. S drags your heel to slow down` };
    case 'STRAP_IN': return { title: 'Strapping in', hint: '' };
    default: return { title: '', hint: '' };
  }
}
/** Where the player stands on the loading line. */
export const LOADING_LINE_A = LOAD_A;
