import * as THREE from 'three/webgpu';
import { abs, attribute, cameraViewMatrix, clamp, cross, dFdx, dFdy, diffuseColor, dot, float, Fn, fwidth, If, int, ivec2, length, max, mix, normalGeometry, normalize, positionGeometry, positionView, property, select, sign, smoothstep, step, texture, varying, vec3, vec4 } from '../rendering/tsl.ts';
import type { AgentView } from '../traffic/riders.ts';
import type { Node } from './atmosphere.ts';
import { crowdPaint } from './crowdPaint.ts';
import { fabricBump, REST_INVERSE } from './body.ts';
import { figure, memory, Poser, wedgeOf, type Act, type Figure, type Memory } from './figure.ts';
import { KIT, M, RIG, riderMesh } from './riderMesh.ts';

/** Most riders of the traffic that can be drawn. */
export const MAX_AGENTS = 300;
const MAX_OTHERS = 90;
/** People at the lifts come first in the table, the traffic after them. */
const SLOTS = MAX_OTHERS + MAX_AGENTS;
/** The nearest few within this distance are drawn in full, then simpler to `MID`, then simplest. */
const CLOSE = 55;
const MID = 140;
const FULL = 20;
/** In a headset, where every triangle is drawn twice. */
const FULL_VR = 11;
const MID_VR = 60;
/** Reach of the wider of the two shadow squares left there. */
const SHADE_VR = 40;
/** `hue` of lift staff, who wear a uniform. */
export const STAFF = -1;

/** One row per person: three texels a bone, then what they wear. */
const LOOK = RIG.count * 3;
const TEXELS = LOOK + 7;

interface Palette { jackets: string[]; seconds: string[]; pants: string[] }
/** What people wear on a Japanese hill: mostly quiet colours, some alpine colour-blocking, and hire-shop neon. */
const EARTH: Palette = { jackets: ['#5b5a3e', '#8a6a45', '#3f4a43', '#6d3b2e', '#a59a83', '#2f3b46', '#4b3f52'], seconds: ['#2a2b26', '#3a3128', '#c9bfa8', '#1f252b'], pants: ['#2b2a27', '#514a3c', '#22292f', '#6f6753', '#1c1f22'] };
const ALPINE: Palette = { jackets: ['#a8241f', '#1c4f8f', '#d9dcdd', '#c98a16', '#12181f', '#15706b', '#d4571c'], seconds: ['#10161d', '#e4e6e6', '#0f2f57', '#1a1d21'], pants: ['#11161c', '#1b2b42', '#2a2d31', '#8f9499'] };
const NEON: Palette = { jackets: ['#e0287d', '#17b0a7', '#b5d321', '#7b46c9', '#f07a12'], seconds: ['#ffe23f', '#1b1d5e', '#ffffff', '#111318'], pants: ['#16181c', '#f3f3ee', '#1f3f9b', '#c91f6b'] };
const HATS = ['#e6e3da', '#191c20', '#8e2a22', '#2d4a66', '#c9a23a', '#4d5a48', '#b9bcc0'];
const GEAR = ['#d9a32a', '#c23a2e', '#2a86b8', '#14171b', '#7fae2c', '#dd6a1f', '#e8e4d8', '#5a3f8c'];
const PACKS = ['#1f252c', '#4a5136', '#7a2f25', '#28486b', '#6b6458'];
const LENSES = ['#ff8a2a', '#3f8dff', '#8a4dff', '#2fd0a0', '#c9ccd2', '#ff4f5e'];

