import type { Binding, FallKind, PhysicsEvent } from '../physics/CarvingPhysics.ts';
import type { FailureCause } from '../physics/failures.ts';
import type { LoopEvent, Phase, UnloadGrade } from '../resort/ResortLoopState.ts';
import type { SurfaceType } from '../terrain/surface.ts';
import type { SlopeCondition } from '../terrain/micro.ts';
import type { Activity } from '../traffic/riders.ts';

/** Names behind the numbers in WebAssembly memory. The order is that of the constants in sim-core/src. */
export const SURFACE_NAMES: readonly SurfaceType[] = ['firm_corduroy', 'soft_groomer', 'chopped_shoulder', 'deep_powder', 'off_piste_trees'];
export const CAUSE_NAMES: readonly FailureCause[] = ['inside', 'boot-out', 'outside', 'shear', 'counter-rotation', 'waist-break', 'tail', 'edge-catch', 'nose', 'step', 'one-foot', 'stomp-pad', 'ramp-edge', 'chair', 'bump', 'uphill', 'sitter', 'struck'];
export const FALL_NAMES: readonly FallKind[] = ['edge-catch', 'heel', 'toe', 'nose', 'step', 'crash'];
export const BINDING_NAMES: readonly Binding[] = ['strapped', 'one-foot', 'skate', 'seated', 'ratchet'];
export const EVENT_NAMES: readonly PhysicsEvent[] = ['transition', 'unweight', 'edge-catch', 'washout', 'nose-dive', 'fall', 'recover'];
export const PHASE_NAMES: readonly Phase[] = ['BASE_CORRAL_SKATE', 'LIFT_LOAD', 'LIFT_RIDE', 'LIFT_UNLOAD_ONE_FOOT', 'STRAP_IN', 'RIDING'];
export const MOMENT_NAMES: readonly LoopEvent[] = ['kick', 'gate', 'load', 'bar', 'sheave', 'skip', 'unload', 'unloaded', 'transfer', 'click', 'drop-in', 'arrive'];
export const THEN_NAMES = ['corral', 'strap', 'transfer'] as const;
export const GRADE_NAMES: readonly UnloadGrade[] = ['clean', 'shaky', 'stumble'];
export { KINDS as KIND_NAMES } from '../traffic/riders.ts';
export const SLOPE_NAMES: readonly SlopeCondition[] = ['fresh', 'chop', 'mogul', 'storm'];
export const ACT_NAMES: readonly Activity[] = ['ride', 'rest', 'parked', 'tumble', 'sit', 'dust', 'rise'];
export const OUTCOME_NAMES = ['absorbed', 'washout', 'fall'] as const;

/** Input frame: twelve numbers and a set of flags. */
export const CONTROL_SIZE = 13;
export const OPTION_SIZE = 23;

/** The report `report` in abi.blood writes after every call. */
export const STATE_KEYS = [
  'x', 'y', 'z', 'vx', 'vy', 'vz', 'yaw', 'yawRate', 'fx', 'fy', 'fz', 'rx', 'ry', 'rz', 'nx', 'ny', 'nz', 'speed', 'edgeAngle', 'inclination', 'angulation', 'naturalEdge',
  'balancedLean', 'stability', 'comHeight', 'gEff', 'ice', 'turnSide', 'slipSigned', 'slip', 'carveRadius', 'requiredG', 'availableG', 'lateralAccel', 'gForce', 'normalLoad',
  'unweight', 'camberEnergy', 'edgeLock', 'chatter', 'balance', 'pitch', 'kneeFlex', 'foreAft', 'distance', 'time', 'air', 'act',
] as const;
export const O = {
  washing: 48, pureCarve: 49, failure: 50, surface: 51, binding: 52, fallKind: 53, fallSide: 54, fallRising: 55, fallT: 56, fallImpact: 57, fallCause: 58,
  s: 59, d: 60, tx: 61, tz: 62, tick: 63,
  phase: 64, t: 65, leg: 66, time: 67, along: 68, v: 69, sinceKick: 70, pushing: 71, kicks: 72, gate: 73, ticket: 74, chair: 75, bar: 76,
  swingA: 77, swingVa: 78, swingB: 79, swingVb: 80, lastS: 81, lastV: 82, gliding: 83, then: 84, maxEdge: 85, falls: 86, down: 87, hitChair: 88,
  grades: 89, runs: 90, tapeStart: 91, tapeEnd: 92, keys: 93, agents: 94,
  events: 96, moments: 128, meetings: 160,
} as const;
/** More of the rider's state, added behind the rest. */
export const EXTRA_KEYS = ['hop', 'compression', 'crud'] as const;
export const OUT_EXTRA = 384;
/** Seconds of snow time, to tell fresh tracks from old. */
export const OUT_CLOCK = OUT_EXTRA + 3;
export const OUT_SIZE = 392;

/** One rider of the crowd. */
export const AGENT_STRIDE = 46;
export const MOST_AGENTS = 512;
