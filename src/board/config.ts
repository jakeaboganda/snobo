import type { Stance } from '../input/types.ts';

export type Shape = 'true_twin' | 'directional_twin' | 'directional' | 'swallowtail' | 'alpine_carve';
export type Camber = 'traditional_camber' | 'hybrid_camrock' | 'directional_s_rocker' | 'flat' | 'full_rocker';
export type Topsheet = 'matte_minimal' | 'myoko_topo' | 'wood_veneer' | 'alpine_stripes' | 'carbon_weave';
export type Finish = 'matte' | 'gloss_clearcoat' | 'satin_carbon';

export const SHAPES: readonly Shape[] = ['true_twin', 'directional_twin', 'directional', 'swallowtail', 'alpine_carve'];
export const CAMBERS: readonly Camber[] = ['traditional_camber', 'hybrid_camrock', 'directional_s_rocker', 'flat', 'full_rocker'];
export const TOPSHEETS: readonly Topsheet[] = ['matte_minimal', 'myoko_topo', 'wood_veneer', 'alpine_stripes', 'carbon_weave'];
export const FINISHES: readonly Finish[] = ['matte', 'gloss_clearcoat', 'satin_carbon'];

/** Everything that makes one board different from another. */
export interface BoardConfig {
  id: string;
  name: string;
  lengthCm: number;
  waistWidthMm: number;
  sidecutRadiusM: number;
  /** Progressive sidecuts tighten toward the tail. */
  sidecutType: 'radial' | 'progressive';
  shape: Shape;
  /** How much narrower the tail is than the nose. */
  taperMm: number;
  camberProfile: Camber;
  flexRating: number;
  torsionalFlex: number;
  stance: Stance;
  stanceWidthCm: number;
  setbackMm: number;
  frontBindingDeg: number;
  rearBindingDeg: number;
  topsheetPattern: Topsheet;
  primary: string;
  accent: string;
  base: string;
  binding: string;
  boot: string;
  finish: Finish;
}

/** Slider limits: lowest, highest, step. */
export const LIMITS = {
  lengthCm: [142, 185, 1], waistWidthMm: [235, 280, 1], sidecutRadiusM: [6.5, 15, 0.1], taperMm: [0, 25, 1], flexRating: [1, 10, 0.5], torsionalFlex: [1, 10, 0.5],
  stanceWidthCm: [48, 62, 1], setbackMm: [0, 60, 5], frontBindingDeg: [0, 55, 3], rearBindingDeg: [-24, 50, 3],
} as const;
export type Dial = keyof typeof LIMITS;

const LOOK = { sidecutType: 'radial', stance: 'regular', base: '#11151a', binding: '#1b1f25', boot: '#2b2f37' } as const;
export const PRESETS: readonly BoardConfig[] = [
  { ...LOOK, id: 'park156', name: 'Park Twin 156', lengthCm: 156, waistWidthMm: 252, sidecutRadiusM: 7.8, shape: 'true_twin', taperMm: 0, camberProfile: 'hybrid_camrock', flexRating: 4, torsionalFlex: 4, stanceWidthCm: 56, setbackMm: 0, frontBindingDeg: 15, rearBindingDeg: -15, topsheetPattern: 'alpine_stripes', primary: '#e8a21c', accent: '#20242b', finish: 'gloss_clearcoat' },
  { ...LOOK, id: 'akakan161', name: 'Akakan All-Mountain 161', lengthCm: 161, waistWidthMm: 257, sidecutRadiusM: 8.8, shape: 'directional_twin', taperMm: 3, camberProfile: 'directional_s_rocker', flexRating: 6, torsionalFlex: 6, stanceWidthCm: 55, setbackMm: 10, frontBindingDeg: 18, rearBindingDeg: -6, topsheetPattern: 'myoko_topo', primary: '#14766f', accent: '#e9e6de', finish: 'matte' },
  { ...LOOK, id: 'myoko168', name: 'Myoko Deep Carve 168', lengthCm: 168, waistWidthMm: 262, sidecutRadiusM: 11.5, shape: 'directional', taperMm: 6, camberProfile: 'traditional_camber', flexRating: 8, torsionalFlex: 8, stanceWidthCm: 53, setbackMm: 15, frontBindingDeg: 27, rearBindingDeg: 12, topsheetPattern: 'wood_veneer', primary: '#8a5a2f', accent: '#1d1a17', finish: 'gloss_clearcoat' },
  { ...LOOK, id: 'race178', name: 'Alpine Race Pro 178', lengthCm: 178, waistWidthMm: 240, sidecutRadiusM: 13.5, shape: 'alpine_carve', taperMm: 4, camberProfile: 'traditional_camber', flexRating: 9.5, torsionalFlex: 9.5, stanceWidthCm: 50, setbackMm: 20, frontBindingDeg: 48, rearBindingDeg: 42, topsheetPattern: 'carbon_weave', primary: '#b3231c', accent: '#f0efe9', finish: 'satin_carbon' },
  { ...LOOK, id: 'japow162', name: 'Japow Swallowtail 162', lengthCm: 162, waistWidthMm: 268, sidecutRadiusM: 8.4, shape: 'swallowtail', taperMm: 18, camberProfile: 'directional_s_rocker', flexRating: 6, torsionalFlex: 5, stanceWidthCm: 54, setbackMm: 45, frontBindingDeg: 21, rearBindingDeg: 3, topsheetPattern: 'myoko_topo', primary: '#28486b', accent: '#dfe8ee', finish: 'matte' },
];
export const DEFAULT_BOARD_CONFIG = PRESETS[2];

