import { atan, atan2, cos, exp, hyp, hyp3, pow, sin, tan } from '../math/exact.ts';
import type { RiderControlFrame } from '../input/types.ts';
import type { SnowField } from '../snow/SnowField.ts';
import type { SurfaceSample } from '../terrain/DemTerrainField.ts';
import { noRelief, type Relief } from '../terrain/micro.ts';
import { SURFACES, type SurfaceType } from '../terrain/surface.ts';
import { DEFAULT_BOARD, makeOf, type BoardMake, type BoardParams } from './boards.ts';
import {
  angulationLimit, carveRadius, clamp, comHeight, decamber, G, lerp, MAX_EDGE_DEG, naturalEdge, smooth, stabilityMargin, supportedLateral,
} from './carveModel.ts';
import type { FailureCause } from './failures.ts';

export { DEFAULT_BOARD, type BoardParams } from './boards.ts';
export { carveRadius, decamber, G, MAX_EDGE_DEG } from './carveModel.ts';

export const PHYSICS_DT = 1 / 120;
export const ENGAGE_DEG = 7;
export const PURE_SLIP_DEG = 5;
export const SKID_SLIP_DEG = 12;
/** Distance the hips travel between straight legs and the deepest crouch, metres. */
export const FLEX_TRAVEL = 0.42;

/** The most lateral load a strong rider's legs can hold, m/s^2. */
const MAX_LATERAL = 2.0 * G;

const RAD = Math.PI / 180;
export interface TerrainSampler {
  sample(x: number, z: number, out: SurfaceSample): SurfaceSample;
  getSurfaceAt(x: number, z: number): SurfaceType;
  /** Bumps on top of `sample`. Left out, the surface is perfectly smooth. */
  relief?(x: number, z: number, out: Relief): Relief;
}

export type PhysicsEvent = 'transition' | 'unweight' | 'edge-catch' | 'washout' | 'nose-dive' | 'fall' | 'recover';

export type FallKind = 'edge-catch' | 'heel' | 'toe' | 'nose' | 'step' | 'crash';
/** How the rider is attached to the board, and what they are doing about it. */
export type Binding = 'strapped' | 'one-foot' | 'skate' | 'seated' | 'ratchet';
/** One-footed, the board has to stay nearly flat. */
export const ONE_FOOT_EDGE = 12;
export interface Fall {
  kind: FallKind;
  /** Direction the body goes: +1 board's right, -1 left. */
  side: number;
  phase: 'down' | 'rising';
  /** Seconds in the current phase. */
  t: number;
  impactSpeed: number;
  cause: FailureCause;
}
export const RISE_TIME = 1;
/** Edge angle past which boots drag and the hips drop into the snow. Heel side gives up sooner. */
export const OVER_EDGE = { heel: 68, toe: 70 };

/** Fraction of normal load an edge can turn into lateral hold. Slightly above sin(edge), the balanced-carve demand. */
export function edgeGripCurve(edgeDeg: number): number {
  return Math.min(1.08, 1.18 * sin(Math.abs(edgeDeg) * RAD) + 0.06);
}

/** How deep the nose is driven under, 0..1. */
const bury = (depth: number, foreAft: number) => depth * smooth(-0.1, 0.6, foreAft);

export interface RiderState {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  /** Board heading, radians clockwise from north (-z). */
  yaw: number;
  yawRate: number;
  /** Unit board axis and its right-hand side, both in the snow plane. */
  fx: number; fy: number; fz: number;
  rx: number; ry: number; rz: number;
  nx: number; ny: number; nz: number;
  speed: number;
  /** Actual edge angle, degrees, heel negative / toe positive. */
  edgeAngle: number;
  /** Lean of the edge-to-body line, degrees, same sign as `edgeAngle`. */
  inclination: number;
  /** Extra tilt from ankles, knees and hips, degrees, same sign. edgeAngle = inclination + angulation. */
  angulation: number;
  /** Edge angle a purely inclined rider would balance at now, degrees, or null when going too fast for this sidecut. */
  naturalEdge: number | null;
  /** Lean the arc at this edge angle needs, degrees. */
  balancedLean: number;
  /** Degrees of lean error the current stance can absorb. */
  stability: number;
  /** Edge to centre of mass, metres. */
  comHeight: number;
  /** Slope-normal gravity plus the rider's own vertical acceleration, m/s^2. */
  gEff: number;
  failure: FailureCause | null;
  /** Hard, scraped or icy snow under the edge, 0..1. */
  ice: number;
  /** +1 when the engaged edge turns the board right, -1 left, 0 on a flat base. */
  turnSide: number;
  /** Signed angle from heading to velocity, degrees. */
  slipSigned: number;
  slip: number;
  carveRadius: number;
  requiredG: number;
  availableG: number;
  /** Lateral edge acceleration, m/s^2, positive to the board's right. */
  lateralAccel: number;
  /** Total felt load in g. */
  gForce: number;
  normalLoad: number;
  unweight: number;
  /** Stored elastic energy, 0..1. */
  camberEnergy: number;
  edgeLock: number;
  washing: boolean;
  pureCarve: boolean;
  chatter: number;
  /** Tipping state: -1 = falls onto the heels, +1 = onto the toes. */
  balance: number;
  fall: Fall | null;
  surface: SurfaceType;
  /** Slope angle at the board, degrees. */
  pitch: number;
  kneeFlex: number;
  foreAft: number;
  distance: number;
  time: number;
  /** Height above the snow, metres: only ever non-zero on a chairlift. */
  air: number;
  binding: Binding;
  /** Progress of the current push, strap or safety bar, 0..1. */
  act: number;
  /** Gap between the base and a bump it has flown off, metres. */
  hop: number;
  /** How far the snow is pushing the feet up toward the hips, metres; negative while the legs reach down. */
  compression: number;
  /** Pushed-up loose snow under the board, 0..1. */
  crud: number;
}

/**
 * Fixed-timestep snowboard model. Steering only ever comes from the sidecut: the rider tips the board
 * to a total edge angle, the edge carves R = C cos(phi), and the force of that arc has to match both
 * the rider's lean and the strength of the snow.
 *
 * - Lean too far for the arc's force and the body drops to the inside.
 * - Too little lean for it and the rider is pulled upright: the board drifts wide and slips.
 * - Too much force for the snow and the edge shears out.
 */
