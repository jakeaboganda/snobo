import type { ArmPose, BodyPose, BodyVector, RiderControlFrame, Stance } from './types.ts';
import { OneEuroFilter } from './OneEuroFilter.ts';

/** MediaPipe pose landmark indices used by the trainer. */
export const LM = { nose: 0, lShoulder: 11, rShoulder: 12, lHip: 23, rHip: 24, lKnee: 25, rKnee: 26, lAnkle: 27, rAnkle: 28, lEar: 7, rEar: 8, lElbow: 13, rElbow: 14, lWrist: 15, rWrist: 16, lHeel: 29, rHeel: 30, lToe: 31, rToe: 32 } as const;
export const TRACKED: readonly number[] = [11, 12, 23, 24, 25, 26, 27, 28];
/** Smoothed too, but the rider stays usable when these are hidden. */
const EXTRAS: readonly number[] = [0, 7, 8, 13, 14, 15, 16, 29, 30, 31, 32];

export interface Landmark { x: number; y: number; z: number; visibility?: number }
export interface PoseSample {
  /** Normalised image landmarks (0..1), unmirrored camera view. */
  image: Landmark[];
  /** Hip-centred metric landmarks. */
  world: Landmark[];
  /** Video width / height. */
  aspect: number;
  /** Capture time, seconds. */
  time: number;
}

/** Raw posture measures. Image distances are in units of frame height, so x and y are comparable. */
export interface BodyMetrics {
  /** Hip midpoint minus ankle midpoint, camera x. */
  hipOffset: number;
  kneeOffset: number;
  /** Hip-to-ankle vertical distance. */
  hipHeight: number;
  torsoLength: number;
  /** Lean from vertical, degrees, positive toward camera +x. */
  torsoTilt: number;
  legTilt: number;
  /** Shoulder yaw minus hip yaw, degrees. */
  twist: number;
  /** Knee flexion (0 = straight), degrees. */
  leadKnee: number;
  trailKnee: number;
  /** Shoulder midpoint relative to hips along the board (camera z), metres; positive = toward the camera/nose. */
  torsoFore: number;
  /** Whole-body centre of mass minus ankle midpoint, camera x. */
  comOffset: number;
  /** Signed reach of the toes and heels from the ankles, camera x; 0 when the feet are not visible. */
  toeReach: number;
  heelReach: number;
  /** Face direction in camera axes, degrees: yaw toward camera +x, pitch up, and roll toward camera +x. */
  headYaw: number;
  headPitch: number;
  headTilt: number;
}

export interface Calibration {
  stance: Stance;
  neutral: BodyMetrics;
  /** Signed drive (see `lateralDrive`) at comfortable maximum on each side, relative to neutral. */
  toeDrive: number;
  heelDrive: number;
  /** How far the centre of mass can go each way before the rider must step, in leg lengths (positive). */
  toeLimit: number;
  heelLimit: number;
}

const DEG = 180 / Math.PI;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const wrap = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;

export class PoseFilter {
  private readonly filters = new Map<number, OneEuroFilter[]>();

  apply(p: PoseSample): PoseSample {
    const image = p.image.slice();
    const world = p.world.slice();
    for (const i of [...TRACKED, ...EXTRAS]) {
      if (!p.image[i] || !p.world[i]) continue;
      let f = this.filters.get(i);
      if (!f) {
        // Image coordinates move by ~0.1; world coordinates by ~0.3 m and with noisier depth.
        f = [0, 1, 2, 3, 4, 5].map((k) => (k < 3 ? new OneEuroFilter(1.6, 14) : new OneEuroFilter(1.2, 3)));
        this.filters.set(i, f);
      }
      const a = p.image[i];
      const w = p.world[i];
      image[i] = { ...a, x: f[0].filter(a.x, p.time), y: f[1].filter(a.y, p.time), z: f[2].filter(a.z, p.time) };
      world[i] = { ...w, x: f[3].filter(w.x, p.time), y: f[4].filter(w.y, p.time), z: f[5].filter(w.z, p.time) };
    }
    return { ...p, image, world };
  }

  reset(): void {
    this.filters.clear();
  }
}

function flexion(a: Landmark, b: Landmark, c: Landmark): number {
  const u = [a.x - b.x, a.y - b.y, a.z - b.z];
  const v = [c.x - b.x, c.y - b.y, c.z - b.z];
  const cos = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (Math.hypot(...u) * Math.hypot(...v) || 1);
  return 180 - Math.acos(clamp(cos, -1, 1)) * DEG;
}