/** Share of the board's length that touches the snow on edge. */
const CONTACT: Record<Shape, number> = { true_twin: 0.77, directional_twin: 0.775, directional: 0.785, swallowtail: 0.74, alpine_carve: 0.88 };
/** Rockered ends lift part of that off the snow until the board is tipped well over. */
const LIFTED: Record<Camber, number> = { traditional_camber: 0, hybrid_camrock: 0.05, directional_s_rocker: 0.035, flat: 0.015, full_rocker: 0.11 };
export const effectiveEdge = (c: BoardConfig): number => (c.lengthCm / 100) * (CONTACT[c.shape] - LIFTED[c.camberProfile]);
/** Half of the stretch between the widest points, metres. */
export const contactHalf = (c: BoardConfig): number => ((c.lengthCm / 100) * CONTACT[c.shape]) / 2;

/** Half the width of the deck, `z` metres behind its middle. */
export function halfWidth(c: BoardConfig, z: number): number {
  const e = contactHalf(c);
  const at = Math.max(-e, Math.min(e, z));
  const r = c.sidecutType === 'progressive' ? c.sidecutRadiusM * (1 - 0.14 * (at / e)) : c.sidecutRadiusM;
  return c.waistWidthMm / 2000 + (at * at) / (2 * r) - (c.taperMm / 4000) * (at / e);
}

/** Height of the unweighted base above flat ground, `z` metres behind the middle. */
export function camberAt(c: BoardConfig, z: number): number {
  const half = c.lengthCm / 200;
  const e = contactHalf(c);
  const u = z / e;
  const a = Math.abs(u);
  const arch = (h: number, from = -1, to = 1) => { const t = (u - from) / (to - from); return t > 0 && t < 1 ? h * Math.sin(Math.PI * t) ** 1.3 : 0; };
  let y = 0;
  if (c.camberProfile === 'traditional_camber') y = arch(0.009);
  else if (c.camberProfile === 'hybrid_camrock') y = arch(0.005, -0.62, 0.62) + 0.011 * Math.max(0, a - 0.62) ** 1.4;
  else if (c.camberProfile === 'directional_s_rocker') y = arch(0.007, -0.35, 1) + (u < -0.35 ? 0.026 * (-0.35 - u) ** 1.6 : 0);
  else if (c.camberProfile === 'full_rocker') y = 0.02 * a ** 1.8;
  const past = Math.max(0, (Math.abs(z) - e) / Math.max(0.02, half - e));
  const kick = c.shape === 'alpine_carve' ? (z < 0 ? 0.045 : 0.012) : c.shape === 'swallowtail' ? (z < 0 ? 0.07 : 0.018) : 0.05;
  return y + kick * past ** 1.8;
}

const clamp = (v: unknown, [lo, hi]: readonly [number, number, number], fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);
const pick = <T>(v: unknown, list: readonly T[], fallback: T): T => (list.includes(v as T) ? (v as T) : fallback);
const colour = (v: unknown, fallback: string) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : fallback);

/** A board from anywhere, made safe: imported files and old saves may hold anything. */
export function sanitize(v: unknown, base: BoardConfig = DEFAULT_BOARD_CONFIG): BoardConfig {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const dials = Object.fromEntries((Object.keys(LIMITS) as Dial[]).map((k) => [k, clamp(o[k], LIMITS[k], base[k])])) as Record<Dial, number>;
  return {
    ...dials,
    id: typeof o.id === 'string' && /^[\w-]{1,40}$/.test(o.id) ? o.id : base.id,
    name: typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 40) : base.name,
    sidecutType: pick(o.sidecutType, ['radial', 'progressive'] as const, base.sidecutType),
    shape: pick(o.shape, SHAPES, base.shape), camberProfile: pick(o.camberProfile, CAMBERS, base.camberProfile),
    stance: pick(o.stance, ['regular', 'goofy'] as const, base.stance),
    topsheetPattern: pick(o.topsheetPattern, TOPSHEETS, base.topsheetPattern), finish: pick(o.finish, FINISHES, base.finish),
    primary: colour(o.primary, base.primary), accent: colour(o.accent, base.accent), base: colour(o.base, base.base), binding: colour(o.binding, base.binding), boot: colour(o.boot, base.boot),
  };
}
