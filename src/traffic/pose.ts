import { atan, cos, hyp, sin } from '../math/exact.ts';
import type { SurfaceSample } from '../terrain/DemTerrainField.ts';
import type { Relief } from '../terrain/micro.ts';
import type { Agent } from './riders.ts';

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const smooth = (a: number, b: number, v: number) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

export interface Ground {
  sample(x: number, z: number, out: SurfaceSample): SurfaceSample;
  relief(x: number, z: number, s: number, d: number, out: Relief): Relief;
}
const m: SurfaceSample = { h: 0, hx: 0, hz: 0 };
const r: Relief = { h: 0, crud: 0, ice: 0 };

/**
 * Work out how a rider stands. Only a function of their state, so it is done when somebody looks and costs
 * the simulation nothing. Mirrored by sim-core/src/pose.blood.
 */
export function strike(a: Agent, on: Ground): void {
  const p = a.pose;
  const c = cos(a.board);
  const n = sin(a.board);
  // Way the board points in the world, and its tilt from nose to tail and edge to edge.
  const bx = a.tx * c - a.tz * n;
  const bz = a.tz * c + a.tx * n;
  on.sample(a.x, a.z, m);
  p.y = m.h + on.relief(a.x, a.z, a.s, a.d, r).h + a.lift;
  const nose = on.relief(a.x + bx * 0.5, a.z + bz * 0.5, a.s + c * 0.5, a.d + n * 0.5, r).h;
  const tail = on.relief(a.x - bx * 0.5, a.z - bz * 0.5, a.s - c * 0.5, a.d - n * 0.5, r).h;
  p.pitch = atan(m.hx * bx + m.hz * bz + (nose - tail));
  p.roll = atan(-m.hx * bz + m.hz * bx);

  const calm = smooth(0.4, 0.9, a.skill);
  const tilt = Math.min(1, Math.abs(a.lean));
  const rough = Math.min(1, a.crud + a.ice);
  const flail = (1 - calm) * (0.1 + 0.5 * rough) * Math.min(1, a.speed / 3) + 0.6 * Math.min(1, a.startle) + (a.lift > 0.05 ? 0.35 : 0);
  p.phase = a.act === 'ride' ? clamp((a.rel * a.side) / Math.max(0.1, a.swing) / 2 + 0.5, 0, 1) : clamp(a.t / clamp(a.until, 1, 6), 0, 1);
  if (a.act !== 'ride') {
    p.hip = p.twist = p.look = 0;
    p.knee = 0.1;
    p.armL = p.armR = 0.1;
    return;
  }
  p.knee = clamp(0.12 + 0.28 * calm + 0.35 * tilt * calm + a.dip * (1.2 + 1.2 * calm) + 0.1 * a.pole, 0, 1);
  if (a.kind === 'novice' && !a.ski) {
    // Falling leaf: on the heels, bent at the waist, looking where the board slides.
    p.hip = -0.3;
    p.twist = 0.2 * a.side;
    p.look = 0.7 * a.side;
    p.armL = 0.7 + 0.25 * sin(a.t * 5 + a.id) + flail * sin(a.t * 9);
    p.armR = 0.7 - 0.25 * sin(a.t * 5 + a.id) - flail * sin(a.t * 8 + 1);
    return;
  }
  const inside = a.lean > 0 ? 1 : -1;
  p.hip = a.lean * (0.1 + 0.55 * calm);
  // Beginners throw their shoulders the other way to get round; good riders keep them quiet, square to the hill.
  p.twist = -0.5 * a.side * (1 - calm) * Math.min(1, a.slip / 18) - 0.55 * calm * clamp(a.board, -1.1, 1.1);
  p.look = clamp(-0.8 * calm * a.board + 0.25 * a.side, -1.1, 1.1);
  const base = a.ski ? 0.3 + 0.35 * (1 - calm) : 0.35 + 0.4 * (1 - calm);
  const reach = calm * smooth(0.62, 0.95, tilt) * (a.ski ? 0.5 : 1);
  p.armL = base + flail * sin(a.t * 9 + a.id) - (inside < 0 ? 1.1 * reach : -0.25 * reach);
  p.armR = base - flail * sin(a.t * 8 + a.id) - (inside > 0 ? 1.1 * reach : -0.25 * reach);
}

/** Average pitch of a run between two places, degrees. */
export function meanPitch(drop: number, along: number): number { return atan(drop / hyp(1e-6, along)) * 57.29577951308232; }
