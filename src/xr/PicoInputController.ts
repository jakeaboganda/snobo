import { FLEX_TRAVEL } from '../physics/CarvingPhysics.ts';
import { WAIST_BREAK_EDGE_CAP } from '../input/biomechanics.ts';
import { approach } from '../input/KeyboardController.ts';
import { OneEuroFilter } from '../input/OneEuroFilter.ts';
import type { Legs } from '../input/lowerBody.ts';
import { neutralFrame, type ArmPose, type BodyVector, type InputController, type RiderControlFrame, type Stance } from '../input/types.ts';

/** `body`: stand sideways and lean. `controller`: sticks, triggers and grips. */
export type VrControl = 'body' | 'controller';
export interface P { x: number; y: number; z: number }

/** One controller or tracked hand, in the headset's floor space. Missing buttons read 0. */
export interface XrHand { pos: P; /** Unit direction the pointer looks in, from `aim`. */ aim: P; dir: P; stickX: number; stickY: number; trigger: number; grip: number; /** A or X, and B or Y. */ lower: number; upper: number }
/** Everything the headset knows at one moment. `yaw` is clockwise from -z, `pitch` positive looking up. */
export interface XrSample { t: number; head: P & { yaw: number; pitch: number; roll: number }; left: XrHand | null; right: XrHand | null; /** From body trackers, when the browser shares them. */ hips: P | null }

export interface Neutral { neck: P; /** Way the nose of the board points. */ yaw: number; /** Direction from the left hand to the right one, or null without two hands. */ hands: number | null; reach: number; hips: P | null; stance: Stance }

const DEG = 180 / Math.PI;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const beyond = (v: number, dead: number) => (Math.abs(v) <= dead ? 0 : v - Math.sign(v) * dead);
/** People in a living room lean about a third as far as somebody held up by a carve. */
const LEAN_GAIN = 3;
const LEAN_DEAD = 1.2;
const NEUTRAL_FLEX = 0.3;
/** Leaning further than this in place means nearly toppling. */
const TOPPLE = 24;

/** Where the head joins the neck. The headset itself swings about when its wearer merely looks around. */
export function neckOf(h: XrSample['head']): P {
  // Eyes to the top of the spine: 9 cm back and 9 cm down in the head's own frame, then turned with the head.
  const cp = Math.cos(h.pitch); const sp = Math.sin(h.pitch);
  const down = 0.09 * Math.cos(h.roll); const aside = -0.09 * Math.sin(h.roll);
  const ahead = -0.09 * cp + down * sp; const up = -0.09 * sp - down * cp;
  const c = Math.cos(h.yaw); const sn = Math.sin(h.yaw);
  return { x: h.x + sn * ahead + c * aside, y: h.y + up, z: h.z - c * ahead + sn * aside };
}

/** Upper and lower arm from a shoulder to a hand, as unit vectors; the elbow hangs down. */
function bendArm(d: [number, number, number]): { upper: BodyVector; fore: BodyVector } {
  const U = 0.29; const F = 0.27;
  const far = Math.hypot(...d) || 1e-4;
  const l = clamp(far, 0.12, (U + F) * 0.985);
  const n = d.map((v) => v / far);
  const k = (U * U - F * F + l * l) / (2 * l);
  const off = Math.sqrt(Math.max(0, U * U - k * k));
  const pole = [0, -1, 0].map((v, i) => v + n[1] * n[i]);
  const pl = Math.hypot(...pole);
  const p = pl > 1e-3 ? pole.map((v) => v / pl) : [1, 0, 0];
  const elbow = n.map((v, i) => v * k + p[i] * off);
  const unit = (v: number[]): BodyVector => { const q = Math.hypot(...v) || 1; return [v[0] / q, v[1] / q, v[2] / q]; };
  return { upper: unit(elbow), fore: unit(n.map((v, i) => v * l - elbow[i])) };
}

/** Turns headset and controller movement into what the rider does. Knows nothing about WebXR, so it can be tested. */
export class PicoInputController implements InputController {
  readonly kind = 'vr' as const;
  control: VrControl = 'body';
  neutral: Neutral | null = null;
  private readonly frame: RiderControlFrame = neutralFrame();
  private readonly f = { x: new OneEuroFilter(2.2, 4), z: new OneEuroFilter(1.6, 3), l: new OneEuroFilter(3, 5), turn: new OneEuroFilter(1.4, 2), hand: new OneEuroFilter(1.2, 2) };
  private last: XrSample | null = null;
  private length = NaN;
  private rise = 0;
  /** Seconds since the headset was last heard of. */
  private silent = 0;
  private pop = 0;
  private popHeld = false;
  private lean = 0;
  private readonly want = { edge: 0, flex: NEUTRAL_FLEX, fore: 0.05, twist: 0, look: 0, balance: 0, ready: true, down: false };
  private readonly arms: [ArmPose, ArmPose] = [{ weight: 0, upper: [0, -1, 0], fore: [0, -1, 0] }, { weight: 0, upper: [0, -1, 0], fore: [0, -1, 0] }];
  private samples: XrSample[] | null = null;

