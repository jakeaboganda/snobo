import { asin, atan2, cos, hyp, tan } from '../math/exact.ts';
/**
 * Steady carved-turn mechanics after Michaud & Duncumb, "Physics of a Snowboard Carved Turn".
 *
 * Inclination (theta) is the lean of the line from edge to centre of mass. Angulation (delta) is the
 * extra edge tilt made by ankles, knees and hips. Total edge angle phi = theta + delta.
 * Everything is per unit mass, in the local slope frame, angles in degrees.
 */
export const G = 9.81;
export const MAX_EDGE_DEG = 72;

const RAD = Math.PI / 180;
export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Bend added by load beyond the board's steady state, as a fractional tightening of the radius. */
export function decamber(loadG: number, camberStiffness: number): number {
  return clamp((0.075 * (loadG - 1)) / camberStiffness, 0, 0.16);
}

/** R = C cos(phi), tightened by any extra load on the board. */
export function carveRadius(sidecut: number, edgeDeg: number, loadG = 1, camberStiffness = 1): number {
  const e = Math.min(MAX_EDGE_DEG, Math.abs(edgeDeg)) * RAD;
  return Math.max(2.2, sidecut * cos(e) * (1 - decamber(loadG, camberStiffness)));
}

/**
 * Edge angle at which a purely inclined rider balances. `gSide` is in-plane gravity toward the turn
 * centre. Null when the speed is too high for any inclination to balance this sidecut.
 */
export function naturalEdge(speed: number, sidecut: number, g = G, gSide = 0): number | null {
  const need = (speed * speed) / (sidecut * hyp(g, gSide));
  if (need >= 1) return null;
  return Math.max(0, (asin(need) - atan2(gSide, g)) / RAD);
}

export interface Equilibrium { radius: number; theta: number; delta: number }

/** Inclination that balances the arc carved at total edge angle `phi`, and the angulation that leaves. */
export function equilibrium(phi: number, speed: number, sidecut: number, g = G, gSide = 0): Equilibrium {
  const radius = carveRadius(sidecut, phi);
  const theta = atan2((speed * speed) / radius - gSide, g) / RAD;
  return { radius, theta, delta: phi - theta };
}

/** Lateral edge force per unit mass that keeps a rider at this inclination in balance. */
export const supportedLateral = (theta: number, g: number) => g * tan(clamp(theta, 0, 80) * RAD);

export interface Posture {
  /** 1 = driven from the hips, 0 = folded at the waist. */
  hipAngulation: number;
  /** 0 = straight legs, 1 = deepest crouch. */
  kneeFlex: number;
  /** Torso tipped into the turn relative to the legs; negative = shoulders level. */
  bank: number;
}

/** Edge to centre of mass, metres. It never enters the force balance, only the margin below. */
export const comHeight = (kneeFlex: number) => lerp(1.08, 0.64, clamp(kneeFlex, 0, 1));

/** Most angulation this posture can make. The knees help far less sitting on the heel side. */
export function angulationLimit(p: Posture, heel: boolean): number {
  const joints = (heel ? 24 : 29) * lerp(0.45, 1, clamp(p.hipAngulation, 0, 1)) * lerp(0.72, 1, smooth(0.02, 0.28, p.kneeFlex));
  return Math.max(0, joints - 0.6 * clamp(p.bank - 6, 0, 26) + 0.35 * clamp(-p.bank, 0, 16));
}

export interface Disturbance {
  /** 0..1 */
  roughness: number;
  /** 0..1 */
  ice: number;
  /** Slope angle, degrees. */
  pitch: number;
  /** 0..1, wobble left over from too much pumping. */
  pump: number;
}

/**
 * Degrees the lean may be wrong before the rider starts to go. A compact body with level shoulders
 * shrugs off bumps; a laid-out one has almost nothing in hand, least of all on rough or steep snow.
 */
export function stabilityMargin(p: Posture, d: Disturbance): number {
  const compact = smooth(0, 0.75, p.kneeFlex) * lerp(1, 0.55, smooth(6, 26, p.bank));
  const upset = 0.42 * d.roughness + 0.22 * d.ice + 0.25 * smooth(16, 34, d.pitch);
  return Math.max(1.5, lerp(3.5, 11, compact) * (1 - Math.min(0.85, upset * lerp(1.3, 0.55, compact))) - 7 * d.pump);
}