export class CarvingPhysics {
  readonly state: RiderState;
  readonly events: PhysicsEvent[] = [];
  private readonly s: SurfaceSample = { h: 0, hx: 0, hz: 0 };
  private side = 0;
  private sideTime = 0;
  private flatTime = 0;
  private washTime = 0;
  private impulse = { t: 1, peak: 0, delay: 0 };
  private armed = true;
  private rebound = 0;
  private noseDiveCooldown = 0;
  private tipping = 0;
  private lateralSmooth = 0;
  private settled = 0;
  /** Recent pumping effort; too much of it costs balance. */
  private pump = 0;
  /** Lean the turn's force is holding up right now, degrees. */
  private supported = 0;
  private outsideTime = 0;
  private hadOutside = false;
  /** Seconds spent parked on a flat base; past a moment the rider scoots until the board glides. */
  private parked = 0;
  /** One-footed: time spent over the limit on edge, and with the back foot twisting off the pad. */
  private over = 0;
  private loose = 0;
  /** Seconds left of an edge knocked loose by someone else. */
  private knocked = 0;
  /** Just put down somewhere new. */
  private fresh = true;
  /** Hips over the smooth slope, metres, and how fast they rise. The legs are the spring between them and the board. */
  private body = 0;
  private bodyVel = 0;
  /** Bumps under the board this tick: height, and slope along and across it. */
  private under = { h: 0, along: 0, across: 0, crud: 0, ice: 0 };
  /** Edge chatter: strength 0..1 and position in its cycle, 0..1. */
  private rattle = 0;
  private rattlePhase = 0;
  private readonly r0 = noRelief();
  private readonly r1 = noRelief();
  private readonly nose: SurfaceSample = { h: 0, hx: 0, hz: 0 };
  private readonly tail: SurfaceSample = { h: 0, hx: 0, hz: 0 };
  /** Snow under the edge: the surface's own properties changed by whatever has been ridden there. */
  private readonly snow = { firmness: 1, glide: 0.03, depth: 0, roughness: 0, ice: 0 };

  private readonly make: BoardMake;

  constructor(readonly terrain: TerrainSampler, public board: BoardParams = { ...DEFAULT_BOARD }, readonly field: SnowField | null = null) {
    this.make = makeOf(board);
    this.state = {
      x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, yaw: 0, yawRate: 0,
      fx: 0, fy: 0, fz: -1, rx: 1, ry: 0, rz: 0, nx: 0, ny: 1, nz: 0,
      speed: 0, edgeAngle: 0, inclination: 0, angulation: 0, naturalEdge: 0, balancedLean: 0, stability: 6, comHeight: 1, gEff: G, failure: null, ice: 0, turnSide: 0, slipSigned: 0, slip: 0, carveRadius: Infinity,
      requiredG: 0, availableG: 0, lateralAccel: 0, gForce: 1, normalLoad: G, unweight: 0, camberEnergy: 0, edgeLock: 0,
      washing: false, pureCarve: false, chatter: 0, balance: 0, fall: null, surface: 'firm_corduroy', pitch: 0,
      kneeFlex: 0.35, foreAft: 0, distance: 0, time: 0, air: 0, binding: 'strapped', act: 0, hop: 0, compression: 0, crud: 0,
    };
  }

  reset(x: number, z: number, yaw: number, speed: number): void {
    this.state.distance = this.state.time = 0;
    this.field?.reset();
    this.events.length = 0;
    this.place(x, z, yaw, speed);
  }

  /** Put the rider somewhere else, balanced on a flat board, without starting a new run. */
  place(x: number, z: number, yaw: number, speed: number, binding: Binding = 'strapped'): void {
    const s = this.state;
    Object.assign(s, {
      x, z, yaw, yawRate: 0, edgeAngle: 0, turnSide: 0, slip: 0, slipSigned: 0, lateralAccel: 0, unweight: 0,
      camberEnergy: 0, edgeLock: 0, washing: false, pureCarve: false, chatter: 0, balance: 0, fall: null, air: 0, binding, act: 0,
      gForce: 1, normalLoad: G, requiredG: 0, availableG: 0, carveRadius: Infinity,
      inclination: 0, angulation: 0, naturalEdge: 0, balancedLean: 0, stability: 6, comHeight: comHeight(0.35), gEff: G, failure: null, ice: 0,
      kneeFlex: 0.35, foreAft: 0, hop: 0, compression: 0, crud: 0,
    });
    // Everything the next step reads must be reset, or a replay would not repeat the run.
    this.parked = this.noseDiveCooldown = this.settled = this.pump = this.outsideTime = this.supported = 0;
    this.hadOutside = false;
    this.over = this.loose = this.knocked = 0;
    this.body = this.bodyVel = this.rattle = this.rattlePhase = 0;
    this.fresh = true;
    this.side = 0;
    this.sideTime = 0;
    this.flatTime = 0;
    this.washTime = 0;
    this.impulse = { t: 1, peak: 0, delay: 0 };
    this.armed = true;
    this.rebound = 0;
    this.tipping = 0;
    this.lateralSmooth = 0;
    this.updateFrame();
    s.vx = s.fx * speed;
    s.vy = s.fy * speed;
    s.vz = s.fz * speed;
    s.speed = speed;
  }

  /** Move the rider along a path that something else decides: a chair, a push across the flat, a bench. */
  carry(x: number, z: number, yaw: number, vx: number, vz: number, air: number, binding: Binding, act: number, dt = PHYSICS_DT): void {
    const s = this.state;
    if (s.binding !== binding || s.fall) this.place(x, z, yaw, 0, binding);
    s.time += dt;
    s.x = x; s.z = z; s.yaw = yaw;
    s.surface = this.terrain.getSurfaceAt(x, z);
    this.updateFrame();
    s.vx = vx; s.vz = vz; s.vy = 0;
    s.speed = hyp(vx, vz);
    if (air === 0) s.distance += s.speed * dt;
    s.air = air;
    s.act = act;
    s.edgeAngle *= exp(-dt / 0.1);
  }

  /**
   * Shoved by another rider. `dvx, dvz` is the velocity change of the body in m/s. A shove tips the body
   * over the edge by dv / sqrt(g L), and whatever the arms and legs cannot swallow has to fit in the
   * balance the rider still had in hand.
   */
  bump(dvx: number, dvz: number, cause: FailureCause): 'absorbed' | 'washout' | 'fall' {
    const s = this.state;
    if (s.fall) return 'fall';
    const across = dvx * s.rx + dvz * s.rz;
    const shove = hyp(dvx, dvz);
    s.vx += dvx; s.vz += dvz;
    s.speed = hyp3(s.vx, s.vy, s.vz);
    s.yawRate += clamp(across * 0.9, -2.5, 2.5);
    const upset = (0.24 * shove) / Math.sqrt(G * Math.max(0.5, s.comHeight)) / RAD;
    const inHand = Math.max(0.5, s.stability - Math.max(0, Math.abs(s.inclination) - this.supported));
    s.chatter = Math.max(s.chatter, clamp(upset / 10, 0.25, 0.8));
    if (upset < inHand) {
      this.tipping = Math.max(this.tipping, 0.6 * (upset / inHand));
      return 'absorbed';
    }
    if (s.turnSide !== 0 && upset < inHand * 1.8) {
      this.knocked = 0.55;
      s.failure = cause;
      return 'washout';
    }
    const dir = across !== 0 ? Math.sign(across) : 1;
    this.startFall(dir * (this.board.stance === 'regular' ? 1 : -1) < 0 ? 'heel' : 'toe', dir, cause);
    return 'fall';
  }