/** True when every joint the trainer needs is confidently in frame. */
export function poseIsUsable(p: PoseSample, threshold = 0.45): boolean {
  if (p.image.length < 29 || p.world.length < 29) return false;
  // The far leg is often partly hidden behind the near one, so judge hips/ankles/shoulders by their better side.
  return [[11, 12], [23, 24], [27, 28]].every(([l, r]) => Math.max(p.image[l].visibility ?? 1, p.image[r].visibility ?? 1) >= threshold)
    && TRACKED.every((i) => p.image[i].y > -0.05 && p.image[i].y < 1.05);
}

export function measure(p: PoseSample, stance: Stance): BodyMetrics {
  const mid = (a: number, b: number) => ({ x: ((p.image[a].x + p.image[b].x) / 2) * p.aspect, y: (p.image[a].y + p.image[b].y) / 2 });
  const shoulder = mid(LM.lShoulder, LM.rShoulder);
  const hip = mid(LM.lHip, LM.rHip);
  const knee = mid(LM.lKnee, LM.rKnee);
  const ankle = mid(LM.lAnkle, LM.rAnkle);
  const seen = (...ids: number[]) => ids.filter((i) => p.image[i] && (p.image[i].visibility ?? 1) > 0.4);
  const reach = (ids: number[]) => (ids.length ? (ids.reduce((sum, i) => sum + p.image[i].x, 0) / ids.length) * p.aspect - ankle.x : 0);
  // A hidden elbow counts as hanging from the shoulder.
  const elbowX = (i: number) => {
    const e = p.image[i];
    return e ? shoulder.x + (e.x * p.aspect - shoulder.x) * clamp(((e.visibility ?? 1) - 0.3) / 0.4, 0, 1) : shoulder.x;
  };
  const w = p.world;
  const yaw = (l: number, r: number) => Math.atan2(w[l].z - w[r].z, w[l].x - w[r].x) * DEG;
  const left = flexion(w[LM.lHip], w[LM.lKnee], w[LM.lAnkle]);
  const right = flexion(w[LM.rHip], w[LM.rKnee], w[LM.rAnkle]);
  return {
    hipOffset: hip.x - ankle.x,
    kneeOffset: knee.x - ankle.x,
    hipHeight: ankle.y - hip.y,
    torsoLength: Math.hypot(shoulder.x - hip.x, shoulder.y - hip.y),
    torsoTilt: Math.atan2(shoulder.x - hip.x, hip.y - shoulder.y) * DEG,
    legTilt: Math.atan2(hip.x - ankle.x, ankle.y - hip.y) * DEG,
    twist: wrap(yaw(LM.lShoulder, LM.rShoulder) - yaw(LM.lHip, LM.rHip)),
    leadKnee: stance === 'regular' ? left : right,
    trailKnee: stance === 'regular' ? right : left,
    // MediaPipe world z decreases toward the camera.
    torsoFore: (w[LM.lHip].z + w[LM.rHip].z - w[LM.lShoulder].z - w[LM.rShoulder].z) / 2,
    // Segment masses: trunk and head ride near the shoulders and hips, arms wherever they are held.
    comOffset: 0.27 * shoulder.x + 0.38 * hip.x + 0.18 * knee.x + 0.08 * ankle.x + 0.045 * (elbowX(LM.lElbow) + elbowX(LM.rElbow)) - ankle.x,
    ...headAngles(p),
    toeReach: reach(seen(LM.lToe, LM.rToe)),
    heelReach: reach(seen(LM.lHeel, LM.rHeel)),
  };
}

function headAngles(p: PoseSample): { headYaw: number; headPitch: number; headTilt: number } {
  const [n, l, r] = [LM.nose, LM.lEar, LM.rEar].map((i) => p.world[i]);
  const x = n.x - (l.x + r.x) / 2;
  const y = n.y - (l.y + r.y) / 2;
  const z = n.z - (l.z + r.z) / 2;
  const ears = Math.hypot(l.x - r.x, l.z - r.z);
  if (Math.hypot(x, y, z) < 0.01 || ears < 0.01) return { headYaw: 0, headPitch: 0, headTilt: 0 };
  return {
    headYaw: Math.atan2(x, -z) * DEG,
    headPitch: Math.atan2(-y, Math.hypot(x, z)) * DEG,
    // The rider faces the camera, so their left ear is on camera +x; it drops when the head tips that way.
    headTilt: Math.atan2(l.y - r.y, ears) * DEG,
  };
}

