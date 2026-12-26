import * as THREE from 'three';
import { clothe, type Joints } from './body.ts';
import { RIG } from './riderMesh.ts';

const V = THREE.Vector3;
type V3 = THREE.Vector3;

export type Act = 'ride' | 'rest' | 'sit' | 'tumble' | 'rise' | 'dust' | 'chair' | 'stand';
/** Everything needed to draw one person. Angles in radians, `yaw` the way the board or skis point. */
export interface Figure {
  x: number; y: number; z: number; yaw: number;
  act: Act; ski: boolean;
  /** Seconds in the act, and progress through it 0..1. */
  t: number; phase: number;
  /** Tilt of the snow along the board and across it. */
  pitch: number; roll: number;
  /** Tilt into the turn, bend at the hips over the edge, crouch 0..1. */
  lean: number; hip: number; knee: number;
  /** Shoulders and head against the board, positive to the right. */
  twist: number; look: number;
  /** Arms: 0 hanging, 1 level, below 0 reaching for the snow. */
  armL: number; armR: number;
  /** Snowboarders: +1 left foot forward. Everyone else: side of the pole plant. */
  side: number;
  /** Pole plant 0..1, half angle of a snowplough, height off the snow. */
  pole: number; wedge: number; lift: number;
  /** Bent over at the waist, as people do who do not trust their edges. */
  stoop: number;
  startle: number; hue: number; poles: boolean;
}
export const figure = (at: Partial<Figure> & Pick<Figure, 'x' | 'y' | 'z' | 'yaw' | 'act' | 'ski' | 'hue'>): Figure => ({
  t: 0, phase: 0, pitch: 0, roll: 0, lean: 0, hip: 0, knee: 0.15, twist: 0, look: 0, armL: 0.1, armR: 0.1, side: 1, pole: 0, wedge: 0, lift: 0, stoop: 0, startle: 0, poles: at.ski, ...at,
});

const THIGH = 0.44; const SHIN = 0.44; const UPPER = 0.29; const FORE = 0.27; const SPINE = 0.5;
/** Ankle above the base of the board or ski. */
const ANKLE = 0.128;
const STANCE = 0.26;

/** What keeps its momentum from one frame to the next: ankles, pelvis, collar, hands, way the chest and head face. */
const enum K { ankleL, ankleR, pelvis, neck, handL, handR, chest, gaze, toesL, toesR, deck, count }
export interface Memory { p: V3[]; act: Act | null; since: number; x: number; z: number; swing: V3; swingVel: V3; last: V3; vel: V3 }
export const memory = (): Memory => ({ p: Array.from({ length: K.count }, () => new V()), act: null, since: 9, x: 0, z: 0, swing: new V(), swingVel: new V(), last: new V(), vel: new V() });

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const ease = (t: number) => { const k = clamp(t, 0, 1); return k * k * (3 - 2 * k); };
const UP = new V(0, 1, 0);

/** Poses people. One instance is reused for everybody, so it allocates next to nothing. */
export class Poser {
  /** World matrices of all bones for the person posed last. */
  readonly bones = Array.from({ length: RIG.count }, () => new THREE.Matrix4());
  private readonly to = Array.from({ length: K.count }, () => new V());
  private readonly pair = (): [V3, V3] => [new V(), new V()];
  private readonly j: Joints = { ankle: this.pair(), knee: this.pair(), hip: this.pair(), shoulder: this.pair(), elbow: this.pair(), hand: this.pair() };
  private readonly toes = this.pair();
  private readonly base = new THREE.Matrix4();
  private readonly a = new V(); private readonly b = new V(); private readonly c = new V(); private readonly up = new V(); private readonly right = new V();
  private readonly n = new V(); private readonly along = new V(); private readonly across = new V();

