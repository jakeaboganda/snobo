import * as THREE from 'three';
import type { AgentView } from '../traffic/riders.ts';
import { atmospheric } from './atmosphere.ts';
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

const BEND = `
  attribute vec4 skinIndex, skinWeight; attribute float aSlot; attribute vec2 aTag; uniform highp sampler2D uRiders;
  vec4 look(int k){ return texelFetch(uRiders, ivec2(${LOOK} + k, int(aSlot)), 0); }
  vec4 boneRow(int bone, int row){ return texelFetch(uRiders, ivec2(bone * 3 + row, int(aSlot)), 0); }
  mat3x4 bent(){ mat3x4 m = mat3x4(0.0); for (int i = 0; i < 4; i++) { if (skinWeight[i] > 0.0) { int b = int(skinIndex[i]); m += skinWeight[i] * mat3x4(boneRow(b, 0), boneRow(b, 1), boneRow(b, 2)); } } return m; }
  bool worn(){ int kit = int(aTag.y); return kit == 0 || ((int(look(0).w) >> (kit - 1)) & 1) == 1; }
  // Cut of the garment: length of the jacket, bagginess, quilting, and how far loose things have swung.
  vec3 cutOf(vec3 p, vec3 n){
    int part = int(aTag.x); vec4 a = look(1), b = look(2), c = look(3), s = look(6);
    if (part == ${M.jacket}) {
      p.y -= c.w * smoothstep(0.14, -0.08, p.y) * step(abs(p.z), 0.24);
      float hem = smoothstep(0.12, -0.08, p.y);
      p += s.xyz * 0.5 * hem; p.xz *= 1.0 + 0.10 * c.w * 8.0 * hem;
      if (a.w > 1.5 && a.w < 2.5 && p.y < 0.56) p += n * 0.013;
    } else if (part == ${M.pants}) p += n * (b.w * smoothstep(0.05, -0.3, p.y) - 0.002);
    else if (part == ${M.pack}) p += s.xyz * (0.35 + 1.2 * clamp(-p.x - 0.12, 0.0, 0.2) * 5.0);
    else if (part == ${M.hood} && p.y > 0.3) p += s.xyz * 1.1 * clamp(-p.x * 5.0, 0.0, 1.0);
    return p;
  }`;
const POSITION = 'transformed = worn() ? vec4(cutOf(position, normal), 1.0) * bent() : vec3(0.0);';

