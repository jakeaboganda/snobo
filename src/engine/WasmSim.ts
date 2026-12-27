import type { RiderControlFrame } from '../input/types.ts';
import { MAKE_KEYS, makeOf, type BoardParams } from '../physics/boards.ts';
import { type Fall, type PhysicsEvent, type RiderState } from '../physics/CarvingPhysics.ts';
import type { Meeting } from '../physics/CollisionResolver.ts';
import type { ReplayLog } from '../physics/ReplayLog.ts';
import type { LiftLine } from '../resort/LiftSystem.ts';
import { mayLoad, type LoopEvent, type LoopView } from '../resort/ResortLoopState.ts';
import type { SimOptions } from '../resort/ResortSim.ts';
import type { Mountain } from '../terrain/Mountain.ts';
import { DENSITY } from '../traffic/Traffic.ts';
import type { AgentView, Pose } from '../traffic/riders.ts';
import { ACT_NAMES, AGENT_STRIDE, BINDING_NAMES, CAUSE_NAMES, EVENT_NAMES, EXTRA_KEYS, FALL_NAMES, GRADE_NAMES, KIND_NAMES, MOMENT_NAMES, O, OUT_EXTRA, OUTCOME_NAMES, PHASE_NAMES, SLOPE_NAMES, STATE_KEYS, SURFACE_NAMES, THEN_NAMES } from './layout.ts';
import type { Player, SimEngine } from './SimEngine.ts';
import type { WasmCore } from './WasmCore.ts';

/** A tick on the tape that can be returned to exactly. */
interface Token { tick: number }

/** How they stand, from the same memory. */
class Stance implements Pose {
  constructor(private readonly core: WasmCore, private readonly o: number) {}
  get y() { return this.core.riders[this.o + 0]; }
  get pitch() { return this.core.riders[this.o + 1]; }
  get roll() { return this.core.riders[this.o + 2]; }
  get hip() { return this.core.riders[this.o + 3]; }
  get knee() { return this.core.riders[this.o + 4]; }
  get twist() { return this.core.riders[this.o + 5]; }
  get look() { return this.core.riders[this.o + 6]; }
  get armL() { return this.core.riders[this.o + 7]; }
  get armR() { return this.core.riders[this.o + 8]; }
  get phase() { return this.core.riders[this.o + 9]; }
}

/** One rider, read straight from WebAssembly memory. */
class Rider implements AgentView {
  readonly pose: Stance;
  constructor(private readonly core: WasmCore, readonly id: number) { this.pose = new Stance(core, id * AGENT_STRIDE + 28); }
  private at(k: number): number { return this.core.riders[this.id * AGENT_STRIDE + k]; }
  get kind() { return KIND_NAMES[this.at(1)]; }
  get ski() { return this.at(2) === 1; }
  get act() { return ACT_NAMES[this.at(3)]; }
  get t() { return this.at(4); }
  get s() { return this.at(6); }
  get d() { return this.at(7); }
  get rel() { return this.at(8); }
  get board() { return this.at(9); }
  get speed() { return this.at(10); }
  get lean() { return this.at(11); }
  get side() { return this.at(12); }
  get slip() { return this.at(13); }
  get startle() { return this.at(15); }
  get pole() { return this.at(16); }
  get grade() { return this.at(17); }
  get x() { return this.at(18); }
  get z() { return this.at(19); }
  get vx() { return this.at(20); }
  get vz() { return this.at(21); }
  get tx() { return this.at(22); }
  get tz() { return this.at(23); }
  get hue() { return this.at(24); }
  get skill() { return this.at(38); }
  get stance() { return this.at(39); }
  get stamina() { return this.at(40); }
  get crud() { return this.at(42); }
  get ice() { return this.at(43); }
  get lift() { return this.at(44); }
}

type Writable<T> = { -readonly [K in keyof T]: T[K] };

/** The lift loop as last reported. */
class Trip implements LoopView {
  readonly data: Writable<LoopView['data']> = {
    phase: 'BASE_CORRAL_SKATE', t: 0, leg: 0, time: 0, along: 0, v: 0, gate: 0, chair: 0, bar: 0, lastS: 0, grades: [], runs: 0,
    unload: { maxEdge: 0, falls: 0, down: false, hitChair: false }, swing: { a: 0, b: 0 }, glide: null,
  };
  private readonly glide = { then: THEN_NAMES[0] as (typeof THEN_NAMES)[number] };
  constructor(private readonly route: readonly LiftLine[]) {}