  /**
   * `height` gives the drawn snow; with `near` each foot stands on it separately. `mem` carries the momentum.
   * `sway` receives how far loose things (pack, hood, hem) swing, in the wearer's own directions.
   */
  strike(f: Figure, mem: Memory, dt: number, near: boolean, height: ((x: number, z: number) => number) | null, sway: V3): void {
    this.target(f);
    const { to } = this;
    if (height && near && f.act !== 'chair') this.ground(f, height);
    // Ease from wherever the body was; anything that has jumped starts fresh.
    if (mem.act === null || Math.hypot(f.x - mem.x, f.z - mem.z) > 4 || dt <= 0 && mem.act !== f.act) { to.forEach((v, i) => mem.p[i].copy(v)); mem.since = 9; mem.swing.set(0, 0, 0); mem.swingVel.set(0, 0, 0); mem.vel.set(0, 0, 0); mem.last.set(f.x, f.y, f.z); }
    else {
      if (mem.act !== f.act) mem.since = 0;
      mem.since += dt;
      const slow = mem.since < 0.7 ? 0.16 * (1 - mem.since / 0.7) : 0;
      for (let i = 0; i < K.count; i++) {
        // Boots answer to the snow at once, hips a little later, shoulders and hands last.
        const feet = i <= K.ankleR || i === K.toesL || i === K.toesR || i === K.deck;
        const tau = slow + (feet ? 0.012 : i === K.pelvis ? 0.04 : i === K.neck ? 0.07 : 0.1);
        mem.p[i].lerp(to[i], 1 - Math.exp(-dt / tau));
      }
    }
    mem.act = f.act; mem.x = f.x; mem.z = f.z;
    this.build(f, mem.p);
    if (near && dt > 0) this.swing(f, mem, dt, sway); else sway.set(0, 0, 0);
  }

