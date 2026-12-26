import * as THREE from 'three';
import type { Agent } from '../traffic/riders.ts';
import { atmospheric } from './atmosphere.ts';
import { BONES, bystander, bystanderHead, clothe, REST_INVERSE } from './body.ts';

/** Riders beyond this are drawn every other frame and without poles. */
const FAR = 120;
const MAX_AGENTS = 45;
const MAX_OTHERS = 90;
const SLOTS = MAX_AGENTS + MAX_OTHERS;
const JACKETS = ['#d8432f', '#2467b8', '#e8a21c', '#1f9d70', '#7a4bb0', '#e46a9b', '#23303d', '#1fa3b8', '#c9d1d8', '#8c2f39'];
const PANTS = ['#1f2937', '#3b4a5a', '#5c5446', '#20344f', '#6b7280', '#111827'];
const GEAR = ['#f2c14e', '#ef4444', '#38bdf8', '#111827', '#a3e635', '#f97316'];

export type Pose = 'ski' | 'board' | 'sit' | 'tumble' | 'dust' | 'chair' | 'stand';
export interface Figure {
  x: number; y: number; z: number;
  /** Way the board or skis point. */
  yaw: number;
  /** Roll into the turn, and slope pitch along the board, radians. */
  lean: number;
  pitch: number;
  roll: number;
  pose: Pose;
  ski: boolean;
  /** 0 tall .. 1 deep crouch. */
  crouch: number;
  /** Seconds into the pose, for anything that moves. */
  t: number;
  /** Which side faces: +1 regular, -1 goofy; for skiers the side of the pole plant. */
  side: number;
  pole: number;
  startle: number;
  hue: number;
  poles: boolean;
}

type P = [number, number, number];

/** `hue` of lift staff, who wear a uniform. */
export const STAFF = -1;

const TEXELS = BONES * 3;
/** Bend the shared body by this instance's bones, read from a texture with one row per person. */
const BEND = {
  head: `attribute vec4 skinIndex, skinWeight; uniform highp sampler2D uBones;
    vec4 boneRow(int bone, int row){ return texelFetch(uBones, ivec2(bone * 3 + row, gl_InstanceID), 0); }
    mat3x4 bent(){ mat3x4 m = mat3x4(0.0); for (int i = 0; i < 4; i++) { int b = int(skinIndex[i]); m += skinWeight[i] * mat3x4(boneRow(b, 0), boneRow(b, 1), boneRow(b, 2)); } return m; }`,
  position: 'transformed = vec4(position, 1.0) * bent();',
  normal: 'objectNormal = vec4(normal, 0.0) * bent();',
};
/** Paint by part: first instance colour, second instance colour, or the vertex's own. */
const PAINT = `vColor.rgb = aPart.x * instanceColor.rgb + aPart.y * aSecond + (1.0 - aPart.x - aPart.y) * color.rgb;`;

/** Everyone on the hill except the player, in five draw calls. */
export class Crowd {
  readonly group = new THREE.Group();
  private readonly cloth = atmospheric(new THREE.MeshLambertMaterial(), 'haze');
  private readonly boneData = new Float32Array(TEXELS * SLOTS * 4);
  private readonly boneTexture = new THREE.DataTexture(this.boneData, TEXELS, SLOTS, THREE.RGBAFormat, THREE.FloatType);
  private readonly pose = Array.from({ length: BONES }, () => new THREE.Matrix4());
  private readonly bodies: THREE.InstancedMesh;
  private readonly second: THREE.InstancedBufferAttribute;
  private readonly heads: THREE.InstancedMesh;
  private readonly boards: THREE.InstancedMesh;
  private readonly skis: THREE.InstancedMesh;
  private readonly poles: THREE.InstancedMesh;
  /** Meshes placed by an instance matrix; bodies are placed by their bones. */
  private readonly all: THREE.InstancedMesh[];
  private readonly extras: { dispose(): void }[];
  private readonly hues = new Float32Array(SLOTS).fill(-1);
  private readonly shown = new Uint8Array(SLOTS);
  private others = 0;
  private frame = 0;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();
  private readonly d = new THREE.Vector3();
  private readonly one = new THREE.Vector3();
  private readonly base = new THREE.Matrix4();
  private readonly e = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly c = new THREE.Color();
  private static readonly UP = new THREE.Vector3(0, 1, 0);