  get line(): LiftLine { return this.route[this.data.leg]; }
  get riding(): boolean { return this.data.phase === 'RIDING'; }
  get onChair(): boolean { return this.data.phase === 'LIFT_LOAD' || this.data.phase === 'LIFT_RIDE'; }
  get climbed(): number { return Math.min(1, Math.max(0, (this.data.time - this.data.chair * this.line.interval) / this.line.rideTime)); }
  mayLoad(): boolean { return mayLoad(this.line, this.data.time); }

  read(o: Float64Array): void {
    const d = this.data;
    d.phase = PHASE_NAMES[o[O.phase]];
    d.t = o[O.t]; d.leg = o[O.leg]; d.time = o[O.time]; d.along = o[O.along]; d.v = o[O.v];
    d.gate = o[O.gate]; d.chair = o[O.chair]; d.bar = o[O.bar]; d.lastS = o[O.lastS]; d.runs = o[O.runs];
    const swing = d.swing as { a: number; b: number };
    swing.a = o[O.swingA]; swing.b = o[O.swingB];
    this.glide.then = THEN_NAMES[o[O.then]];
    d.glide = o[O.gliding] ? this.glide : null;
    d.unload.maxEdge = o[O.maxEdge]; d.unload.falls = o[O.falls]; d.unload.down = o[O.down] === 1; d.unload.hitChair = o[O.hitChair] === 1;
    d.grades.length = 0;
    for (let g = o[O.grades]; g > 0; g = Math.floor(g / 4)) d.grades.push(GRADE_NAMES[(g % 4) - 1]);
  }
}

/** The Blood simulation, seen through the same interface as the TypeScript one. */
export class WasmSim implements SimEngine {
  readonly kind = 'wasm';
  readonly state = Object.fromEntries([...STATE_KEYS, ...EXTRA_KEYS].map((k) => [k, 0])) as unknown as RiderState;
  readonly events: PhysicsEvent[] = [];
  readonly moments: LoopEvent[] = [];
  readonly meetings: Meeting[] = [];
  readonly q = { s: 0, d: 0, tx: 0, tz: 1 };
  readonly loop: Trip | null;
  readonly traffic: { readonly agents: Rider[] } | null;
  private readonly fall: Fall = { kind: 'step', side: 1, phase: 'down', t: 0, impactSpeed: 0, cause: 'step' };
  private readonly riders: number;

  constructor(readonly mountain: Mountain, readonly board: BoardParams, readonly core: WasmCore, readonly options: SimOptions) {
    this.loop = options.flow === 'loop' && mountain.route.length ? new Trip(mountain.route) : null;
    this.riders = options.traffic ? options.riders ?? DENSITY.normal : 0;
    this.traffic = options.traffic ? { agents: [] } : null;
  }

  reset(x: number, z: number, yaw: number, speed: number): void {
    const { board: b, options: o } = this;
    const make = makeOf(b);
    this.core.options.set([this.loop ? 1 : 0, o.begin === 'top' ? 1 : 0, this.riders, o.seed, b.sidecutRadius, b.effectiveEdgeLength, b.camberStiffness, b.stance === 'regular' ? 1 : 0, x, z, yaw, speed, SLOPE_NAMES.indexOf(o.slope ?? 'fresh'), o.lift ?? 0, o.start ?? 1, ...MAKE_KEYS.map((k) => make[k])]);
    this.mountain.condition = o.slope ?? 'fresh';
    this.core.start();
    this.clear();
    this.read();
    if (this.traffic) {
      const { agents } = this.traffic;
      agents.length = 0;
      for (let i = this.core.agents(), k = 0; k < i; k++) agents.push(new Rider(this.core, k));
    }
  }

  step(c: RiderControlFrame): void {
    const v = this.core.control;
    v[0] = c.edgeAngleTarget; v[1] = c.inclination ?? NaN; v[2] = c.foreAftWeight; v[3] = c.hipAngulation; v[4] = c.shoulderTwist; v[5] = c.kneeFlex;
    v[6] = c.verticalVelocity; v[7] = c.edgeInitiationLead; v[8] = c.balance; v[9] = c.bank; v[10] = c.armSpread; v[11] = c.look;
    v[12] = (c.lostBalance ? 1 : 0) + (c.ready ? 2 : 0) + (c.skip ? 4 : 0);
    this.core.step();
    this.read();
  }