  /** Where everything should be, in a frame that only turns with the board: x right, y up, -z ahead. */
  private target(f: Figure): void {
    const { to, up, right, n, along } = this;
    const s = f.side < 0 ? -1 : 1;
    const { t } = f;
    // Slope under the board, and the board tilted on its edge.
    const tp = Math.tan(f.pitch); const tr = Math.tan(f.roll);
    n.set(-tr, 1, tp).normalize(); // positive pitch rises ahead, positive roll to the right
    along.set(0, tp, -1).normalize();
    right.crossVectors(along, n).normalize();
    to[K.deck].copy(n).applyAxisAngle(along, f.act === 'ride' ? f.lean * (f.ski ? 1 : 1.08) : 0);
    // People stand between square to the slope and plumb.
    up.copy(n).lerp(UP, f.ski ? 0.55 : 0.6).normalize();
    const chest = to[K.chest]; const gaze = to[K.gaze];
    const dir = (o: V3, angle: number) => o.copy(along).multiplyScalar(Math.cos(angle)).addScaledVector(right, Math.sin(angle));
    const put = (k: K, x: number, h: number, ahead: number) => to[k].set(0, 0, 0).addScaledVector(right, x).addScaledVector(up, h).addScaledVector(along, ahead);
    const stood = (hipH: number, lean: number, bend: number, facing: number, offX = 0, offAhead = 0) => {
      // Pelvis over the feet along the leaning leg line; trunk bent forward the way it faces and back over the edge.
      const leg = this.a.copy(up).applyAxisAngle(along, lean);
      to[K.pelvis].set(0, ANKLE * 0.6, 0).addScaledVector(leg, hipH - ANKLE * 0.6).addScaledVector(right, offX).addScaledVector(along, offAhead);
      dir(chest, facing);
      const trunk = this.b.copy(up).applyAxisAngle(along, lean - f.hip);
      const across = this.c.crossVectors(chest, up).normalize();
      trunk.applyAxisAngle(across, -bend);
      to[K.neck].copy(to[K.pelvis]).addScaledVector(trunk, SPINE);
      return facing;
    };
    /** Arms: `v` is height, 0 hanging .. 1 level. */
    const arm = (k: K, sign: number, v: number, facing: number, front: number) => {
      const e = -1.35 + 1.35 * clamp(v, -0.2, 1.35);
      const out = dir(this.a, facing + (sign * Math.PI) / 2);
      const ahead = dir(this.b, facing);
      const reach = 0.5 - 0.05 * clamp(v, 0, 1);
      to[k].copy(to[K.neck]).addScaledVector(out, sign ? 0.17 + Math.cos(e) * reach * (1 - front * 0.6) : 0)
        .addScaledVector(ahead, 0.06 + reach * front * (0.5 + 0.5 * Math.cos(e))).addScaledVector(up, -0.06 + Math.sin(e) * reach * (1 - 0.25 * front));
      // A dropped inside hand trails out over the snow.
      if (v < 0) to[k].addScaledVector(up, v * 0.18).addScaledVector(out, -v * 0.14);
    };
    const feet = (spread: number, stagger: number) => {
      if (f.ski) {
        put(K.ankleL, -spread, 0, -stagger); put(K.ankleR, spread, 0, stagger);
        to[K.ankleL].addScaledVector(n, ANKLE); to[K.ankleR].addScaledVector(n, ANKLE);
        dir(to[K.toesL], f.wedge); dir(to[K.toesR], -f.wedge);
      } else {
        to[K.ankleL].copy(to[K.deck]).multiplyScalar(ANKLE).addScaledVector(along, s * STANCE);
        to[K.ankleR].copy(to[K.deck]).multiplyScalar(ANKLE).addScaledVector(along, -s * STANCE);
        // Duck stance: toes out by twelve degrees.
        const across = this.c.crossVectors(along, to[K.deck]).multiplyScalar(s);
        to[K.toesL].copy(across).addScaledVector(along, 0.21 * s).normalize(); to[K.toesR].copy(across).addScaledVector(along, -0.21 * s).normalize();
      }
    };
    /** Way the wearer faces when upright on this gear. */
    const square = f.ski ? 0 : s * (Math.PI / 2);

    if (f.act === 'chair') {
      up.copy(UP); along.set(0, 0, -1); right.set(1, 0, 0);
      put(K.pelvis, 0, 0.12, 0.03); put(K.neck, 0, 0.62, -0.02 + 0.02 * Math.sin(t * 0.9));
      put(K.ankleL, -0.12, -0.32, 0.42 + 0.03 * Math.sin(t * 1.3)); put(K.ankleR, 0.12, -0.32, 0.42 - 0.03 * Math.sin(t * 1.3));
      put(K.handL, -0.2, 0.26, 0.4); put(K.handR, 0.2, 0.26, 0.4);
      dir(chest, 0); dir(gaze, 0.5 * Math.sin(t * 0.23 + f.hue * 9)); dir(to[K.toesL], -0.1); dir(to[K.toesR], 0.1); to[K.deck].copy(UP);
      return;
    }
    if (f.act === 'stand') {
      // Weight shifting from foot to foot, one arm waving riders on.
      const w = Math.sin(t);
      feet(0.13, 0.02);
      stood(0.95, 0.02 * Math.sin(t * 0.3), 0.04, 0);
      arm(K.handL, -1, 0.05, 0, 0.2);
      put(K.handR, 0.46 + 0.06 * w, 1.52 + 0.16 * w, 0.24 - 0.12 * w);
      dir(gaze, 0.35 * Math.sin(t * 0.37));
      return;
    }
    if (f.act === 'tumble') { this.fall(f, s); return; }

    const seated = f.act === 'sit' ? 1 : f.act === 'rise' ? 1 - ease((f.phase - 0.15) / 0.75) : 0;
    const breath = Math.sin(t * 4.2) * Math.exp(-t * 0.25);
    if (f.act === 'ride' || f.act === 'rest' || seated < 1) {
      const still = f.act !== 'ride';
      const knee = still ? Math.max(0.1, seated * 0.9) : f.knee;
      const hipH = ANKLE + (THIGH + SHIN) * (0.97 - 0.36 * knee);
      let facing: number;
      if (f.ski) {
        feet(still ? 0.13 : 0.11 + 0.05 * knee + f.wedge * 0.34, still ? 0 : clamp(f.lean, -1, 1) * 0.09);
        facing = stood(hipH, f.lean, 0.2 + 0.42 * knee + 0.6 * f.stoop, clamp(f.twist, -0.9, 0.9), 0, -0.05 - 0.1 * knee);
      } else {
        feet(0, 0);
        const open = square - s * 0.42 + clamp(f.twist, -0.9, 0.9);
        facing = stood(hipH, f.lean, 0.16 + 0.4 * knee + 0.7 * f.stoop, open);
        // Sink back over the heels as the knees and waist fold, or the rider would tip onto the toes.
        to[K.pelvis].addScaledVector(right, -s * (0.03 + 0.12 * knee + 0.2 * f.stoop)); to[K.neck].addScaledVector(right, -s * (0.02 + 0.06 * knee + 0.1 * f.stoop));
      }
      if (f.act === 'dust') {
        // Bent over, slapping the snow off the thighs.
        const beat = Math.sin(t * 15);
        const over = Math.sin(Math.PI * clamp(f.phase, 0, 1));
        to[K.neck].addScaledVector(chest, 0.2 * over).addScaledVector(up, -0.08 * over);
        for (const [k, sign] of [[K.handL, -1], [K.handR, 1]] as const) to[k].copy(to[K.pelvis]).addScaledVector(chest, 0.17).addScaledVector(dir(this.a, facing + Math.PI / 2), sign * 0.14).addScaledVector(up, -0.16 + 0.12 * beat * sign);
        dir(gaze, facing).addScaledVector(up, -0.7 * over).normalize();
      } else {
        const front = f.ski ? 0.95 : 0.3;
        const [l, r] = still ? [0.1, 0.1] : [f.armL, f.armR];
        arm(K.handL, -1, l, facing, front); arm(K.handR, 1, r, facing, front);
        if (f.ski && f.pole > 0) to[s > 0 ? K.handR : K.handL].addScaledVector(along, 0.2 * f.pole).addScaledVector(up, 0.09 * f.pole);
        const free = f.ski ? 0 : s * 0.3;
        dir(gaze, still ? facing * 0.5 + 0.6 * Math.sin(t * 0.6 + f.hue * 20) : facing + clamp(free + f.look - facing, -1.35, 1.35)).addScaledVector(up, -0.12).normalize();
      }
    }
    if (seated > 0) {
      // In the snow, facing across the board, legs stretched downhill, catching breath.
      const keep = 1 - seated;
      if (f.act === 'sit') feet(0.13, 0);
      const face = s;
      const mix = (k: K, x: number, h: number, ahead: number) => { const v = this.c.set(0, 0, 0).addScaledVector(right, x * face).addScaledVector(n, h).addScaledVector(along, ahead); to[k].lerp(v, f.act === 'sit' ? 1 : 1 - keep); };
      if (f.ski) { mix(K.ankleL, -0.04, ANKLE, 0.13 * face); mix(K.ankleR, 0.0, ANKLE, -0.15 * face); }
      mix(K.pelvis, -0.6, 0.15, 0);
      mix(K.neck, -0.7 + 0.02 * breath, 0.63 + 0.015 * breath, 0);
      // Settling in, then pushing off the snow behind with both hands.
      const push = f.act === 'rise' ? Math.sin(Math.PI * clamp(f.phase * 1.6, 0, 1)) : t < 1.2 ? 1 - ease(t / 1.2) : 0;
      mix(K.handL, -0.24 - 0.74 * push, 0.46 - 0.4 * push + (f.startle > 0 ? 0.3 : 0), (0.17 + 0.12 * push) * face);
      mix(K.handR, -0.24 - 0.74 * push, 0.46 - 0.4 * push + (f.startle > 0 ? 0.3 : 0), (-0.17 - 0.12 * push) * face);
      const across = this.c.copy(right).multiplyScalar(face);
      if (f.act === 'sit') { chest.copy(across); gaze.copy(across).addScaledVector(up, -0.35 * Math.exp(-t * 0.5)).addScaledVector(along, 0.5 * Math.sin(t * 0.5 + f.hue * 30)).normalize(); }
      else { chest.lerp(across, seated).normalize(); gaze.lerp(across, seated).normalize(); }
    }
  }