/** Bends the cloth: every rider is a row of the table, every bone three texels of it. */
function crowdVertex(table: Node) {
  const aTag: Node = attribute('aTag', 'vec2');
  const slot = int(attribute('aSlot', 'float') as Node);
  const row = (k: Node): Node => table.load(ivec2(k, slot));
  const look = (k: number): Node => row(int(LOOK + k));
  const part: Node = int(aTag.x);
  const kit: Node = int(aTag.y);
  const at: Node = property('vec3', 'riderAt');
  const facing: Node = property('vec3', 'riderNormal');
  const bones: Node = attribute('skinIndex', 'vec4');
  const weights: Node = attribute('skinWeight', 'vec4');
  const bend = Fn(() => {
    const p: Node = vec3(positionGeometry).toVar();
    const n: Node = normalGeometry;
    // Cut of the garment: length of the jacket, bagginess, quilting, and how far loose things have swung.
    const style = look(1).w.toVar();
    const long = look(3).w.toVar();
    const swing = look(6).xyz.toVar();
    If(part.equal(M.jacket), () => {
      p.y.subAssign(long.mul(smoothstep(-0.08, 0.14, p.y).oneMinus()).mul(step(abs(p.z), 0.24)));
      const hem = smoothstep(-0.08, 0.12, p.y).oneMinus().toVar();
      p.addAssign(swing.mul(0.5).mul(hem));
      p.assign(p.mul(vec3(long.mul(0.8).mul(hem).add(1), 1, long.mul(0.8).mul(hem).add(1))));
      If(style.greaterThan(1.5).and(style.lessThan(2.5)).and(p.y.lessThan(0.56)), () => { p.addAssign(n.mul(0.013)); });
    }).ElseIf(part.equal(M.pants), () => { p.addAssign(n.mul(look(2).w.mul(smoothstep(-0.3, 0.05, p.y).oneMinus()).sub(0.002))); })
      .ElseIf(part.equal(M.pack), () => { p.addAssign(swing.mul(clamp(p.x.negate().sub(0.12), 0, 0.2).mul(6).add(0.35))); })
      .ElseIf(part.equal(M.hood).and(p.y.greaterThan(0.3)), () => { p.addAssign(swing.mul(1.1).mul(clamp(p.x.mul(-5), 0, 1))); });
    const [r0, r1, r2] = [0, 1, 2].map(() => vec4(0).toVar());
    for (const c of ['x', 'y', 'z', 'w']) {
      const w = weights[c];
      If(w.greaterThan(0), () => {
        const b = int(bones[c]).mul(3).toVar();
        r0.addAssign(row(b).mul(w)); r1.addAssign(row(b.add(1)).mul(w)); r2.addAssign(row(b.add(2)).mul(w));
      });
    }
    const h: Node = vec4(p, 1);
    const f: Node = vec4(n, 0);
    facing.assign(vec3(f.dot(r0), f.dot(r1), f.dot(r2)));
    const bit = int(look(0).w).shiftRight(max(kit.sub(1), int(0))).bitAnd(int(1));
    at.assign(select(kit.equal(0).or(bit.equal(1)), vec3(h.dot(r0), h.dot(r1), h.dot(r2)), vec3(0)));
    return at;
  })();
  return { bend, facing, part, look };
}

/** Everyone on the hill except the player: three meshes, one per level of detail. */
export class Crowd {
  readonly group = new THREE.Group();
  private readonly data = new Float32Array(TEXELS * SLOTS * 4);
  private readonly table = new THREE.DataTexture(this.data, TEXELS, SLOTS, THREE.RGBAFormat, THREE.FloatType);
  private readonly weave = fabricBump();
  private readonly levels: { mesh: THREE.Mesh<THREE.InstancedBufferGeometry>; slots: THREE.InstancedBufferAttribute; n: number; shades: number }[];
  private readonly materials: THREE.Material[];
  private readonly hues = new Float32Array(SLOTS).fill(-2);
  private readonly skis = new Uint8Array(SLOTS).fill(9);
  private readonly poled = new Uint8Array(SLOTS);
  private readonly far = new Float32Array(SLOTS);
  /** Metres in front of the viewer, negative behind. */
  private readonly front = new Float32Array(SLOTS);
  private readonly ahead = new THREE.Vector3(0, 0, -1);
  private readonly shown = new Uint8Array(SLOTS);
  private readonly drawn = new Float64Array(SLOTS).fill(-1);
  private readonly yaws = new Float64Array(SLOTS);
  private readonly memories: Memory[] = Array.from({ length: SLOTS }, memory);
  private readonly order: number[] = [];
  private readonly poser = new Poser();
  private readonly sway = new THREE.Vector3();
  private readonly eye = new THREE.Vector3();
  private readonly m = new THREE.Matrix4();
  private readonly c = new THREE.Color();
  /** Drawing for a headset. */
  stereo = false;
  private others = 0;
  private frame = 0;
  private time = 0;
  private height: ((x: number, z: number) => number) | null = null;

