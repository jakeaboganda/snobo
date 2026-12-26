import { pow } from '../math/exact.ts';

/** Names for the stretches of the skill scale, and for people who have stopped at the side. */
export type RiderKind = 'novice' | 'developing' | 'intermediate' | 'advanced' | 'expert' | 'sitter';
export const KINDS: readonly RiderKind[] = ['novice', 'developing', 'intermediate', 'advanced', 'expert', 'sitter'];

/** Skill at which each of the columns below applies; in between they are blended. */
export const KNOTS: readonly number[] = [0, 0.22, 0.45, 0.7, 0.88, 1];
/** How riding changes with skill. */
export const BY_SKILL = {
  /** Speed they aim for, m/s. */
  speed: [1.9, 3.3, 5.5, 8.5, 11.5, 14.5],
  /** Widest heading away from the fall line, radians, on a board and on skis. */
  boardSwing: [1.25, 1.12, 1.05, 1.05, 1.15, 1.25],
  skiSwing: [0.6, 0.95, 0.95, 0.88, 0.85, 1],
  /** Turn radius, metres. */
  radius: [6, 6.5, 8.5, 11, 12.5, 13],
  /** Degrees the tails slide all the time, and more for every m/s^2 being scrubbed off. */
  slide: [12, 16, 5, 1.5, 0, 0],
  tail: [9, 9, 7, 4.5, 3, 2],
} as const;
export function bySkill(row: readonly number[], skill: number): number {
  let k = 1;
  while (k < 5 && KNOTS[k] < skill) k++;
  return row[k - 1] + (row[k] - row[k - 1]) * ((skill - KNOTS[k - 1]) / (KNOTS[k] - KNOTS[k - 1]));
}
export const kindOf = (skill: number): RiderKind => (skill < 0.22 ? 'novice' : skill < 0.45 ? 'developing' : skill < 0.7 ? 'intermediate' : skill < 0.88 ? 'advanced' : 'expert');
/** Skill of the rider at place `u` (0..1) in the crowd, on a run of this average pitch: steep runs draw better riders. */
export function skillAt(u: number, pitch: number): number {
  const t = Math.min(1, Math.max(0, (pitch - 13) / 11));
  return pow(u, 1.35 - 0.6 * t * t * (3 - 2 * t));
}
/** Share of the crowd that sits at the side. */
export const SITTING = 0.08;
export const SKIERS = 0.55;

/** ride → (tumble → sit → rise → dust) → ride. `rest` is a pause on the feet, `parked` is sitting at the trail edge. */
export type Activity = 'ride' | 'rest' | 'parked' | 'tumble' | 'sit' | 'dust' | 'rise';

/** How a rider holds themselves, for drawing. Angles in radians. */
export interface Pose {
  /** Height of the base, and tilt of the snow along and across the board. */
  y: number; pitch: number; roll: number;
  /** Bend at the hips over the edge, and depth of the crouch 0..1. */
  hip: number; knee: number;
  /** Shoulders and head against the board, positive to the rider's right. */
  twist: number; look: number;
  /** How high each arm is held: 0 hangs, 1 level; below 0 reaches down for the snow. */
  armL: number; armR: number;
  /** Progress through the turn or the activity, 0..1. */
  phase: number;
}
export const noPose = (): Pose => ({ y: 0, pitch: 0, roll: 0, hip: 0, knee: 0, twist: 0, look: 0, armL: 0, armR: 0, phase: 0 });

/** One rider in run coordinates: `s` down the run, `d` across it, `rel` the direction of travel off the fall line. */
export interface Agent {
  id: number;
  kind: RiderKind;
  /** 0 first day out .. 1 as good as it gets. */
  skill: number;
  ski: boolean;
  /** Leading foot of a snowboarder: +1 left, -1 right. */
  stance: number;
  /** How much rough snow slows them, and how much they have left in their legs, 0..1. */
  caution: number; stamina: number;
  act: Activity;
  /** Seconds in the current activity, and how long it lasts. */
  t: number;
  until: number;
  s: number; d: number;
  rel: number;
  /** Way the board or skis point, radians off the run direction. */
  board: number;
  speed: number;
  /** Tilt into the turn, radians, positive to the rider's right. */
  lean: number;
  /** Turning toward: +1 the run's right, -1 left. */
  side: number;
  hold: number;
  /** Degrees between the board and the way it moves. */
  slip: number;
  /** Speed being scrubbed off, m/s^2. */
  scrub: number;
  target: number; swing: number; radius: number; mass: number;
  /** Side of the run they favour, -1..1. */
  line: number;
  /** Seconds from seeing a slower rider ahead to doing something about it. */
  react: number;
  /** Seconds the current obstacle has been in view, or 0. */
  seen: number;
  avoid: { side: number; t: number; brake: boolean } | null;
  startle: number;
  /** Pole plant, 0..1, fading. */
  pole: number;
  grade: number;
  /** Snow under them: height of the bump, loose piles and ice. */
  bump: number; crud: number; ice: number;
  /** Hips over the smooth slope, their speed, and how far the legs are pushed in, metres. */
  body: number; bodyVel: number; dip: number;
  /** Height off the snow, metres, and how fast it grows. */
  lift: number; liftVel: number;
  /** World position, velocity and travel direction this tick. */
  x: number; z: number; vx: number; vz: number; tx: number; tz: number;
  /** Seed of everything they wear, 0..1. */
  hue: number;
  pose: Pose;
  /** Bookkeeping for passes: nearest approach, and where the player was relative to this rider. */
  pass: { side: number; near: number; close: boolean; hit: boolean };
  /** Previous edge position, for cutting tracks. */
  last: { x: number; z: number; ax: number; az: number } | null;
}

/** What drawing, sound and the scripted rider read of a rider, whichever engine moves them. */
export type AgentView = Readonly<Pick<Agent, 'id' | 'kind' | 'skill' | 'ski' | 'stance' | 'act' | 't' | 's' | 'd' | 'rel' | 'board' | 'speed' | 'lean' | 'side' | 'slip' | 'startle' | 'pole' | 'grade' | 'crud' | 'ice' | 'lift' | 'x' | 'z' | 'vx' | 'vz' | 'tx' | 'tz' | 'hue'>> & { readonly pose: Readonly<Pose> };