  /** Hit hard enough that there is nothing to balance: down, carrying whatever speed the impact left. */
  crash(vx: number, vz: number, cause: FailureCause): void {
    const s = this.state;
    if (s.fall) return;
    s.vx = vx; s.vz = vz;
    s.vy = this.s.hx * vx + this.s.hz * vz;
    s.speed = hyp3(s.vx, s.vy, s.vz);
    const side = vx * s.rx + vz * s.rz;
    this.startFall('crash', Math.sign(side) || 1, cause);
  }

  /** Go down for a reason outside the board: the ramp boundary, the next chair. */
  topple(cause: FailureCause, side: number): void {
    this.startFall('step', side, cause);
  }

  /** Copy of everything that changes from tick to tick, so a replay can jump back without re-riding the whole run. */
  save(): { solver: Record<string, unknown>; field: ReturnType<SnowField['save']> | null } {
    const { terrain: _t, field, events: _e, board: _b, make: _m, ...solver } = this as unknown as Record<string, unknown> & { field: SnowField | null };
    return { solver: structuredClone(solver), field: field?.save() ?? null };
  }

  restore(saved: ReturnType<CarvingPhysics['save']>): void {
    const me = this as unknown as Record<string, unknown>;
    for (const [k, v] of Object.entries(structuredClone(saved.solver))) {
      // Others hold references to the state object, so it is refilled, not replaced.
      if (v !== null && typeof v === 'object') Object.assign(me[k] as object, v);
      else me[k] = v;
    }
    this.events.length = 0;
    if (saved.field) this.field?.restore(saved.field);
  }

  /** Re-derive the snow-plane basis at the current position. */
  private updateFrame(): void {
    const s = this.state;
    const t = this.terrain.sample(s.x, s.z, this.s);
    s.y = t.h;
    // The board bridges its own length, so it takes its tilt from nose, centre and tail together.
    const reach = this.board.effectiveEdgeLength * 0.45;
    const ax = sin(s.yaw) * reach;
    const az = -cos(s.yaw) * reach;
    const a = this.terrain.sample(s.x + ax, s.z + az, this.nose);
    const b = this.terrain.sample(s.x - ax, s.z - az, this.tail);
    t.hx = (a.hx + b.hx + 2 * t.hx) / 4;
    t.hz = (a.hz + b.hz + 2 * t.hz) / 4;
    const inv = 1 / hyp3(t.hx, 1, t.hz);
    s.nx = -t.hx * inv;
    s.ny = inv;
    s.nz = -t.hz * inv;
    s.pitch = atan(hyp(t.hx, t.hz)) / RAD;
    const hx = sin(s.yaw);
    const hz = -cos(s.yaw);
    const hy = t.hx * hx + t.hz * hz;
    const l = 1 / hyp3(hx, hy, hz);
    s.fx = hx * l;
    s.fy = hy * l;
    s.fz = hz * l;
    s.rx = s.fy * s.nz - s.fz * s.ny;
    s.ry = s.fz * s.nx - s.fx * s.nz;
    s.rz = s.fx * s.ny - s.fy * s.nx;
  }