  constructor() {
    const dressed = <T extends THREE.NodeMaterial>(mat: T, close: boolean): T => {
      const { bend, facing, part, look } = crowdVertex(texture(this.table));
      const flat = (n: Node): Node => { const v = varying(n) as Node; v.setInterpolation('flat'); return v; };
      mat.positionNode = bend as never;
      const vNormal: Node = varying(facing);
      const vCut: Node = varying(positionGeometry);
      const vPart: Node = int(flat(float(part)).add(0.5));
      const paint = crowdPaint({ vPart, look: [0, 1, 2, 3, 4, 5].map((k) => flat(look(k))), vCut, vHue: flat(look(6).w), uWeave: texture(this.weave) });
      mat.colorNode = Fn(() => vec4(paint.painted(max(length(fwidth(vCut)).mul(0.7), 0.0004)), 1))() as never;
      const plain: Node = normalize(cameraViewMatrix.mul(vec4(vNormal, 0)).xyz);
      mat.normalNode = plain;
      const m = mat as unknown as THREE.MeshPhysicalNodeMaterial;
      if ('roughness' in mat) { m.roughnessNode = paint.roughOf; m.metalnessNode = paint.metalOf; }
      if (!close) return mat;
      // Tilt the normal by the slope of the cloth's height across the screen.
      m.normalNode = Fn(() => {
        const n: Node = vec3(plain).toVar();
        const dx: Node = dFdx(positionView).toVar();
        const dy: Node = dFdy(positionView).toVar();
        const h: Node = paint.clothHeight().toVar();
        const hx = dFdx(h).toVar();
        const hy = dFdy(h).toVar();
        const r1: Node = cross(dy, n).toVar();
        const r2: Node = cross(n, dx);
        const det: Node = dot(dx, r1).toVar();
        return normalize(abs(det).mul(n).sub(sign(det).mul(r1.mul(hx).add(r2.mul(hy)))));
      })() as never;
      m.sheenNode = mix(vec3(0.5), diffuseColor.rgb, 0.6).mul(paint.sheenOf);
      m.sheenRoughnessNode = float(0.72);
      m.clearcoatNode = paint.coatOf;
      m.clearcoatRoughnessNode = float(0.06);
      return mat;
    };
    const full = dressed(new THREE.MeshPhysicalNodeMaterial({ sheen: 1, clearcoat: 1 }), true);
    const mid = dressed(new THREE.MeshStandardNodeMaterial(), false);
    const low = dressed(new THREE.MeshLambertNodeMaterial(), false);
    this.materials = [full, mid, low];
    this.levels = ([full, mid, low] as THREE.Material[]).map((mat, k) => {
      const shape = riderMesh(k as 0 | 1 | 2);
      const g = new THREE.InstancedBufferGeometry();
      g.setIndex(shape.getIndex());
      for (const [name, a] of Object.entries(shape.attributes)) g.setAttribute(name, a);
      const slots = new THREE.InstancedBufferAttribute(new Float32Array(SLOTS), 1).setUsage(THREE.DynamicDrawUsage);
      g.setAttribute('aSlot', slots);
      g.instanceCount = 0;
      const mesh = new THREE.Mesh(g, mat);
      mesh.frustumCulled = false;
      mesh.castShadow = k < 2;
      mesh.receiveShadow = k < 2;
      mesh.matrixAutoUpdate = false;
      // Riders are sorted by distance, so those too far off to throw a shadow are the last ones.
      const level = { mesh, slots, n: 0, shades: 0 };
      mesh.onBeforeShadow = () => { g.instanceCount = level.shades; };
      mesh.onAfterShadow = () => { g.instanceCount = level.n; };
      this.group.add(mesh);
      return level;
    });
  }