  /** Going down: pitched over the edge, rolling with limbs flung out, then sliding to a halt on one side. */
  private fall(f: Figure, s: number): void {
    const { to, n, along, right } = this;
    const { t } = f;
    const down = ease(t / 0.38);
    const wild = Math.exp(-t * 0.95);
    // Two turns about the length of the body, slowing to a stop face up.
    const spin = 4 * Math.PI * (1 - Math.exp(-t * 1.5)) * s;
    const h = this.a.copy(right).multiplyScalar(-s * 0.8).addScaledVector(along, 0.6).normalize(); // pelvis to head
    const lie = this.b.copy(n).applyAxisAngle(h, spin); // way the front of the body points
    const side = this.c.crossVectors(lie, h); // wearer's right
    const rise = 0.17 + 0.2 * Math.abs(Math.sin(spin)) * wild + 0.1 * wild;
    const trunk = this.up.copy(n).lerp(h, down).normalize();
    to[K.pelvis].set(0, 0, 0).addScaledVector(n, 0.8 * (1 - down) + rise * down);
    to[K.neck].copy(to[K.pelvis]).addScaledVector(trunk, SPINE).addScaledVector(lie, 0.08 * down * Math.sin(t * 8) * wild);
    to[K.chest].copy(lie);
    to[K.gaze].copy(lie).addScaledVector(h, 0.3 * wild * Math.sin(t * 11)).normalize();
    const kick = (o: number) => Math.sin(t * 9 + o) * wild;
    const limb = (k: K, from: V3, out: number, far: number, front: number) => { to[k].copy(from).addScaledVector(h, far).addScaledVector(side, out).addScaledVector(lie, front); const under = to[k].dot(n); if (under < 0.07) to[k].addScaledVector(n, 0.07 - under); };
    if (f.ski) {
      limb(K.ankleL, to[K.pelvis], -0.2 - 0.18 * kick(0), -0.72, 0.12 + 0.35 * kick(1)); limb(K.ankleR, to[K.pelvis], 0.2 + 0.18 * kick(2), -0.7, 0.12 + 0.35 * kick(3));
      to[K.toesL].copy(lie).addScaledVector(side, -0.5 + 0.4 * kick(1)).normalize(); to[K.toesR].copy(lie).addScaledVector(side, 0.5 + 0.4 * kick(3)).normalize();
    } else {
      // Both feet stay on the board, which swings about as one.
      const swing = 0.4 * kick(0);
      const mid = 0.12 + 0.3 * kick(1);
      limb(K.ankleL, to[K.pelvis], -STANCE, -0.68 + swing * 0.3, mid + swing * 0.3); limb(K.ankleR, to[K.pelvis], STANCE, -0.68 - swing * 0.3, mid - swing * 0.3);
      to[K.toesL].copy(lie).addScaledVector(h, -0.25).normalize(); to[K.toesR].copy(to[K.toesL]);
    }
    to[K.deck].copy(h).addScaledVector(lie, 0.25).normalize();
    limb(K.handL, to[K.neck], -0.42 - 0.1 * kick(4), 0.12 + 0.34 * kick(5), 0.1 + 0.3 * kick(6)); limb(K.handR, to[K.neck], 0.42 + 0.1 * kick(7), 0.12 + 0.34 * kick(8), 0.1 + 0.3 * kick(9));
  }

