import * as THREE from 'three/webgpu';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { RiderControlFrame, Stance } from '../input/types.ts';
import { RISE_TIME, type Binding, type RiderState } from '../physics/CarvingPhysics.ts';
import { athletic, bend, elbowPole, withinReach } from './armIk.ts';
import { fuse } from './bake.ts';
import { B, BONES, bindingShape, bootShape, clothe, fabricBump, gloveShape, headShapes, outfit, panels, REST_INVERSE } from './body.ts';
import type { ModelRegistry } from '../assets/ModelRegistry.ts';
import { DEFAULT_BOARD_CONFIG, type BoardConfig } from '../board/config.ts';
import { DECK_THICK, mounts } from '../board/deck.ts';
import { fabricNormal } from './fabric.ts';
import { Deck, gearMaterials, meshes } from './gear.ts';
import { J, JOINTS, Ragdoll, Spring } from './bodyPhysics.ts';

const V = THREE.Vector3;
type V3 = THREE.Vector3;
const RAD = Math.PI / 180;
const THIGH = 0.45;
const SHIN = 0.45;
const UPPER_ARM = 0.29;
const FOREARM = 0.27;
/** The models look along -z, the rider's own parts along +x. */
const AHEAD = -Math.PI / 2;
const UP = new V(0, 1, 0);
/** Shape of a mesh that only carries others. */
const nothing = () => new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(9), 3)).setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(9), 3)).setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(9), 3));
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const smooth = (t: number) => { const k = clamp(t, 0, 1); return k * k * (3 - 2 * k); };

/** Where a real hand is, in the world. `turn` is the controller's grip: -z ahead, +y up. */
export interface HandAt { at: V3; turn: THREE.Quaternion }
/** Glove axes in the grip's: fingers ahead and the palm facing inward. */
const GRIP = { left: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new V(1, 0, 0), new V(0, 0, -1), new V(0, 1, 0))), right: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new V(-1, 0, 0), new V(0, 0, -1), new V(0, -1, 0))) };

/**
 * Rider drawn from thirteen joints. While riding, the joints are posed from the control frame through
 * springs, so hips absorb, the spine bends and the arms trail and counterbalance. In a fall the same
 * joints are handed to a ragdoll, then blended back as the rider stands up.
 */
