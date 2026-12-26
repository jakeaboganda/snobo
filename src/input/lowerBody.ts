import { LM, poseIsUsable, PoseFilter, type Landmark, type PoseSample } from './biomechanics.ts';
import type { Stance } from './types.ts';

const DEG = 180 / Math.PI;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** Joint angles read from the body's own shape, so it does not matter where the phone stands. Degrees. */
export interface BodyAngles { /** Tilt from upright toward the rider's front. */ legs: number; torso: number; leftKnee: number; rightKnee: number }
/** What the phone adds to a headset. */
export interface Legs {
  /** Hips pushed further into the turn than the shoulders: positive toward the toes, degrees. */
  angulation: number;
  /** Knee bend since the neutral stance, degrees. */
  bend: number;
  /** -1 weight on the tail, +1 on the nose. */
  fore: number;
  /** Torso folded over the legs, degrees. */
  fold: number;
  waistBreak: boolean;
}

export function bodyAngles(w: readonly Landmark[]): BodyAngles {
  const mid = (a: number, b: number) => [(w[a].x + w[b].x) / 2, (w[a].y + w[b].y) / 2, (w[a].z + w[b].z) / 2];
  const hip = mid(LM.lHip, LM.rHip); const ankle = mid(LM.lAnkle, LM.rAnkle); const shoulder = mid(LM.lShoulder, LM.rShoulder);
  // Right hip to left hip, crossed with up, is the way the body faces. Landmark y points down.
  const side = [w[LM.lHip].x - w[LM.rHip].x + w[LM.lShoulder].x - w[LM.rShoulder].x, w[LM.lHip].z - w[LM.rHip].z + w[LM.lShoulder].z - w[LM.rShoulder].z];
  const len = Math.hypot(side[0], side[1]) || 1;
  const front = [side[1] / len, -side[0] / len];
  const tilt = (from: number[], to: number[]) => Math.atan2((to[0] - from[0]) * front[0] + (to[2] - from[2]) * front[1], from[1] - to[1]) * DEG;
  const knee = (h: number, k: number, a: number) => {
    const u = [w[h].x - w[k].x, w[h].y - w[k].y, w[h].z - w[k].z]; const v = [w[a].x - w[k].x, w[a].y - w[k].y, w[a].z - w[k].z];
    return 180 - Math.acos(clamp((u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (Math.hypot(...u) * Math.hypot(...v) || 1), -1, 1)) * DEG;
  };
  return { legs: tilt(ankle, hip), torso: tilt(hip, shoulder), leftKnee: knee(LM.lHip, LM.lKnee, LM.lAnkle), rightKnee: knee(LM.rHip, LM.rKnee, LM.rAnkle) };
}

const WAIST_BREAK = 26;

/** Hips, knees and waist from a phone, measured against the same neutral stance as the headset. */
export class LowerBody {
  neutral: BodyAngles | null = null;
  private filter = new PoseFilter();
  private samples: BodyAngles[] | null = null;
  private stamp = 0;
  private stance: Stance = 'regular';
  private broken = false;

  begin(): void { this.samples = []; }
  /** True when enough was seen of the rider. */
  settle(stance: Stance): boolean {
    const list = this.samples ?? [];
    this.samples = null; this.broken = false;
    this.stance = stance;
    if (list.length < 8) { this.neutral = null; return false; }
    const middle = (pick: (a: BodyAngles) => number) => list.map(pick).sort((a, b) => a - b)[list.length >> 1];
    this.neutral = { legs: middle((a) => a.legs), torso: middle((a) => a.torso), leftKnee: middle((a) => a.leftKnee), rightKnee: middle((a) => a.rightKnee) };
    return true;
  }

  /** Null while nobody can be seen, or before a neutral stance is known. */
  read(raw: PoseSample | null): Legs | null {
    if (!raw || !poseIsUsable(raw)) return null;
    if (raw.time <= this.stamp || raw.time - this.stamp > 0.6) this.filter.reset();
    this.stamp = raw.time;
    const a = bodyAngles(this.filter.apply(raw).world);
    this.samples?.push(a);
    const n = this.neutral;
    if (!n) return null;
    const legs = a.legs - n.legs; const torso = a.torso - n.torso;
    // Sitting back over the heels folds the body a little by itself.
    const fold = torso - Math.max(legs, legs * 0.6);
    this.broken = fold > (this.broken ? WAIST_BREAK - 6 : WAIST_BREAK);
    const [lead, trail] = this.stance === 'regular' ? [a.leftKnee - n.leftKnee, a.rightKnee - n.rightKnee] : [a.rightKnee - n.rightKnee, a.leftKnee - n.leftKnee];
    return { angulation: legs - torso, bend: (lead + trail) / 2, fore: clamp((lead - trail) / 45, -1, 1), fold, waistBreak: this.broken };
  }
  clear(): void { this.neutral = this.samples = null; this.broken = false; }
}