type P3 = [number, number, number];
const dot = (a: P3, b: P3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: P3): P3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** Arm directions relative to the torso, so they transfer to an avatar leaning at a different angle. */
export function armPoses(p: PoseSample, stance: Stance, toeSign: number): [ArmPose, ArmPose] {
  const w = p.world;
  // Rider axes in camera space: toes = +/-x, up = -y, nose = toward the camera (-z).
  const at = (i: number): P3 => [w[i].x * toeSign, -w[i].y, -w[i].z];
  const diff = (a: P3, b: P3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const mid = (a: P3, b: P3): P3 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  const up = unit(diff(mid(at(LM.lShoulder), at(LM.rShoulder)), mid(at(LM.lHip), at(LM.rHip))));
  const toes = unit([1 - up[0] * up[0], -up[1] * up[0], -up[2] * up[0]]);
  const nose = unit([-toes[2] * toes[0] - up[2] * up[0], -toes[2] * toes[1] - up[2] * up[1], 1 - toes[2] * toes[2] - up[2] * up[2]]);
  const local = (v: P3): BodyVector => { const u = unit(v); return [dot(u, toes), dot(u, up), dot(u, nose)]; };
  const arm = (s: number, e: number, h: number): ArmPose => {
    const seen = Math.min(p.image[e]?.visibility ?? 1, p.image[h]?.visibility ?? 1);
    return { weight: clamp((seen - 0.25) / 0.35, 0, 1), upper: local(diff(at(e), at(s))), fore: local(diff(at(h), at(e))) };
  };
  const left = arm(LM.lShoulder, LM.lElbow, LM.lWrist);
  const right = arm(LM.rShoulder, LM.rElbow, LM.rWrist);
  return stance === 'regular' ? [left, right] : [right, left];
}

/** Average of many samples, robust to a few bad frames (interquartile mean per channel). */
export function averageMetrics(samples: BodyMetrics[]): BodyMetrics {
  if (!samples.length) throw new Error('No pose samples captured');
  const out = {} as BodyMetrics;
  for (const k of Object.keys(samples[0]) as (keyof BodyMetrics)[]) {
    const v = samples.map((s) => s[k]).sort((a, b) => a - b);
    const cut = Math.floor(v.length / 4);
    const core = v.slice(cut, v.length - cut);
    out[k] = core.reduce((a, b) => a + b, 0) / core.length;
  }
  return out;
}

/** Hip shift plus knee drive over the feet, normalised by leg length so distance to the camera cancels. */
export function lateralDrive(m: BodyMetrics, neutral: BodyMetrics): number {
  const hip = m.hipOffset - neutral.hipOffset;
  const knee = m.kneeOffset - neutral.kneeOffset;
  return (0.7 * hip + 0.6 * knee) / Math.max(0.05, neutral.hipHeight);
}

export const MIN_DRIVE = 0.04;

export function buildCalibration(stance: Stance, neutral: BodyMetrics, toe: BodyMetrics, heel: BodyMetrics): Calibration {
  const toeDrive = lateralDrive(toe, neutral);
  const heelDrive = lateralDrive(heel, neutral);
  if (Math.abs(toeDrive) < MIN_DRIVE || Math.abs(heelDrive) < MIN_DRIVE) {
    throw new Error('Your hips barely moved. Shift them further over your toes, then over your heels.');
  }
  if (Math.sign(toeDrive) === Math.sign(heelDrive)) {
    throw new Error('Toe and heel drives went the same way. Stand side-on, lead shoulder to the camera, and retry.');
  }
  // The feet set the limit, but poses the rider just held prove at least that much is stable.
  const leg = Math.max(0.05, neutral.hipHeight);
  const sign = Math.sign(toeDrive);
  const shift = (m: BodyMetrics) => ((m.comOffset - neutral.comOffset) / leg) * sign;
  const base = (neutral.comOffset / leg) * sign;
  const toes = (neutral.toeReach / leg) * sign || 0.2;
  const heels = (-neutral.heelReach / leg) * sign || 0.07;
  return {
    stance, neutral, toeDrive, heelDrive,
    toeLimit: clamp(Math.max(toes - base, shift(toe) * 1.35 + 0.03), 0.08, 0.4),
    heelLimit: clamp(Math.max(heels + base, -shift(heel) * 1.35 + 0.03), 0.07, 0.35),
  };
}

export const WEBCAM_MAX_EDGE = 65;

/**
 * Comfortable dry-land drive (1 = calibrated max) to on-snow edge angle. Gentle around the centre but
 * with no dead zone, so every small tilt shows; the snow's own 7 degree flat zone keeps the board stable.
 */
export function ergonomicEdge(t: number): number {
  const a = Math.abs(t);
  return Math.sign(t) * Math.min(74, WEBCAM_MAX_EDGE * (0.4 * a + 0.6 * a ** 1.6));
}

export interface PostureAnalysis {
  frame: RiderControlFrame;
  metrics: BodyMetrics;
  waistBreak: boolean;
  counterRotation: boolean;
  /** Predicted centre of mass over the feet, signed like the frame's balance; beyond 1 means stepping or falling. */
  balance: number;
  /** Torso lean beyond the leg line, degrees (positive = folded at the waist). */
  foldAngle: number;
}

const WAIST_BREAK_DEG = 26;
export const WAIST_BREAK_EDGE_CAP = 28;
export const COUNTER_ROTATION_DEG = 20;
const LEG_METERS = 0.85;
/** sqrt(leg-pendulum length / g): turns sway speed into where the body is about to be. */
const PENDULUM = 0.31;
/** Share of that prediction to trust; landmark velocity is noisier than position. */
const PREDICT = 0.6;
const STEP_DISTANCE = 0.17;
const STEP_LIFT = 0.11;
const DOWN_HEIGHT = 0.42;

/** Turns filtered poses into rider intent using the wizard's calibration. */
export class PostureAnalyzer {
  private lastHeight = NaN;
  private lastTime = 0;
  private lastEdge = 0;
  private velocity = 0;
  private broken = false;
  private twisted = false;
  private lastCom = NaN;
  private comVelocity = 0;
  private outFor = 0;
  private stepFor = 0;
  private stable = 0;
  private feet: { x: number; y: number }[] | null = null;

  constructor(readonly calibration: Calibration) {}

  analyze(p: PoseSample): PostureAnalysis {
    const { neutral, toeDrive, heelDrive, stance } = this.calibration;
    const m = measure(p, stance);
    const drive = lateralDrive(m, neutral);
    const toward = Math.sign(drive) === Math.sign(toeDrive);
    const t = toward ? drive / toeDrive : -drive / heelDrive;
    let edge = ergonomicEdge(t);

    // Waist break: the torso folds toward the toes while the legs do not carry the hips with it.
    // On the heel side some fold is natural (sitting), so allow for the leg's own lean.
    const toeSign = Math.sign(toeDrive);
    const torso = (m.torsoTilt - neutral.torsoTilt) * toeSign;
    const leg = (m.legTilt - neutral.legTilt) * toeSign;
    const fold = torso - Math.max(leg, leg * 0.6);
    this.broken = fold > (this.broken ? WAIST_BREAK_DEG - 6 : WAIST_BREAK_DEG);
    if (this.broken) edge = clamp(edge, -WAIST_BREAK_EDGE_CAP, WAIST_BREAK_EDGE_CAP);

    const rawTwist = wrap(m.twist - neutral.twist);
    // Hysteresis stops a borderline posture from flickering the cue.
    this.twisted = Math.abs(rawTwist) > (this.twisted ? COUNTER_ROTATION_DEG - 4 : COUNTER_ROTATION_DEG);

    const dt = p.time - this.lastTime;
    const height = m.hipHeight / Math.max(0.05, neutral.hipHeight);
    if (Number.isNaN(this.lastHeight) || dt <= 0 || dt > 0.5) this.velocity = 0;
    else this.velocity += (((height - this.lastHeight) * LEG_METERS) / dt - this.velocity) * 0.6;
    const lead = dt > 0 && dt < 0.5 ? clamp(Math.abs(edge - this.lastEdge) / dt / 220, 0, 1) : 0;
    const step = dt > 0 && dt < 0.5 ? dt : 0;
    const balance = this.balanceOf(m, step);
    const lost = this.lostBalance(p, height, step);
    const settled = Math.abs(balance) < 0.6 && Math.abs(t) < 0.45 && height > 0.75 && !lost;
    this.stable = settled ? this.stable + step : 0;
    this.lastHeight = height;
    this.lastTime = p.time;
    this.lastEdge = edge;

    const body: BodyPose = {
      legLean: leg,
      torsoLean: torso,
      headYaw: wrap(m.headYaw - neutral.headYaw) * toeSign,
      headPitch: m.headPitch - neutral.headPitch,
      headTilt: (m.headTilt - neutral.headTilt) * toeSign,
      arms: armPoses(p, stance, toeSign),
    };
    // Reach of each arm away from the spine; wide arms slow a topple, like a balance pole.
    const spread = body.arms.reduce((sum, a) => sum + Math.hypot(a.upper[0] + a.fore[0], a.upper[2] + a.fore[2]) * 0.5 * a.weight + 0.45 * (1 - a.weight), 0) / 2;
    const inside = Math.abs(edge) > 4 ? Math.sign(edge) : 0;
    const kneeDelta = m.leadKnee - m.trailKnee - (neutral.leadKnee - neutral.trailKnee);
    const shift = m.torsoFore - neutral.torsoFore;
    return {
      metrics: m,
      waistBreak: this.broken,
      counterRotation: this.twisted,
      foldAngle: fold,
      balance,
      frame: {
        edgeAngleTarget: edge,
        inclination: null,
        foreAftWeight: clamp(kneeDelta / 45 + shift / 0.35, -1, 1),
        hipAngulation: clamp(1 - Math.max(0, fold - 10) / 40, 0, 1),
        // Camera axes are x right, z away, so raw yaw grows counter-clockwise seen from above (rider's left).
        shoulderTwist: clamp(-rawTwist, -70, 70),
        kneeFlex: clamp(0.35 + (1 - height) / 0.45, 0, 1),
        verticalVelocity: this.velocity,
        edgeInitiationLead: lead,
        bank: (torso - leg) * inside,
        armSpread: clamp(spread, 0, 1),
        // Toes point to the rider's right in a regular stance.
        look: body.headYaw * (stance === 'regular' ? 1 : -1),
        body,
        balance: this.outFor > 0.07 || Math.abs(balance) < 1 ? balance : Math.sign(balance) * 0.98,
        lostBalance: lost,
        ready: this.stable > 0.5,
        skip: false,
      },
    };
  }

  /**
   * Extrapolated centre of mass (Hof 2005): with feet planted, a body stays up only while
   * position + velocity * sqrt(l/g) is over the base of support.
   */
  private balanceOf(m: BodyMetrics, dt: number): number {
    const { neutral, toeDrive, toeLimit, heelLimit } = this.calibration;
    const com = ((m.comOffset - neutral.comOffset) / Math.max(0.05, neutral.hipHeight)) * Math.sign(toeDrive);
    if (Number.isNaN(this.lastCom) || dt === 0) this.comVelocity = 0;
    else this.comVelocity += ((com - this.lastCom) / dt - this.comVelocity) * 0.45;
    this.lastCom = com;
    const ahead = com + this.comVelocity * PENDULUM * PREDICT;
    const b = clamp(ahead > 0 ? ahead / toeLimit : ahead / heelLimit, -1.6, 1.6);
    // Swaying back toward centre is a save, not a fall.
    const saved = Math.abs(b) > 1 && this.comVelocity * com < -0.02;
    this.outFor = Math.abs(b) > 1 && !saved ? this.outFor + dt : 0;
    return saved ? Math.sign(b) * 0.95 : b;
  }

  /** A foot leaving its spot means the rider had to catch themselves. */
  private lostBalance(p: PoseSample, height: number, dt: number): 'step' | 'down' | null {
    const leg = Math.max(0.05, this.calibration.neutral.hipHeight);
    const ids = [LM.lAnkle, LM.rAnkle];
    const now = ids.map((i) => ({ x: (p.image[i].x * p.aspect) / leg, y: p.image[i].y / leg }));
    if (!this.feet || dt === 0) { this.feet = now; return null; }
    let moved = false;
    now.forEach((f, i) => {
      const home = this.feet![i];
      const clear = (p.image[ids[i]].visibility ?? 1) > 0.6;
      if (clear && (Math.abs(f.x - home.x) > STEP_DISTANCE || home.y - f.y > STEP_LIFT)) moved = true;
      // Small shuffles are absorbed; a step outruns this.
      const k = 1 - Math.exp(-dt / 0.9);
      home.x += (f.x - home.x) * k;
      home.y += (f.y - home.y) * k;
    });
    this.stepFor = moved ? this.stepFor + dt : 0;
    if (height < DOWN_HEIGHT) return 'down';
    return this.stepFor > 0.05 ? 'step' : null;
  }
}
