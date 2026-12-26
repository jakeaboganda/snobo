/** Shapes shared by the sync script, the height server and the browser. */
export type LatLonPair = [lat: number, lon: number];
export type Difficulty = 'novice' | 'easy' | 'intermediate' | 'advanced' | 'expert' | 'freeride';
export type Grooming = 'classic' | 'backcountry' | 'mogul' | 'scooter';
export type LiftType = 'gondola' | 'chair_lift' | 'ropeway' | 'drag_lift';
export type ResortRegion = 'Hokkaido' | 'Tohoku' | 'Niigata/Myoko' | 'Hakuba/Nagano' | 'Kanto' | 'Central/West';
export type SnowClimate = 'dry-powder' | 'cold-inland' | 'heavy-maritime' | 'mixed';
/** cedar: Honshu cedar and pine. birch: conifers with white birch. juhyo: birch and fir, with rimed trees on high ground. */
export type Biome = 'cedar' | 'cedar-birch' | 'birch' | 'juhyo';

export interface RunRecord {
  id: string;
  nameEn: string;
  nameJa: string;
  difficulty: Difficulty;
  grooming: Grooming;
  estimatedWidthM: number;
  lengthM: number;
  maxPitchDeg: number;
  topM: number;
  bottomM: number;
  polylineLatLon: LatLonPair[];
  /** Heights at even spacing from top to bottom, metres. */
  profileM: number[];
  /** Which named area of a merged resort this belongs to. */
  zone?: string;
  /** A cat track or link between other runs. */
  connector?: true;
  /** Belongs to a resort next door, included so the two connect. */
  neighbour?: true;
}

export interface LiftRecord {
  id: string;
  nameEn: string;
  nameJa: string;
  liftType: LiftType;
  /** Riders per carrier. */
  capacity: number;
  bottomM: number;
  topM: number;
  polylineLatLon: LatLonPair[];
  towerCoords: LatLonPair[];
  detachable?: true;
  neighbour?: true;
}

export interface Poi { kind: 'hotel' | 'base' | 'summit'; nameEn: string; nameJa: string; at: LatLonPair }

export interface BoundingBox { south: number; west: number; north: number; east: number }

export interface ResortIndexEntry {
  slug: string;
  nameEn: string;
  nameJa: string;
  prefecture: string;
  region: ResortRegion;
  lat: number;
  lon: number;
  bbox: BoundingBox;
  minElevM: number;
  maxElevM: number;
  verticalDropM: number;
  runCount: number;
  liftCount: number;
  totalPisteKm: number;
  longestRunM: number;
  /** 1: pinned. 0: everything else. */
  featuredTier: 0 | 1;
  defaultSnowClimate: SnowClimate;
  biome: Biome;
}

export interface ResortArea extends Pick<ResortIndexEntry, 'slug' | 'nameEn' | 'nameJa' | 'region' | 'biome' | 'defaultSnowClimate' | 'bbox'> {
  runs: RunRecord[];
  lifts: LiftRecord[];
  pois: Poi[];
}

export interface ResortIndex { attribution: string; generated: string; resorts: ResortIndexEntry[] }

export const CATALOG_ATTRIBUTION = "Data from OpenSkiData / OpenSkiMap.org, © OpenStreetMap contributors (ODbL), Skimap.org, Who's On First, © Mapterhorn";