  /** Start a frame seen from `eye`; `height` is the snow as drawn. */
  begin(eye: THREE.Vector3, ahead: THREE.Vector3, time: number, height: (x: number, z: number) => number): void {
    this.ahead.copy(ahead);
    this.frame++;
    this.others = 0;
    this.time = time;
    this.eye.copy(eye);
    this.height = height;
  }

  /** Whether this rider needs posing now: distant ones take turns. */
  due(id: number, distance: number): boolean { return distance < 90 || (this.frame + id) % (distance < 220 ? 2 : 4) === 0 || !this.shown[MAX_OTHERS + id]; }

  /** Draw a rider from the traffic, standing on snow at height `y`. */
  agent(a: AgentView, x: number, z: number, y: number): void {
    if (a.id >= MAX_AGENTS) return;
    const p = a.pose;
    const act: Act = a.act === 'parked' ? 'sit' : a.act;
    // Whoever sits, slides or waits across the hill faces down it.
    const across = Math.abs(Math.sin(a.board)) > 0.8;
    const novice = a.skill < 0.22;
    const downhill = act === 'sit' || act === 'rise' || (novice && !a.ski) || (act === 'rest' && !a.ski);
    const side = downhill && across ? (Math.sin(a.board) > 0 ? -1 : 1) : a.ski ? (a.side > 0 ? 1 : -1) : a.stance;
    const green = Math.max(0, 1 - a.skill / 0.5);
    this.put(MAX_OTHERS + a.id, {
      x, y, z, yaw: this.turn(MAX_OTHERS + a.id, Math.atan2(a.tx, -a.tz) + a.board), act, ski: a.ski, t: a.act === 'parked' ? this.time + a.id * 3 : a.t, phase: p.phase,
      pitch: p.pitch, roll: p.roll, lean: a.lean, hip: a.act === 'ride' && !(novice && !a.ski) ? p.hip : 0, knee: p.knee, twist: p.twist, look: p.look, armL: p.armL, armR: p.armR,
      side, pole: a.ski ? a.pole : 0, wedge: a.ski && a.act === 'ride' ? wedgeOf(a.skill) : 0, lift: a.lift, stoop: 0.8 * green * green, startle: a.startle, hue: a.hue, poles: a.ski,
    });
  }

  /** Boards and skis swing round, they do not jump: limit how fast the drawn heading follows. */
  private turn(slot: number, yaw: number): number {
    const dt = this.shown[slot] && this.drawn[slot] >= 0 ? this.time - this.drawn[slot] : 99;
    const was = this.yaws[slot];
    const off = Math.atan2(Math.sin(yaw - was), Math.cos(yaw - was));
    const most = dt > 1 || dt <= 0 ? 9 : 7 * dt;
    return (this.yaws[slot] = was + Math.max(-most, Math.min(most, off)));
  }

  /** Draw someone at a lift. */
  extra(f: Parameters<typeof figure>[0]): void { if (this.others < MAX_OTHERS) this.put(this.others++, figure(f)); }

  /** Sort everybody by distance into levels of detail and send the changes. */
  end(agents: number): void {
    const { order, levels } = this;
    order.length = 0;
    for (let i = 0; i < SLOTS; i++) {
      this.shown[i] &= (i < MAX_OTHERS ? i < this.others : i - MAX_OTHERS < agents) ? 1 : 0;
      if (this.shown[i]) order.push(i);
    }
    order.sort((a, b) => this.far[a] - this.far[b]);
    for (const l of levels) l.n = l.shades = 0;
    const { stereo } = this;
    order.forEach((slot, rank) => {
      const far = this.far[slot];
      // Nobody behind a headset is drawn, except those close enough for their shadow to show.
      if (stereo && far > 15 && this.front[slot] < -0.15 * far) return;
      const l = levels[far < CLOSE && rank < (stereo ? FULL_VR : FULL) ? 0 : far < (stereo ? MID_VR : MID) ? 1 : 2];
      if (!stereo || far < SHADE_VR) l.shades++;
      l.slots.array[l.n++] = slot;
    });
    for (const l of levels) { l.mesh.geometry.instanceCount = l.n; l.mesh.visible = l.n > 0; l.slots.needsUpdate = true; }
    this.table.needsUpdate = true;
  }

