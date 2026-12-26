import osm from './data/osm.json';
import type { SurfaceType } from './surface.ts';

export type Grade = 'beginner' | 'intermediate' | 'advanced';
export const GRADE_LABEL: Record<Grade, { jp: string; en: string; color: string }> = {
  beginner: { jp: '初級', en: 'Beginner', color: '#1f9d55' },
  intermediate: { jp: '中級', en: 'Intermediate', color: '#d33a2c' },
  advanced: { jp: '上級', en: 'Advanced', color: '#1b1d22' },
};

export interface Lighting {
  skyTop: string; skyHorizon: string; fog: string; fogDensity: number;
  sunColor: string; sunIntensity: number; ambient: number;
  /** Sun direction: compass azimuth and elevation, degrees. */
  sunAzimuth: number; sunElevation: number;
  snowfall: number;
}

export interface Course {
  id: string;
  region: string;
  title: string;
  titleJp: string;
  resort: string;
  grade: Grade;
  focus: string;
  halfWidth: number;
  surface: SurfaceType;
  /** Width of deep powder between the piste edge and the trees, metres. */
  powderWidth: number;
  /** [lat, lon, elevation]; elevations only drive the procedural fallback. */
  points: number[][];
  lighting: Lighting;
}

const runs = osm.runs as Record<string, number[][]>;
export const OSM_ATTRIBUTION = osm.attribution;
export const REGION_FEATURES = osm.regions as unknown as Record<string, { pistes: [number, number][][]; lifts: { name: string; type: string; points: [number, number][] }[] } | undefined>;

const BLUEBIRD: Lighting = {
  skyTop: '#2f74c4', skyHorizon: '#cfe3f3', fog: '#c9dcec', fogDensity: 0.00011,
  sunColor: '#fff1da', sunIntensity: 3.1, ambient: 1.05, sunAzimuth: 135, sunElevation: 27, snowfall: 0,
};

export const COURSES: Course[] = [
  {
    id: 'joshi-hotel-main', region: 'akakura-kanko', resort: 'Akakura Kanko, Mt. Myoko', grade: 'intermediate',
    title: 'Joshi Kokutai to Hotel Main', titleJp: '女子国体コース → ホテルメイン',
    focus: 'Close your C-turns to hold speed across real pitch changes and rollers.',
    halfWidth: 24, surface: 'soft_groomer', powderWidth: 9, points: runs['joshi-hotel-main'], lighting: BLUEBIRD,
  },
  {
    id: 'champion-a', region: 'akakura-kanko', resort: 'Akakura Kanko, Mt. Myoko', grade: 'advanced',
    title: 'Champion A', titleJp: 'チャンピオンAコース',
    focus: 'Early nose engagement, high edge angles, and strong knee absorption on the steeps.',
    halfWidth: 19, surface: 'firm_corduroy', powderWidth: 12, points: runs['champion-a'],
    lighting: { ...BLUEBIRD, sunAzimuth: 118, sunElevation: 22, sunColor: '#ffe9c8', skyTop: '#2a66b0' },
  },
  {
    id: 'riesen-slalom', region: 'hakuba-happo', resort: 'Hakuba Happo-One', grade: 'intermediate',
    title: 'Riesen Slalom, Morning Corduroy', titleJp: 'リーゼンスラロームコース',
    focus: 'High edge hold on a wide, consistent pitch. Draw clean pencil lines.',
    halfWidth: 28, surface: 'firm_corduroy', powderWidth: 7, points: runs['riesen-slalom'],
    lighting: { ...BLUEBIRD, sunAzimuth: 112, sunElevation: 24, sunIntensity: 3.4, skyTop: '#1f63ba' },
  },
  {
    id: 'madarao-giant', region: 'madarao', resort: 'Madarao Mountain', grade: 'intermediate',
    title: 'Giant, Soft Groomer & Powder Shoulders', titleJp: '斑尾 ジャイアントコース',
    focus: 'Stay centred to slightly aft in soft snow, and never bury the nose.',
    halfWidth: 17, surface: 'soft_groomer', powderWidth: 16, points: runs['madarao-giant'],
    lighting: {
      skyTop: '#9fb0c0', skyHorizon: '#dbe3ea', fog: '#d3dce4', fogDensity: 0.0011,
      sunColor: '#eef4ff', sunIntensity: 1.5, ambient: 1.7, sunAzimuth: 150, sunElevation: 42, snowfall: 1,
    },
  },
];
