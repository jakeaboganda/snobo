import * as THREE from 'three/webgpu';
import type { RiderState } from '../physics/CarvingPhysics.ts';

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const follow = (tau: number, dt: number) => 1 - Math.exp(-dt / tau);

/** Eyes sit this far in front of the spine, metres. */
const AHEAD = 0.13;
/** The most the horizon may bank in first person, as a share of the true lean. */
export const MAX_BANK = 0.4;

/**
 * Looks out of the rider's own eyes. The eye rides on the neck, so crouching lowers the view at once,
 * while chop that the legs soak up never reaches it. Position and heading serve both the desktop camera
 * and a headset; pitch and bank are for the desktop only, since a headset must never be tilted for its wearer.
 */
export class FirstPersonRig {
  readonly eye = new THREE.Vector3();
  /** Way the view faces, radians clockwise from north like the board's own heading. */
  yaw = 0;
  /** Tilt of the view down the slope, and toward the turn. */
  pitch = 0;
  bank = 0;
  /** 0 looking along the way of travel; the caller turns the head with these. */
  readonly gaze = { yaw: 0, pitch: 0 };
  /** Share of the true lean shown as bank, 0..MAX_BANK. */
  bankStrength = MAX_BANK;
  private ground = 0;
  private height = 1.5;
  private readonly flat = new THREE.Vector2();
  private fresh = true;

  cut(): void { this.fresh = true; }

  /** Which way the chest faces: leaning over to look at the board moves the eyes that way. */
  readonly front = new THREE.Vector3();

  /** `neck` is where the avatar's head sits, `base` the height of the board. `keep` holds yaw and tilt still, as in a fall. */
  update(s: RiderState, neck: THREE.Vector3, base: number, dt: number, keep = false): void {
    const snap = this.fresh;
    this.fresh = false;
    if (snap) { this.ground = base; this.height = neck.y - base; this.flat.set(neck.x, neck.z); }
    // Travel itself is never delayed; only the bumps on top of it are smoothed away.
    this.ground += (s.binding === 'seated' ? s.vy : (s.speed > 0.5 ? s.vy : 0)) * dt;
    const lag = base - this.ground;
    this.ground += lag * follow(keep ? 0.3 : 0.16, dt);
    if (!keep) this.ground = clamp(this.ground, base - 0.14, base + 0.14);
    this.height += (neck.y - base - this.height) * (snap ? 1 : follow(keep ? 0.3 : 0.05, dt));
    this.flat.x += s.vx * dt; this.flat.y += s.vz * dt;
    const side = snap ? 1 : follow(keep ? 0.35 : 0.045, dt);
    this.flat.x += (neck.x - this.flat.x) * side;
    this.flat.y += (neck.z - this.flat.y) * side;
    this.eye.set(this.flat.x, this.ground + this.height, this.flat.y);

    if (keep) { this.bank *= Math.exp(-dt / 0.25); return; }
    const moving = s.speed > 1 && s.binding !== 'seated';
    // Look into the turn, toward the apex.
    const lead = moving ? clamp(s.yawRate * 0.28, -0.32, 0.32) : 0;
    const want = (moving ? Math.atan2(s.vx, -s.vz) : s.yaw) + lead;
    this.yaw = wrap(this.yaw + wrap(want - this.yaw) * (snap ? 1 : follow(0.2, dt)));
    const fall = moving ? Math.asin(clamp(s.vy / Math.max(1, s.speed), -0.8, 0.5)) : s.binding === 'seated' ? 0 : -0.2;
    this.pitch += (fall - this.pitch) * (snap ? 1 : follow(0.3, dt));
    const lean = Math.atan(s.lateralAccel / 9.81) * Math.min(this.bankStrength, MAX_BANK);
    this.bank += (lean - this.bank) * (snap ? 1 : follow(0.16, dt));
  }

  /** Put a flat-screen camera behind the eyes. */
  apply(camera: THREE.PerspectiveCamera): void {
    const yaw = this.yaw + this.gaze.yaw;
    const pitch = clamp(this.pitch * 0.85 - 0.16 + this.gaze.pitch, -1.45, 1.2);
    camera.rotation.set(pitch, -yaw, -this.bank, 'YXZ');
    // Eyes sit in front of the neck and swing forward and down with it when the rider looks at the board.
    const down = Math.max(0, -pitch);
    camera.position.copy(this.eye);
    const bow = 0.14 * Math.sin(down);
    camera.position.x += Math.sin(yaw) * AHEAD + this.front.x * bow;
    camera.position.z += -Math.cos(yaw) * AHEAD + this.front.z * bow;
  }
}
