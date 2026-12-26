import { neutralFrame, type BodyPose, type RiderControlFrame } from '../input/types.ts';
import type { BoardParams } from './boards.ts';
import { PHYSICS_DT, type RiderState } from './CarvingPhysics.ts';
import { isCollision, type FailureCause } from './failures.ts';

/** Numbers in the control frame, stored at full precision: rounding would let a replay drift. */
const INPUTS = ['edgeAngleTarget', 'inclination', 'foreAftWeight', 'hipAngulation', 'shoulderTwist', 'kneeFlex', 'verticalVelocity', 'edgeInitiationLead', 'balance', 'bank', 'armSpread', 'look'] as const;
const STATES = ['x', 'y', 'z', 'vx', 'vy', 'vz', 'edgeAngle', 'inclination', 'angulation', 'naturalEdge', 'slip', 'gEff', 'speed'] as const;
type InputKey = (typeof INPUTS)[number];
export type LoggedState = Record<(typeof STATES)[number], number>;

const LOST = [null, 'step', 'down'] as const;
const FIRST = 120 * 60;
/** Fifteen minutes at 120 Hz. */
const MAX_TICKS = 120 * 60 * 15;

class Column<T extends Float64Array | Float32Array | Uint8Array> {
  constructor(private readonly make: (n: number) => T, readonly width: number, public data = make(FIRST * width)) {}
  fit(ticks: number): void {
    if (ticks * this.width <= this.data.length) return;
    const next = this.make(this.data.length * 2);
    next.set(this.data as never);
    this.data = next;
  }
}

export interface Mark { tick: number; cause: FailureCause; fell: boolean; /** Someone else was involved. */ hit?: boolean }

/** Anything that can be stepped with rider input and put back to an earlier moment: the bare solver, or the whole resort. */
export interface Ride {
  board: BoardParams;
  readonly state: RiderState;
  reset(x: number, z: number, yaw: number, speed: number): void;
  step(c: RiderControlFrame): void;
  save(): unknown;
  restore(saved: never): void;
}

/** Everything needed to ride a run again exactly: the start, the board, and the rider's input every tick. */
export class ReplayLog {
  ticks = 0;
  readonly marks: Mark[] = [];
  /** Places worth jumping to: each lift, each unload, the drop-in. */
  readonly chapters: { tick: number; label: string }[] = [];
  private readonly inputs = new Column((n) => new Float64Array(n), INPUTS.length);
  private readonly states = new Column((n) => new Float32Array(n), STATES.length);
  private readonly flags = new Column((n) => new Uint8Array(n), 1);
  /** Camera poses, only when they change. */
  private readonly bodies: { tick: number; body: BodyPose | null }[] = [];
  private cause: FailureCause | null = null;
  private held = 0;
  private down = false;

  constructor(readonly start: { x: number; z: number; yaw: number; speed: number }, readonly board: BoardParams, /** Set when the run carries on from an earlier one instead of a fresh start. */ private readonly from: unknown = null) {}

  get seconds(): number { return this.ticks * PHYSICS_DT; }
  get full(): boolean { return this.ticks >= MAX_TICKS; }

  record(c: RiderControlFrame, s: RiderState, waistBreak = false): void {
    if (this.full) return;
    const t = this.ticks++;
    this.inputs.fit(this.ticks);
    this.states.fit(this.ticks);
    this.flags.fit(this.ticks);
    INPUTS.forEach((k, i) => { this.inputs.data[t * INPUTS.length + i] = c[k] ?? NaN; });
    STATES.forEach((k, i) => { this.states.data[t * STATES.length + i] = s[k] ?? NaN; });
    this.flags.data[t] = LOST.indexOf(c.lostBalance) | (c.ready ? 4 : 0) | (waistBreak ? 8 : 0) | (c.skip ? 16 : 0);
    if (this.bodies.length === 0 ? c.body : this.bodies[this.bodies.length - 1].body !== c.body) this.bodies.push({ tick: t, body: c.body });
    this.held = s.failure && s.failure === this.cause ? this.held + 1 : 0;
    // Momentary feathering is not worth a marker; a fall always is.
    const fell = s.fall !== null && !this.down;
    this.down = s.fall !== null;
    if (s.failure && (fell || (this.held === 18 && !s.fall))) {
      const near = this.marks[this.marks.length - 1];
      // A skid that ends in a fall is one event.
      if (near && t - near.tick < 90) { if (fell) { near.fell = true; near.cause = s.failure; near.hit ||= isCollision(s.failure); } }
      else this.marks.push({ tick: Math.max(0, t - this.held), cause: s.failure, fell, hit: isCollision(s.failure) });
    }
    this.cause = s.failure;
  }

  /** Mark a contact that the rider stayed on their feet through. */
  contact(cause: FailureCause): void {
    const tick = Math.max(0, this.ticks - 1);
    const near = this.marks[this.marks.length - 1];
    if (near && tick - near.tick < 30) near.hit = true;
    else this.marks.push({ tick, cause, fell: false, hit: true });
  }

  chapter(label: string): void { if (!this.full) this.chapters.push({ tick: Math.max(0, this.ticks - 1), label }); }

  inputAt(tick: number): RiderControlFrame {
    const f = neutralFrame();
    INPUTS.forEach((k: InputKey, i) => {
      const v = this.inputs.data[tick * INPUTS.length + i];
      (f as unknown as Record<string, number | null>)[k] = Number.isNaN(v) ? null : v;
    });
    const flags = this.flags.data[tick];
    f.lostBalance = LOST[flags & 3];
    f.ready = (flags & 4) !== 0;
    f.skip = (flags & 16) !== 0;
    let lo = 0;
    let hi = this.bodies.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (this.bodies[m].tick <= tick) lo = m + 1; else hi = m; }
    f.body = lo > 0 ? this.bodies[lo - 1].body : null;
    return f;
  }

  waistBreakAt(tick: number): boolean { return (this.flags.data[tick] & 8) !== 0; }

  stateAt(tick: number): LoggedState {
    return Object.fromEntries(STATES.map((k, i) => [k, this.states.data[tick * STATES.length + i]])) as LoggedState;
  }

  /** Put a solver at the start of the run. */
  rewind(p: Ride): void {
    p.board = { ...this.board };
    if (this.from) { p.restore(this.from as never); return; }
    p.reset(this.start.x, this.start.z, this.start.yaw, this.start.speed);
  }

  /** Metres between the replayed rider and the recorded one. */
  drift(tick: number, s: RiderState): number {
    const r = this.stateAt(tick);
    return Math.hypot(s.x - r.x, s.y - r.y, s.z - r.z);
  }
}