  step(c: RiderControlFrame, dt = PHYSICS_DT): void {
    const s = this.state;
    const { board } = this;
    const make = this.make;
    const toeSide = board.stance === 'regular' ? 1 : -1;
    s.time += dt;
    s.surface = this.terrain.getSurfaceAt(s.x, s.z);
    this.feelBumps();
    const snow = this.readSnow(dt);

    // --- Normal load, including compression in dips and lightness over rollers ---
    const pnx = s.nx; const pny = s.ny; const pnz = s.nz;
    this.updateFrame();
    // Terrain-following: keep speed while turning the velocity into the new tangent plane.
    const vn = s.vx * s.nx + s.vy * s.ny + s.vz * s.nz;
    s.vx -= vn * s.nx; s.vy -= vn * s.ny; s.vz -= vn * s.nz;
    const planar = hyp3(s.vx, s.vy, s.vz);
    if (planar > 1e-4) { const k = s.speed / planar; s.vx *= k; s.vy *= k; s.vz *= k; }
    const gn = G * s.ny;
    const curvature = s.time > dt * 1.5 ? -(s.vx * (s.nx - pnx) + s.vy * (s.ny - pny) + s.vz * (s.nz - pnz)) / dt : 0;
    // Bent legs soak up terrain; stiff legs pass it to the edge.
    const absorb = lerp(0.95, 0.45, clamp(c.kneeFlex, 0, 1));
    const wantLoad = clamp(gn + curvature * absorb, 0.3 * G, 1.7 * G);
    s.normalLoad += (wantLoad - s.normalLoad) * (1 - exp(-dt / 0.05));

    if (s.fall) {
      this.stepFall(s.fall, c, dt);
      this.field?.ride(s, this.board, toeSide, snow.depth);
      return;
    }
    this.updateUnweight(c, dt);
    // Pumping: the body's own vertical acceleration adds to gravity along the slope normal.
    const N = this.suspend(s.normalLoad * (1 - s.unweight), c, dt);
    s.gEff = N;

    // --- Edge angle follows the body, faster when the snow is not loading the board ---
    s.kneeFlex += (clamp(c.kneeFlex, 0, 1) - s.kneeFlex) * (1 - exp(-dt / 0.04));
    s.foreAft += (clamp(c.foreAftWeight, -1, 1) - s.foreAft) * (1 - exp(-dt / 0.05));
    const oneFoot = s.binding === 'one-foot';
    // With the back foot only resting on the pad, the same effort tips the board far less.
    const target = clamp(c.edgeAngleTarget * (oneFoot ? 0.32 : 1), -MAX_EDGE_DEG, MAX_EDGE_DEG);
    // A longer board takes more to roll from edge to edge.
    const size = board.effectiveEdgeLength / DEFAULT_BOARD.effectiveEdgeLength;
    const maxRate = (340 + 260 * Math.max(0, s.unweight)) / (pow(size, 1.6) * make.roll);
    s.edgeAngle += clamp((target - s.edgeAngle) * (1 - exp(-dt / (0.035 * (size * size) * make.roll))), -maxRate * dt, maxRate * dt);

    const phiDeg = Math.abs(s.edgeAngle);
    const engaged = phiDeg >= ENGAGE_DEG;
    if (oneFoot && this.stepOneFoot(c, phiDeg, toeSide, dt)) return;
    const side = engaged ? Math.sign(s.edgeAngle) * toeSide : 0;

    const vf = s.vx * s.fx + s.vy * s.fy + s.vz * s.fz;
    const vl = s.vx * s.rx + s.vy * s.ry + s.vz * s.rz;
    const beta = s.speed > 0.4 ? atan2(vl, Math.abs(vf)) : 0;
    const betaDeg = Math.abs(beta) / RAD;

    let caught = false;
    if (engaged) {
      if (side !== this.side) {
        const quick = this.side !== 0 && this.flatTime < 0.35;
        if (this.side !== 0) this.events.push('transition');
        this.releaseCamber();
        this.side = side;
        this.sideTime = 0;
        s.edgeLock = 0;
        s.washing = false;
        // Sliding toward the edge you just dropped: that edge digs in and trips the board.
        caught = quick && betaDeg > 18 && vl * side > 0 && s.speed > 3.5 && s.unweight < 0.5;
      }
      this.sideTime += dt;
      this.flatTime = 0;
    } else {
      this.flatTime += dt;
      if (this.flatTime > 0.12) this.releaseCamber();
      s.edgeLock *= exp(-dt / 0.15);
      s.washing = false;
    }
    if (caught) {
      this.events.push('edge-catch');
      this.startFall('edge-catch', side, 'edge-catch');
      return;
    }
    s.turnSide = side;

    // --- Edge lock and grip modifiers ---
    const fa = s.foreAft;
    const initiation = exp(-this.sideTime / 0.45);
    const nosePressure = smooth(0.08, 0.22, fa) * (1 - smooth(0.55, 0.8, fa));
    if (engaged) {
      // Looking, then turning the shoulders, into the new turn also helps the edge take.
      const looking = 0.5 * smooth(8, 35, c.look * side) + 0.3 * smooth(4, 16, c.shoulderTwist * side);
      const tau = lerp(0.34, 0.11, Math.min(1, Math.max(nosePressure, 0.6 * clamp(c.edgeInitiationLead, 0, 1), looking)));
      s.edgeLock += (1 - s.edgeLock) * (1 - exp(-dt / tau));
    }
    let mods = lerp(0.88, 1.03, s.edgeLock) * lerp(0.62, 1.02, clamp(c.hipAngulation, 0, 1));
    // Off-centre pressure through the apex unloads one end of the edge.
    mods *= 1 - (1 - initiation) * 0.35 * smooth(0.25, 0.9, fa);
    const tail = smooth(0.28, 0.5, -fa);
    mods *= 1 - tail * lerp(0.6, 0, clamp(snow.depth * 1.6, 0, 1));
    if (snow.depth > 0.3) mods *= 1 + snow.depth * (0.2 * (1 - clamp(Math.abs(fa + 0.4) / 0.3, 0, 1)) - 0.35 * smooth(0.1, 0.6, fa));
    const twistOver = clamp((Math.abs(c.shoulderTwist) - 20) / 20, 0, 1);
    mods *= 1 - 0.65 * twistOver;
    this.knocked = Math.max(0, this.knocked - dt);
    if (this.knocked > 0) mods *= 0.3;
    // Shoulders tipped into the turn take weight off the edge; level shoulders put it back on.
    mods *= 1 - 0.28 * smooth(8, 30, c.bank) + 0.04 * smooth(4, 14, -c.bank);
    // Locked legs cannot keep the edge pressed over rough snow or roller faces.
    const stiff = 1 - smooth(0.02, 0.28, s.kneeFlex);
    // Rockered ends lift away from hard snow, so they give up most on ice.
    mods *= pow(size, 0.45) * (1 - (1 - make.hold) * (1 + 1.5 * snow.ice));
    mods *= this.shake(snow.ice, engaged, betaDeg, make.damp, dt);
    // A board in the air carves nothing, and has to bite again when it lands.
    if (s.hop > 0) s.edgeLock *= exp(-dt / 0.08);
    mods *= 1 - stiff * (0.3 * snow.roughness + 0.1 * clamp(Math.abs(s.normalLoad - gn) / G, 0, 1));

    // --- Lateral dynamics ---
    // Gravity's in-plane pull (g + gn n) resolved on the board's axes.
    const gx = gn * s.nx; const gy = gn * s.ny - G; const gz = gn * s.nz;
    const gLat = gx * s.rx + gy * s.ry + gz * s.rz;
    // Pumping and terrain compress the board past its steady shape and tighten the arc a little.
    const sidecut = board.sidecutRadius * (1 + 0.12 * make.progressive * fa);
    const radius = carveRadius(sidecut, phiDeg, 1 + 2 * (N / gn - 1), board.camberStiffness);
    s.carveRadius = engaged ? radius : Infinity;

    const engage = smooth(5, 9, phiDeg);
    const signSide = side || Math.sign(s.edgeAngle) * toeSide || 1;
    const gSide = gLat * signSide;
    /** What the sidecut asks of the edge, and what the rider's lean can stand against. */
    const ideal = (vf * vf) / radius - gSide;
    const heel = s.edgeAngle < 0;
    const posture = { hipAngulation: c.hipAngulation, kneeFlex: s.kneeFlex, bank: c.bank };
    s.comHeight = comHeight(s.kneeFlex);
    s.stability = stabilityMargin(posture, { roughness: snow.roughness, ice: snow.ice, pitch: s.pitch, pump: smooth(0.95, 2, this.pump) }) * make.poise;
    s.naturalEdge = naturalEdge(Math.abs(vf), sidecut, Math.max(N, 0.5 * G), engaged ? gSide : 0);
    s.balancedLean = Math.max(0, atan2(ideal, Math.max(N, 0.3 * G)) / RAD);
    // Leaning as far as the edge angle itself is the most a rider can do without commanding it directly.
    const commanded = c.inclination === null ? phiDeg : clamp(Math.abs(c.inclination), 0, MAX_EDGE_DEG);
    const balanced = Math.min(MAX_LATERAL, supportedLateral(commanded + 0.25 * s.stability, N));
    const demand = Math.min(ideal, balanced);
    const required = Math.max(0, demand);
    const excess = Math.max(0, ideal - Math.max(0, balanced) * 1.12);
    let available = Math.min(MAX_LATERAL * 1.1, snow.firmness * mods * hyp(N, required) * edgeGripCurve(phiDeg));
    // Boots that touch the snow lever the edge out of it.
    available *= 1 - 0.55 * smooth(make.bootOut, make.bootOut + 6, phiDeg);
    s.requiredG = engaged ? required / G : 0;
    s.availableG = available / G;

    if (engaged) {
      const wasWashing = s.washing;
      if (!s.washing && required > available) s.washing = true;
      else if (s.washing && required < available * 0.92 && betaDeg < 9) s.washing = false;
      this.washTime = s.washing ? this.washTime + dt : 0;
      if (s.washing && !wasWashing) this.washTime = 0;
      // A momentary overload just feathers; a sustained one is a washout.
      if (this.washTime >= 0.12 && this.washTime - dt < 0.12) this.events.push('washout');
    }

    // Edge force, positive toward the turn centre. It can push hard only that way.
    // The snow may hold more, but no force beyond what the rider can lean against ever reaches it.
    const limit = Math.min(s.washing ? available * 0.7 : available, Math.max(0, balanced) * 1.12 + 1.2);
    const slide = vl * signSide;
    const edgeForce = clamp(demand - slide * 9, -0.35 * N, limit) * signSide;
    const flatForce = clamp(-vl * 1.6, -0.05 * N, 0.05 * N);
    const lateral = lerp(flatForce, edgeForce, engage);
    s.lateralAccel = lateral;

    // --- Yaw: the sidecut turns the board, the tail weathervanes behind the velocity ---
    const turning = Math.max(0, demand + gSide);
    // Counter-rotation twists the board off its edge line, so the sidecut steers far less.
    let yaw = (engage * signSide * turning * lerp(1, 0.35, twistOver)) / Math.max(1.8, Math.abs(vf));
    const vane = lerp(2.4 * clamp(s.speed / 3, 0.25, 1), s.washing ? 1.5 : 3.2, engage);
    // Never quite zero when fully sideways, so a flat board always swings back to where it is going.
    yaw += vane * sin(beta) * lerp(0.35, 1, cos(beta));
    // Shoulders wound one way kick the board the other way.
    yaw -= Math.sign(c.shoulderTwist) * twistOver * 1.4;
    // A modest lead from the shoulders steers with the edge; trailing them holds the turn back.
    yaw += engage * clamp(c.shoulderTwist / 16, -1, 1) * (1 - twistOver) * 0.14;
    if (s.washing) yaw += side * 0.5;
    // The rider cannot stand against the arc the sidecut is cutting: the board keeps turning, the body
    // does not, and the tail drifts out until slip has bled off enough speed.
    const drifting = smooth(16, 42, phiDeg) * engage;
    yaw += (side * drifting * excess * 1.0) / Math.max(4, Math.abs(vf));
    const gradient = hyp(this.s.hx, this.s.hz);
    if (s.speed < 2.2 && gradient > 0.02 && !oneFoot) {
      // Nearly stopped: gravity pulls the nose back toward the fall line.
      const cross = (this.s.hx * s.fz - this.s.hz * s.fx) / gradient;
      const ahead = (-this.s.hx * s.fx - this.s.hz * s.fz) / gradient;
      const pull = ahead < 0 ? Math.sign(cross || 1) : cross;
      yaw += pull * (2.2 - s.speed) * lerp(1, 0.35, engage);
    }
    yaw += this.deflect(c, phiDeg, toeSide, dt);
    // One-footed, the front foot points the board far more than its edge does.
    if (oneFoot) yaw += (s.edgeAngle / ONE_FOOT_EDGE) * toeSide * 0.55;
    s.yawRate += (clamp(yaw, -5, 5) - s.yawRate) * (1 - exp(-dt / 0.045));

    // --- Resistance ---
    const load = hyp(N, lateral);
    const skid = sin(Math.min(Math.PI / 2, Math.abs(beta)));
    let drag = snow.glide * load + 0.0046 * (1.12 - 0.3 * s.kneeFlex) * s.speed * s.speed;
    drag += engage * 0.014 * Math.abs(lateral);
    drag += engage * 0.34 * load * skid * smooth(3, 14, betaDeg);
    // Ploughing through piles; a committed edge slices them, and weight back lets the nose ride up over them.
    const slice = Math.max(smooth(20, 50, phiDeg), 0.7 * smooth(0.1, 0.35, -fa));
    if (s.hop === 0) drag += s.crud * (0.2 + 0.1 * s.speed) * (1 - 0.75 * slice);
    // Dragging the free heel is the only brake a one-footed rider has.
    if (oneFoot) drag += 2.2 * smooth(0.2, 0.7, -fa);
    this.noseDiveCooldown = Math.max(0, this.noseDiveCooldown - dt);
    if (snow.depth > 0.1) {
      const buried = bury(snow.depth, fa) * (1 - make.float) * clamp(s.speed / 8, 0, 1);
      drag += buried * 4.2;
      if (buried > 0.45 && this.noseDiveCooldown === 0) {
        this.events.push('nose-dive');
        this.noseDiveCooldown = 2;
      }
    }

    // --- Scooting: a rider stopped in deep or flat snow with a flat base pushes along until gravity takes over ---
    if (engaged || s.speed > 2.6) this.parked = 0;
    else if (s.speed < 0.4 || this.parked > 1.5) this.parked += dt;
    if (this.parked > 1.5) {
      drag *= 0.1;
      const push = clamp((1.8 - s.speed) * 2, 0, 1.5) * dt;
      s.vx += s.fx * push; s.vy += s.fy * push; s.vz += s.fz * push;
    }

    // --- Integrate ---
    s.vx += (gx + s.rx * lateral) * dt;
    s.vy += (gy + s.ry * lateral) * dt;
    s.vz += (gz + s.rz * lateral) * dt;
    // The faces of the bumps push back: up one, down the next, and sideways into the troughs.
    if (s.hop === 0) {
      const up = -G * 0.5 * clamp(this.under.along, -0.6, 0.6) * dt;
      const off = -G * 0.35 * clamp(this.under.across, -0.6, 0.6) * dt;
      s.vx += s.fx * up + s.rx * off; s.vy += s.fy * up + s.ry * off; s.vz += s.fz * up + s.rz * off;
    }
    if (this.rebound > 0) {
      const kick = this.rebound * 4 * dt;
      s.vx += s.fx * kick; s.vy += s.fy * kick; s.vz += s.fz * kick;
      this.rebound = Math.max(0, this.rebound - dt * 4);
    }
    this.updateLean(c, N, posture, heel, dt);
    this.updateBalance(c, toeSide, heel, snow.roughness, dt);
    if (bury(snow.depth, fa) * (1 - make.float) > 0.75 && s.speed > 9) this.startFall('nose', side || 1, 'nose');
    const sp = hyp3(s.vx, s.vy, s.vz);
    const after = Math.max(0, sp - drag * dt);
    const k = sp > 1e-6 ? after / sp : 0;
    s.vx *= k; s.vy *= k; s.vz *= k;
    s.speed = after;
    s.x += s.vx * dt;
    s.z += s.vz * dt;
    s.distance += after * dt;
    s.yaw += s.yawRate * dt;

    // --- Derived feedback ---
    s.slipSigned = beta / RAD;
    s.slip = betaDeg;
    s.gForce = load / G;
    s.pureCarve = engaged && !s.washing && betaDeg < PURE_SLIP_DEG && s.speed > 1.5;
    const chatter = Math.max(this.rattle, engaged ? smooth(PURE_SLIP_DEG, 24, betaDeg) * clamp(s.speed / 6, 0, 1) : 0);
    s.chatter += (chatter - s.chatter) * (1 - exp(-dt / 0.03));
    const store = s.pureCarve ? clamp((make.pop * decamber(load / G, board.camberStiffness)) / 0.075, 0, 1) : 0;
    this.diagnose(c, engaged && excess * drifting > 1.5, betaDeg, twistOver, tail, dt);
    this.field?.ride(s, board, toeSide, snow.depth);
    s.camberEnergy += (store - s.camberEnergy) * (1 - exp(-dt / (store > s.camberEnergy ? 0.25 : s.pureCarve ? 0.6 : 0.2)));
  }