  /** Stand each boot on the snow drawn under it. */
  private ground(f: Figure, height: (x: number, z: number) => number): void {
    if (f.act === 'tumble' || f.act === 'stand' || f.lift > 0.02) return;
    const { to, n } = this;
    const c = Math.cos(f.yaw); const sn = Math.sin(f.yaw);
    const h = [K.ankleL, K.ankleR].map((k) => {
      const v = to[k];
      return clamp(height(f.x + v.x * c - v.z * sn, f.z + v.x * sn + v.z * c) - f.y - (v.y - ANKLE - (n.y - 1) * 0.1), -0.22, 0.3);
    });
    if (f.ski) { to[K.ankleL].y += h[0]; to[K.ankleR].y += h[1]; } else { const m = (h[0] + h[1]) / 2; to[K.ankleL].y += m; to[K.ankleR].y += m; }
    // Legs take up most of it; the hips follow the mean.
    const mean = (h[0] + h[1]) * 0.3;
    for (const k of [K.pelvis, K.neck, K.handL, K.handR]) to[k].y += mean;
  }

  /** Middle joint of a two-bone chain, bending toward `pole`. Pulls `b` in if the chain is too short. */
  private static bend(a: V3, b: V3, l1: number, l2: number, pole: V3, out: V3, d: V3): void {
    d.subVectors(b, a);
    const far = d.length() || 1e-4;
    const l = clamp(far, Math.abs(l1 - l2) + 0.03, (l1 + l2) * 0.995);
    d.multiplyScalar(1 / far);
    if (far > l) b.copy(a).addScaledVector(d, l);
    const k = (l1 * l1 - l2 * l2 + l * l) / (2 * l);
    out.copy(pole).addScaledVector(d, -pole.dot(d));
    if (out.lengthSq() < 1e-6) out.set(d.y, -d.x, 0.01);
    out.normalize().multiplyScalar(Math.sqrt(Math.max(0, l1 * l1 - k * k))).addScaledVector(d, k).add(a);
  }