export class Avatar {
  readonly root = new THREE.Group();
  private readonly board: THREE.Mesh;
  private readonly boots: THREE.Mesh[] = [];
  private readonly bindings: THREE.Mesh[] = [];
  /** Half the distance between the feet, and how each stands on the board. */
  private half = 0.27;
  private config: BoardConfig = DEFAULT_BOARD_CONFIG;
  private deck: Deck | null = null;
  /** Named places where gear hangs, so that other models can be put there. */
  readonly sockets: Record<'headSocket' | 'spineBackSocket' | 'leftWristSocket' | 'boardRoot' | 'bindingFrontSocket' | 'bindingRearSocket' | 'handSocketL' | 'handSocketR', THREE.Object3D>;
  private readonly hands: THREE.Mesh[] = [];
  private readonly cuffs: THREE.Mesh[] = [];
  private readonly chest = new THREE.Group();
  private readonly head = new THREE.Group();
  /** Bones carry their world matrices directly; the joints below decide where each one goes. */
  private readonly bones = Array.from({ length: BONES }, () => new THREE.Bone());
  private readonly matrices = this.bones.map((b) => b.matrixWorld);
  private readonly jacket: THREE.SkinnedMesh;
  /** Jacket without collar and hood, seen by its wearer. */
  private readonly torso: THREE.SkinnedMesh;
  /** Draws nothing but still throws a shadow: what sits too close to the wearer's own eyes. */
  private readonly lined = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.72, sheen: 1, sheenRoughness: 0.72, sheenColor: '#5a3a30', side: THREE.DoubleSide });
  private readonly unseen = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
  private readonly worn = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
  private firstPerson = false;
  private readonly mat = {
    jacket: new THREE.MeshPhysicalNodeMaterial({ roughness: 0.72, sheen: 1, sheenRoughness: 0.72, sheenColor: '#5a3a30' }),
    pants: new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.82, sheen: 1, sheenRoughness: 0.72, sheenColor: '#3a4450' }),
    boot: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 }),
    glove: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.65 }),
    helmet: new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.42, clearcoat: 0.6, clearcoatRoughness: 0.15 }),
    face: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }),
    dark: new THREE.MeshStandardMaterial({ color: '#15181d', roughness: 0.55 }),
    lens: new THREE.MeshPhysicalMaterial({ color: '#c0561c', roughness: 0.08, metalness: 0.92, clearcoat: 1, clearcoatRoughness: 0.03 }),
    board: new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.34, clearcoat: 0.8, clearcoatRoughness: 0.08 }),
    pack: new THREE.MeshPhysicalMaterial({ color: '#263238', roughness: 0.8, sheen: 1, sheenRoughness: 0.72, sheenColor: '#39444a' }),
    accent: new THREE.MeshStandardMaterial({ color: '#14766f', roughness: 0.6 }),
  };

  private readonly joints = Array.from({ length: JOINTS }, () => new V());
  private readonly flat = new Float64Array(JOINTS * 3);
  private readonly ragdoll = new Ragdoll();
  private falling = false;
  /** With one foot out, the board follows the front foot and the back boot points its own way. */
  private boardAt: V3 | null = null;
  private readonly rearQ = new THREE.Quaternion();
  private binding: Binding = 'strapped';
  /** Leftover difference from the last pose, so sitting down, standing up and strapping in never snap. */
  private readonly carry = Array.from({ length: JOINTS }, () => new V());
  private readonly origin = new V();
  private readonly turned = new THREE.Quaternion();
  private settle = 0;
  private readonly boardQ = new THREE.Quaternion();
  private readonly headQ = new THREE.Quaternion();

  // Body segments, each with its own weight and looseness.
  private readonly s = {
    lean: new Spring(0, 2.6, 0.72), height: new Spring(0.75, 2.5, 0.5), fore: new Spring(0, 2.2, 0.7),
    chestLean: new Spring(0, 1.9, 0.55), fold: new Spring(0.3, 2.1, 0.6), twist: new Spring(0, 2.0, 0.6),
    headYaw: new Spring(0, 2.4, 0.8), headTilt: new Spring(0, 1.8, 0.7), headPitch: new Spring(0, 5, 0.9),
    arm: [0, 1].map(() => ({ out: new Spring(0.36, 1.6, 0.42), lift: new Spring(-0.22, 1.7, 0.4), front: new Spring(0.16, 1.5, 0.45) })),
  };
  private lateral = 0;
  /** How much the pose follows the tracked body, and each arm's smoothed directions (upper xyz, fore xyz). */
  private mirror = 0;
  private readonly mirrored = [0, 1].map(() => ({ weight: 0, v: [0, -0.8, 0.4, 0.4, -0.5, 0.5] }));
  private time = 0;

  constructor() {
    const fabric = fabricBump();
    for (const m of [this.mat.jacket, this.mat.pants, this.mat.pack]) { m.bumpMap = fabric; m.bumpScale = 1.3; }
    this.mat.jacket.colorNode = panels();
    this.lined.bumpMap = fabric; this.lined.bumpScale = 1.3;
    this.board = new THREE.Mesh(boardGeometry(), this.mat.board);
    this.root.add(this.board);
    const clothes = outfit();
    const skeleton = new THREE.Skeleton(this.bones, REST_INVERSE);
    const wear = (g: THREE.BufferGeometry, m: THREE.Material) => {
      const mesh = new THREE.SkinnedMesh(g, m);
      mesh.bind(skeleton, new THREE.Matrix4());
      this.root.add(mesh);
      return mesh;
    };
    this.jacket = wear(clothes.jacket, this.mat.jacket);
    // Lined, so that looking down the open collar shows cloth and not the trousers.
    this.lined.colorNode = panels(true);
    this.torso = wear(clothes.torso, this.lined);
    this.torso.visible = false;
    wear(clothes.pants, this.mat.pants);
    const dark = '#15181d'; const accent = '#14766f';
    const bootGeo = bootShape();
    // Bindings belong to the board: they stay on it when a boot comes out.
    const bindingGeo = bindingShape();
    const gloveGeo = gloveShape();
    this.mat.boot.side = THREE.DoubleSide;
    for (let i = 0; i < 2; i++) {
      const boot = new THREE.Mesh(bootGeo, this.mat.boot);
      this.boots.push(boot);
      const hand = new THREE.Mesh(gloveGeo.hand, this.mat.glove);
      const cuff = new THREE.Mesh(gloveGeo.cuff, this.mat.glove);
      this.cuffs.push(cuff);
      this.hands.push(hand);
      const binding = new THREE.Mesh(bindingGeo, this.mat.boot);
      this.bindings.push(binding);
      this.root.add(boot, hand, cuff, binding);
    }
    this.mat.accent.side = this.mat.dark.side = THREE.DoubleSide;
    // A pack and its straps make shoulder twist easy to read from behind.
    const strap = (z: number) => new THREE.TorusGeometry(0.158, 0.014, 6, 24, Math.PI * 1.15).rotateZ(-0.35).scale(1, 1.18, 2).translate(-0.004, 0.0, z);
    this.straps = new THREE.Mesh(mergeGeometries([strap(-0.098), strap(0.098)]), this.mat.pack);
    this.chest.add(this.straps, new THREE.Mesh(new RoundedBoxGeometry(0.13, 0.36, 0.25, 4, 0.05).translate(-0.2, -0.03, 0), this.mat.pack));
    const tag = (z: number) => ({ geometry: new RoundedBoxGeometry(0.02, 0.026, 0.1, 2, 0.006).translate(-0.262, z * 1.6 - 0.05, 0), color: dark });
    this.chest.add(new THREE.Mesh(fuse([{ geometry: new RoundedBoxGeometry(0.05, 0.16, 0.19, 3, 0.022).translate(-0.262, -0.08, 0), color: accent }, tag(-0.075), tag(0.075)]), this.mat.boot));
    const h = headShapes();
    this.head.add(new THREE.Mesh(h.helmet, this.mat.helmet), new THREE.Mesh(h.face, this.mat.face), new THREE.Mesh(h.frame, this.mat.dark), new THREE.Mesh(h.lens, this.mat.lens));
    this.head.add(new THREE.Mesh(h.strap, this.mat.accent));
    this.root.add(this.chest, this.head);
    this.sockets = { headSocket: this.head, spineBackSocket: this.chest, leftWristSocket: this.cuffs[0], boardRoot: this.board, bindingFrontSocket: this.bindings[0], bindingRearSocket: this.bindings[1], handSocketL: this.hands[0], handSocketR: this.hands[1] };
    this.root.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      o.castShadow = o !== this.torso;
      o.frustumCulled = false;
    });
  }

  /** Rotation whose local y follows `up` and local z follows `across` as closely as possible. */
  private static frame(up: V3, across: V3): THREE.Quaternion {
    const y = up.clone().normalize();
    const z = across.clone().addScaledVector(y, -across.dot(y)).normalize();
    const x = new V().crossVectors(y, z);
    return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
  }

  update(s: RiderState, c: RiderControlFrame, stance: Stance, waistFold: number, y: number, dt: number, heightAt: (x: number, z: number) => number): void {
    this.time += dt;
    const toe = stance === 'regular' ? 1 : -1;
    const loose = s.binding !== 'strapped' && !s.fall;
    const posed = this.pose(loose ? { ...s, kneeFlex: s.binding === 'ratchet' ? 1 : s.binding === 'skate' ? 0.3 + 0.35 * Math.max(0, 1 - s.act * 2) : s.kneeFlex } : s,
      loose && s.binding !== 'ratchet' ? { ...c, shoulderTwist: c.shoulderTwist - 34 * toe } : c, toe, waistFold, y, dt);
    this.boardAt = null;
    if (loose) this.loosen(posed, s, toe, y);
    this.blend(posed, s, y, dt);
    const { fall } = s;
    if (!fall) {
      this.falling = false;
      this.joints.forEach((j, i) => j.copy(posed.joints[i]));
      this.boardQ.copy(posed.board);
      this.headQ.copy(posed.head);
    } else {
      if (!this.falling) {
        this.falling = true;
        this.launch(s, fall.side, fall.kind === 'nose' || fall.kind === 'edge-catch');
      }
      this.ragdoll.step(dt, heightAt, s);
      const rise = fall.phase === 'rising' ? smooth(fall.t / RISE_TIME) : 0;
      this.joints.forEach((j, i) => {
        j.fromArray(this.ragdoll.p, i * 3).lerp(posed.joints[i], rise);
      });
      // The board hangs off the feet: long axis between the ankles, deck facing the knees.
      const nose = this.joints[J.ankle0].clone().sub(this.joints[J.ankle1]);
      const legs = this.joints[J.knee0].clone().add(this.joints[J.knee1]).sub(this.joints[J.ankle0]).sub(this.joints[J.ankle1]);
      const loose = Avatar.frame(legs, nose.negate());
      this.boardQ.slerp(loose, 1 - Math.exp(-dt / 0.05));
      const target = rise > 0 ? loose.slerp(posed.board, rise) : this.boardQ;
      this.boardQ.copy(target);
      const j = this.joints;
      const headUp = j[J.head].clone().multiplyScalar(2).sub(j[J.shoulder0]).sub(j[J.shoulder1]);
      const tumble = Avatar.frame(headUp, j[J.shoulder1].clone().sub(j[J.shoulder0]).multiplyScalar(toe));
      this.headQ.copy(tumble.slerp(posed.head, rise));
    }
    this.draw(toe);
  }

  /** Carry the old pose into the new one for a moment whenever the feet change. */
  private blend(posed: { joints: V3[]; board: THREE.Quaternion }, s: RiderState, y: number, dt: number): void {
    const here = new V(s.x, y, s.z);
    if (s.binding !== this.binding && !s.fall) {
      this.binding = s.binding;
      // Only when still in the same place; after a cut there is nothing to blend from.
      this.settle = here.distanceTo(this.origin) < 1.5 ? 1 : 0;
      posed.joints.forEach((j, i) => this.carry[i].copy(this.joints[i]).sub(this.origin).sub(j).add(here));
      this.turned.copy(this.boardQ);
    }
    this.origin.copy(here);
    this.settle = Math.max(0, this.settle - dt / 0.45);
    if (this.settle === 0) return;
    const k = smooth(this.settle);
    posed.joints.forEach((j, i) => j.addScaledVector(this.carry[i], k));
    posed.board.slerp(this.turned, k);
  }

  /** Boot frame with its toes toward `toes`. */
  private static boot(toes: V3, up: V3): THREE.Quaternion { return Avatar.frame(up, new V().crossVectors(toes, up)); }

  /** Everything the rider does with the back foot out of its binding. */
  private loosen(posed: { joints: V3[]; board: THREE.Quaternion; head: THREE.Quaternion }, s: RiderState, toe: number, y: number): void {
    const j = posed.joints;
    if (s.binding === 'seated') { this.sit(posed, s, toe, y); return; }
    const right = new V(s.rx, s.ry, s.rz);
    const up = new V(s.nx, s.ny, s.nz);
    const nose = new V(s.fx, s.fy, s.fz);
    const at = (x: number, h: number, f: number) => new V(s.x, y, s.z).addScaledVector(right, x).addScaledVector(up, h).addScaledVector(nose, f);
    const front = j[J.ankle0].clone();
    this.boardAt = front.clone().addScaledVector(nose, -this.half);
    let toes = nose.clone().multiplyScalar(0.85).addScaledVector(right, toe * 0.5).normalize();
    if (s.binding === 'skate') {
      // Plant beside the front foot, drive back, then swing through clear of the snow.
      const t = s.act;
      const push = smooth(t / 0.42);
      const swing = smooth((t - 0.42) / 0.58);
      const f = 0.12 - 0.62 * push + 0.62 * swing;
      const lift = 0.2 * Math.sin(Math.PI * clamp((t - 0.42) / 0.58, 0, 1));
      j[J.ankle1].copy(at(toe * 0.27, 0.19 + lift, f - 0.05));
    } else if (s.binding === 'one-foot') {
      j[J.ankle1].copy(front).addScaledVector(nose, -0.2);
    } else {
      // Heel into the binding, then both hands work the ratchets.
      const set = smooth(s.act / 0.22);
      j[J.ankle1].lerp(at(toe * 0.26, 0.19, -0.2), 1 - set);
      const pump = Math.sin(s.act * 46) * 0.05 * smooth((s.act - 0.25) / 0.1);
      const reach = smooth((s.act - 0.1) / 0.2) * (1 - smooth((s.act - 0.88) / 0.12));
      const strap = j[J.ankle1].clone().addScaledVector(right, toe * 0.12).addScaledVector(up, 0.06 + pump);
      [J.hand0, J.hand1].forEach((h, i) => {
        j[h].lerp(strap.clone().addScaledVector(nose, i ? -0.09 : 0.09), reach);
        // Bend down far enough to get there.
        const sh = j[i ? J.shoulder1 : J.shoulder0];
        const over = j[h].distanceTo(sh) - (UPPER_ARM + FOREARM) * 0.97;
        if (over > 0) {
          const d = j[h].clone().sub(sh).normalize().multiplyScalar(over);
          for (const k of [J.shoulder0, J.shoulder1, J.head]) j[k].addScaledVector(d, k === J.head ? 0.45 : 0.5);
          if (j[h].distanceTo(sh) > (UPPER_ARM + FOREARM) * 0.97) j[h].copy(sh).addScaledVector(j[h].clone().sub(sh).normalize(), (UPPER_ARM + FOREARM) * 0.97);
        }
        j[i ? J.elbow1 : J.elbow0].copy(bend(sh, j[h], UPPER_ARM, FOREARM, nose.clone().multiplyScalar(i ? -1 : 1).addScaledVector(up, 0.3)));
      });
      toes = toes.lerp(new V().copy(right).multiplyScalar(toe), set).normalize();
      if (set >= 1) this.boardAt = null;
    }
    const pole = nose.clone().multiplyScalar(0.7).addScaledVector(right, toe * 0.8).addScaledVector(up, 0.2);
    const reach = (THIGH + SHIN) * 0.985;
    if (j[J.ankle1].distanceTo(j[J.hip1]) > reach) j[J.ankle1].copy(j[J.hip1]).addScaledVector(j[J.ankle1].clone().sub(j[J.hip1]).normalize(), reach);
    j[J.knee1].copy(bend(j[J.ankle1], j[J.hip1], SHIN, THIGH, pole));
    this.rearQ.copy(Avatar.boot(toes, up));
  }

  /** On the chair: facing up the line, board hanging off the front foot, hands on the bar once it is down. */
  private sit(posed: { joints: V3[]; board: THREE.Quaternion; head: THREE.Quaternion }, s: RiderState, toe: number, y: number): void {
    const j = posed.joints;
    const f = new V(Math.sin(s.yaw), 0, -Math.cos(s.yaw));
    const r = new V(Math.cos(s.yaw), 0, Math.sin(s.yaw));
    const at = (x: number, h: number, z: number) => new V(s.x, y, s.z).addScaledVector(r, x).addScaledVector(UP, h).addScaledVector(f, z);
    const sway = Math.sin(this.time * 1.7) * 0.025;
    // The front foot is the rider's left in a regular stance, so it hangs on that side of the chair.
    const lead = -toe;
    const look = this.s.headYaw.x * 0.9;
    j[J.hip0].copy(at(lead * 0.1, 0.13, 0.02)); j[J.hip1].copy(at(-lead * 0.1, 0.13, 0.02));
    j[J.ankle0].copy(at(lead * 0.13, -0.3, 0.5 + sway)); j[J.ankle1].copy(at(-lead * 0.13, -0.31, 0.47 - sway));
    j[J.knee0].copy(bend(j[J.ankle0], j[J.hip0], SHIN, THIGH, f)); j[J.knee1].copy(bend(j[J.ankle1], j[J.hip1], SHIN, THIGH, f));
    j[J.shoulder0].copy(at(lead * 0.19, 0.62, 0.02)); j[J.shoulder1].copy(at(-lead * 0.19, 0.62, 0.02));
    j[J.head].copy(at(0, 0.88, 0.06));
    const bar = smooth(s.act);
    [J.hand0, J.hand1].forEach((h, i) => {
      const side = i ? -lead : lead;
      j[h].copy(at(side * (0.24 + 0.1 * (1 - bar)), 0.4 - 0.18 * (1 - bar), 0.5 * bar + 0.22 * (1 - bar)));
      const sh = j[i ? J.shoulder1 : J.shoulder0];
      j[i ? J.elbow1 : J.elbow0].copy(bend(sh, j[h], UPPER_ARM, FOREARM, r.clone().multiplyScalar(side).addScaledVector(UP, -0.8)));
    });
    const nose = f.clone().multiplyScalar(0.82).addScaledVector(r, lead * 0.5).addScaledVector(UP, 0.12).normalize();
    const deck = UP.clone().addScaledVector(nose, -UP.dot(nose)).normalize();
    posed.board.copy(Avatar.frame(deck, nose.clone().negate()));
    this.boardAt = j[J.ankle0].clone().addScaledVector(nose, -this.half);
    this.rearQ.copy(Avatar.boot(f, UP));
    const gaze = f.clone().multiplyScalar(Math.cos(look)).addScaledVector(r, Math.sin(look)).addScaledVector(UP, -0.15);
    posed.head.copy(Avatar.frame(UP, new V().crossVectors(gaze, UP)));
  }

  /** Feet stop with the board while the body keeps its momentum: that difference is what throws the rider. */
  private launch(s: RiderState, side: number, slam: boolean): void {
    this.joints.forEach((j, i) => j.toArray(this.flat, i * 3));
    const speed = Math.min(12, s.speed);
    const k = s.speed > 0.1 ? speed / s.speed : 0;
    this.ragdoll.start(this.flat, (i) => {
      const feet = i === J.ankle0 || i === J.ankle1;
      const top = i >= J.shoulder0 ? 1 : i >= J.hip0 ? 0.6 : 0.2;
      const carry = feet ? (slam ? 0.35 : 1.05) : 1 + (slam ? 0.25 * top : 0);
      const tip = (slam ? 1.1 : 2.1) * top * side;
      const drop = slam ? 0.5 * top : -1.1 * top;
      const fling = i >= J.elbow0 ? 1.4 : 0;
      return [
        s.vx * k * carry + s.rx * tip,
        s.vy * k * carry + s.ry * tip + drop + fling,
        s.vz * k * carry + s.rz * tip,
      ];
    });
  }

  private pose(s: RiderState, c: RiderControlFrame, toe: number, waistFold: number, y: number, dt: number): { joints: V3[]; board: THREE.Quaternion; head: THREE.Quaternion } {
    const sp = this.s;
    const body = c.body;
    const ease = (tau: number) => 1 - Math.exp(-dt / tau);
    this.mirror += ((body ? 1 : 0) - this.mirror) * ease(0.15);
    const mirror = this.mirror;
    for (const k of [sp.chestLean, sp.fold, sp.twist, sp.headYaw, sp.headTilt]) k.tight = mirror;
    sp.height.tight = sp.lean.tight = mirror * 0.6;
    const right = new V(s.rx, s.ry, s.rz);
    const normal = new V(s.nx, s.ny, s.nz);
    const nose = new V(s.fx, s.fy, s.fz);
    const at = (x: number, h: number, f: number) => new V(s.x, y, s.z).addScaledVector(right, x).addScaledVector(normal, h).addScaledVector(nose, f);
    const dirOf = (x: number, h: number, f: number) => new V().addScaledVector(right, x).addScaledVector(normal, h).addScaledVector(nose, f);

    const roll = s.edgeAngle * toe * RAD; // positive leans right
    const edge = Math.min(1, Math.abs(s.edgeAngle) / 60);
    const heel = s.edgeAngle < 0;
    // Jerk in the turn force throws the loose segments around.
    const jerk = dt > 0 ? clamp((s.lateralAccel - this.lateral) / dt, -90, 90) : 0;
    this.lateral = s.lateralAccel;
    const load = clamp(s.gForce - 1, -0.6, 1.6);
    const wobble = (hz: number, phase: number) => Math.sin(this.time * hz * 6.283 + phase);
    const tremor = s.chatter * wobble(13, 0) * 0.02;
    const panic = smooth((Math.abs(s.balance) - 0.35) / 0.6);

    // Hips: inside the turn, sinking under load, floating up when unweighted.
    // Legs follow the line to the edge plus part of the angulation; the torso gives the rest of it back.
    const inclined = s.inclination * toe * RAD;
    const angled = s.angulation * toe * RAD;
    const lean = sp.lean.step(inclined * 0.84 + angled * 0.55 + toe * RAD * (body?.legLean ?? 0) * 0.8 * (1 - Math.min(1, Math.abs(s.edgeAngle) / 40)), dt, -jerk * 0.05) + s.balance * toe * 0.16;
    const bounce = (s.normalLoad / 9.81 - 1) * -0.1;
    const height = clamp(sp.height.step(0.86 - 0.42 * s.kneeFlex - 0.07 * load + 0.05 * s.unweight + bounce, dt) + 0.008 * wobble(0.45, 0) + tremor - clamp(s.compression, -0.12, 0.34), 0.3, 0.96);
    const fore = sp.fore.step(s.foreAft * 0.17, dt);
    const sit = heel ? edge : 0;
    const crouch = clamp((0.86 - height) / 0.42, 0, 1);
    const hipX = Math.sin(lean) * height - toe * (0.04 + 0.12 * sit + 0.13 * crouch) * Math.cos(lean);
    const hipY = Math.cos(lean) * height + 0.12;

    // Board on edge, pivoting on whichever edge is in the snow.
    const pivot = Math.sign(roll) * 0.125;
    const deck = (x: number, h: number) => [pivot + (x - pivot) * Math.cos(roll) + h * Math.sin(roll), (pivot - x) * Math.sin(roll) + h * Math.cos(roll)] as const;
    const boardUp = dirOf(Math.sin(roll), Math.cos(roll), 0);
    const board = Avatar.frame(boardUp, nose.clone().negate());

    const [ax, ay] = deck(0, 0.2);
    const ankles = [this.half, -this.half].map((f) => at(ax, ay, f));
    // Hips open toward the nose a little and roll with the pressure between the feet.
    const hipTurn = 0.22 * toe - clamp(s.yawRate * 0.05, -0.12, 0.12);
    const pelvis = at(hipX, hipY, fore);
    const across = dirOf(-Math.sin(hipTurn), fore * 0.35, Math.cos(hipTurn)).normalize();
    // Keep the pelvis in reach of both feet.
    const reachMax = (THIGH + SHIN) * 0.985;
    for (let n = 0; n < 2; n++) {
      ankles.forEach((a, i) => {
        const socket = pelvis.clone().addScaledVector(across, i ? -0.1 : 0.1);
        const d = a.clone().sub(socket);
        const over = d.length() - reachMax;
        if (over > 0) pelvis.addScaledVector(d.normalize(), over);
      });
    }
    const hips = [0.1, -0.1].map((o) => pelvis.clone().addScaledVector(across, o));
    // Knees push over the toes, drive into the new edge, and splay with a duck stance.
    const knees = ankles.map((a, i) => bend(a, hips[i], SHIN, THIGH,
      dirOf(toe * Math.cos(roll), 0.22 - Math.sin(roll) * toe * 0.5, (i ? -0.42 : 0.5) + 0.25 * clamp(s.foreAft, -1, 1))));

    // Spine: angulates back over the board, folds toward the toes, and leads into the turn.
    const upright = sp.chestLean.step(inclined * 0.5 - angled * 0.7 + (body ? toe * RAD * clamp(body.torsoLean - body.legLean * 0.5, -45, 60) : 0), dt, -jerk * 0.09);
    const fold = sp.fold.step(0.14 + 0.42 * crouch + (0.16 * sit + waistFold * RAD) * (1 - mirror) + 0.08 * Math.max(0, load) - 0.2 * Math.max(0, -s.balance), dt);
    const twist = sp.twist.step(-c.shoulderTwist * RAD - clamp(s.yawRate * 0.13, -0.3, 0.3) * (1 - mirror * 0.8), dt);
    const tiltLow = upright + toe * fold * 0.55;
    const tiltHigh = upright * 0.8 + toe * fold * 1.25;
    const spineMid = pelvis.clone().add(dirOf(Math.sin(tiltLow) * 0.24, Math.cos(tiltLow) * 0.24, fore * 0.1));
    const collar = spineMid.clone().add(dirOf(Math.sin(tiltHigh) * 0.27, Math.cos(tiltHigh) * 0.27, fore * 0.2));
    // Shoulder line runs along the board, opened to the nose; twist is seen from above.
    const open = 0.3 * toe;
    const yaw = open + twist;
    const shoulderDir = dirOf(-Math.sin(yaw) * Math.cos(tiltHigh), Math.sin(yaw) * Math.sin(tiltHigh) - 0.05 * wobble(0.45, 1) + 0.25 * fore, Math.cos(yaw)).normalize();
    const shoulders = [0.19, -0.19].map((o) => collar.clone().addScaledVector(shoulderDir, o));

    // Arms: loose, wide, and always counterbalancing. The inside hand hunts for the snow.
    const chestUp = collar.clone().sub(spineMid).normalize();
    const chestOut = new V().crossVectors(shoulderDir, chestUp).multiplyScalar(toe);
    const hands: V3[] = [];
    // The tracked arms live in the torso's frame, so they lean, twist and tumble with it.
    const armToe = right.clone().multiplyScalar(toe);
    armToe.addScaledVector(chestUp, -armToe.dot(chestUp)).normalize();
    const armNose = nose.clone();
    armNose.addScaledVector(chestUp, -armNose.dot(chestUp)).addScaledVector(armToe, -armNose.dot(armToe)).normalize();
    const elbows = shoulders.map((sh, i) => {
      const end = i ? -1 : 1;
      const arm = sp.arm[i];
      const mill = panic * 0.34;
      const w = this.time * 11 + i * 2.4;
      const out = arm.out.step(0.33 + 0.12 * edge + 0.08 * clamp(s.speed / 14, 0, 1) + mill * Math.cos(w), dt, -Math.abs(jerk) * 0.02);
      const lift = arm.lift.step(-0.3 + 0.2 * edge + 0.13 * s.unweight - 0.1 * load + (i ? 0.05 : 0) + panic * 0.3 + mill * Math.sin(w), dt, (s.normalLoad - 9.81) * -0.8);
      const front = arm.front.step(0.17 + 0.08 * crouch - 0.1 * toe * lean * (heel ? -1 : 1) + mill * 0.4 * Math.sin(w * 0.9), dt, jerk * 0.12 * toe);
      const outward = shoulderDir.clone().multiplyScalar(end);
      const hand = sh.clone().addScaledVector(outward, out).addScaledVector(normal, lift).addScaledVector(chestOut, front)
        .addScaledVector(right, -lean * 0.12);
      const d = hand.clone().sub(sh);
      // Relaxed arms keep 45 degrees of bend at the elbow; tracked ones do what the rider's own do.
      const max = 0.517 + 0.026 * this.mirrored[i].weight;
      if (d.length() > max) hand.copy(sh).addScaledVector(d.normalize(), max);
      // Never let a hand sink into the snow on a deep carve.
      const real = this.mirrored[i];
      const seen = body?.arms[i];
      real.weight += ((seen?.weight ?? 0) - real.weight) * ease(0.12);
      if (seen) [...seen.upper, ...seen.fore].forEach((v, k) => { real.v[k] += (v - real.v[k]) * ease(0.028); });
      const reach = (o: number, len: number) => {
        const v = new V().addScaledVector(armToe, real.v[o]).addScaledVector(chestUp, real.v[o + 1]).addScaledVector(armNose, real.v[o + 2]);
        return v.normalize().multiplyScalar(len);
      };
      // A camera sees arms as straighter and higher than they are. Only a rider fighting for balance flings them out.
      const [upper, fore] = athletic(reach(0, 1), reach(3, 1), outward, chestUp, chestOut, 1 - panic);
      const realElbow = sh.clone().addScaledVector(upper, UPPER_ARM);
      const realHand = realElbow.clone().addScaledVector(fore, FOREARM);
      hand.lerp(realHand, real.weight);
      const clearance = hand.clone().sub(at(0, 0, 0)).dot(normal);
      if (clearance < 0.07) hand.addScaledVector(normal, 0.07 - clearance);
      hands.push(hand);
      const pole = realElbow.sub(sh).multiplyScalar(real.weight * 4);
      return bend(sh, hand, UPPER_ARM, FOREARM, pole.addScaledVector(outward, 0.5 * (1 - real.weight)).addScaledVector(normal, -0.8 * (1 - real.weight)).addScaledVector(chestOut, -0.45 * (1 - real.weight)));
    });

    // Eyes lead: the head turns toward where the turn is going and stays level with the horizon.
    const look = sp.headYaw.step(body ? toe * RAD * clamp(body.headYaw, -85, 85) : clamp(s.yawRate * 0.42, -0.75, 0.75), dt);
    const tilt = sp.headTilt.step(lean * 0.3 * (1 - mirror * 0.5) + (body ? toe * RAD * clamp(body.headTilt, -45, 45) : 0), dt, -jerk * 0.05);
    const gaze = nose.clone().multiplyScalar(Math.cos(look)).addScaledVector(right, Math.sin(look)).addScaledVector(normal, -0.08 + Math.sin(sp.headPitch.step(body ? RAD * clamp(body.headPitch, -50, 45) : 0, dt)));
    const headUp = dirOf(Math.sin(tilt), Math.cos(tilt), 0.1);
    const head = Avatar.frame(headUp, new V().crossVectors(gaze, headUp));
    const headPos = collar.clone().addScaledVector(chestUp, 0.16).addScaledVector(headUp.normalize(), 0.1).addScaledVector(nose, 0.03);
    return { joints: [...ankles, ...knees, ...hips, ...shoulders, headPos, ...elbows, ...hands], board, head };
  }

  /**
   * Take the arms to the wearer's own hands: lead then trail, null to leave an arm to its own balance.
   */
  holdHands(hands: readonly [HandAt | null, HandAt | null], dt: number): void {
    const j = this.joints;
    const free = !this.falling && this.binding !== 'ratchet';
    const collar = j[J.shoulder0].clone().add(j[J.shoulder1]).multiplyScalar(0.5);
    const up = collar.clone().sub(j[J.hip0].clone().add(j[J.hip1]).multiplyScalar(0.5)).normalize();
    const across = j[J.shoulder0].clone().sub(j[J.shoulder1]).normalize();
    let any = false;
    hands.forEach((h, i) => {
      const g = this.held[i];
      g.weight = clamp(g.weight + (h && free ? dt : -dt) / 0.25, 0, 1);
      if (h) { g.at.copy(h.at); g.turn.copy(h.turn).multiply(i === (this.toe > 0 ? 0 : 1) ? GRIP.left : GRIP.right); g.right = i !== (this.toe > 0 ? 0 : 1); }
      if (g.weight === 0) return;
      any = true;
      const k = smooth(g.weight);
      const sh = j[J.shoulder0 + i];
      // The sleeve ends a little behind the palm.
      const wrist = g.at.clone().addScaledVector(new V(0, 1, 0).applyQuaternion(g.turn), -0.03);
      const reach = withinReach(sh, wrist, UPPER_ARM + FOREARM);
      const hand = j[J.hand0 + i].lerp(reach, k);
      const outward = across.clone().multiplyScalar(i ? -1 : 1);
      const pole = elbowPole(up, outward, this.facing);
      const before = j[J.elbow0 + i].clone().sub(sh).normalize();
      j[J.elbow0 + i].copy(bend(sh, hand, UPPER_ARM, FOREARM, before.lerp(pole, k)));
    });
    if (any) this.draw(this.toe);
  }
  /** The left forearm where a watch is strapped: on the jacket cuff just behind the glove. `out` is the thumb's side of a held hand, uppermost otherwise. */
  wrist(): { at: V3; along: V3; out: V3 } {
    const i = this.toe > 0 ? 0 : 1;
    const hand = this.joints[J.hand0 + i];
    const along = hand.clone().sub(this.joints[J.elbow0 + i]).normalize();
    const out = UP.clone().lerp(new V(0, 0, 1).applyQuaternion(this.held[i].turn), smooth(this.held[i].weight));
    out.addScaledVector(along, -out.dot(along)).normalize();
    return { at: hand.clone().addScaledVector(along, -0.142), along, out };
  }
  private readonly held = [0, 1].map(() => ({ weight: 0, at: new V(), turn: new THREE.Quaternion(), right: false }));
  private toe = 1;
  /** Which way the chest faces. */
  readonly facing = new V(1, 0, 0);

  private draw(toe: number): void {
    this.toe = toe;
    const j = this.joints;
    const boardUp = UP.clone().applyQuaternion(this.boardQ);
    const mid = this.boardAt ?? j[J.ankle0].clone().add(j[J.ankle1]).multiplyScalar(0.5);
    this.board.position.copy(mid).addScaledVector(boardUp, -0.2).addScaledVector(new V(0, 0, 1).applyQuaternion(this.boardQ), -this.config.setbackMm / 1000);
    this.board.quaternion.copy(this.boardQ);
    const feet = mounts({ ...this.config, stance: toe > 0 ? 'regular' : 'goofy' });
    for (let i = 0; i < 2; i++) {
      this.boots[i].position.copy(j[i]).addScaledVector(boardUp, -0.18);
      this.boots[i].quaternion.copy(this.boardQ).multiply(new THREE.Quaternion().setFromAxisAngle(UP, (toe > 0 ? 0 : Math.PI) + feet[i].turn));
      this.bindings[i].quaternion.copy(this.boots[i].quaternion);
      this.bindings[i].position.copy(this.board.position).addScaledVector(boardUp, 0.02).addScaledVector(new V(0, 0, 1).applyQuaternion(this.boardQ), feet[i].z);
      if (i && this.boardAt) this.boots[i].quaternion.copy(this.rearQ);
    }
    const pelvis = j[J.hip0].clone().add(j[J.hip1]).multiplyScalar(0.5);
    const collar = j[J.shoulder0].clone().add(j[J.shoulder1]).multiplyScalar(0.5);
    const spine = collar.clone().sub(pelvis);
    const pair = (k: number): [V3, V3] => [j[k], j[k + 1]];
    const toes = this.boots.map((b) => new V(1, 0, 0).applyQuaternion(b.quaternion)) as [V3, V3];
    const { facing, chest } = clothe({ ankle: pair(J.ankle0), knee: pair(J.knee0), hip: pair(J.hip0), shoulder: pair(J.shoulder0), elbow: pair(J.elbow0), hand: pair(J.hand0) }, toes, toe, this.matrices);
    this.facing.copy(facing);
    for (let i = 0; i < 2; i++) {
      this.hands[i].position.copy(j[J.hand0 + i]);
      this.hands[i].quaternion.setFromRotationMatrix(new THREE.Matrix4().extractRotation(this.matrices[B.fore + (toe > 0 ? i : 1 - i)]));
      this.cuffs[i].position.copy(this.hands[i].position);
      this.cuffs[i].quaternion.copy(this.hands[i].quaternion);
      const g = this.held[i];
      this.hands[i].quaternion.slerp(g.turn, smooth(g.weight));
      // One glove is cut for both; a right hand is its mirror image.
      this.hands[i].scale.z = g.right && g.weight > 0.5 ? -1 : 1;
      if (g.weight > 0) this.hands[i].position.addScaledVector(new V(0, 1, 0).applyQuaternion(g.turn), 0.03 * smooth(g.weight));
    }
    this.chest.position.copy(pelvis).addScaledVector(spine, 0.76).addScaledVector(facing, -0.012);
    this.chest.quaternion.copy(chest);
    this.head.position.copy(j[J.head]);
    this.head.quaternion.copy(this.headQ);
  }

  /** Ride another board: deck, stance and angles all follow. */
  setBoard(c: BoardConfig): void {
    this.config = c;
    this.half = c.stanceWidthCm / 200;
    void this.deck?.set(c);
  }

  /** Shell cloth with its ripstop, creases and seams. */
  private weaveCloth(renderer: THREE.WebGPURenderer): void {
    const cloth = fabricNormal(renderer);
    for (const [m, much] of [[this.mat.jacket, 0.8], [this.lined, 0.8], [this.mat.pants, 0.9], [this.mat.pack, 0.45]] as const) {
      m.bumpMap = null;
      m.normalMap = cloth;
      m.normalScale.setScalar(much);
      m.sheen = 0.62;
      m.needsUpdate = true;
    }
  }

  /** Trade the plain shapes for the modelled gear, once it has arrived. Until then the rider wears the plain ones. */
  async wear(models: ModelRegistry): Promise<void> {
    this.weaveCloth(models.renderer);
    const mats = gearMaterials();
    const deck = new Deck(models, mats);
    const [feet, helmet, pack] = await Promise.all([models.get('bindings_and_boots', ['binding_front', 'binding_rear']), models.get('helmet_goggles'), models.get('daypack'), deck.set(this.config)]);
    const swap = (at: THREE.Mesh, list: THREE.Mesh[], y: number) => {
      at.geometry = nothing();
      at.castShadow = false;
      const g = new THREE.Group();
      g.position.y = y;
      g.add(...list);
      at.add(g);
    };
    this.board.geometry = nothing();
    this.board.add(deck.group);
    this.deck = deck;
    const SOFT = ['boot', 'sole', 'lace', 'trim'];
    [this.boots, this.bindings].forEach((set, k) => set.forEach((m, i) => {
      const part = i ? 'binding_rear' : 'binding_front';
      const names = [...feet.get(part)!.surfaces.keys()].filter((n) => SOFT.includes(n) === (k === 0));
      swap(m, meshes(feet, part, mats, names, { strap: 'binding_strap' }), DECK_THICK - 0.02);
    }));
    const face = this.head.children.find((c) => (c as THREE.Mesh).material === this.mat.face);
    const dressed = (into: THREE.Group, list: THREE.Mesh[], keep: THREE.Object3D | undefined, at: V3) => {
      for (const c of [...into.children]) if (c !== keep) { into.remove(c); (c as THREE.Mesh).geometry?.dispose(); }
      const g = new THREE.Group();
      g.rotation.y = AHEAD;
      g.position.copy(at);
      g.add(...list);
      into.add(g);
    };
    const first = this.firstPerson;
    this.setFirstPerson(false);
    dressed(this.head, meshes(helmet, '', mats), face, new V(0, 0, 0));
    dressed(this.chest, meshes(pack, '', mats), this.straps, new V(-0.128, -0.06, 0));
    this.setFirstPerson(first);
    if (this.sky) this.setEnvironment(this.sky);
    this.gear = mats;
  }
  private gear: ReturnType<typeof gearMaterials> | null = null;
  private sky: THREE.Texture | null = null;
  private straps: THREE.Object3D | undefined;

  /** Forget motion from before a restart. */
  reset(): void {
    const sp = this.s;
    for (const s of [sp.lean, sp.fore, sp.chestLean, sp.twist, sp.headYaw, sp.headTilt, sp.headPitch]) s.set(0);
    sp.height.set(0.72);
    this.lateral = 0;
    this.falling = false;
    this.settle = 0;
    this.origin.set(1e9, 0, 0);
  }

  /** What `firstPersonHidden` names: helmet, goggles, face, neck gaiter and strap, the jacket with its collar and hood, and the pack with its straps. */
  private get firstPersonHidden(): THREE.Object3D[] { return [this.head, this.jacket, this.chest]; }

  /** Hide the head and what touches it. The rest of the body stays, and so does the whole shadow. */
  setFirstPerson(on: boolean): void {
    if (on === this.firstPerson) return;
    this.firstPerson = on;
    this.torso.visible = on;
    const hide = (o: THREE.Object3D) => {
      if (!(o instanceof THREE.Mesh)) return;
      if (on) { this.worn.set(o, o.material); o.material = this.unseen; } else o.material = this.worn.get(o) ?? o.material;
    };
    for (const o of this.firstPersonHidden) o.traverse(hide);
  }

  setEnvironment(map: THREE.Texture): void {
    this.sky = map;
    for (const m of [this.gear?.lens, this.gear?.helmet, this.gear?.topsheet]) if (m) { m.envMap = map; m.envMapIntensity = 1; m.needsUpdate = true; }
    for (const [m, k] of [[this.mat.lens, 1.2], [this.mat.helmet, 0.6], [this.mat.board, 0.6]] as const) {
      m.envMap = map;
      m.envMapIntensity = k;
      m.needsUpdate = true;
    }
  }

  eye(out: V3): V3 {
    return out.copy(this.joints[J.head]);
  }
  /** Hip midpoint, for keeping a tumbling rider framed. */
  center(out: V3): V3 {
    return out.copy(this.joints[J.hip0]).add(this.joints[J.hip1]).multiplyScalar(0.5);
  }

  dispose(): void {
    this.root.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry.dispose(); });
    for (const m of Object.values(this.mat)) m.dispose();
    this.unseen.dispose();
    this.lined.dispose();
    this.deck?.dispose();
  }
}

