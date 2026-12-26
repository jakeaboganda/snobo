import type { BBox, LatLon } from './projection.ts';

export interface Region {
  id: string;
  name: string;
  bbox: BBox;
  origin: LatLon;
}

export const REGIONS: Record<string, Region> = {
  'akakura-kanko': {
    id: 'akakura-kanko',
    name: 'Akakura Kanko Resort, Mt. Myoko',
    bbox: { south: 36.876, north: 36.906, west: 138.122, east: 138.184 },
    origin: { lat: 36.8917, lon: 138.1568 },
  },
  'hakuba-happo': {
    id: 'hakuba-happo',
    name: 'Hakuba Happo-One',
    bbox: { south: 36.688, north: 36.71, west: 137.79, east: 137.842 },
    origin: { lat: 36.6975, lon: 137.818 },
  },
  madarao: {
    id: 'madarao',
    name: 'Madarao Mountain Resort',
    bbox: { south: 36.834, north: 36.86, west: 138.254, east: 138.296 },
    origin: { lat: 36.848, lon: 138.276 },
  },
};

/** Metadata stored beside each baked `.f32`. Row 0 is the northern edge; rows advance south (+z). */
export interface TerrainMeta {
  id: string;
  name: string;
  width: number;
  height: number;
  /** Grid spacing in true metres. */
  cellSize: number;
  /** Local position of sample (0, 0), metres. */
  originX: number;
  originZ: number;
  /** ENU origin; absent for imports with no geographic reference. */
  origin?: LatLon;
  minElevation: number;
  maxElevation: number;
  source: string;
  attribution: string;
  coverage?: { dem5a: number; dem5b: number; dem10b: number };
  /** Median height step between the 5 m and 10 m sources that was removed at their seam, metres. */
  datumShift?: number;
  /** What a resort grid was made from; a different stamp means it is out of date. */
  stamp?: string;
  /** Coarse surrounding terrain used only for the backdrop. */
  context?: { file: string; width: number; height: number; cellSize: number; originX: number; originZ: number };
}
