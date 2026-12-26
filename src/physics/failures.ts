/** Why the edge or the rider let go. */
export type FailureCause = 'inside' | 'boot-out' | 'outside' | 'shear' | 'counter-rotation' | 'waist-break' | 'tail' | 'edge-catch' | 'nose' | 'step'
  | 'one-foot' | 'stomp-pad' | 'ramp-edge' | 'chair'
  | 'bump' | 'uphill' | 'sitter' | 'struck';

export const FAILURE_TEXT: Record<FailureCause, string> = {
  inside: 'Inside Fall: Over-Inclined',
  'boot-out': 'Inside Fall: Boot-Out',
  outside: 'Outside Skid: Insufficient Edge',
  shear: 'Outside Skid: Shear Exceeded',
  'counter-rotation': 'Counter-Rotation Washout',
  'waist-break': 'Waist-Break',
  tail: 'Washout: Too Far Back',
  'edge-catch': 'Edge Catch',
  nose: 'Nose Buried',
  step: 'Lost Footing',
  'one-foot': 'Lift Unload: Too Much Edge On One Foot',
  'stomp-pad': 'Lift Unload: Back Foot Off The Stomp Pad',
  'ramp-edge': 'Lift Unload: Off The Side Of The Ramp',
  chair: 'Lift Unload: Clear The Ramp For The Next Chair',
  bump: 'Knocked Off Balance: Glancing Bump',
  uphill: 'Collision — Uphill Responsibility: Check Blind Rollers',
  sitter: 'Clipped Trail Sitter',
  struck: 'Struck From Behind',
};

/** Causes that involve someone else on the hill. */
export const isCollision = (c: FailureCause) => c === 'bump' || c === 'uphill' || c === 'sitter' || c === 'struck';
