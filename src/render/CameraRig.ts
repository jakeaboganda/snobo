import * as THREE from 'three/webgpu';
import type { RiderState } from '../physics/CarvingPhysics.ts';
import { FirstPersonRig } from './FirstPersonRig.ts';

export const CAMERA_MODES = ['low', 'chase', 'first'] as const;
export type CameraMode = (typeof CAMERA_MODES)[number];
export const CAMERA_LABEL: Record<CameraMode, string> = { low: 'Low Tail Carve Cam', chase: 'Third-Person Chase', first: 'First Person' };

const damp = (tau: number, dt: number) => 1 - Math.exp(-dt / tau);

/** Follows the direction of travel and banks the horizon toward the effective gravity vector. */
export class CameraRig {
  readonly camera = new THREE.PerspectiveCamera(62, 1, 0.12, 20000);
  /** The rider's own eyes: for the first-person camera, and for a headset. */
  readonly eyes = new FirstPersonRig();
  mode: CameraMode = 'low';
  /** Fraction of the true G-lean applied to the horizon; 0 disables. */
  rollStrength = 0.42;
  private readonly dir = new THREE.Vector3(0, 0, -1);
  private readonly pos = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private roll = 0;
  private shake = 0;
  private time = 0;
  private snap = true;
  private wasFirst = false;
  /** Seconds of gentle easing left after a fall. */
  private recovering = 0;
  /** Where the rider is looking around from the chair, radians. */
  readonly gaze = { yaw: 0, pitch: -0.12 };
  private seated = false;
  /** Leftover camera offset when getting on or off the chair, easing to nothing. */
  private readonly shift = new THREE.Vector3();

  cycle(): CameraMode {
    this.mode = CAMERA_MODES[(CAMERA_MODES.indexOf(this.mode) + 1) % CAMERA_MODES.length];
    this.snap = true;
    return this.mode;
  }
  cut(): void { this.snap = true; this.eyes.cut(); }

  update(s: RiderState, position: THREE.Vector3, eye: THREE.Vector3, heightAt: (x: number, z: number) => number, dt: number, first: boolean): void {
    this.time += dt;
    const seated = s.binding === 'seated';
    if (first !== this.wasFirst) { this.snap = true; this.eyes.cut(); }
    this.wasFirst = first;
    const { snap } = this;
    this.snap = false;
    if (first) {
      const { eyes, camera: c } = this;
      eyes.bankStrength = this.rollStrength;
      eyes.gaze.yaw = this.gaze.yaw; eyes.gaze.pitch = this.gaze.pitch;
      eyes.update(s, eye, position.y, dt);
      eyes.apply(c);
      this.fov(66 + Math.min(12, s.speed * 0.7), snap, dt);
      // Where the other cameras pick up again.
      this.pos.copy(c.position);
      return;
    }
    if (seated) {
      const yaw = s.yaw + this.gaze.yaw;
      const flat = Math.cos(this.gaze.pitch);
      this.dir.set(Math.sin(yaw) * flat, Math.sin(this.gaze.pitch), -Math.cos(yaw) * flat);
    }
    const moving = seated ? this.dir.clone() : s.fall && s.speed < 2 ? this.dir.clone() : s.speed > 1 ? new THREE.Vector3(s.vx, s.vy, s.vz).normalize() : new THREE.Vector3(s.fx, s.fy, s.fz);
    this.dir.lerp(moving, snap ? 1 : damp(this.mode === 'low' ? 0.2 : 0.32, dt)).normalize();

    const accel = Math.atan(s.lateralAccel / 9.81);
    this.roll += (accel * this.rollStrength - this.roll) * (snap ? 1 : damp(0.13, dt));
    this.shake += (s.chatter - this.shake) * damp(0.05, dt);

    const target = this.pos.clone();
    if (seated) {
      // Just behind and above the back rest, swinging round the rider as they look about.
      target.copy(position).addScaledVector(this.dir, -3.1);
      target.y = Math.max(position.y + 1.25 - this.dir.y * 2.2, heightAt(target.x, target.z) + 0.8);
    } else {
      const low = this.mode !== 'chase';
      // Getting off the lift, look over the chair that has just let go.
      const off = s.binding === 'one-foot' && low;
      const back = off ? 4.6 : low ? (s.fall ? 5 : 3.9) : 8.2;
      target.copy(position).addScaledVector(this.dir, -back);
      target.y = Math.max(position.y - this.dir.y * back * 0.25 + (off ? 2.9 : low ? 1.15 : 3.3), heightAt(target.x, target.z) + (low ? 0.75 : 1.6));
    }
    // Rigid along travel, soft vertically: the track stays readable while bumps are absorbed.
    if (seated !== this.seated) {
      this.seated = seated;
      if (snap) this.shift.set(0, 0, 0);
      else this.shift.subVectors(this.pos, target);
    }
    this.shift.multiplyScalar(Math.exp(-dt / 0.45));
    if (snap) this.shift.set(0, 0, 0);
    else target.add(this.shift);
    if (snap) this.pos.copy(target);
    else {
      this.pos.x = target.x;
      this.pos.z = target.z;
      this.pos.y += (target.y - this.pos.y) * damp(0.07, dt);
    }
    const ahead = this.mode === 'low' ? 7 : 10;
    const aim = position.clone().addScaledVector(this.dir, ahead);
    aim.y = Math.max(aim.y, heightAt(aim.x, aim.z)) + (this.mode === 'low' ? 0.55 : 0.2);
    if (seated) aim.copy(position).addScaledVector(this.dir, 14).y += 0.7;
    if (s.fall) aim.copy(position).y += 0.35;
    this.look.lerp(aim, snap ? 1 : damp(s.fall || this.recovering > 0 ? 0.3 : 0.06, dt));
    this.recovering = s.fall ? 0.8 : Math.max(0, this.recovering - dt);

    const c = this.camera;
    c.position.copy(this.pos);
    const amp = this.shake * 0.028;
    c.position.x += Math.sin(this.time * 171) * amp;
    c.position.y += Math.sin(this.time * 233 + 1) * amp;
    c.lookAt(this.look);
    c.rotateZ(-this.roll);
    this.fov(60 + Math.min(14, s.speed * 0.75), snap, dt);
  }

  private fov(fov: number, snap: boolean, dt: number): void {
    const c = this.camera;
    const near = this.wasFirst ? 0.05 : 0.12;
    if (c.near !== near) { c.near = near; c.updateProjectionMatrix(); }
    if (Math.abs(fov - c.fov) > 0.02) {
      c.fov += (fov - c.fov) * (snap ? 1 : damp(0.4, dt));
      c.updateProjectionMatrix();
    }
  }
}
