import * as THREE from 'three/webgpu';

type V3 = THREE.Vector3;

/** Middle joint of a two-bone chain from `a` to `b`, by the law of cosines, bending toward `pole`. */
export function bend(a: V3, b: V3, l1: number, l2: number, pole: V3): V3 {
  const d = b.clone().sub(a);
  const dist = Math.min((l1 + l2) * 0.998, Math.max(0.05, d.length()));
  d.normalize();
  const along = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist);
  const side = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  const p = pole.clone().addScaledVector(d, -pole.dot(d));
  // Pole and arm in one line say nothing about the way to bend; any side will do.
  if (p.lengthSq() < 1e-8) p.set(d.y, -d.x, 0.1).addScaledVector(d, -(d.y * d.x - d.x * d.y + 0.1 * d.z));
  return a.clone().addScaledVector(d, along).addScaledVector(p.normalize(), side);
}

/** The most of its full length an arm ever stretches to. */
export const REACH = 0.98;

/** Where a hand can really go: exactly where asked in easy reach, easing toward the limit so it never snaps straight or off the shoulder. */
export function withinReach(shoulder: V3, target: V3, length: number): V3 {
  const d = target.clone().sub(shoulder);
  const far = d.length();
  const most = REACH * length;
  const easy = 0.9 * length;
  if (far <= easy) return target.clone();
  const room = most - easy;
  return shoulder.clone().addScaledVector(d, (easy + room * (1 - Math.exp(-(far - easy) / room))) / far);
}

/** Elbows hang down, a little out from the body and a little behind it. All unit vectors of the torso. */
export function elbowPole(up: V3, outward: V3, facing: V3): V3 {
  return up.clone().multiplyScalar(-0.8).addScaledVector(outward, 0.5).addScaledVector(facing, -0.3).normalize();
}

/** The least an elbow bends on anyone who is not falling. */
export const MIN_BEND = (24 * Math.PI) / 180;

/**
 * Turns tracked arm directions (unit vectors) into ones a snowboarder would hold: an arm stuck straight out sideways
 * comes down and forward, and no elbow locks. `amount` 0 leaves flailing arms alone.
 */
export function athletic(upper: V3, fore: V3, outward: V3, up: V3, front: V3, amount: number): [V3, V3] {
  const ease = (v: number) => { const k = Math.min(1, Math.max(0, v)); return k * k * (3 - 2 * k); };
  const u = upper.clone().normalize();
  const f = fore.clone().normalize();
  const wide = ease((u.dot(outward) - 0.55) / 0.35) * ease((u.dot(f) - 0.7) / 0.25) * amount;
  u.addScaledVector(up, -0.62 * wide).addScaledVector(front, 0.3 * wide).normalize();
  f.addScaledVector(up, -0.1 * wide).addScaledVector(front, 0.75 * wide).normalize();
  const bent = Math.acos(Math.min(1, Math.max(-1, u.dot(f))));
  const least = MIN_BEND * amount;
  if (bent < least) {
    // Fold forward, the way elbows go.
    const side = front.clone().addScaledVector(up, 0.25).addScaledVector(u, -front.dot(u) - 0.25 * up.dot(u));
    if (bent > 0.05) side.lerp(f.clone().addScaledVector(u, -f.dot(u)).normalize(), 0.5);
    if (side.lengthSq() < 1e-6) side.copy(outward).addScaledVector(u, -outward.dot(u));
    side.addScaledVector(u, -side.dot(u)).normalize();
    f.copy(u).multiplyScalar(Math.cos(least)).addScaledVector(side, Math.sin(least));
  }
  return [u, f];
}

/** Notices when a controller has been put down: a held one is never perfectly still. */
export class Idle {
  private still = 0;
  private x = NaN; private y = 0; private z = 0;
  /** True once it has not moved for `after` seconds. */
  step(p: { x: number; y: number; z: number }, dt: number, after = 3): boolean {
    if (Math.hypot(p.x - this.x, p.y - this.y, p.z - this.z) < 0.0006) this.still += dt;
    else { this.still = 0; this.x = p.x; this.y = p.y; this.z = p.z; }
    return this.still > after;
  }
}