  constructor() {
    const make = (g: THREE.BufferGeometry, per: number, shadow: boolean, m: THREE.Material = this.cloth) => {
      const mesh = new THREE.InstancedMesh(g, m, SLOTS * per);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.instanceMatrix.array.fill(0);
      mesh.setColorAt(0, this.c.set('#ffffff'));
      mesh.frustumCulled = false;
      mesh.castShadow = shadow;
      this.group.add(mesh);
      return mesh;
    };
    const bones = { value: this.boneTexture };
    const painted = (skinned: boolean) => atmospheric(new THREE.MeshLambertMaterial({ vertexColors: true }), skinned ? 'crowd-body' : 'crowd-head', (sh) => {
      if (skinned) sh.uniforms.uBones = bones;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', `#include <common>\nattribute vec2 aPart; attribute vec3 aSecond;${skinned ? BEND.head : ''}`)
        .replace('#include <color_vertex>', `#include <color_vertex>\n${skinned ? PAINT : PAINT.replace('aSecond', 'vec3(0.0)')}`);
      if (skinned) sh.vertexShader = sh.vertexShader.replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n${BEND.normal}`).replace('#include <begin_vertex>', `#include <begin_vertex>\n${BEND.position}`);
    });
    const figure = bystander();
    this.second = new THREE.InstancedBufferAttribute(new Float32Array(SLOTS * 3), 3);
    figure.setAttribute('aSecond', this.second);
    const bodyMat = painted(true);
    this.bodies = make(figure, 1, true, bodyMat);
    for (let i = 0; i < SLOTS; i++) this.bodies.setMatrixAt(i, this.m.identity());
    const depth = new THREE.MeshDepthMaterial();
    depth.onBeforeCompile = (sh) => {
      sh.uniforms.uBones = bones;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>\n${BEND.head}`).replace('#include <begin_vertex>', `#include <begin_vertex>\n${BEND.position}`);
    };
    depth.customProgramCacheKey = () => 'crowd-depth';
    this.bodies.customDepthMaterial = depth;
    const headMat = painted(false);
    this.heads = make(bystanderHead(), 1, true, headMat);
    this.extras = [bodyMat, depth, headMat, this.boneTexture];
    this.boards = make(new THREE.CapsuleGeometry(0.13, 1.28, 2, 8).rotateX(Math.PI / 2).scale(1, 0.1, 1), 1, true);
    this.skis = make(new THREE.BoxGeometry(0.085, 0.022, 1.68), 2, true);
    this.poles = make(new THREE.CylinderGeometry(0.011, 0.009, 1, 4), 2, false);
    this.all = [this.heads, this.boards, this.skis, this.poles];
  }

  /** Start a frame. */
  begin(): void {
    this.frame++;
    this.others = 0;
  }

  /** Whether this rider needs redrawing now: distant ones take turns. */
  due(id: number, distance: number): boolean { return distance < FAR || (this.frame + id) % 2 === 0 || !this.shown[id]; }

  /** Draw a rider from the traffic. `y`, `pitch` and `roll` come from the drawn snow. */
  agent(a: Agent, x: number, z: number, y: number, pitch: number, roll: number, distance: number, time: number): void {
    const yaw = Math.atan2(a.tx, -a.tz) + a.board;
    const act: Pose = a.act === 'tumble' ? 'tumble' : a.act === 'sit' || a.act === 'parked' ? 'sit' : a.act === 'dust' ? 'dust' : a.ski ? 'ski' : 'board';
    this.put(a.id, {
      x, y, z, yaw, lean: a.lean, pitch, roll, pose: act, ski: a.ski,
      crouch: a.act === 'rest' ? 0.12 : 0.3 + 0.45 * Math.min(1, Math.abs(a.lean)) + 0.12 * a.pole,
      t: a.act === 'parked' ? time + a.id : a.t, side: a.ski ? a.side : a.id % 3 ? 1 : -1, pole: a.pole, startle: a.startle, hue: a.hue, poles: a.ski && distance < FAR,
    });
  }

  /** Draw someone at a lift. */
  extra(f: Figure): void {
    if (this.others < MAX_OTHERS) this.put(MAX_AGENTS + this.others++, f);
  }

  /** Hide unused slots and send the changes. */
  end(agents: number): void {
    for (let i = 0; i < SLOTS; i++) {
      const used = i < MAX_AGENTS ? i < agents : i - MAX_AGENTS < this.others;
      if (!used && this.shown[i]) this.hide(i);
    }
    for (const m of this.all) m.instanceMatrix.needsUpdate = true;
    this.boneTexture.needsUpdate = true;
  }