/** Everything painted onto a rider, worked out from where the cloth lay before it was bent. */
const PAINT = `
  flat varying int vPart; flat varying vec4 vLook[6]; varying vec3 vCut; flat varying float vHue;
  uniform sampler2D uWeave;
  float roughOf, metalOf, sheenOf, coatOf;
  float hashOf(float k){ return fract(sin(vHue * 91.7 + k * 17.3) * 4373.1); }
  float ink(float d, float w, float px){ return 1.0 - smoothstep(w, w + px, abs(d)); }
  vec3 painted(float px){
    vec3 main = vLook[1].rgb, second = vLook[2].rgb, pants = vLook[3].rgb, hat = vLook[4].rgb, gear = vLook[5].rgb;
    vec3 dark = vec3(0.022, 0.024, 0.028); float a = abs(vCut.z), y = vCut.y;
    float style = vLook[1].w; vec3 c = dark;
    roughOf = 0.86; metalOf = 0.0; sheenOf = 0.0; coatOf = 0.0;
    float arm = smoothstep(0.2, 0.24, a);
    if (vPart == ${M.jacket} || vPart == ${M.hood}) {
      sheenOf = 0.6; roughOf = 0.74; c = main;
      if (vPart == ${M.jacket}) {
        // 0 yoke, 1 diagonal block, 2 quilted, 3 smock with a chest pocket, 4 plain with taped seams.
        float line = 0.40 - 0.35 * max(0.0, a - 0.2);
        if (style < 0.5) c = mix(c, second, smoothstep(-px, px, y - line));
        else if (style < 1.5) c = mix(c, second, smoothstep(-px, px, y - 0.24 - vCut.z * 0.45 + arm * 0.12));
        else if (style < 2.5) roughOf = 0.62;
        else if (style < 3.5) { vec2 q = abs(vec2(y - 0.27, vCut.z)) - vec2(0.075, 0.105); if (vCut.x > 0.05) c = mix(c, second, step(max(q.x, q.y), 0.0)); c = mix(c, second, step(0.5, a) * 0.9); }
        vec3 trim = mix(second, dark, 0.35);
        if (vCut.x > 0.05 && a < 0.2) {
          // Storm zip and taped hand pockets.
          c = mix(c, trim, ink(vCut.z + (style > 2.5 && style < 3.5 ? 0.0 : 0.012), 0.0065, px) * (style > 2.5 && style < 3.5 ? step(0.3, y) : 1.0));
          float slot = max(abs(y - 0.04 - (a - 0.1) * 0.9) - 0.006, abs(a - 0.11) - 0.042);
          c = mix(c, trim, 1.0 - smoothstep(0.0, px, slot));
          float chestSlot = max(abs(vCut.z - 0.085) - 0.005, abs(y - 0.33) - 0.045);
          c = mix(c, trim, 0.9 * (1.0 - smoothstep(0.0, px, chestSlot)));
        }
        // Cuffs, elastic hem, and pack straps where a pack is worn.
        // Raglan seam from the collar to the armpit; three panels on a raised hood.
        c = mix(c, trim, 0.55 * ink(a - 0.085 - max(0.0, 0.56 - y) * 0.5, 0.0022, px) * smoothstep(0.3, 0.34, y));
        c = mix(c, trim, smoothstep(-px, px, a - 0.53)); c = mix(c, trim, 1.0 - smoothstep(-0.058 - px, -0.058 + px, y));
        bool pack = ((int(vLook[0].w) >> ${KIT.pack - 1}) & 1) == 1;
        if (pack) {
          vec3 web = vLook[0].rgb * 0.7;
          c = mix(c, web, ink(a - 0.105, 0.021, px) * step(0.12, y) * step(y, 0.53));
          if (vCut.x > 0.0) c = mix(c, web, ink(y - 0.34, 0.009, px) * step(a, 0.11));
        }
      }
      else c = mix(c, mix(second, dark, 0.35), 0.6 * ink(a - 0.052, 0.0025, px));
    } else if (vPart == ${M.pants}) {
      sheenOf = 0.5; roughOf = 0.8; c = pants;
      vec3 panel = mix(pants, dark, 0.65);
      float knee = length(vec2((y + 0.42) * 0.8, (a - 0.115) * 1.3));
      if (hashOf(3.0) > 0.45 && vCut.x > 0.02) c = mix(c, panel, 0.75 * (1.0 - smoothstep(0.075 - px, 0.075 + px, knee)));
      c = mix(c, panel, 1.0 - smoothstep(-0.745 - px, -0.745 + px, y + 0.03 * sin(vCut.x * 30.0)));
      c = mix(c, panel, 0.8 * ink(vCut.x - 0.01, 0.003, px) * step(0.15, a));
      // Thigh pockets with a flap.
      vec2 q = abs(vec2(y + 0.2, vCut.x)) - vec2(0.055, 0.048); float box = max(q.x, q.y);
      c = mix(c, panel, 0.7 * ink(box, 0.0025, px) * step(0.17, a)); c = mix(c, panel, 0.5 * step(max(abs(y + 0.155) - 0.014, q.y), 0.0) * step(0.17, a));
    } else if (vPart == ${M.hat}) { c = mix(hat, dark, 0.9 * ink(vCut.z, 0.009, px) * step(0.05, y) * step(0.5, hashOf(5.0))); roughOf = 0.42; coatOf = 0.5; }
    else if (vPart == ${M.knit}) { c = mix(hat, second, step(0.45, hashOf(6.0)) * step(0.5, fract(y * 22.0)) * step(0.08, y)); roughOf = 0.95; sheenOf = 0.75; }
    else if (vPart == ${M.lens}) { c = vec3(0.02); roughOf = 0.07; metalOf = 0.0; coatOf = 1.0; }
    else if (vPart == ${M.skin} && y < -0.05 + 0.05 * max(0.0, 0.05 - vCut.x) - 0.010 * cos(vCut.z * 30.0)) { c = mix(second, dark, 0.4) * (0.92 + 0.08 * sin(y * 260.0) * (1.0 - smoothstep(0.001, 0.006, px))); roughOf = 0.95; sheenOf = 0.6; }
    else if (vPart == ${M.skin}) { c = mix(vec3(0.56, 0.33, 0.22), vec3(0.42, 0.22, 0.14), hashOf(8.0)); roughOf = 0.6; }
    else if (vPart == ${M.wool}) { c = mix(second, dark, 0.4) * (0.92 + 0.08 * sin(y * 260.0) * (1.0 - smoothstep(0.001, 0.006, px))); roughOf = 0.95; sheenOf = 0.6; }
    else if (vPart == ${M.glove}) { c = mix(dark * 1.4, vec3(0.30, 0.17, 0.08), step(0.6, hashOf(9.0))); roughOf = 0.7; }
    else if (vPart == ${M.boot}) { c = mix(dark * 1.6, hat, 0.85 * step(0.6, hashOf(10.0))); roughOf = 0.5; coatOf = 0.25; }
    else if (vPart == ${M.pack}) { c = vLook[0].rgb; roughOf = 0.85; sheenOf = 0.45; c = mix(c, dark, 0.7 * max(ink(y - 0.435, 0.004, px), ink(y - 0.33, 0.003, px) * step(vCut.x, -0.28))); }
    else if (vPart == ${M.deck}) {
      // Graphic on the board: bands, a split, or a fade, and a pale bar near the nose.
      float k = hashOf(11.0); vec3 other = mix(second, vec3(0.8), step(0.5, hashOf(12.0)));
      float t = k < 0.33 ? step(0.5, fract(vCut.z * 3.2 + vCut.x * 2.0)) : k < 0.66 ? smoothstep(-px, px, vCut.x + vCut.z * 0.12) : smoothstep(-0.6, 0.6, vCut.z);
      c = mix(gear, other, t); c = mix(c, vec3(0.85), ink(vCut.z + 0.55, 0.02, px)); roughOf = 0.3; coatOf = 0.8;
    } else if (vPart == ${M.ski}) { c = mix(gear, dark, smoothstep(-px, px, abs(vCut.z + 0.1) - 0.45) * step(0.5, hashOf(13.0))); c = mix(c, vec3(0.85), ink(vCut.z + 0.6, 0.05, px) * step(0.4, hashOf(14.0))); roughOf = 0.3; coatOf = 0.8; }
    else if (vPart == ${M.metal}) { c = vec3(0.62, 0.64, 0.67); metalOf = 0.9; roughOf = 0.34; }
    return c;
  }
  // Height of the cloth, metres: weave and rumples, quilted chambers, seams and zips standing proud.
  float clothHeight(){
    if (sheenOf <= 0.0) return 0.0;
    vec2 uv = vec2(vCut.x + vCut.z, vCut.y) * 3.0;
    float h = (texture2D(uWeave, uv).r - 0.5) * 0.0062;
    float a = abs(vCut.z), arm = smoothstep(0.19, 0.25, a);
    if (vPart == ${M.jacket} && vLook[1].w > 1.5 && vLook[1].w < 2.5) h += 0.010 * sqrt(abs(sin(mix(vCut.y * 48.0, (a * 0.9 - vCut.y * 0.45) * 52.0, step(0.21, a)))));
    if (vPart == ${M.jacket} && vCut.x > 0.05 && a < 0.2) h += 0.0022 * smoothstep(0.011, 0.006, abs(vCut.z + 0.012));
    if (vPart == ${M.jacket} && vLook[1].w < 0.5) h -= 0.0014 * smoothstep(0.004, 0.0, abs(vCut.y - 0.40 + 0.35 * max(0.0, a - 0.2)));
    if (vPart == ${M.knit}) h += 0.0016 * sin(atan(vCut.z, vCut.x) * 44.0);
    return h;
  }`;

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
    const uniforms = { uRiders: { value: this.table }, uWeave: { value: this.weave } };
    const dressed = <T extends THREE.Material>(mat: T, key: string, close: boolean): T => atmospheric(mat, key, (sh) => {
      Object.assign(sh.uniforms, uniforms);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', `#include <common>\n${BEND}\nflat varying int vPart; flat varying vec4 vLook[6]; varying vec3 vCut; flat varying float vHue;`)
        .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec4(normal, 0.0) * bent();')
        .replace('#include <begin_vertex>', `vec3 transformed;\n${POSITION}
          vPart = int(aTag.x); vCut = position; vHue = look(6).w; for (int i = 0; i < 6; i++) vLook[i] = look(i);`);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>\n${PAINT}`)
        .replace('#include <color_fragment>', '{ float px = max(length(fwidth(vCut)) * 0.7, 0.0004); diffuseColor.rgb = painted(px); }')
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = roughOf;')
        .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = metalOf;');
      if (!close) return;
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <normal_fragment_maps>', `
          if (sheenOf > 0.0) {
            // Tilt the normal by the slope of the cloth's height across the screen.
            vec3 at = -vViewPosition, dx = dFdx(at), dy = dFdy(at); float h = clothHeight(), hx = dFdx(h), hy = dFdy(h);
            vec3 r1 = cross(dy, normal), r2 = cross(normal, dx); float det = dot(dx, r1);
            normal = normalize(abs(det) * normal - sign(det) * (hx * r1 + hy * r2));
          }`)
        .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
          material.sheenColor = mix(vec3(0.5), diffuseColor.rgb, 0.6) * sheenOf; material.sheenRoughness = 0.72;
          material.clearcoat = coatOf; material.clearcoatRoughness = 0.06;
          // Mirrored lenses: a coloured metal film over dark glass.
          if (vPart == ${M.lens}) { material.specularColor = vec3(0.06) + 0.75 * vec3(vLook[4].w, vLook[5].w, vLook[3].w * 0.0 + hashOf(20.0)); material.specularColorBlended = material.specularColor; material.diffuseColor = vec3(0.01); material.diffuseContribution = vec3(0.01); }`);
    });
    const full = dressed(new THREE.MeshPhysicalMaterial({ sheen: 1, clearcoat: 1 }), 'rider-0', true);
    const mid = dressed(new THREE.MeshStandardMaterial(), 'rider-1', false);
    const low = dressed(new THREE.MeshLambertMaterial(), 'rider-2', false);
    const depth = new THREE.MeshDepthMaterial();
    depth.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, uniforms);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>\n${BEND}`).replace('#include <begin_vertex>', `vec3 transformed;\n${POSITION}`);
    };
    depth.customProgramCacheKey = () => 'rider-depth';
    this.materials = [full, mid, low, depth];
    this.levels = ([full, mid, low] as THREE.Material[]).map((mat, k) => {
      const shape = riderMesh(k as 0 | 1 | 2);
      const g = new THREE.InstancedBufferGeometry();
      g.setIndex(shape.getIndex());
      for (const [name, a] of Object.entries(shape.attributes)) g.setAttribute(name, a);
      const slots = new THREE.InstancedBufferAttribute(new Float32Array(SLOTS), 1).setUsage(THREE.DynamicDrawUsage);
      g.setAttribute('aSlot', slots);
      g.instanceCount = 0;
      const mesh = new THREE.Mesh(g, mat);
      mesh.customDepthMaterial = depth;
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