  /** Riding off the lift. Returns true when it ends in a fall. */
  private stepOneFoot(c: RiderControlFrame, phi: number, toeSide: number, dt: number): boolean {
    const s = this.state;
    this.over = phi > ONE_FOOT_EDGE ? this.over + dt : Math.max(0, this.over - 2 * dt);
    this.loose = Math.abs(c.shoulderTwist) > 20 ? this.loose + dt : Math.max(0, this.loose - 2 * dt);
    if (s.speed < 0.8) return false;
    const side = Math.sign(s.edgeAngle) * toeSide || 1;
    if (this.loose > 0.15) this.startFall('step', Math.sign(c.shoulderTwist), 'stomp-pad');
    // Sliding onto the edge it trips; otherwise the board runs out from under the rider.
    else if (this.over > 0.16) this.startFall(s.slipSigned * side > 8 ? 'edge-catch' : s.edgeAngle < 0 ? 'heel' : 'toe', side, 'one-foot');
    return s.fall !== null;
  }

  /** Read the bumps under nose, feet and tail, and to either side. */
  private feelBumps(): void {
    const s = this.state;
    const b = this.under;
    if (!this.terrain.relief) return;
    const at = (x: number, z: number, out: Relief) => this.terrain.relief!(x, z, out);
    const reach = this.board.effectiveEdgeLength * 0.42;
    const { h, crud, ice } = at(s.x, s.z, this.r0);
    const nose = at(s.x + s.fx * reach, s.z + s.fz * reach, this.r1);
    const front = nose.h;
    b.crud = 0.5 * (crud + nose.crud);
    b.ice = 0.5 * (ice + nose.ice);
    const back = at(s.x - s.fx * reach, s.z - s.fz * reach, this.r1).h;
    const right = at(s.x + s.rx * 0.28, s.z + s.rz * 0.28, this.r1).h;
    const left = at(s.x - s.rx * 0.28, s.z - s.rz * 0.28, this.r1).h;
    // The board bridges small dips, and loose piles give way under it.
    const was = b.h;
    b.h = (0.25 * front + 0.5 * h + 0.25 * back) * (1 - 0.35 * b.crud);
    b.along = (front - back) / (2 * reach);
    b.across = (right - left) / 0.56;
    s.crud = b.crud;
    if (this.fresh) this.body = b.h;
    this.climb = this.fresh ? 0 : (b.h - was) / PHYSICS_DT;
  }
  /** Speed at which the snow under the board rises, m/s. */
  private climb = 0;

