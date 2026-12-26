export type Stance = 'regular' | 'goofy';

/** Direction in the rider's own frame: [toward toes, up along the spine, toward the nose of the board]. */
export type BodyVector = readonly [number, number, number];

export interface ArmPose {
  /** 0 = hidden from the camera, 1 = clearly seen. */
  weight: number;
  upper: BodyVector;
  fore: BodyVector;
}

/** The rider's actual posture, for mirroring on the avatar. Angles are degrees relative to neutral, positive toward the toes. */
export interface BodyPose {
  legLean: number;
  torsoLean: number;
  headYaw: number;
  /** Positive = looking up. */
  headPitch: number;
  headTilt: number;
  /** Lead arm, trail arm. */
  arms: readonly [ArmPose, ArmPose];
}

/** Device-independent rider intent, produced every frame by an InputController. */
export interface RiderControlFrame {
  /** Target edge angle to the snow, degrees. Negative = heel side, positive = toe side. */
  edgeAngleTarget: number;
  /**
   * Commanded lean of the whole body, degrees, or null to let the rider find the lean that balances the
   * turn (keyboard and webcam). The rest of the edge angle is angulation.
   */
  inclination: number | null;
  /** -1 tail .. +1 nose. */
  foreAftWeight: number;
  /** Quality of hip/knee stacking over the edge: 1 = driven from the hips, 0 = fully broken at the waist. */
  hipAngulation: number;
  /** Shoulder yaw relative to hips, degrees. Positive = twisted to the rider's direction-of-travel right. */
  shoulderTwist: number;
  /** 0 = straight legs, 1 = deepest crouch. */
  kneeFlex: number;
  /** Hip height rate, m/s. Positive = extending, negative = retracting. */
  verticalVelocity: number;
  /** 0..1, how decisively the new edge is being driven at initiation. */
  edgeInitiationLead: number;
  /** The rider's own balance over their feet: -1 = about to fall onto the heels, +1 = onto the toes. */
  balance: number;
  /** Degrees the torso tips further into the turn than the legs. Negative = angulated, shoulders level. */
  bank: number;
  /** 0 = arms pinned to the body, 1 = fully outstretched. */
  armSpread: number;
  /** Head turn, degrees, positive to the rider's right. */
  look: number;
  /** Full posture when a camera is tracking the rider, otherwise null. */
  body: BodyPose | null;
  /** Set when the rider has visibly lost it: a foot stepped out, or the body went down. */
  lostBalance: 'step' | 'down' | null;
  /** After a fall: the rider is standing in a stable stance and may get up. */
  ready: boolean;
  /** Asked to jump ahead to the top of the lift. */
  skip: boolean;
}

export interface InputController {
  readonly kind: 'keyboard' | 'webcam' | 'vr';
  update(dt: number): RiderControlFrame;
  reset(): void;
  dispose(): void;
}

export function neutralFrame(): RiderControlFrame {
  return { edgeAngleTarget: 0, inclination: null, foreAftWeight: 0.05, hipAngulation: 1, shoulderTwist: 0, kneeFlex: 0.35, verticalVelocity: 0, edgeInitiationLead: 0, balance: 0, bank: 0, armSpread: 0.45, look: 0, body: null, lostBalance: null, ready: true, skip: false };
}
