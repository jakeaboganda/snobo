import type { Stance } from '../input/types.ts';

export interface BoardParams {
  /** Metres. */
  sidecutRadius: number;
  /** Metres. Longer holds better and rolls from edge to edge more slowly. */
  effectiveEdgeLength: number;
  /** Relative stiffness, 1 = all-mountain carving board. */
  camberStiffness: number;
  stance: Stance;
  /** How it is built. Left out, it behaves like the board the feel was tuned on. */
  make?: BoardMake;
}

/** The build of a board, beyond its outline. The order of MAKE_KEYS is that of the options in sim-core/src/abi.blood. */
export interface BoardMake {
  /** Slowness from edge to edge: wide boards are slower. */
  roll: number;
  /** Edge angle at which the boots reach the snow, degrees. */
  bootOut: number;
  /** Share of the chatter let through; torsionally stiff boards let through less. */
  damp: number;
  /** Spring out of a turn, and hold of the edge's ends. Both come from the camber. */
  pop: number;
  hold: number;
  /** How well the nose stays up in deep snow. */
  float: number;
  /** Balance from the width of the stance. */
  poise: number;
  /** 1 when the sidecut tightens toward the tail. */
  progressive: number;
}
export const MAKE_KEYS = ['roll', 'bootOut', 'damp', 'pop', 'hold', 'float', 'poise', 'progressive'] as const satisfies readonly (keyof BoardMake)[];
const NEUTRAL: BoardMake = { roll: 1, bootOut: 90, damp: 1, pop: 1, hold: 1, float: 0, poise: 1, progressive: 0 };
export const makeOf = (b: BoardParams): BoardMake => b.make ?? NEUTRAL;

export type BoardId = 'freestyle' | 'carve' | 'race';
export interface BoardPreset extends Omit<BoardParams, 'stance'> { id: BoardId; name: string; length: string; note: string }

export const BOARDS: readonly BoardPreset[] = [
  { id: 'freestyle', name: 'Freestyle', length: '160 cm', sidecutRadius: 9, effectiveEdgeLength: 1.2, camberStiffness: 0.85, note: 'Tight turns at low speed. Quick edge to edge, less hold when fast.' },
  { id: 'carve', name: 'All-Mountain Carve', length: '168 cm', sidecutRadius: 11.5, effectiveEdgeLength: 1.32, camberStiffness: 1, note: 'Balanced arcs, solid hold.' },
  { id: 'race', name: 'Alpine Race', length: '175 cm', sidecutRadius: 13.3, effectiveEdgeLength: 1.48, camberStiffness: 1.3, note: 'Wide, fast arcs. Needs speed before it will lean deep.' },
];

export const DEFAULT_BOARD: BoardParams = { sidecutRadius: 11.5, effectiveEdgeLength: 1.32, camberStiffness: 1, stance: 'regular' };

export function boardParams(id: BoardId, stance: Stance): BoardParams {
  const { sidecutRadius, effectiveEdgeLength, camberStiffness } = BOARDS.find((b) => b.id === id) ?? BOARDS[1];
  return { sidecutRadius, effectiveEdgeLength, camberStiffness, stance };
}