  constructor(private stance: Stance = 'regular') {}

  // --- Calibration ---

  /** Start collecting a neutral stance: feet across the way of travel, face toward the nose of the board. */
  begin(stance: Stance = this.stance): void { this.stance = stance; this.samples = []; }
  get calibrating(): boolean { return this.samples !== null; }
  /** Average what was collected. Null when the headset was not tracked. */
  settle(): Neutral | null {
    const list = this.samples ?? [];
    this.samples = null;
    if (!list.length) return null;
    const mean = (pick: (s: XrSample) => number) => list.reduce((n, s) => n + pick(s), 0) / list.length;
    const necks = list.map((s) => neckOf(s.head));
    const yaw = Math.atan2(mean((s) => Math.sin(s.head.yaw)), mean((s) => Math.cos(s.head.yaw)));
    const both = list.filter((s) => s.left && s.right);
    let hands: number | null = null; let reach = 0;
    let { stance } = this;
    if (both.length > list.length / 2) {
      const dx = both.reduce((n, s) => n + s.right!.pos.x - s.left!.pos.x, 0) / both.length;
      const dz = both.reduce((n, s) => n + s.right!.pos.z - s.left!.pos.z, 0) / both.length;
      reach = Math.hypot(dx, dz);
      if (reach > 0.2) {
        hands = Math.atan2(dx, -dz);
        // The hand nearer the nose of the board tells which foot leads.
        const toward = -(dx * Math.sin(yaw) - dz * Math.cos(yaw)) / reach;
        if (Math.abs(toward) > 0.45) stance = toward > 0 ? 'regular' : 'goofy';
      }
    }
    const n = necks.length;
    const hips = list[list.length - 1].hips;
    this.neutral = { neck: { x: necks.reduce((q, p) => q + p.x, 0) / n, y: necks.reduce((q, p) => q + p.y, 0) / n, z: necks.reduce((q, p) => q + p.z, 0) / n }, yaw, hands, reach, hips, stance };
    this.stance = stance;
    this.reset();
    return this.neutral;
  }

  // --- Hips and knees from a phone ---

  private legs: Legs | null = null;
  private legsAge = 1;
  /** 0 without a phone, 1 with one. Fades, so losing it never jerks the board. */
  private legsShare = 0;
  /** Null when the phone sees nobody; the headset then carries on alone. */
  feedLegs(l: Legs | null): void { if (l) { this.legs = l; this.legsAge = 0; } }
  get waistBreak(): boolean { return this.control === 'body' && this.legsShare > 0.5 && !!this.legs?.waistBreak; }

  // --- Samples, once per headset frame ---

  feed(s: XrSample): void {
    this.last = s;
    this.silent = 0;
    this.samples?.push(s);
    if (!this.neutral) return;
    if (this.control === 'body') this.follow(s, this.neutral);
    else this.sticks(s);
    this.want.look = clamp(wrap(s.head.yaw - this.neutral.yaw) * DEG, -100, 100);
    this.trackArms(s, this.neutral);
  }

  /** How far a point has moved toward the board's right and its nose. */
  private static shift(p: P, from: P, yaw: number): { right: number; ahead: number } {
    const dx = p.x - from.x; const dz = p.z - from.z;
    return { right: dx * Math.cos(yaw) + dz * Math.sin(yaw), ahead: dx * Math.sin(yaw) - dz * Math.cos(yaw) };
  }