  private hide(slot: number): void {
    this.shown[slot] = 0;
    this.boneData.fill(0, slot * TEXELS * 4, (slot + 1) * TEXELS * 4);
    this.m.makeScale(0, 0, 0);
    for (const mesh of this.all) {
      const per = mesh.count / SLOTS;
      for (let k = 0; k < per; k++) mesh.setMatrixAt(slot * per + k, this.m);
    }
  }

  private paint(slot: number, hue: number): void {
    this.hues[slot] = hue;
    const staff = hue === STAFF;
    const pick = (list: string[], k: number) => list[Math.floor(((hue * k) % 1) * list.length)];
    const jacket = staff ? '#e0a022' : pick(JACKETS, 97.3);
    const pants = staff ? '#22303e' : pick(PANTS, 53.1);
    const gear = pick(GEAR, 31.7);
    this.bodies.setColorAt(slot, this.c.set(jacket));
    this.bodies.instanceColor!.needsUpdate = true;
    this.c.set(pants).toArray(this.second.array, slot * 3);
    this.second.needsUpdate = true;
    this.heads.setColorAt(slot, this.c.set(staff ? '#b8392c' : pick(['#ece8df', '#23272e', '#a8362a', '#38587f'], 71.9)));
    this.boards.setColorAt(slot, this.c.set(gear));
    for (let k = 0; k < 2; k++) { this.skis.setColorAt(slot * 2 + k, this.c.set(gear)); this.poles.setColorAt(slot * 2 + k, this.c.set('#4b5563')); }
    for (const m of this.all) m.instanceColor!.needsUpdate = true;
  }

