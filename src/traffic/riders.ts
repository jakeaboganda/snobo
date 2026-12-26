export type RiderKind = 'beginner' | 'skier' | 'carver' | 'sitter' | 'cruiser';

export interface Archetype {
  /** Share of the crowd. */
  share: number;
  ski: boolean;
  /** Preferred speed range, m/s. */
  speed: [number, number];
  /** Widest heading away from the fall line, radians. */
  swing: [number, number];
  /** Turn radius, metres. */
  radius: [number, number];
  mass: [number, number];
}

export const ARCHETYPES: Record<RiderKind, Archetype> = {
  beginner: { share: 0.25, ski: false, speed: [1.9, 3.2], swing: [1.2, 1.38], radius: [6, 8], mass: [52, 78] },
  skier: { share: 0.35, ski: true, speed: [6.5, 9], swing: [0.7, 1], radius: [8, 12], mass: [55, 85] },
  carver: { share: 0.2, ski: false, speed: [11.5, 15], swing: [1.05, 1.3], radius: [11, 14], mass: [62, 88] },
  sitter: { share: 0.1, ski: false, speed: [0, 0], swing: [0, 0], radius: [1, 1], mass: [52, 80] },
  cruiser: { share: 0.1, ski: false, speed: [6, 8.5], swing: [0.95, 1.2], radius: [13, 17], mass: [58, 85] },
};

/** ride → (tumble → sit → dust) → ride. `rest` is a pause on the feet, `parked` is sitting at the trail edge. */
export type Activity = 'ride' | 'rest' | 'parked' | 'tumble' | 'sit' | 'dust';

/** One rider in run coordinates: `s` down the run, `d` across it, `rel` the direction of travel off the fall line. */
export interface Agent {
  id: number;
  kind: RiderKind;
  ski: boolean;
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
  /** Seconds from seeing a slower rider ahead to doing something about it. */
  react: number;
  /** Seconds the current obstacle has been in view, or 0. */
  seen: number;
  avoid: { side: number; t: number; brake: boolean } | null;
  startle: number;
  /** Pole plant, 0..1, fading. */
  pole: number;
  grade: number;
  /** World position, velocity and travel direction this tick. */
  x: number; z: number; vx: number; vz: number; tx: number; tz: number;
  hue: number;
  /** Bookkeeping for passes: nearest approach, and where the player was relative to this rider. */
  pass: { side: number; near: number; close: boolean; hit: boolean };
  /** Previous edge position, for cutting tracks. */
  last: { x: number; z: number; ax: number; az: number } | null;
}