  /** Ride one tick again from the tape. */
  again(): void {
    this.core.replay(1);
    this.read();
  }

  /** Copy the report into the objects the app already knows. */
  private read(): void {
    const o = this.core.out;
    const s = this.state as unknown as Record<string, unknown>;
    for (let i = 0; i < STATE_KEYS.length; i++) s[STATE_KEYS[i]] = o[i];
    for (let i = 0; i < EXTRA_KEYS.length; i++) s[EXTRA_KEYS[i]] = o[OUT_EXTRA + i];
    const st = this.state;
    if (Number.isNaN(st.naturalEdge)) st.naturalEdge = null;
    st.washing = o[O.washing] === 1;
    st.pureCarve = o[O.pureCarve] === 1;
    st.failure = o[O.failure] < 0 ? null : CAUSE_NAMES[o[O.failure]];
    st.surface = SURFACE_NAMES[o[O.surface]];
    st.binding = BINDING_NAMES[o[O.binding]];
    if (o[O.fallKind] < 0) st.fall = null;
    else {
      const f = this.fall;
      f.kind = FALL_NAMES[o[O.fallKind]]; f.side = o[O.fallSide]; f.phase = o[O.fallRising] ? 'rising' : 'down';
      f.t = o[O.fallT]; f.impactSpeed = o[O.fallImpact]; f.cause = CAUSE_NAMES[o[O.fallCause]];
      st.fall = f;
    }
    this.q.s = o[O.s]; this.q.d = o[O.d]; this.q.tx = o[O.tx]; this.q.tz = o[O.tz];
    this.loop?.read(o);
    for (let i = 0; i < o[O.events]; i++) this.events.push(EVENT_NAMES[o[O.events + 1 + i]]);
    if (this.loop) for (let i = 0; i < o[O.moments]; i++) this.moments.push(MOMENT_NAMES[o[O.moments + 1 + i]]);
    this.meetings.length = 0;
    for (let i = 0; i < o[O.meetings]; i++) {
      const k = O.meetings + 1 + i * 7;
      const at = { agent: o[k + 1], x: o[k + 2], z: o[k + 3] };
      this.meetings.push(o[k] < 2 ? { type: o[k] ? 'pass' : 'close', ...at }
        : { type: o[k] === 3 ? 'crash' : 'bump', ...at, speed: o[k + 4], cause: CAUSE_NAMES[o[k + 5]], outcome: OUTCOME_NAMES[o[k + 6]] });
    }
  }

  clear(): void { this.events.length = this.moments.length = 0; }
  sync(): void { if (this.traffic) this.core.agents(); }
  get tick(): number { return this.core.out[O.tick]; }

  save(): Token { this.core.keep(); return { tick: this.tick }; }
  restore(saved: Token): void {
    this.core.jump(saved.tick, true);
    this.clear();
    this.read();
  }
  mark(): Token { return this.save(); }
  forgetBefore(log: ReplayLog): void { this.core.trim((log.from as Token).tick); }

  /** Go to the best place to ride on to `tick` from; returns where that is. */
  jump(tick: number): number {
    const at = this.core.jump(tick, false);
    this.clear();
    this.read();
    return at;
  }

  open(log: ReplayLog): Player { return new TapePlayer(log, this); }
}

/** Replays from the tape inside the simulation, which holds the input of every tick and a full copy of the resort every ten seconds. */
class TapePlayer implements Player {
  tick = 0;
  playing = true;
  rate = 1;
  private readonly base: number;

  constructor(readonly log: ReplayLog, private readonly sim: WasmSim) {
    this.base = (log.from as Token).tick;
    sim.restore(log.from as Token);
  }

  get done(): boolean { return this.tick >= this.log.ticks; }

  step(): RiderControlFrame {
    this.sim.again();
    return this.log.inputAt(this.tick++);
  }

  seek(tick: number, each: () => void, onJump: () => void, budget = Infinity): boolean {
    const target = Math.max(0, Math.min(this.log.ticks, Math.round(tick)));
    const at = this.sim.jump(this.base + target) - this.base;
    if (at !== this.tick) { this.tick = at; onJump(); }
    const end = performance.now() + budget;
    while (this.tick < target) {
      this.sim.again();
      this.tick++;
      each();
      if (this.tick % 60 === 0 && performance.now() > end) return false;
    }
    return true;
  }
}

