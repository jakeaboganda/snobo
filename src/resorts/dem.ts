import type { ResortIndexEntry } from './types.ts';

/** Raise when baking changes, so cached grids are made again. */
const DEM_VERSION = 1;

/** Identifies a height grid by what it was made from. */
export function demStamp(r: Pick<ResortIndexEntry, 'bbox'>): string {
  const b = r.bbox;
  return `v${DEM_VERSION}:${b.south},${b.west},${b.north},${b.east}`;
}
