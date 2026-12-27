import type { BoardMake, BoardParams } from '../physics/boards.ts';
import { effectiveEdge, halfWidth, type BoardConfig, type Camber, type Shape } from './config.ts';

const RAD = Math.PI / 180;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** A size 27.5 boot seen from above as an ellipse, and the height at which its ends would touch. Metres. */
const BOOT = { length: 0.315, width: 0.11, height: 0.055 };

/** Edge angle at which boot or binding reaches the snow, degrees: narrow boards and square feet drag first. */
export function bootOut(c: BoardConfig): number {
  const at = (deg: number, z: number) => {
    const reach = Math.hypot(BOOT.length * Math.cos(deg * RAD), BOOT.width * Math.sin(deg * RAD));
    const over = Math.max(0.001, reach / 2 - halfWidth(c, z));
    return Math.atan(BOOT.height / over) / RAD;
  };
  const back = c.setbackMm / 1000;
  const half = c.stanceWidthCm / 200;
  return Math.min(at(c.frontBindingDeg, back - half), at(c.rearBindingDeg, back + half));
}

const POP: Record<Camber, number> = { traditional_camber: 1, hybrid_camrock: 0.75, directional_s_rocker: 0.82, flat: 0.5, full_rocker: 0.28 };
const HOLD: Record<Camber, number> = { traditional_camber: 1, hybrid_camrock: 0.97, directional_s_rocker: 0.985, flat: 0.965, full_rocker: 0.9 };
const FLOAT: Record<Camber, number> = { traditional_camber: 0, hybrid_camrock: 0.1, directional_s_rocker: 0.2, flat: 0.08, full_rocker: 0.32 };
const SHAPE_FLOAT: Record<Shape, number> = { true_twin: 0, directional_twin: 0.04, directional: 0.08, swallowtail: 0.25, alpine_carve: -0.12 };

/** What the build of a board does to the ride. The Myoko 168 comes out neutral: the feel was tuned on it. */
export function makeOfConfig(c: BoardConfig): BoardMake {
  const lift = FLOAT[c.camberProfile] + SHAPE_FLOAT[c.shape] + (c.setbackMm / 60) * 0.2 + (c.taperMm / 25) * 0.15 + (c.waistWidthMm - 262) * 0.004 + (c.lengthCm - 168) * 0.004;
  return {
    roll: (c.waistWidthMm / 262) ** 1.8,
    bootOut: bootOut(c),
    damp: 1.64 - 0.08 * c.torsionalFlex,
    pop: POP[c.camberProfile] * (0.6 + 0.05 * c.flexRating),
    hold: HOLD[c.camberProfile],
    float: clamp(lift - 0.166, -0.3, 0.75),
    poise: clamp(1 + (c.stanceWidthCm - 53) * 0.012, 0.9, 1.12),
    progressive: c.sidecutType === 'progressive' ? 1 : 0,
  };
}

/** The board as the solvers know it. */
export const boardOf = (c: BoardConfig): BoardParams => ({
  sidecutRadius: c.sidecutRadiusM, effectiveEdgeLength: effectiveEdge(c), camberStiffness: 0.4 + 0.075 * c.flexRating, stance: c.stance, make: makeOfConfig(c),
});