  private follow(s: XrSample, n: Neutral): void {
    const { want, f } = this;
    const toe = n.stance === 'regular' ? 1 : -1;
    const neck = neckOf(s.head);
    const at = PicoInputController.shift(neck, n.neck, n.yaw);
    // Sideways movement of the neck about the feet is the lean; what is lost along that line is the bend in the legs.
    const right = f.x.filter(at.right, s.t);
    const lean = Math.atan2(right, Math.max(0.3, neck.y)) * DEG;
    this.lean = lean;
    const before = this.length; const now = f.l.filter(Math.hypot(right, neck.y), s.t);
    if (Number.isFinite(before) && this.stamp > 0 && s.t > this.stamp) this.rise += ((now - before) / (s.t - this.stamp) - this.rise) * 0.5;
    this.length = now; this.stamp = s.t;
    want.flex = clamp(NEUTRAL_FLEX + ((n.neck.y - now) / FLEX_TRAVEL) * 0.85, 0, 1);
    want.fore = clamp(beyond(f.z.filter(at.ahead, s.t), 0.03) / 0.22 + 0.05, -1, 1);

    // Hips further into the turn than the shoulders, or hands held back out over the edge, is angulation.
    let angulation = 0;
    const side = Math.sign(lean) || 1;
    if (s.hips && n.hips) angulation = clamp((PicoInputController.shift(s.hips, n.hips, n.yaw).right - right * 0.6) * side * 90, 0, 20);
    else if (s.left && s.right && n.hands !== null) {
      const mid = { x: (s.left.pos.x + s.right.pos.x) / 2, y: 0, z: (s.left.pos.z + s.right.pos.z) / 2 };
      const start = this.handsAt ?? (this.handsAt = { x: mid.x - (neck.x - n.neck.x), y: 0, z: mid.z - (neck.z - n.neck.z) });
      angulation = clamp(beyond((right - f.hand.filter(PicoInputController.shift(mid, start, n.yaw).right, s.t)) * side, 0.05) * 70, 0, 12) * Math.min(1, Math.abs(lean) / 5);
    }
    const { legs, legsShare: share } = this;
    if (legs && share > 0) {
      // The phone sees the hips and knees themselves; the headset can only guess at them.
      const seen = clamp(beyond(legs.angulation * toe * side, 3) * 0.6, 0, 20) * Math.min(1, Math.abs(lean) / 3);
      angulation += (seen - angulation) * share;
      // A bow lowers the head as much as a crouch does, but only a crouch bends the knees.
      want.flex += (clamp(NEUTRAL_FLEX + legs.bend / 75, 0, 1) - want.flex) * 0.65 * share;
      want.fore = clamp(want.fore + legs.fore * 0.6 * share, -1, 1);
    }
    want.edge = clamp(beyond(lean, LEAN_DEAD) * LEAN_GAIN + side * angulation, -74, 74) * toe;
    if (legs?.waistBreak && share > 0.5) want.edge = clamp(want.edge, -WAIST_BREAK_EDGE_CAP, WAIST_BREAK_EDGE_CAP);

    // Shoulders against the board: the line between the hands turns with them.
    if (s.left && s.right && n.hands !== null) {
      const dx = s.right.pos.x - s.left.pos.x; const dz = s.right.pos.z - s.left.pos.z;
      if (Math.hypot(dx, dz) > 0.25) want.twist = clamp(beyond(f.turn.filter(wrap(Math.atan2(dx, -dz) - n.hands), s.t) * DEG, 8) * 0.8, -60, 60);
    } else want.twist *= 0.9;
    const over = Math.abs(lean) - TOPPLE;
    want.balance = over > 0 ? clamp(over / 12, 0, 1) * Math.sign(lean) * toe : 0;
    want.down = neck.y < n.neck.y * 0.42;
    want.ready = Math.abs(lean) < 9 && neck.y > n.neck.y * 0.72;
  }
  private stamp = 0;
  /** Middle of the hands in the neutral stance. */
  private handsAt: P | null = null;

  private sticks(s: XrSample): void {
    const { want } = this;
    const l = s.left; const r = s.right;
    const curve = (v: number) => { const d = beyond(clamp(v, -1, 1), 0.12) / 0.88; return d * (0.55 + 0.45 * Math.abs(d)); };
    const toe = (this.neutral?.stance ?? this.stance) === 'regular' ? 1 : -1;
    const boost = Math.max(l?.grip ?? 0, r?.grip ?? 0);
    // Stick right always goes right; which edge that is depends on the stance.
    want.edge = curve(l?.stickX ?? 0) * (60 + 10 * boost) * toe;
    want.fore = clamp(-curve(l?.stickY ?? 0) * 0.85 + 0.05, -1, 1);
    want.flex = NEUTRAL_FLEX + 0.6 * clamp(Math.max(curve(r?.stickY ?? 0), l?.trigger ?? 0), 0, 1);
    const popping = (r?.trigger ?? 0) > 0.6 || (r?.lower ?? 0) > 0.5;
    if (popping && !this.popHeld) this.pop = 0.2;
    this.popHeld = popping;
    want.twist = 0; want.balance = 0; want.down = false; want.ready = true;
    this.boost = boost;
  }
  private boost = 0;