  private build(f: Figure, p: V3[]): void {
    const { j, toes, bones, base, a, b, c } = this;
    base.makeRotationY(-f.yaw).setPosition(f.x, f.y + f.lift, f.z);
    const chest = a.copy(p[K.chest]).normalize();
    const spine = b.subVectors(p[K.neck], p[K.pelvis]);
    // A back bends but does not stretch.
    const long = spine.length();
    spine.divideScalar(long || 1);
    const fit = clamp(long, SPINE * 0.9, SPINE * 1.03) - long;
    for (const k of [K.neck, K.handL, K.handR]) p[k].addScaledVector(spine, fit);
    const shoulders = this.across.crossVectors(chest, spine).normalize(); // wearer's right
    j.shoulder[0].copy(p[K.neck]).addScaledVector(shoulders, -0.18).addScaledVector(spine, -0.03);
    j.shoulder[1].copy(p[K.neck]).addScaledVector(shoulders, 0.18).addScaledVector(spine, -0.03);
    // Hips turn half way from the feet to the shoulders.
    const hips = this.n.subVectors(p[K.ankleR], p[K.ankleL]).normalize().add(shoulders);
    if (hips.lengthSq() < 0.05) hips.copy(shoulders);
    hips.normalize();
    toes[0].copy(p[K.toesL]).normalize(); toes[1].copy(p[K.toesR]).normalize();
    const pole = this.up;
    for (let i = 0; i < 2; i++) {
      const sign = i ? 1 : -1;
      j.hip[i].copy(p[K.pelvis]).addScaledVector(hips, sign * 0.09);
      j.ankle[i].copy(p[i ? K.ankleR : K.ankleL]);
      j.hand[i].copy(p[i ? K.handR : K.handL]);
      // If a leg cannot reach, the boot stays put and the hip comes down to it.
      Poser.bend(j.ankle[i], j.hip[i], SHIN, THIGH, pole.copy(toes[i]).addScaledVector(chest, 0.35), j.knee[i], this.right);
      Poser.bend(j.shoulder[i], j.hand[i], UPPER, FORE, pole.copy(shoulders).multiplyScalar(sign * 0.6).addScaledVector(spine, -0.75).addScaledVector(chest, -0.35), j.elbow[i], this.right);
    }
    clothe(j, toes, 1, bones);

    /** Rigid part: local x along `x`, y near `y`. */
    const rigid = (bone: number, x: V3, y: V3, at: V3) => {
      const X = this.n.copy(x).normalize(); const Z = this.right.crossVectors(X, y).normalize(); const Y = this.along.crossVectors(Z, X);
      bones[bone].makeBasis(X, Y, Z).setPosition(at);
    };
    // The head sits on the spine but keeps itself more upright than the trunk.
    const neckUp = c.copy(spine).lerp(UP, f.act === 'tumble' ? 0 : 0.55).normalize();
    rigid(RIG.head, p[K.gaze], neckUp, pole.copy(p[K.neck]).addScaledVector(neckUp, 0.2).addScaledVector(p[K.gaze], 0.025));
    const deck = c.copy(p[K.deck]).normalize();
    for (let i = 0; i < 2; i++) {
      const up = f.ski || f.act === 'tumble' || f.act === 'chair' ? pole.subVectors(j.knee[i], j.ankle[i]).normalize().lerp(deck, 0.8).normalize() : deck;
      rigid(RIG.boot + i, toes[i], up, j.ankle[i]);
      // Skis run along the toes, nose at -z; the base lies under the sole.
      const e = bones[RIG.boot + i].elements;
      bones[RIG.ski + i].set(e[8], e[4], -e[0], j.ankle[i].x - e[4] * ANKLE, e[9], e[5], -e[1], j.ankle[i].y - e[5] * ANKLE, e[10], e[6], -e[2], j.ankle[i].z - e[6] * ANKLE, 0, 0, 0, 1);
      // Pole from the hand: trailing behind, swung forward and stood up for the plant.
      const plant = (i ? 1 : -1) === (f.side < 0 ? -1 : 1) ? f.pole : 0;
      const loose = f.act === 'tumble' ? 1 : 0;
      const swing = this.up.copy(p[K.chest]).normalize().multiplyScalar(0.72 * (1 - plant) - 0.15 * plant).addScaledVector(UP, 0.85 - 0.5 * loose).addScaledVector(shoulders, (i ? -1 : 1) * 0.12).normalize();
      const Z = this.right.crossVectors(p[K.chest], swing).normalize(); const X = this.n.crossVectors(swing, Z);
      bones[RIG.pole + i].makeBasis(X, swing, Z).setPosition(j.hand[i]);
    }
    // Board under both boots, nose toward the leading foot.
    if (!f.ski) {
      const lead = f.side < 0 ? 1 : 0;
      const nose = this.up.subVectors(j.ankle[lead], j.ankle[1 - lead]).normalize();
      const X = this.n.crossVectors(nose, deck).normalize(); const Y = this.along.crossVectors(X, nose);
      const mid = this.right.addVectors(j.ankle[0], j.ankle[1]).multiplyScalar(0.5).addScaledVector(Y, -ANKLE);
      bones[RIG.board].makeBasis(X, Y, nose.negate()).setPosition(mid);
    }
    for (const bone of bones) bone.premultiply(base);
  }