  /**
   * The legs as a spring and damper between board and hips. Bent knees are soft and have room to move, so
   * the board stays on the snow while the hips travel level. Locked knees are stiff with nowhere to go:
   * they throw the rider off the top of a bump and hammer them into the next one.
   */
  private suspend(base: number, c: RiderControlFrame, dt: number): number {
    const s = this.state;
    const b = this.under;
    if (b.h === 0 && this.climb === 0 && this.body === 0 && this.bodyVel === 0) { s.hop = s.compression = 0; return base; }
    const soft = smooth(0.05, 0.5, s.kneeFlex);
    // Pulling the knees up as the bump arrives takes most of the push out of it.
    const k = lerp(420, 75, soft) * (1 - 0.45 * clamp(-c.verticalVelocity / 1.5, 0, 1));
    const squeeze = b.h - this.body;
    const rate = this.climb - this.bodyVel;
    const travel = 0.42 * (1 - s.kneeFlex) + 0.03;
    const damp = 2 * lerp(0.28, 0.75, soft) * Math.sqrt(k) * (rate / (1 + Math.abs(rate) / lerp(1.5, 0.5, soft)));
    const N = clamp(base + k * squeeze + damp + 900 * Math.max(0, squeeze - travel), 0, 3.2 * G);
    this.bodyVel += (N - base) * dt;
    this.body += this.bodyVel * dt;
    // The feet can only follow the snow down as far as the unloaded spring reaches.
    const reach = base / k;
    s.hop = Math.max(0, -squeeze - reach);
    s.compression = Math.max(squeeze, -reach);
    if (s.hop > 0) return 0;
    // A hard landing on stiff legs jars the rider out of balance.
    if (N > 2.2 * G) {
      this.tipping += (N / G - 2.2) * (1 - 0.8 * soft) * 1.6 * dt;
      s.chatter = Math.max(s.chatter, 0.5);
    }
    return N;
  }

  /** Edge chatter: the shovel skipping over hard, rough snow. Returns how much of the edge's grip is left. */
  private shake(ice: number, engaged: boolean, slip: number, damp: number, dt: number): number {
    const s = this.state;
    const hard = 0.25 + 0.75 * ice;
    const rough = clamp(0.35 * s.crud + 0.9 * ice + 0.5 * Math.abs(this.under.along), 0, 1);
    const drive = damp * (s.speed / 9) * rough * hard * (1 + 1.5 * ice * smooth(3, 10, slip));
    const calm = 0.2 + 0.35 * smooth(0.1, 0.3, s.foreAft) + 0.35 * smooth(0.05, 0.5, s.kneeFlex);
    const want = engaged ? clamp(drive - calm, 0, 1) : 0;
    this.rattle += (want - this.rattle) * (1 - exp(-dt / (want > this.rattle ? 0.08 : 0.2)));
    if (this.rattle < 1e-4) { this.rattle = 0; return 1; }
    this.rattlePhase += (12 + 16 * hard) * dt;
    this.rattlePhase -= Math.floor(this.rattlePhase);
    return 1 - 0.45 * this.rattle * (0.5 + 0.5 * sin(this.rattlePhase * 2 * Math.PI));
  }

