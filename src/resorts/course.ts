import type { Course, Grade, Lighting } from '../terrain/courses.ts';
import { BLUEBIRD } from '../terrain/lighting.ts';
import type { Difficulty, ResortArea, RunRecord, SnowClimate } from './types.ts';

export const GRADE_OF: Record<Difficulty, Grade> = { novice: 'beginner', easy: 'beginner', intermediate: 'intermediate', advanced: 'advanced', expert: 'advanced', freeride: 'advanced' };

const LIGHT: Record<SnowClimate, Lighting> = {
  'dry-powder': { ...BLUEBIRD, sunAzimuth: 150, sunElevation: 21, skyTop: '#2a68b8', sunColor: '#ffeeda' },
  'cold-inland': { ...BLUEBIRD, sunAzimuth: 125, sunElevation: 25, skyTop: '#2467bb' },
  'heavy-maritime': BLUEBIRD,
  mixed: { ...BLUEBIRD, sunAzimuth: 145, sunElevation: 29 },
};
const SNOW: Record<SnowClimate, { surface: Course['surface']; powderWidth: number }> = {
  'dry-powder': { surface: 'soft_groomer', powderWidth: 14 },
  'cold-inland': { surface: 'firm_corduroy', powderWidth: 8 },
  'heavy-maritime': { surface: 'soft_groomer', powderWidth: 10 },
  mixed: { surface: 'firm_corduroy', powderWidth: 6 },
};

export const runName = (r: Pick<RunRecord, 'nameEn' | 'nameJa' | 'connector'>): string => r.nameEn || r.nameJa || (r.connector ? 'Link trail' : 'Unnamed run');

/** The settings that hold for a whole resort, titled after one of its runs. */
export function resortCourse(area: ResortArea, run?: RunRecord): Course {
  return {
    id: resortId(area.slug, run?.id), region: area.slug, resort: area.nameEn, grade: GRADE_OF[run?.difficulty ?? 'intermediate'],
    title: run ? runName(run) : area.nameEn, titleJp: run?.nameJa || area.nameJa, focus: '',
    halfWidth: (run?.estimatedWidthM ?? 36) / 2, ...SNOW[area.defaultSnowClimate], points: [], lighting: LIGHT[area.defaultSnowClimate],
  };
}

const PREFIX = 'resort:';
/** Course ids of resorts read `resort:niseko/run-id`. */
export const resortId = (slug: string, run?: string): string => `${PREFIX}${slug}${run ? `/${run}` : ''}`;
export function parseResortId(id: string): { slug: string; run?: string } | null {
  if (!id.startsWith(PREFIX)) return null;
  const [slug, run] = id.slice(PREFIX.length).split('/');
  return { slug, run };
}
