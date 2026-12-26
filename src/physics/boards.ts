import type { Stance } from '../input/types.ts';

export interface BoardParams {
  /** Metres. */
  sidecutRadius: number;
  /** Metres. Longer holds better and rolls from edge to edge more slowly. */
  effectiveEdgeLength: number;
  /** Relative stiffness, 1 = all-mountain carving board. */
  camberStiffness: number;
  stance: Stance;
}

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