  /** Old hard tracks and lopsided piles grab the nose of a board that is not firmly on its edge. */
  private deflect(c: RiderControlFrame, phi: number, toeSide: number, dt: number): number {
    const s = this.state;
    if (s.hop > 0 || s.speed < 2) return 0;
    const loose = 1 - 0.85 * smooth(10, 35, phi);
    const ahead = this.board.effectiveEdgeLength / 2 + 0.2;
    const rut = this.field ? clamp(this.field.rut(s.x + s.fx * ahead, s.z + s.fz * ahead, s.rx, s.rz) / 0.02, -1, 1) : 0;
    const grab = rut * Math.min(1, s.speed / 8) * loose * (1 - 0.4 * clamp(c.kneeFlex, 0, 1));
    s.edgeAngle += grab * toeSide * 55 * dt;
    return grab * 1.1 + clamp(this.under.across, -0.6, 0.6) * s.crud * Math.min(1.2, s.speed * 0.12) * loose;
  }

  /** Surface properties under the edge after everything that has already been ridden there. */
  private readSnow(dt: number) {
    const s = this.state;
    const base = SURFACES[s.surface];
    const cell = this.field?.sample(s.x, s.z, s.speed > 0.3 ? s.vx / s.speed : s.fx, s.speed > 0.3 ? s.vz / s.speed : s.fz, s.surface);
    const packed = cell?.compaction ?? 0;
    const ice = Math.max(cell?.ice ?? 0, this.under.ice * (1 - base.depth));
    const loose = cell?.loose ?? 0;
    const rut = cell?.trench ?? 0;
    const depth = clamp(base.depth * (1 - 0.75 * packed) + loose * 2.5 + 0.25 * s.crud, 0, 1);
    const firmness = (base.firmness + 0.1 * packed * smooth(0.05, 0.4, base.depth)) * (1 - 0.36 * ice);
    const glide = lerp(base.glide * (1 - 0.45 * packed * smooth(0.05, 0.4, base.depth)), 0.02, 0.6 * ice);
    const roughness = clamp(base.roughness + 0.3 * ice + 0.35 * smooth(0.012, 0.08, rut) + 0.45 * s.crud, 0, 1);
    const t = this.snow;
    // Assigned outright on the first step in a new place: blending with k = 1 still leaves a rounding trace of the last run.
    if (this.fresh) {
      this.fresh = false;
      Object.assign(t, { depth, firmness, glide, roughness, ice });
    } else {
      const k = 1 - exp(-dt / 0.035);
      t.depth += (depth - t.depth) * k;
      t.firmness += (firmness - t.firmness) * k;
      t.glide += (glide - t.glide) * k;
      t.roughness += (roughness - t.roughness) * k;
      t.ice += (ice - t.ice) * k;
    }
    s.ice = t.ice;
    return t;
  }

  /** Split the edge angle into lean and angulation, using only as much angulation as balance asks for. */
  private updateLean(c: RiderControlFrame, N: number, posture: Parameters<typeof angulationLimit>[0], heel: boolean, dt: number): void {
    const s = this.state;
    const phi = Math.abs(s.edgeAngle);
    this.lateralSmooth += (Math.abs(s.lateralAccel) - this.lateralSmooth) * (1 - exp(-dt / 0.12));
    this.supported = atan2(this.lateralSmooth, Math.max(N, 0.6 * G)) / RAD;
    const want = c.inclination === null ? clamp(phi - this.supported, 0, angulationLimit(posture, heel)) : clamp(phi - Math.abs(c.inclination), -20, 40);
    const sign = heel ? -1 : 1;
    s.angulation += (want * sign - s.angulation) * (1 - exp(-dt / 0.06));
    if (phi < 1) s.angulation *= exp(-dt / 0.05);
    s.inclination = s.edgeAngle - s.angulation;
  }

  /**
   * An inclined rider is only held up by the force of the turn. Lean further than that force supports
   * (too slow, too far over, or the edge has let go) and the body starts to topple to the inside.
   */
  private updateBalance(c: RiderControlFrame, toeSide: number, heel: boolean, roughness: number, dt: number): void {
    const s = this.state;
    const edge = Math.abs(s.edgeAngle);
    // Outstretched arms are a balance pole: the same topple happens more slowly.
    const topple = lerp(1.18, 0.86, clamp(c.armSpread, 0, 1));
    const excess = Math.abs(s.inclination) - this.supported - s.stability;
    const limit = Math.min(heel ? OVER_EDGE.heel : OVER_EDGE.toe, this.make.bootOut);
    const over = Math.max(0, edge - limit) / 4;
    // Every turn starts as a controlled fall to the inside; it only becomes a real one if the edge
    // has not caught the body by the time the turn is established.
    const established = smooth(0.6, 1.5, this.sideTime);
    const push = Math.max(clamp(excess / 14, 0, 1.6) * established, over * 2.2);
    if (push > 0) this.tipping += push * topple * dt / 0.85;
    else if (Math.abs(c.balance) <= 1) this.tipping = Math.max(0, this.tipping - dt / lerp(0.35, 0.6, roughness));

    // The rider's real balance counts directly: past the edge of the feet, the fall is under way.
    const body = c.balance;
    const sign = heel ? -1 : 1;
    if (Math.abs(body) > 1) this.tipping += (0.6 + Math.abs(body) - 1) * dt / 0.16;
    const bodyDominates = Math.abs(body) > Math.max(0.5, this.tipping);
    s.balance = bodyDominates ? clamp(body, -1, 1) : clamp(this.tipping, 0, 1) * sign;

    if (c.lostBalance) this.startFall('step', Math.sign(body || sign) * toeSide, 'step');
    else if (this.tipping >= 1) {
      const dir = Math.abs(body) > 1 ? Math.sign(body) : sign;
      this.startFall(dir < 0 ? 'heel' : 'toe', dir * toeSide, c.hipAngulation < 0.6 ? 'waist-break' : over > 0 ? 'boot-out' : 'inside');
    }
  }