  /** Loose things lag behind the chest: a damped spring pulled by its acceleration. */
  private swing(f: Figure, mem: Memory, dt: number, out: V3): void {
    const e = this.bones[2].elements; // chest
    const step = Math.min(dt, 0.05);
    const at = this.a.set(e[12], e[13], e[14]);
    const vel = this.b.subVectors(at, mem.last).multiplyScalar(1 / dt);
    if (mem.last.distanceToSquared(at) > 4) vel.copy(mem.vel);
    const pull = this.c.subVectors(vel, mem.vel).multiplyScalar(-0.55 / dt).clampLength(0, 14);
    mem.last.copy(at); mem.vel.copy(vel);
    mem.swingVel.addScaledVector(pull, step).addScaledVector(mem.swing, -170 * step).multiplyScalar(Math.exp(-9 * step));
    mem.swing.addScaledVector(mem.swingVel, step).clampLength(0, 0.055);
    // Into the wearer's own directions: front, up, right.
    out.set(mem.swing.x * e[0] + mem.swing.y * e[1] + mem.swing.z * e[2], (mem.swing.x * e[4] + mem.swing.y * e[5] + mem.swing.z * e[6]) * 0.6, mem.swing.x * e[8] + mem.swing.y * e[9] + mem.swing.z * e[10]);
  }
}