/** Board outline with a visible sidecut and kicked tips. */
function boardGeometry(): THREE.BufferGeometry {
  const L = 1.58;
  const n = 120;
  const pos: number[] = [];
  const index: number[] = [];
  for (let i = 0; i <= n; i++) {
    const t = Math.sin(((i / n) * 2 - 1) * Math.PI / 2); // closer together toward the tips
    const a = Math.abs(t);
    const contact = 0.79;
    const past = Math.max(0, (a - contact) / (1 - contact));
    const w = a < contact ? 0.122 + 0.024 * (a / contact) ** 2 : 0.146 * Math.sqrt(Math.max(0, 1 - past ** 2.2));
    const kick = past > 0 ? past ** 2 * 0.075 : 0.006 * (1 - (a / contact) ** 2);
    for (const y of [0, 0.014]) for (const x of [-w, w]) pos.push(x, y + kick, t * (L / 2));
  }
  for (let i = 0; i < n; i++) {
    const a = i * 4;
    const b = a + 4;
    index.push(a + 2, b + 2, a + 3, a + 3, b + 2, b + 3); // top
    index.push(a, a + 1, b, a + 1, b + 1, b); // base
    index.push(a, b, a + 2, b, b + 2, a + 2, a + 1, a + 3, b + 1, b + 1, a + 3, b + 3); // edges
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(index);
  const flat = g.toNonIndexed();
  flat.computeVertexNormals();
  // Six top, six base and twelve edge vertices per segment.
  const p = flat.getAttribute('position');
  const color = new Float32Array(p.count * 3);
  const paint = { sheet: '#157f7a', band: '#f4ead2', hot: '#ff6b35', ink: '#0f2f3a', base: '#ffb63d', edge: '#c8d2dc' };
  const c = new THREE.Color();
  for (let i = 0; i < p.count; i += 3) {
    const part = i % 24;
    const z = (p.getZ(i) + p.getZ(i + 1) + p.getZ(i + 2)) / 3;
    const a = Math.abs(z);
    c.set(part >= 12 ? paint.edge : part >= 6 ? (a < 0.3 ? paint.ink : paint.base) : a > 0.66 ? paint.hot : a > 0.6 ? paint.band : a < 0.09 ? paint.band : a < 0.13 ? paint.hot : a > 0.42 && a < 0.46 ? paint.ink : paint.sheet);
    for (let k = 0; k < 3; k++) c.toArray(color, (i + k) * 3);
  }
  flat.setAttribute('color', new THREE.BufferAttribute(color, 3));
  return flat;
}