  /** Name whatever is going wrong right now, worst first. */
  private diagnose(c: RiderControlFrame, outside: boolean, slip: number, twistOver: number, tail: number, dt: number): void {
    const s = this.state;
    if (s.fall) return;
    this.outsideTime = outside && slip > PURE_SLIP_DEG ? this.outsideTime + dt : 0;
    if (this.outsideTime === 0) this.hadOutside = false;
    if (this.outsideTime > 0.12 && slip > SKID_SLIP_DEG && !s.washing && !this.hadOutside) {
      this.hadOutside = true;
      this.events.push('washout');
    }
    if (this.knocked > 0) s.failure = 'bump';
    else if (s.washing && this.washTime > 0.08) {
      s.failure = twistOver > 0.1 ? 'counter-rotation' : c.hipAngulation < 0.6 ? 'waist-break' : tail > 0.3 ? 'tail' : 'shear';
    } else if (this.tipping > 0.3) s.failure = Math.abs(s.edgeAngle) > Math.min(s.edgeAngle < 0 ? OVER_EDGE.heel : OVER_EDGE.toe, this.make.bootOut) ? 'boot-out' : 'inside';
    else if (this.outsideTime > 0.08) s.failure = 'outside';
    else if (twistOver > 0.1 && slip > PURE_SLIP_DEG) s.failure = 'counter-rotation';
    else s.failure = null;
  }

  private startFall(kind: FallKind, side: number, cause: FailureCause): void {
    const s = this.state;
    if (s.fall) return;
    s.fall = { kind, side: side || 1, phase: 'down', t: 0, impactSpeed: s.speed, cause };
    s.failure = cause;
    const keep = kind === 'crash' ? 1 : kind === 'edge-catch' || kind === 'nose' ? 0.65 : 0.85;
    s.vx *= keep; s.vy *= keep; s.vz *= keep;
    s.speed *= keep;
    this.settled = 0;
    this.events.push('fall');
  }

  /** Sliding on jacket and pants until friction wins, then getting up once the rider is ready. */
  private stepFall(f: Fall, c: RiderControlFrame, dt: number): void {
    const s = this.state;
    f.t += dt;
    s.turnSide = 0;
    s.washing = s.pureCarve = false;
    s.requiredG = s.lateralAccel = s.unweight = s.camberEnergy = s.edgeLock = 0;
    s.carveRadius = Infinity;
    s.edgeAngle *= exp(-dt / 0.25);
    s.inclination = s.edgeAngle;
    s.angulation = s.balancedLean = 0;
    s.naturalEdge = 0;
    s.gEff = s.normalLoad;
    s.balance = 0;
    s.slip = s.slipSigned = 0;
    s.gForce += (1 - s.gForce) * (1 - exp(-dt / 0.1));
    s.chatter = f.phase === 'down' ? clamp(s.speed / 14, 0, 0.7) : 0;
    this.side = 0;
    this.rebound = 0;
    if (f.phase === 'rising') {
      s.vx = s.vy = s.vz = s.speed = 0;
      if (f.t >= RISE_TIME) this.standUp();
      return;
    }
    const gx = G * s.ny * s.nx; const gy = G * s.ny * s.ny - G; const gz = G * s.ny * s.nz;
    s.vx += gx * dt; s.vy += gy * dt; s.vz += gz * dt;
    const sp = hyp3(s.vx, s.vy, s.vz);
    // Always a little more friction than the slope, so a slide on steep snow still ends.
    const mu = Math.max(0.46, tan(s.pitch * RAD) + 0.2) + SURFACES[s.surface].depth * 0.3;
    const after = Math.max(0, sp - mu * G * s.ny * dt);
    const k = sp > 1e-6 ? after / sp : 0;
    s.vx *= k; s.vy *= k; s.vz *= k;
    s.speed = after;
    s.x += s.vx * dt;
    s.z += s.vz * dt;
    s.distance += after * dt;
    s.yawRate *= exp(-dt / 0.4);
    s.yaw += s.yawRate * dt;
    this.settled = after < 0.3 && c.ready ? this.settled + dt : 0;
    if (f.t > 1.5 && this.settled > 0.4) {
      f.phase = 'rising';
      f.t = 0;
      // Point the board diagonally down the hill, keeping to the side it already faces.
      const down = atan2(-this.s.hx, this.s.hz);
      const off = atan2(sin(s.yaw - down), cos(s.yaw - down));
      s.yaw = down + (off < 0 ? -0.7 : 0.7);
      s.yawRate = 0;
      s.edgeAngle = 0;
    }
  }

  private standUp(): void {
    const s = this.state;
    s.fall = null;
    s.failure = null;
    this.pump = 0;
    this.tipping = this.lateralSmooth = 0;
    this.flatTime = 1;
    this.impulse = { t: 1, peak: 0, delay: 0 };
    s.speed = 1.6;
    s.vx = s.fx * s.speed; s.vy = s.fy * s.speed; s.vz = s.fz * s.speed;
    this.events.push('recover');
  }

  /** Let the bent board spring back: a lighter, quicker edge change and a little drive forward. */
  private releaseCamber(): void {
    const s = this.state;
    if (s.camberEnergy < 0.08) return;
    this.rebound = Math.min(0.6, s.camberEnergy * 0.6);
    this.startUnweight(0.45 * s.camberEnergy, 0);
    s.camberEnergy = 0;
  }

  private startUnweight(peak: number, delay: number): void {
    const { impulse } = this;
    if (impulse.t < 0.3 && this.state.unweight >= peak) return;
    impulse.t = 0;
    impulse.peak = peak;
    impulse.delay = delay;
  }

  private updateUnweight(c: RiderControlFrame, dt: number): void {
    const s = this.state;
    const speed = Math.abs(c.verticalVelocity);
    if (this.armed && speed > 0.75) {
      this.armed = false;
      const strength = clamp((speed - 0.4) / 1.2, 0.35, 1);
      this.pump += 0.35 + 0.25 * strength + 0.3 * clamp(speed - 2, 0, 1.5);
      // Retraction lightens the board at once; extension pushes first, then floats.
      const energy = s.camberEnergy;
      this.startUnweight(clamp((c.verticalVelocity < 0 ? 0.72 : 0.6) * strength + 0.2 * energy, 0, 0.88), c.verticalVelocity < 0 ? 0 : 0.11);
      if (energy > 0.08) {
        this.rebound = Math.min(0.6, energy * 0.6);
        s.camberEnergy *= 0.25;
      }
      this.events.push('unweight');
    } else if (speed < 0.3) {
      this.armed = true;
    }
    this.pump *= exp(-dt / 1.6);
    const { impulse } = this;
    impulse.t += dt;
    const t = impulse.t - impulse.delay;
    const DURATION = 0.34;
    const LAND = 0.16;
    // Push off, float, then catch the body again: mean load over the whole pump stays near one g.
    const u = t < 0 ? -0.5 * impulse.peak
      : t < DURATION ? impulse.peak * pow(sin((Math.PI * t) / DURATION), 0.7)
      : t < DURATION + LAND ? -0.4 * impulse.peak * sin((Math.PI * (t - DURATION)) / LAND) : 0;
    s.unweight = impulse.peak > 0 ? u : 0;
  }
}
