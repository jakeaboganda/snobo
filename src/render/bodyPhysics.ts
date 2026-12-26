/** Damped spring toward a moving target. Under-damped values give a body its follow-through. */
export class Spring {
  v = 0;
  constructor(public x: number, private readonly hz: number, private readonly zeta: number) {}

  /** 0 = loose and natural, 1 = tracks its target tightly (used when mirroring a real body). */
  tight = 0;

  /** `push` is an outside acceleration, e.g. inertia from the turn. */
  step(target: number, dt: number, push = 0): number {
    const w = 2 * Math.PI * (this.hz + (7 - this.hz) * this.tight);
    const zeta = this.zeta + (0.9 - this.zeta) * this.tight;
    // Semi-implicit, sub-stepped so a slow frame cannot blow it up.
    const n = Math.max(1, Math.ceil(dt / 0.008));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.v += (w * w * (target - this.x) - 2 * zeta * w * this.v + push) * h;
      this.x += this.v * h;
    }
    return this.x;
  }
  set(x: number): void {
    this.x = x;
    this.v = 0;
  }
}

/** Joint order shared by the posed rider and the ragdoll. "0" is the lead (nose) side. */
export const J = { ankle0: 0, ankle1: 1, knee0: 2, knee1: 3, hip0: 4, hip1: 5, shoulder0: 6, shoulder1: 7, head: 8, elbow0: 9, elbow1: 10, hand0: 11, hand1: 12 } as const;
export const JOINTS = 13;

/** Bones: [a, b]; rest lengths come from the pose at the moment of the fall. */
const RIGID: readonly (readonly [number, number])[] = [
  [J.ankle0, J.ankle1], // both feet are strapped to one board
  [J.ankle0, J.knee0], [J.ankle1, J.knee1], [J.knee0, J.hip0], [J.knee1, J.hip1], [J.hip0, J.hip1],
  [J.hip0, J.shoulder0], [J.hip1, J.shoulder1], [J.hip0, J.shoulder1], [J.hip1, J.shoulder0], [J.shoulder0, J.shoulder1],
  [J.head, J.shoulder0], [J.head, J.shoulder1],
  [J.shoulder0, J.elbow0], [J.shoulder1, J.elbow1], [J.elbow0, J.hand0], [J.elbow1, J.hand1],
];
/** Joint limits as minimum separations, metres. */
const MIN_DISTANCE: readonly (readonly [number, number, number])[] = [
  [J.ankle0, J.hip0, 0.42], [J.ankle1, J.hip1, 0.42], [J.knee0, J.knee1, 0.24], [J.head, J.hip0, 0.5], [J.head, J.hip1, 0.5],
  [J.knee0, J.shoulder0, 0.3], [J.knee1, J.shoulder1, 0.3], [J.shoulder0, J.hand0, 0.2], [J.shoulder1, J.hand1, 0.2],
];
const RADIUS = [0.1, 0.1, 0.08, 0.08, 0.14, 0.14, 0.13, 0.13, 0.14, 0.06, 0.06, 0.05, 0.05];

/** Verlet ragdoll that tumbles on the terrain, tethered to the simulated slide so the camera and rider agree. */
export class Ragdoll {
  readonly p = new Float64Array(JOINTS * 3);
  private readonly prev = new Float64Array(JOINTS * 3);
  private readonly rest = new Float64Array(RIGID.length);
  private acc = 0;
  private static readonly H = 1 / 180;

  /** Start from the current pose. `velocity` gives each joint's launch velocity. */
  start(pose: ArrayLike<number>, velocity: (joint: number) => readonly [number, number, number]): void {
    this.p.set(pose);
    for (let j = 0; j < JOINTS; j++) {
      const v = velocity(j);
      for (let k = 0; k < 3; k++) this.prev[j * 3 + k] = this.p[j * 3 + k] - v[k] * Ragdoll.H;
    }
    RIGID.forEach(([a, b], i) => { this.rest[i] = this.distance(a, b); });
    this.acc = 0;
  }

  distance(a: number, b: number): number {
    const { p } = this;
    return Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]);
  }

  private pull(a: number, b: number, length: number, share = 0.5): void {
    const { p } = this;
    const dx = p[b * 3] - p[a * 3];
    const dy = p[b * 3 + 1] - p[a * 3 + 1];
    const dz = p[b * 3 + 2] - p[a * 3 + 2];
    const d = Math.hypot(dx, dy, dz) || 1e-6;
    const k = ((d - length) / d);
    p[a * 3] += dx * k * share; p[a * 3 + 1] += dy * k * share; p[a * 3 + 2] += dz * k * share;
    const r = 1 - share;
    p[b * 3] -= dx * k * r; p[b * 3 + 1] -= dy * k * r; p[b * 3 + 2] -= dz * k * r;
  }

  /** `anchor` is the sliding rider's position and velocity from the physics. */
  step(dt: number, height: (x: number, z: number) => number, anchor: { x: number; z: number; vx: number; vz: number }): void {
    const { p, prev } = this;
    const H = Ragdoll.H;
    this.acc = Math.min(this.acc + dt, 0.1);
    while (this.acc >= H) {
      this.acc -= H;
      const mx = (p[J.hip0 * 3] + p[J.hip1 * 3]) / 2;
      const mz = (p[J.hip0 * 3 + 2] + p[J.hip1 * 3 + 2]) / 2;
      const lead = this.acc; // where the anchor was at this substep
      const ax = (anchor.x - anchor.vx * lead - mx) * 0.05;
      const az = (anchor.z - anchor.vz * lead - mz) * 0.05;
      for (let j = 0; j < JOINTS; j++) {
        const o = j * 3;
        const vx = (p[o] - prev[o]) * 0.9985;
        const vy = (p[o + 1] - prev[o + 1]) * 0.9985;
        const vz = (p[o + 2] - prev[o + 2]) * 0.9985;
        prev[o] = p[o] + ax; prev[o + 1] = p[o + 1]; prev[o + 2] = p[o + 2] + az;
        p[o] += vx + ax;
        p[o + 1] += vy - 9.81 * H * H;
        p[o + 2] += vz + az;
      }
      for (let n = 0; n < 6; n++) {
        RIGID.forEach(([a, b], i) => this.pull(a, b, this.rest[i]));
        for (const [a, b, min] of MIN_DISTANCE) if (this.distance(a, b) < min) this.pull(a, b, min);
        for (let j = 0; j < JOINTS; j++) {
          const o = j * 3;
          const floor = height(p[o], p[o + 2]) + RADIUS[j];
          if (p[o + 1] >= floor) continue;
          p[o + 1] = floor;
          if (n > 0) continue;
          // Contact: kill the bounce and drag the joint toward the slide's own speed.
          prev[o + 1] = Math.max(prev[o + 1], floor - 0.002);
          const f = 0.12;
          prev[o] += (p[o] - anchor.vx * H - prev[o]) * f;
          prev[o + 2] += (p[o + 2] - anchor.vz * H - prev[o + 2]) * f;
        }
      }
    }
  }
}