  private put(slot: number, f: Figure): void {
    if (this.hues[slot] !== f.hue) this.paint(slot, f.hue);
    this.shown[slot] = 1;
    // Local axes: x to the right of the board, y up, -z toward its nose.
    this.e.set(f.pitch, -f.yaw, -f.roll);
    this.base.makeRotationFromEuler(this.e).setPosition(f.x, f.y, f.z);

    const { crouch: c, t } = f;
    const roll = f.pose === 'chair' || f.pose === 'sit' ? 0 : f.lean;
    const sin = Math.sin(roll);
    const cos = Math.cos(roll);
    /** Lean the body over the edge; feet stay put. */
    const tip = (x: number, y: number, z: number): P => [x * cos + y * sin, y * cos - x * sin, z];
    let feet: P[]; let knees: P[]; let hip: P; let neck: P; let hands: P[];
    // Direction the chest faces, in local x/z.
    let fx = 0; let fz = -1;
    const k = f.side;
    if (f.pose === 'chair') {
      feet = [[-0.12, -0.42, -0.42], [0.12, -0.42, -0.42]];
      knees = [[-0.12, 0.06, -0.48], [0.12, 0.06, -0.48]];
      hip = [0, 0.12, -0.05];
      neck = [0, 0.66, 0.02 + 0.02 * Math.sin(t * 0.9)];
      hands = [[-0.2, 0.28, -0.42], [0.2, 0.28, -0.42]];
    } else if (f.pose === 'stand') {
      // Weight shifting from foot to foot, one arm waving riders on.
      const sway = 0.02 * Math.sin(t * 0.3);
      const wave = Math.sin(t);
      feet = [[-0.13, 0.06, 0], [0.13, 0.06, -0.04]];
      knees = [[-0.13 + sway, 0.48, -0.05], [0.13 + sway, 0.48, -0.08]];
      hip = [sway * 2, 0.91, 0.01];
      neck = [sway * 2.4, 1.43, 0];
      hands = [[-0.27, 0.92, -0.12], [0.46 + 0.05 * wave, 1.5 + 0.16 * wave, -0.24 + 0.12 * wave]];
    } else if (f.pose === 'sit') {
      // On the snow facing across the board, arms round the knees or propped behind.
      fx = k; fz = 0;
      feet = [[0.02 * k, 0.1, -0.26], [0.02 * k, 0.1, 0.26]];
      knees = [[-0.3 * k, 0.42, -0.22], [-0.3 * k, 0.42, 0.22]];
      hip = [-0.62 * k, 0.16, 0];
      const nod = 0.04 * Math.sin(t * 0.8);
      neck = [(-0.66 + nod) * k, 0.68, 0];
      const up = Math.max(0, f.startle > 0 ? 0.35 : 0);
      hands = [[-0.24 * k, 0.4 + up, -0.18], [-0.24 * k, 0.4 + up, 0.18]];
    } else if (f.pose === 'tumble') {
      const w = t * 7;
      const y = 0.32 + 0.1 * Math.abs(Math.sin(w));
      const s = Math.sin(w) * Math.exp(-t * 0.6);
      feet = [[0.75, y - 0.1 + 0.35 * s, -0.2], [0.75, y - 0.1 + 0.35 * s, 0.25]];
      knees = [[0.42, y + 0.25 * s, -0.15], [0.42, y + 0.1, 0.2]];
      hip = [0, y - 0.05, 0];
      neck = [-0.5, y + 0.05 - 0.3 * s, 0.05];
      hands = [[-0.75, y + 0.3 * Math.cos(w), -0.4], [-0.6, y + 0.3 * s, 0.5]];
      fx = 0; fz = 1;
    } else if (f.ski) {
      const h = 0.86 - 0.3 * c;
      feet = [[-0.17, 0.08, 0], [0.17, 0.08, 0]];
      // The outside leg stays long, the inside knee folds.
      knees = [tip(-0.16, h * 0.52, -0.16 - 0.16 * c), tip(0.16, h * 0.52, -0.16 - 0.16 * c)];
      const give = -Math.sin(roll) * 0.1;
      hip = tip(give, h, 0.06 + 0.1 * c);
      // Shoulders stay more level than the legs.
      neck = [hip[0] + sin * 0.22, hip[1] + 0.5, hip[2] - 0.18 - 0.16 * c];
      const plant = f.pole;
      const flap = f.pose === 'dust' ? 0.12 * Math.sin(t * 16) : 0;
      const alarm = f.startle > 0 ? 0.3 * Math.abs(Math.sin(f.startle * 9)) : 0;
      hands = [-1, 1].map((s): P => [neck[0] + s * 0.34, neck[1] - 0.34 + alarm + flap * s, neck[2] - 0.26 - (s === f.side ? 0.18 * plant : 0)]);
    } else {
      fx = k * 0.75; fz = -0.66;
      const h = 0.84 - 0.32 * c;
      feet = [tip(0, 0.08, -0.26), tip(0, 0.08, 0.26)];
      knees = [tip(k * (0.1 + 0.16 * c), h * 0.52, -0.25), tip(k * (0.1 + 0.16 * c), h * 0.52, 0.25)];
      hip = tip(-k * 0.12 * c, h, 0);
      const flap = f.pose === 'dust' ? 0.16 * Math.sin(t * 16) : 0;
      neck = [hip[0] + sin * 0.26 + k * 0.12 * c + (f.pose === 'dust' ? k * 0.25 : 0), hip[1] + (f.pose === 'dust' ? 0.42 : 0.5), -0.04];
      const alarm = f.startle > 0 ? 0.35 * Math.sin(f.startle * 11) : 0;
      hands = f.pose === 'dust'
        ? [[hip[0] + k * 0.12, hip[1] - 0.12 + flap, -0.22], [hip[0] + k * 0.12, hip[1] - 0.12 - flap, 0.22]]
        : [[neck[0] + k * 0.1, neck[1] - 0.24 + alarm, -0.52], [neck[0] - k * 0.08, neck[1] - 0.26 - alarm, 0.5]];
    }

    // The rider's own +z side, seen with the chest toward +x.
    const mirror = f.ski || f.pose === 'chair' || f.pose === 'tumble' ? 1 : k;
    const flat = Math.hypot(fx, fz) || 1;
    const world = (p: P) => new THREE.Vector3(p[0], p[1], p[2]).applyMatrix4(this.base);
    const either = (at: (i: number, s: number) => P): [THREE.Vector3, THREE.Vector3] => [world(at(0, -mirror)), world(at(1, mirror))];
    const across: P = [-fz / flat, 0, fx / flat];
    const beside = (p: P, by: number, drop = 0): P => [p[0] + across[0] * by, p[1] - drop, p[2] + across[2] * by];
    const shoulder = either((_, s) => beside(neck, 0.18 * s, 0.05));
    const hand = either((i) => hands[i]);
    const elbow = [0, 1].map((i) => {
      // Elbows hang down, out and a little behind.
      const s = (i ? 1 : -1) * mirror;
      const pole = this.d.set(across[0] * s * 0.7 - (fx / flat) * 0.4, -0.7, across[2] * s * 0.7 - (fz / flat) * 0.4).transformDirection(this.base);
      const d = hand[i].clone().sub(shoulder[i]);
      const l = Math.max(0.1, d.length());
      const reach = 0.3;
      const out = Math.sqrt(Math.max(0.0004, reach * reach - (l / 2) ** 2));
      return shoulder[i].clone().addScaledVector(d, 0.5).addScaledVector(pole.addScaledVector(d, -pole.dot(d) / (l * l)).normalize(), out);
    }) as [THREE.Vector3, THREE.Vector3];
    const toes = new THREE.Vector3(fx, 0, fz).transformDirection(this.base);
    clothe({ ankle: either((i) => [feet[i][0], feet[i][1] + 0.04, feet[i][2]]), knee: either((i) => knees[i]), hip: either((_, s) => beside(hip, 0.09 * s)), shoulder, elbow, hand }, [toes, toes], mirror, this.pose);
    for (let n = 0; n < BONES; n++) {
      const e = this.pose[n].multiply(REST_INVERSE[n]).elements;
      const at = (slot * TEXELS + n * 3) * 4;
      for (let row = 0; row < 3; row++) for (let q = 0; q < 4; q++) this.boneData[at + row * 4 + q] = e[q * 4 + row];
    }
    const head: P = [neck[0] + (neck[0] - hip[0]) * 0.16 + (fx / flat) * 0.03, neck[1] + 0.17, neck[2] + (neck[2] - hip[2]) * 0.16 + (fz / flat) * 0.03];
    // Everyone looks where they are going, not where their chest points.
    this.m.makeRotationY(-(f.pose === 'board' ? Math.atan2(-0.9, k * 0.4) : Math.atan2(fz, fx))).setPosition(...head).premultiply(this.base);
    this.heads.setMatrixAt(slot, this.m);

    const nil = () => this.m.makeScale(0, 0, 0);
    const mid = [(feet[0][0] + feet[1][0]) / 2, (feet[0][1] + feet[1][1]) / 2, (feet[0][2] + feet[1][2]) / 2];
    if (f.ski) nil();
    else {
      this.e.set(0, f.pose === 'chair' ? 0.35 : 0, f.pose === 'sit' ? 0.5 * k : f.pose === 'tumble' ? -1.2 : -roll * 1.15);
      this.m.makeRotationFromEuler(this.e).setPosition(mid[0], mid[1] - 0.06, mid[2]).premultiply(this.base);
    }
    this.boards.setMatrixAt(slot, this.m);
    for (let i = 0; i < 2; i++) {
      if (!f.ski || f.pose === 'stand') nil();
      else {
        this.e.set(f.pose === 'tumble' ? 0.6 * (i ? 1 : -1) : f.pose === 'chair' ? 0.12 : 0, f.pose === 'tumble' ? i * 1.1 : 0, -roll);
        this.m.makeRotationFromEuler(this.e).setPosition(feet[i][0], feet[i][1] - 0.065, feet[i][2] - 0.08).premultiply(this.base);
      }
      this.skis.setMatrixAt(slot * 2 + i, this.m);
      if (!f.poles || f.pose === 'tumble' || f.pose === 'sit') { nil(); this.poles.setMatrixAt(slot * 2 + i, this.m); }
      else {
        const h = hands[i];
        const planted = (i ? 1 : -1) === f.side ? f.pole : 0;
        this.span(this.poles, slot * 2 + i, h, [h[0] + (i ? 0.1 : -0.1), Math.max(0, h[1] - 0.85 - 0.15 * planted), h[2] + 0.62 * (1 - planted) - 0.12], 1);
      }
    }
  }

  /** Stretch a unit part between two local points. */
  private span(mesh: THREE.InstancedMesh, i: number, a: P, b: P, thick: number): void {
    this.a.set(a[0], a[1], a[2]).applyMatrix4(this.base);
    this.b.set(b[0], b[1], b[2]).applyMatrix4(this.base);
    this.d.subVectors(this.b, this.a);
    const l = this.d.length() || 1e-3;
    this.q.setFromUnitVectors(Crowd.UP, this.d.divideScalar(l));
    mesh.setMatrixAt(i, this.m.compose(this.a.add(this.b).multiplyScalar(0.5), this.q, this.one.set(thick, l, thick)));
  }

  dispose(): void {
    for (const m of [...this.all, this.bodies]) { m.geometry.dispose(); m.dispose(); }
    for (const e of this.extras) e.dispose();
    this.cloth.dispose();
  }
}