  private put(slot: number, f: Figure): void {
    if (this.hues[slot] !== Math.fround(f.hue) || this.skis[slot] !== +f.ski || this.poled[slot] !== +f.poles) this.dress(slot, f);
    this.far[slot] = Math.hypot(f.x - this.eye.x, f.z - this.eye.z);
    this.front[slot] = (f.x - this.eye.x) * this.ahead.x + (f.z - this.eye.z) * this.ahead.z;
    const near = this.far[slot] < CLOSE;
    const dt = this.shown[slot] && this.drawn[slot] >= 0 ? this.time - this.drawn[slot] : 99;
    this.shown[slot] = 1;
    this.drawn[slot] = this.time;
    this.poser.strike(f, this.memories[slot], dt, near, this.height, this.sway);
    const row = slot * TEXELS * 4;
    for (let n = 0; n < RIG.count; n++) {
      const { elements: e } = n < REST_INVERSE.length ? this.m.multiplyMatrices(this.poser.bones[n], REST_INVERSE[n]) : this.poser.bones[n];
      const at = row + n * 12;
      for (let r = 0; r < 3; r++) for (let q = 0; q < 4; q++) this.data[at + r * 4 + q] = e[q * 4 + r];
    }
    this.sway.toArray(this.data, row + (LOOK + 6) * 4);
  }

  /** Choose an outfit from the seed. */
  private dress(slot: number, f: Figure): void {
    this.hues[slot] = f.hue; this.skis[slot] = +f.ski; this.poled[slot] = +f.poles;
    const staff = f.hue === STAFF;
    const roll = (k: number) => { const v = Math.sin((f.hue + 1.31) * (k * 12.9898 + 4.1)) * 43758.5453; return v - Math.floor(v); };
    const pick = <T>(list: readonly T[], k: number): T => list[Math.floor(roll(k) * list.length)];
    const taste = roll(1);
    const wear = staff ? ALPINE : taste < 0.45 ? EARTH : taste < 0.85 ? ALPINE : NEON;
    const head = roll(2);
    // Helmets are most common; hoods go up over them or over a beanie.
    const helmet = staff ? false : head < 0.66;
    const up = !staff && roll(3) < 0.16;
    let kit = 0;
    const has = (k: number) => { kit |= 1 << (k - 1); };
    has(helmet ? KIT.helmet : KIT.beanie);
    has(up && !helmet ? KIT.hoodUp : KIT.hoodDown);
    if (up && !helmet) kit &= ~(1 << (KIT.beanie - 1));
    if (!staff && roll(4) < 0.3) has(KIT.pack);
    if (f.act !== 'stand') has(f.ski ? KIT.skis : KIT.board);
    if (f.poles) has(KIT.poles);
    const row = (slot * TEXELS + LOOK) * 4;
    const lens = this.c.set(pick(LENSES, 5)).toArray();
    const set = (k: number, colour: string, w: number) => { this.c.set(colour).toArray(this.data, row + k * 4); this.data[row + k * 4 + 3] = w; };
    set(0, pick(PACKS, 6), kit);
    set(1, staff ? '#c98a12' : pick(wear.jackets, 7), staff ? 0 : Math.floor(roll(8) * 5));
    set(2, staff ? '#1d2a36' : pick(wear.seconds, 9), 0.004 + 0.02 * roll(10));
    set(3, staff ? '#1d2a36' : pick(wear.pants, 11), staff ? 0.05 : 0.11 * roll(12) ** 1.5);
    set(4, staff ? '#8e2a22' : pick(HATS, 13), lens[0]);
    set(5, pick(GEAR, 14), lens[1]);
    this.data[row + 27] = f.hue < 0 ? 0.37 : f.hue;
  }

  dispose(): void {
    for (const { mesh } of this.levels) mesh.geometry.dispose();
    for (const m of this.materials) m.dispose();
    this.table.dispose();
    this.weave.dispose();
  }
}
