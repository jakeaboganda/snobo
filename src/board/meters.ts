import { carveRadius, G, naturalEdge } from '../physics/carveModel.ts';
import type { BoardConfig } from './config.ts';
import { boardOf } from './physics.ts';

/** Speeds shown in the chart, km/h. */
export const SPEEDS = { from: 10, to: 60, step: 1 } as const;
/** How hard a slope pulls the natural lean: a groomed 14 degree run. */
const PITCH = Math.cos((14 * Math.PI) / 180);

/** The steady turn at one speed: how far a rider with no angulation leans, and the radius that gives. Null once no lean balances. */
export function turnAt(c: BoardConfig, kmh: number): { lean: number; radius: number } | null {
  const lean = naturalEdge(kmh / 3.6, c.sidecutRadiusM, G * PITCH, 0);
  if (lean === null || lean > 72) return null;
  return { lean, radius: carveRadius(c.sidecutRadiusM, lean, 1, 1) };
}

const pct = (v: number, lo: number, hi: number) => Math.round(100 * Math.min(1, Math.max(0, (v - lo) / (hi - lo))));
export interface Meter { name: string; value: number; note: string }

/** What the numbers of a board mean on snow, 0..100. All of it follows from what the solver is given. */
export function meters(c: BoardConfig): Meter[] {
  const b = boardOf(c);
  const m = b.make!;
  const size = b.effectiveEdgeLength / 1.32;
  return [
    { name: 'Carve edge hold', value: pct(size ** 0.45 * m.hold, 0.7, 1.1), note: `${b.effectiveEdgeLength.toFixed(2)} m of edge on the snow` },
    { name: 'Turn quickness', value: pct(1 / (size ** 1.6 * m.roll * Math.sqrt(c.sidecutRadiusM / 11.5)), 0.55, 1.7), note: `${c.waistWidthMm} mm waist, ${c.sidecutRadiusM.toFixed(1)} m sidecut` },
    { name: 'Chatter damping', value: pct(1 / m.damp, 0.6, 1.2), note: 'From torsional stiffness' },
    { name: 'Camber rebound', value: pct(m.pop, 0.1, 1.1), note: 'Spring out of each turn' },
    { name: 'Powder float', value: pct(m.float, -0.3, 0.75), note: 'Keeps the nose up in deep snow' },
    { name: 'Boot-out clearance', value: pct(m.bootOut, 52, 76), note: m.bootOut >= 72 ? 'Boots stay clear at any edge angle' : `Boots drag at ${Math.round(m.bootOut)}° of edge` },
  ];
}
