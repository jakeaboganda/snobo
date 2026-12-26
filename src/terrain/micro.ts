import { cos, hyp, sin } from '../math/exact.ts';
import { vnoise } from '../snow/noise.ts';

/** What the day has done to the slope. */
export type SlopeCondition = 'fresh' | 'chop' | 'mogul' | 'storm';
export const CONDITIONS: readonly { id: SlopeCondition; name: string; note: string }[] = [
  { id: 'fresh', name: 'Fresh corduroy', note: 'Straight off the groomer: smooth, firm and even.' },
  { id: 'chop', name: 'Afternoon chop', note: 'Pushed-up piles where people turn, and scraped ice on the steeper pitches.' },
  { id: 'mogul', name: 'Moguls', note: 'Bumps along the edges and on the steeps, with icy troughs between them.' },
  { id: 'storm', name: 'Heavy crud', note: 'Deep, uneven, tracked-out snow with wind-scoured crests.' },
];
const SPEC: Record<SlopeCondition, { chop: number; mogul: number; storm: number; ice: number }> = {
  fresh: { chop: 0, mogul: 0, storm: 0, ice: 0 },
  chop: { chop: 1, mogul: 0, storm: 0, ice: 1 },
  mogul: { chop: 0.35, mogul: 1, storm: 0, ice: 0.8 },
  storm: { chop: 0.5, mogul: 0, storm: 1, ice: 0.35 },
};

export interface Relief {
  /** Height over the smooth mountain, metres. */
  h: number;
  /** Loose, pushed-up snow, 0..1. */
  crud: number;
  /** Bare, scraped ice, 0..1. */
  ice: number;
}
export const noRelief = (): Relief => ({ h: 0, crud: 0, ice: 0 });

const TAU = 6.283185307179586;
const smooth = (a: number, b: number, v: number) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Overnight grooming buries most of the ice again. */
export const GROOMED = -0.13;
/** 1 on the run, fading out over the first metres beside it. */
export const onRun = (d: number, width: number) => 1 - smooth(width + 2, width + 9, Math.abs(d));

/**
 * How far the snow is scraped to ice, 0..1. Edges wear it away in long streaks down the run, about four times
 * as long as they are wide and never quite straight; more where it is steep, and most on the outside of
 * the turns, where everybody brakes. `wear` shifts all of it: a groomed slope has seen little so far.
 */
export function iceStreak(s: number, d: number, width: number, pitch: number, wear = 0): number {
  const u = (d + 6 * (vnoise(s * 0.019 + 7, d * 0.07 + 3) - 0.5)) * 0.21;
  const v = (s + 14 * (vnoise(s * 0.033 + 51, d * 0.09 + 17) - 0.5)) * 0.05;
  const n = vnoise(u, v) * 0.55 + vnoise(u * 2.3 + 40, v * 2.3) * 0.3 + vnoise(u * 3.9, v * 3.9 + 9) * 0.15;
  const brake = smooth(0.2, 0.7, (d / width) * sin((s * TAU) / 46 - 0.5));
  return smooth(0.52, 0.82, n + wear + 0.13 * smooth(15, 24, pitch) + 0.07 * brake);
}

/**
 * The bumps the elevation model is too coarse to hold. A pure function of place, so the solver, the riders
 * and the drawn snow all read the same surface. `s` and `d` are the position along and across the run,
 * `width` its half width there, `pitch` the slope of the run in degrees, `keep` 0..1 fades it out.
 * Mirrored by sim-core/src/micro.blood.
 */
export function relief(kind: SlopeCondition, x: number, z: number, s: number, d: number, width: number, pitch: number, keep: number, out: Relief): Relief {
  out.h = out.crud = out.ice = 0;
  const { chop, mogul, storm, ice: iced } = SPEC[kind];
  if (kind === 'fresh') return out;
  const on = keep * onRun(d, width);
  if (on <= 0) return out;
  // Nobody skids or bumps up a slope they are gliding along: flat stretches stay close to groomed.
  const steep = smooth(5, 13, pitch);
  const broad = vnoise(x * 0.37 + 17, z * 0.37 + 5);
  // Everyone turns in the same places: a band that swings from side to side down the run.
  const band = 1 - smooth(0.15 * width, 0.7 * width, Math.abs(d - 0.5 * width * sin((s * TAU) / 46)));
  let ice = iced * iceStreak(s, d, width, pitch);
  const pile = smooth(0.42, 0.8, vnoise(x * 0.85, z * 0.85) * 0.6 + broad * 0.4);
  const busy = (0.4 + 0.6 * band) * (0.3 + 0.7 * steep);
  let h = chop * (busy * (0.12 + 0.23 * broad) * pile + 0.02 * vnoise(x * 2.1 + 9, z * 2.1));
  let crud = chop * busy * pile;
  if (storm > 0) {
    const deep = storm * (0.35 + 0.65 * steep);
    const crest = vnoise(x * 0.5 + 3, z * 0.5 + 60);
    const pocket = vnoise(x * 0.3, z * 0.3 + 90);
    h += deep * 0.42 * smooth(0.3, 0.8, crest);
    crud = Math.max(crud, deep * (0.3 + 0.6 * pocket));
    ice = Math.max(ice, storm * 0.6 * smooth(0.72, 0.88, crest) * (1 - pocket));
  }
  h *= 1 - 0.85 * ice;
  crud *= 1 - ice;
  if (mogul > 0) {
    const where = mogul * steep * Math.max(smooth(0.3, 0.6, Math.abs(d) / width), smooth(18, 24, pitch));
    if (where > 0) {
      // Rows of bumps about 2.7 m apart, pushed out of line so no two are alike.
      const u = x + 2.2 * (vnoise(x * 0.17, z * 0.17 + 11) - 0.5);
      const v = z + 2.2 * (vnoise(x * 0.17 + 23, z * 0.17) - 0.5);
      const bump = 0.5 + 0.5 * cos((u * TAU) / 3.8) * cos((v * TAU) / 3.8);
      // Round on top, with a trough skied out between them.
      h += where * (0.4 + 0.25 * vnoise(x * 0.11, z * 0.11 + 31)) * bump * bump * (3 - 2 * bump);
      ice = Math.max(ice, 0.75 * where * (1 - smooth(0.1, 0.4, bump)));
      crud = Math.max(crud * (1 - where), 0.5 * where * smooth(0.5, 0.9, bump));
    }
  }
  out.h = h * on;
  out.crud = crud * on;
  out.ice = ice * on;
  return out;
}

/** 0 on the levelled snow at a lift, 1 clear of it. */
export function clearOf(stations: readonly { x: number; z: number }[], x: number, z: number): number {
  let keep = 1;
  for (const st of stations) keep = Math.min(keep, smooth(26, 44, hyp(x - st.x, z - st.z)));
  return keep;
}
