import type { RiderControlFrame } from '../input/types.ts';
import type { BoardParams } from '../physics/boards.ts';
import { CarvingPhysics, PHYSICS_DT, type PhysicsEvent, type RiderState } from '../physics/CarvingPhysics.ts';
import { CollisionResolver, type Meeting } from '../physics/CollisionResolver.ts';
import type { SnowField } from '../snow/SnowField.ts';
import type { Mountain } from '../terrain/Mountain.ts';
import type { SimEngine } from '../engine/SimEngine.ts';
import type { ReplayLog } from '../physics/ReplayLog.ts';
import { ReplayPlayer } from '../physics/ReplayPlayer.ts';
import type { PisteQuery } from '../terrain/PisteSpline.ts';
import type { SlopeCondition } from '../terrain/micro.ts';
import { Traffic, type Subject } from '../traffic/Traffic.ts';
import { ResortLoop, type LoopEvent } from './ResortLoopState.ts';

export interface SimOptions {
  /** Ride the lifts, or only the run. */
  flow: 'loop' | 'quick';
  traffic: boolean;
  seed: number;
  /** Where a full lift loop begins. */
  begin?: 'corral' | 'top';
  /** Size of the crowd; `DENSITY.normal` when left out. */
  riders?: number;
  /** What the day has done to the snow; left out, it is freshly groomed. */
  slope?: SlopeCondition;
  /** On an open mountain: the lift to begin at, and the distance coordinate to drop in at. */
  lift?: number;
  start?: number;
}

/**
 * The whole resort for one session: the carving solver, the lifts and everyone else on the hill, stepped
 * together at 120 Hz. Nothing in here reads a clock or an unseeded random number, so a recorded input
 * plays back to the same turns, the same traffic and the same collisions.
 */
export class ResortSim implements SimEngine {
  readonly kind = 'ts';
  readonly physics: CarvingPhysics;
  readonly loop: ResortLoop | null;
  readonly traffic: Traffic | null;
  readonly collisions = new CollisionResolver();
  /** Position along the run. */
  readonly q: PisteQuery = { s: 0, d: 0, tx: 0, tz: 1 };
  readonly player: Subject = { s: 0, d: 0, x: 0, z: 0, vs: 0, vd: 0, onSnow: true, vx: 0, vz: 0, tx: 0, tz: 1 };

  constructor(readonly mountain: Mountain, board: BoardParams, readonly field: SnowField | null, readonly options: SimOptions) {
    this.physics = new CarvingPhysics(mountain, board, field);
    const { spline } = mountain;
    this.loop = options.flow === 'loop' && mountain.route.length
      ? new ResortLoop(mountain.route, spline, (x, z) => mountain.field.getHeightAt(x, z), options.seed, mountain.exits, !!mountain.network) : null;
    const net = mountain.network;
    this.traffic = options.traffic ? new Traffic({
      spline, net, pitch: net?.meanOf(mountain.pitches), sample: (x, z, out) => mountain.sample(x, z, out), relief: (x, z, s, d, out) => mountain.reliefOn(x, z, s, d, out),
      from: mountain.route.length ? 75 : 4, to: spline.length - (mountain.route.length ? 24 : 4),
    }, options.riders) : null;
  }

  get state(): RiderState { return this.physics.state; }
  get events(): PhysicsEvent[] { return this.physics.events; }
  get moments(): LoopEvent[] { return this.loop?.events ?? []; }
  get meetings(): Meeting[] { return this.collisions.meetings; }
  get board(): BoardParams { return this.physics.board; }
  set board(b: BoardParams) { this.physics.board = b; }

  reset(x: number, z: number, yaw: number, speed: number): void {
    this.mountain.condition = this.options.slope ?? 'fresh';
    this.physics.reset(x, z, yaw, speed);
    this.loop?.reset(this.physics, this.options.begin === 'top' ? 'RIDING' : 'BASE_CORRAL_SKATE', this.options.lift ?? 0, this.options.start ?? 1);
    this.collisions.meetings.length = 0;
    this.track();
    this.traffic?.reset(this.options.seed, this.player);
  }

  step(c: RiderControlFrame, dt = PHYSICS_DT): void {
    const { loop, physics, traffic, field } = this;
    if (loop) loop.step(c, physics, dt);
    else physics.step(c, dt);
    // Only the solver writes the player's own track; otherwise the snow window just keeps up.
    if (loop && !loop.riding && loop.data.phase !== 'LIFT_UNLOAD_ONE_FOOT') field?.follow(physics.state.x, physics.state.z);
    this.track();
    this.collisions.meetings.length = 0;
    if (traffic) {
      traffic.step(dt, this.player);
      this.collisions.step(physics, traffic, this.player);
      if (field) traffic.mark(field);
    }
    if (loop?.open) {
      const s = physics.state;
      const lift = s.fall ? -1 : loop.reached(s.x, s.z, s.speed);
      if (lift >= 0) loop.arrive(physics, lift);
    } else if (loop?.riding && !physics.state.fall && this.q.s > this.mountain.spline.length - 38 && (Math.abs(this.q.d) < 16 || physics.state.speed < 1)) loop.arrive(physics);
  }

  private track(): void {
    const s = this.physics.state;
    const q = this.mountain.spline.nearest(s.x, s.z, this.q);
    const p = this.player;
    p.s = q.s; p.d = q.d; p.x = s.x; p.z = s.z;
    p.vx = s.vx; p.vz = s.vz; p.tx = q.tx; p.tz = q.tz;
    p.vs = s.vx * q.tx + s.vz * q.tz;
    p.vd = -s.vx * q.tz + s.vz * q.tx;
    p.onSnow = !this.loop || this.loop.riding;
  }

  save() { return { physics: this.physics.save(), loop: this.loop?.save() ?? null, traffic: this.traffic?.save() ?? null }; }
  restore(s: ReturnType<ResortSim['save']>): void {
    this.physics.restore(s.physics);
    if (s.loop) this.loop?.restore(s.loop);
    if (s.traffic) this.traffic?.restore(s.traffic);
    this.collisions.meetings.length = 0;
    this.track();
  }
  /** A fresh run needs no saved start: it is set up again from its place and seed. */
  mark(): unknown { return null; }
  forgetBefore(): void {}
  open(log: ReplayLog): ReplayPlayer { return new ReplayPlayer(log, this); }
  sync(): void { this.traffic?.strike(); }
  /** Drop events that nobody will read, after jumping through a replay. */
  clear(): void {
    this.physics.events.length = 0;
    if (this.loop) this.loop.events.length = 0;
  }
}
