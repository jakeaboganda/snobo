export type SurfaceType = 'firm_corduroy' | 'soft_groomer' | 'chopped_shoulder' | 'deep_powder' | 'off_piste_trees';

export interface SurfaceProps {
  label: string;
  /** Snow shear resistance multiplier. */
  firmness: number;
  /** Kinetic friction coefficient along the base. */
  glide: number;
  /** 0 = packed, 1 = bottomless; drives nose-dive and the aft-weight reward. */
  depth: number;
  /** Surface roughness, 0..1, felt as vibration. */
  roughness: number;
  /** How icy the hard patches get, 0..1. */
  ice: number;
}

export const SURFACES: Record<SurfaceType, SurfaceProps> = {
  firm_corduroy: { label: 'Firm corduroy', firmness: 1.0, glide: 0.032, depth: 0, roughness: 0, ice: 0.6 },
  soft_groomer: { label: 'Soft groomer', firmness: 0.93, glide: 0.042, depth: 0.12, roughness: 0.05, ice: 0.2 },
  chopped_shoulder: { label: 'Chopped shoulder', firmness: 0.82, glide: 0.06, depth: 0.4, roughness: 0.5, ice: 0 },
  deep_powder: { label: 'Deep powder', firmness: 0.78, glide: 0.095, depth: 1, roughness: 0.1, ice: 0 },
  off_piste_trees: { label: 'Off piste', firmness: 0.7, glide: 0.2, depth: 1, roughness: 0.3, ice: 0 },
};