  /** The rider's own hands, so that looking down shows arms where they really are. */
  private trackArms(s: XrSample, n: Neutral): void {
    const toe = n.stance === 'regular' ? 1 : -1;
    const neck = neckOf(s.head);
    const lead = n.stance === 'regular' ? s.left : s.right; const trail = n.stance === 'regular' ? s.right : s.left;
    [lead, trail].forEach((h, i) => {
      const a = this.arms[i];
      a.weight = h ? 1 : 0;
      if (!h) return;
      const d = PicoInputController.shift(h.pos, neck, n.yaw);
      Object.assign(a, bendArm([d.right * toe, h.pos.y - neck.y + 0.14, d.ahead - (i ? -0.19 : 0.19)]));
    });
  }

  // --- Physics ticks ---

  update(dt: number): RiderControlFrame {
    const { frame: o, want } = this;
    if (dt <= 0) return o;
    this.silent += dt;
    this.legsAge += dt;
    this.legsShare += ((this.legsAge < 0.3 ? 1 : 0) - this.legsShare) * (1 - Math.exp(-dt / 0.15));
    // Tracking lost: come back to the middle instead of freezing in a lean.
    if (this.silent > 0.4) { want.edge *= Math.exp(-dt / 0.5); want.twist *= Math.exp(-dt / 0.3); want.balance = 0; this.rise = 0; for (const a of this.arms) a.weight = 0; }
    const before = o.edgeAngleTarget;
    const flex = o.kneeFlex;
    this.pop = Math.max(0, this.pop - dt);
    if (this.control === 'body') {
      // Already smoothed; this only fills in between headset frames.
      const k = 1 - Math.exp(-dt / 0.02);
      o.edgeAngleTarget += (want.edge - before) * k;
      o.kneeFlex += (want.flex - flex) * k;
      o.verticalVelocity = clamp(this.rise, -2.5, 2.5);
    } else {
      const crossing = want.edge * before < 0;
      o.edgeAngleTarget = approach(before, want.edge, crossing ? 0.16 : 0.2, crossing ? 260 : 190, dt);
      o.kneeFlex = this.pop > 0 ? approach(flex, 1, 0.06, 9, dt) : approach(flex, want.flex, want.flex > flex ? 0.18 : 0.1, flex > 0.6 ? 5 : 2.4, dt);
      o.verticalVelocity = (-(o.kneeFlex - flex) / dt) * FLEX_TRAVEL;
    }
    o.edgeInitiationLead = Math.min(1, Math.abs(o.edgeAngleTarget - before) / dt / 200);
    o.foreAftWeight += (want.fore - o.foreAftWeight) * (1 - Math.exp(-dt / 0.06));
    o.shoulderTwist += (want.twist - o.shoulderTwist) * (1 - Math.exp(-dt / 0.05));
    o.bank = this.control === 'controller' ? -8 * this.boost : 0;
    o.hipAngulation = this.control === 'body' && this.legs ? 1 - clamp((this.legs.fold - 10) / 40, 0, 1) * this.legsShare : 1;
    o.look = want.look;
    o.balance = want.balance;
    o.lostBalance = want.down ? 'down' : null;
    o.ready = want.ready;
    // The lean itself is worked out by the solver, as with a webcam: nobody can tip sixty degrees in a living room.
    o.inclination = null;
    o.body = this.neutral && this.last ? { legLean: 0, torsoLean: 0, headYaw: want.look * ((this.neutral.stance === 'regular' ? 1 : -1)), headPitch: this.last.head.pitch * DEG, headTilt: 0, arms: this.arms } : null;
    return o;
  }

  /** Degrees the rider really leans, for the calibration panel. */
  get leaning(): number { return this.lean; }

  reset(): void {
    Object.assign(this.frame, neutralFrame());
    Object.assign(this.want, { edge: 0, flex: NEUTRAL_FLEX, fore: 0.05, twist: 0, balance: 0, ready: true, down: false });
    this.length = NaN; this.stamp = 0; this.rise = this.pop = this.lean = 0;
    this.handsAt = null;
    this.f.x = new OneEuroFilter(2.2, 4); this.f.z = new OneEuroFilter(1.6, 3); this.f.l = new OneEuroFilter(3, 5); this.f.turn = new OneEuroFilter(1.4, 2); this.f.hand = new OneEuroFilter(1.2, 2);
  }
  dispose(): void { this.last = null; }
}
