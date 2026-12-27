import * as THREE from 'three/webgpu';
import { abs, float, Fn, fwidth, length, max, mix, positionGeometry, smoothstep, step, varying, vec2, vec3, vec4 } from '../rendering/tsl.ts';
import type { Node } from './atmosphere.ts';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const V = THREE.Vector3;
type V3 = THREE.Vector3;
/** Signed distance to a shape, metres: negative inside. */
export type Shape = (x: number, y: number, z: number) => number;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const step01 = (a: number, b: number, v: number) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };
/** Union with a rounded join `k` metres wide. */
export const join = (a: number, b: number, k: number) => { const h = clamp01(0.5 + (0.5 * (b - a)) / k); return b + (a - b) * h - k * h * (1 - h); };
export const cut = (a: number, b: number, k: number) => -join(-a, -b, k);
export const blob = (x: number, y: number, z: number, rx: number, ry: number, rz: number) => {
  const k = Math.hypot(x / rx, y / ry, z / rz);
  const g = Math.hypot(x / (rx * rx), y / (ry * ry), z / (rz * rz));
  return g > 1e-6 ? (k * (k - 1)) / g : -Math.min(rx, ry, rz);
};
export type P3 = readonly [number, number, number];
/** Tapered limb from `a` to `b`; `fold` adds creases from the position along and around it. */
export const limb = (a: P3, b: P3, r0: number, r1: number, fold?: (t: number, turn: number) => number): Shape => {
  const [dx, dy, dz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const l2 = dx * dx + dy * dy + dz * dz;
  return (x, y, z) => {
    const px = x - a[0]; const py = y - a[1]; const pz = z - a[2];
    const t = (px * dx + py * dy + pz * dz) / l2;
    const h = clamp01(t);
    const qx = px - dx * h; const qy = py - dy * h; const qz = pz - dz * h;
    const d = Math.hypot(qx, qy, qz) - (r0 + (r1 - r0) * h);
    return fold && d < 0.05 ? d - fold(t, Math.atan2(qz, qx)) : d;
  };
};

/** Mesh a shape: one vertex per crossed cell, pulled onto the surface. */
export function surface(f: Shape, lo: P3, hi: P3, cell: number): THREE.BufferGeometry {
  const n = [0, 1, 2].map((k) => Math.ceil((hi[k] - lo[k]) / cell) + 1);
  const [nx, ny, nz] = n;
  const v = new Float32Array(nx * ny * nz);
  const at = (i: number, j: number, k: number) => i + nx * (j + ny * k);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) v[at(i, j, k)] = f(lo[0] + i * cell, lo[1] + j * cell, lo[2] + k * cell);
  const id = new Int32Array(v.length).fill(-1);
  const pos: number[] = [];
  const index: number[] = [];
  const c = new Float64Array(8);
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    let inside = 0;
    for (let m = 0; m < 8; m++) { c[m] = v[at(i + (m & 1), j + ((m >> 1) & 1), k + (m >> 2))]; if (c[m] < 0) inside++; }
    if (inside === 0 || inside === 8) continue;
    let sx = 0; let sy = 0; let sz = 0; let count = 0;
    for (let m = 0; m < 8; m++) for (const bit of [1, 2, 4]) {
      if (m & bit || c[m] < 0 === c[m | bit] < 0) continue;
      const t = c[m] / (c[m] - c[m | bit]);
      sx += (m & 1) + (bit === 1 ? t : 0); sy += ((m >> 1) & 1) + (bit === 2 ? t : 0); sz += (m >> 2) + (bit === 4 ? t : 0);
      count++;
    }
    id[at(i, j, k)] = pos.length / 3;
    pos.push(lo[0] + (i + sx / count) * cell, lo[1] + (j + sy / count) * cell, lo[2] + (k + sz / count) * cell);
  }
  const quad = (a: number, b: number, d: number, e: number, flip: boolean) => { if (flip) index.push(a, d, b, b, d, e); else index.push(a, b, d, b, e, d); };
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const a = v[at(i, j, k)] < 0;
    if (a !== v[at(i + 1, j, k)] < 0) quad(id[at(i, j - 1, k - 1)], id[at(i, j, k - 1)], id[at(i, j - 1, k)], id[at(i, j, k)], !a);
    if (a !== v[at(i, j + 1, k)] < 0) quad(id[at(i - 1, j, k - 1)], id[at(i - 1, j, k)], id[at(i, j, k - 1)], id[at(i, j, k)], !a);
    if (a !== v[at(i, j, k + 1)] < 0) quad(id[at(i - 1, j - 1, k)], id[at(i, j - 1, k)], id[at(i - 1, j, k)], id[at(i, j, k)], !a);
  }
  // Light the true shape rather than the mesh, so creases finer than a cell still show.
  const nor = new Float32Array(pos.length);
  const uv = new Float32Array((pos.length / 3) * 2);
  const e = Math.min(0.005, cell * 0.5);
  for (let i = 0; i < pos.length; i += 3) {
    const [x, y, z] = [pos[i], pos[i + 1], pos[i + 2]];
    const g = [f(x + e, y, z) - f(x - e, y, z), f(x, y + e, z) - f(x, y - e, z), f(x, y, z + e) - f(x, y, z - e)];
    const l = Math.hypot(...g) || 1;
    for (let m = 0; m < 3; m++) nor[i + m] = g[m] / l;
    uv.set([(x + z) * 3, y * 3], (i / 3) * 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(index);
  return g;
}

/** Vertex colours from position. */
function dye(g: THREE.BufferGeometry, pick: (x: number, y: number, z: number, out: THREE.Color) => void): THREE.BufferGeometry {
  const p = g.getAttribute('position');
  const a = new Float32Array(p.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < p.count; i++) { pick(p.getX(i), p.getY(i), p.getZ(i), c); c.toArray(a, i * 3); }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

/** Bones: three down the back, then thigh, shin, upper arm and forearm for the -z and the +z side. */
export const BONES = 11;
export const enum B { pelvis, belly, chest, thigh, shin = 5, upper = 7, fore = 9 }
/** Where the joints are while the clothes are cut: facing +x, arms held out and down. */
const side = (z: number) => ({ ankle: [0, -0.88, z * 0.15], knee: [0.02, -0.44, z * 0.12], hip: [0, 0, z * 0.09], shoulder: [0, 0.47, z * 0.18], elbow: [0, 0.27, z * 0.39], hand: [0.02, 0.08, z * 0.58] } as Record<'ankle' | 'knee' | 'hip' | 'shoulder' | 'elbow' | 'hand', P3>);
export const REST = [side(-1), side(1)];
const REST_SPINE = 0.5;

/** Rotation with local y along `up` and local x as near `front` as it can be. */
function basis(up: V3, front: V3, out: THREE.Matrix4): THREE.Matrix4 {
  const y = up.clone().normalize();
  const z = new V().crossVectors(front, y);
  if (z.lengthSq() < 1e-8) z.set(0, 0, 1);
  z.normalize();
  return out.makeBasis(new V().crossVectors(y, z), y, z);
}
/** Bone matrix for a limb: starts at `a`, reaches `b` at its rest length, knee or inner elbow toward `front`. */
function limbBone(a: V3, b: V3, rest: number, front: V3, out: THREE.Matrix4): THREE.Matrix4 {
  const d = b.clone().sub(a);
  const stretch = d.length() / rest;
  return basis(d, front, out).scale(new V(1, stretch, 1)).setPosition(a);
}
const LENGTH = { thigh: 0, shin: 0, upper: 0, fore: 0 };
const FRONT = new V(1, 0, 0);
const restBones: THREE.Matrix4[] = [0, 0.18, 0.38].map((y) => new THREE.Matrix4().makeTranslation(0, y, 0));
{
  const v = (p: P3) => new V(...p);
  for (const [name, a, b] of [['thigh', 'knee', 'hip'], ['shin', 'ankle', 'knee'], ['upper', 'shoulder', 'elbow'], ['fore', 'elbow', 'hand']] as const) {
    LENGTH[name] = v(REST[0][a]).distanceTo(v(REST[0][b]));
    for (const r of REST) restBones.push(limbBone(v(r[a]), v(r[b]), LENGTH[name], FRONT, new THREE.Matrix4()));
  }
}
export const REST_INVERSE = restBones.map((m) => m.clone().invert());

export const mix3 = (a: P3, b: P3, t: number): P3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
/** Segment each bone influences, for skin weights. */
const REACH: [P3, P3, number][] = [
  [[0, -0.03, 0], [0, 0.06, 0], 0.1], [[0, 0.12, 0], [0, 0.24, 0], 0.12], [[0, 0.32, 0], [0, 0.6, 0], 0.13],
  ...REST.map((r): [P3, P3, number] => [r.knee, mix3(r.knee, r.hip, 0.85), 0.085]), ...REST.map((r): [P3, P3, number] => [mix3(r.ankle, r.knee, -0.1), r.knee, 0.075]),
  ...REST.map((r): [P3, P3, number] => [mix3(r.shoulder, r.elbow, 0.12), r.elbow, 0.065]), ...REST.map((r): [P3, P3, number] => [r.elbow, r.hand, 0.055]),
];

/** Tie each vertex to its nearest bones. */
export function skin(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const p = g.getAttribute('position');
  const ids = new Uint8Array(p.count * 4);
  const weights = new Float32Array(p.count * 4);
  const shapes = REACH.map(([a, b, r]) => limb(a, b, r, r));
  for (let i = 0; i < p.count; i++) {
    // A leg never drags cloth from the other side, so the seat stays whole in a wide stance.
    const own = (k: number) => (k >= B.thigh && k < B.upper ? step01(-0.03, 0.05, p.getZ(i) * ((k - B.thigh) % 2 ? 1 : -1)) : 1);
    const near = shapes.map((f, k) => ({ k, w: own(k) / Math.max(0.012, f(p.getX(i), p.getY(i), p.getZ(i)) + 0.04) ** 4 })).sort((a, b) => b.w - a.w).slice(0, 4);
    const total = near.reduce((n, q) => n + q.w, 0);
    near.forEach((q, m) => { ids[i * 4 + m] = q.k; weights[i * 4 + m] = q.w / total; });
  }
  g.setAttribute('skinIndex', new THREE.BufferAttribute(ids, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(weights, 4));
  return g;
}

/** Creases gather at the joint in the middle of a sleeve or leg and at its cuff. */
const creases = (size: number, phase: number, from: number, to: number) => (t: number, turn: number) => {
  const u = from + (to - from) * t;
  const bunch = Math.exp(-(((u - 0.5) / 0.13) ** 2)) + 1.1 * step01(0.8, 1, u) + 0.22;
  const wave = Math.sin(u * 62 + 2.2 * Math.sin(turn + phase) + Math.sin(turn * 2 - phase * 2)) + 0.6 * Math.sin(u * 37 - 2.6 * Math.sin(turn * 1.0 + phase * 3));
  return size * bunch * wave;
};

/** A hood lying on the back: a flat, folded bag under a soft rim that runs round the neck. */
export function hoodShape(fine: boolean): Shape {
  const rim: Shape[] = [];
  const at: P3[] = [[0.02, 0.555, -0.098], [-0.05, 0.6, -0.094], [-0.108, 0.602, -0.045], [-0.108, 0.602, 0.045], [-0.05, 0.6, 0.094], [0.02, 0.555, 0.098]];
  for (let i = 0; i < 5; i++) rim.push(limb(at[i], at[i + 1], i === 0 ? 0.012 : 0.022, i === 4 ? 0.012 : 0.022));
  const k = fine ? 1 : 0;
  return (x, y, z) => {
    // Hangs to a rounded point between the shoulder blades.
    let d = blob(x + 0.118 + 0.12 * (y - 0.5), y - 0.5, z, 0.043, 0.115, 0.075 + 0.05 * step01(0.4, 0.56, y));
    let r = rim[0](x, y, z);
    for (let i = 1; i < 5; i++) r = join(r, rim[i](x, y, z), 0.02);
    d = join(d, r, 0.035);
    d = cut(d, -blob(x + 0.055, y - 0.64, z, 0.05, 0.08, 0.078), 0.02);
    return d - k * 0.0045 * Math.sin(y * 62 + 9 * Math.abs(z) * 3 + 1.5 * Math.sin(z * 23)) * step01(0.6, 0.5, y);
  };
}

export function jacketShape(fine: boolean, hood = true): Shape {
  const k = fine ? 1 : 0;
  const arms = REST.flatMap((r, i) => [
    limb(mix3(r.shoulder, r.elbow, -0.02), r.elbow, 0.074, 0.067, creases(0.0034 * k, i * 2 + 1, 0, 0.5)),
    limb(r.elbow, mix3(r.elbow, r.hand, 0.92), 0.069, 0.058, creases(0.0034 * k, i * 2 + 1, 0.5, 1)),
  ]);
  // Shoulders slope from the neck to the arms, and the sleeves grow out of them without a corner.
  const yoke = [-1, 1].map((s) => limb([-0.014, 0.5, s * 0.035], [-0.01, 0.452, s * 0.158], 0.082, 0.07));
  const bag = hood ? hoodShape(fine) : null;
  const collar = limb([-0.012, 0.5, 0], [0.004, 0.64, 0], 0.09, 0.084);
  return (x, y, z) => {
    // Trunk: broad chest, eased waist, a hem that hangs clear of the hips.
    const sag = k * (0.0042 * Math.sin(y * 44 + 2 * Math.sin(z * 11) + x * 9) * (step01(0.3, 0.05, y) + 0.3) + 0.002 * Math.sin(z * 58 + y * 17));
    let d = join(blob(x + 0.005, y - 0.32, z, 0.148, 0.235, 0.2), blob(x, y - 0.03, z, 0.166, 0.27, 0.198), 0.09);
    for (const s of yoke) d = join(d, s(x, y, z), 0.06);
    d -= sag;
    for (const a of arms) d = join(d, a(x, y, z), 0.035 + 0.03 * step01(0.3, 0.42, y));
    // Stand-up collar and the hood lying behind it.
    d = join(d, collar(x, y, z), 0.045);
    if (bag) d = join(d, bag(x, y, z), 0.015);
    // Open bottom edge and neck.
    d = cut(d, -(y + 0.085 + 0.008 * Math.sin(z * 16)), 0.02);
    // The collar comes up to the chin, higher behind than in front, over the neck warmer.
    return cut(d, y - 0.628 + 0.2 * x, 0.012);
  };
}

export function pantsShape(fine: boolean): Shape {
  const k = fine ? 1 : 0;
  const legs = REST.map((r, i) => {
    const thigh = limb(mix3(r.knee, r.hip, 1.02), r.knee, 0.1, 0.087, creases(0.004 * k, i * 2 + 2, 0, 0.5));
    const shin = limb(r.knee, mix3(r.knee, r.ankle, 0.9), 0.089, 0.093, creases(0.0046 * k, i * 2 + 2, 0.5, 1));
    // Keep the thighs apart below the seat, or a wide stance would stretch the cloth between them into a skirt.
    const own = i ? 1 : -1;
    const gap = fine ? 0.02 : 0.036;
    // A round knee, or a bent leg seen from above ends like a sawn-off pipe.
    const cap = (x: number, y: number, z: number) => blob(x - r.knee[0] - 0.016, y - r.knee[1], z - r.knee[2], 0.094, 0.098, 0.088);
    return (x: number, y: number, z: number) => cut(cut(join(join(thigh(x, y, z), shin(x, y, z), 0.03), cap(x, y, z), 0.03), -(y + 0.79), 0.012), gap * step01(-0.09, -0.15, y) - own * z - 0.2 * step01(-0.12, -0.08, y), 0.02);
  });
  return (x, y, z) => join(blob(x, y - 0.0, z, 0.122, 0.13, 0.152), join(legs[0](x, y, z), legs[1](x, y, z), 0.02), 0.05);
}

const col = (s: string) => new THREE.Color(s);

/** Outer clothing for the player, about 1.2 cm between vertices. */
export function outfit(): { jacket: THREE.BufferGeometry; torso: THREE.BufferGeometry; pants: THREE.BufferGeometry } {
  const jacket = skin(surface(jacketShape(true), [-0.22, -0.2, -0.72], [0.22, 0.64, 0.72], 0.0125));
  // The same jacket for looking out through the rider's own eyes: the waist and the sleeves, each closed with a round
  // end. Nearer than that a coat only blocks the view of the board, and a shoulder would fill a corner of the lens.
  const whole = jacketShape(true, false);
  const torso = skin(surface((x, y, z) => { const a = Math.abs(z); return cut(whole(x, y, z), Math.min(0.315 - a, cut(a - 0.185, y - 0.27, 0.03)), 0.05); }, [-0.22, -0.2, -0.72], [0.22, 0.52, 0.72], 0.0125));
  const pants = skin(surface(pantsShape(true), [-0.2, -0.9, -0.3], [0.22, 0.19, 0.3], 0.0125));
  const cloth = col('#2c3a4b'); const patch = col('#1b242f');
  dye(pants, (x, y, z, c) => {
    c.copy(cloth).lerp(patch, Math.max(step01(-0.7, -0.712, y), x < -0.02 ? step01(0.02, 0, y) * step01(-0.16, -0.14, y) : 0));
    // Outer seam.
    c.lerp(patch, 0.7 * step01(0.008, 0.003, Math.abs(x - 0.01)) * step01(0.14, 0.16, Math.abs(z)));
  });
  return { jacket, torso, pants };
}

export interface Joints { ankle: [V3, V3]; knee: [V3, V3]; hip: [V3, V3]; shoulder: [V3, V3]; elbow: [V3, V3]; hand: [V3, V3] }
/**
 * Place every bone for a pose. `mirror` is +1 when index 1 is the wearer's +z side (chest facing +x), -1 when
 * index 0 is; `toes` points out of each boot. Returns which way the chest faces.
 */
export function clothe(j: Joints, toes: readonly [V3, V3], mirror: number, bones: readonly THREE.Matrix4[]): { facing: V3; chest: THREE.Quaternion } {
  const pelvis = j.hip[0].clone().add(j.hip[1]).multiplyScalar(0.5);
  const spine = j.shoulder[0].clone().add(j.shoulder[1]).multiplyScalar(0.5).sub(pelvis);
  const hips = j.hip[1].clone().sub(j.hip[0]).multiplyScalar(mirror).normalize();
  const shoulders = j.shoulder[1].clone().sub(j.shoulder[0]).multiplyScalar(mirror).normalize();
  const front = (across: V3) => new V().crossVectors(spine, across);
  const stretch = new V(1, spine.length() / REST_SPINE, 1);
  const chest = new THREE.Quaternion().setFromRotationMatrix(basis(spine, front(shoulders), bones[B.chest]));
  const facing = new V(1, 0, 0).applyQuaternion(chest);
  const back = (k: number, up: number, behind: number) => bones[k].scale(stretch).setPosition(pelvis.clone().addScaledVector(spine, up / REST_SPINE).addScaledVector(facing, behind));
  back(B.chest, 0.38, -0.012);
  basis(spine, front(hips), bones[B.pelvis]);
  back(B.pelvis, 0, 0);
  // Rounded back: the belly sits behind the straight line from hips to collar.
  basis(spine, front(hips.add(shoulders)), bones[B.belly]);
  back(B.belly, 0.18, -0.025);
  for (let i = 0; i < 2; i++) {
    const cutFor = mirror > 0 ? i : 1 - i;
    const bend = j.knee[i].clone().sub(j.ankle[i]).sub(j.hip[i].clone().sub(j.ankle[i]).multiplyScalar(0.5)).addScaledVector(toes[i], 0.12);
    limbBone(j.knee[i], j.hip[i], LENGTH.thigh, bend, bones[B.thigh + cutFor]);
    limbBone(j.ankle[i], j.knee[i], LENGTH.shin, bend, bones[B.shin + cutFor]);
    const inner = j.shoulder[i].clone().add(j.hand[i]).multiplyScalar(0.5).sub(j.elbow[i]).addScaledVector(facing, 0.05);
    limbBone(j.shoulder[i], j.elbow[i], LENGTH.upper, inner, bones[B.upper + cutFor]);
    limbBone(j.elbow[i], j.hand[i], LENGTH.fore, inner, bones[B.fore + cutFor]);
  }
  return { facing, chest };
}

/** The upper of a boot, without its sole: what straps and highback are moulded round. */
const upper: Shape = (() => {
  const foot = limb([-0.045, 0.062, 0], [0.128, 0.05, 0], 0.058, 0.05);
  const shaft = limb([-0.048, 0.09, 0], [-0.026, 0.27, 0], 0.064, 0.074);
  return (x, y, z) => join(join(foot(x, y * 0.95, z), shaft(x, y, z), 0.055), blob(x + 0.068, y - 0.05, z, 0.05, 0.05, 0.048), 0.02);
})();
/** Snowboard boot, toes toward +x, sole at y = 0: cuff, tongue under its laces, toe cap and a welted sole. */
export function bootShape(): THREE.BufferGeometry {
  const g = surface((x, y, z) => {
    let d = upper(x, y, z);
    // The tongue stands proud between the lacing, and the laces cross it.
    const instep = step01(-0.01, 0.02, x) * step01(0.075, 0.1, y) * step01(0.27, 0.24, y);
    d -= 0.006 * instep * step01(0.036, 0.026, Math.abs(z));
    d -= 0.0035 * instep * step01(0.044, 0.036, Math.abs(z)) * step01(0.2, 0.7, Math.sin(y * 210 + Math.abs(z) * 60));
    // Padded collar, a seam round the toe cap.
    d -= 0.006 * step01(0.236, 0.25, y);
    d += 0.0025 * step01(0.006, 0.002, Math.abs(x - 0.098 + 0.25 * y)) * step01(0.1, 0.08, y);
    const sole = Math.max(Math.abs(y - 0.013) - 0.013, Math.hypot(Math.max(0, Math.abs(x - 0.036) - 0.094), z) - 0.06);
    return cut(join(d, sole, 0.005), Math.max(-y, y - 0.262), 0.01);
  }, [-0.15, -0.02, -0.11], [0.22, 0.3, 0.11], 0.0075);
  const body = col('#2b2f37'); const rubber = col('#0d0e10'); const trim = col('#a9adb2'); const cap = col('#17191d');
  return dye(g, (x, y, z, c) => {
    c.copy(body).lerp(cap, Math.max(step01(0.096, 0.1, x + 0.25 * y) * step01(0.1, 0.09, y), step01(-0.075, -0.082, x)));
    c.lerp(rubber, step01(0.03, 0.024, y));
    if (y > 0.236) c.lerp(trim, 0.3);
    if (x > -0.01 && Math.abs(z) < 0.044 && y > 0.085 && y < 0.25) c.lerp(trim, 0.75 * step01(0.3, 0.7, Math.sin(y * 210 + Math.abs(z) * 60)));
  });
}

/** A binding in the boot's own frame: baseplate with its side rails, a highback leaning into the calf, ankle and toe straps with ratchets. */
export function bindingShape(): THREE.BufferGeometry {
  const size = 0.0065;
  const shell = (off: number, thick: number): Shape => (x, y, z) => Math.abs(upper(x, y, z) - off - thick / 2) - thick / 2;
  const plate = surface((x, y, z) => {
    const a = Math.abs(z);
    const deck = Math.max(Math.abs(y + 0.002) - 0.008, Math.hypot(Math.max(0, Math.abs(x - 0.015) - 0.085), z) - 0.066);
    // Rails rise beside the boot and meet in a hoop behind the heel.
    const rail = Math.max(Math.abs(Math.hypot(Math.min(0, x + 0.03), a) - 0.074) - 0.006, x - 0.07, -(x + 0.12), y - 0.05 + 0.35 * Math.max(0, x) - 0.2 * Math.max(0, -x - 0.05), -(y + 0.008));
    return join(deck, rail, 0.008);
  }, [-0.13, -0.03, -0.1], [0.13, 0.09, 0.1], size);
  const back = surface((x, y, z) => {
    const t = (y - 0.045) / 0.2;
    // Wide at the heel cup, waisted, and rounded off at the calf; a window saves weight.
    const wide = 0.07 - 0.016 * Math.sin(Math.PI * Math.min(1, Math.max(0, t)));
    let d = Math.max(shell(0.006, 0.009)(x, y, z), x + 0.045 - 0.1 * (y - 0.1), Math.abs(z) - wide, 0.045 - y, Math.hypot(Math.max(0, y - 0.2), z) - 0.068);
    d = Math.max(d, 0.021 - Math.hypot(z, Math.max(0, Math.abs(y - 0.115) - 0.018)));
    return d;
  }, [-0.16, 0.03, -0.1], [0, 0.29, 0.1], size);
  const strap = (at: number, lean: number, half: number, low: number) => surface((x, y, z) => {
    const u = x - at + lean * (y - 0.08);
    const taper = half * (0.62 + 0.38 * step01(0.075, 0.03, Math.abs(z)));
    return Math.max(shell(0.002, 0.009)(x, y, z), Math.abs(u) - taper, low - y);
  }, [-0.12, 0.01, -0.1], [0.21, 0.2, 0.1], size);
  const dyed = (g: THREE.BufferGeometry, main: string, second: string, edge: (x: number, y: number, z: number) => number) => {
    const a = col(main); const b = col(second);
    return dye(g, (x, y, z, c) => c.copy(a).lerp(b, edge(x, y, z)));
  };
  const parts = [
    dyed(plate, '#1a1d22', '#2f353d', (_x, y) => step01(0.03, 0.045, y)),
    dyed(back, '#14766f', '#0d3f3c', (_x, y) => step01(0.21, 0.22, y)),
    dyed(strap(0.012, 0.55, 0.027, 0.03), '#48515c', '#14766f', (_x, y, z) => step01(0.012, 0.009, Math.abs(z)) * step01(0.08, 0.09, y)),
    dyed(strap(0.122, 0.2, 0.018, 0.026), '#48515c', '#6d7883', (_x, _y, z) => step01(0.02, 0.016, Math.abs(z))),
  ];
  // Ratchets and their ladders on the outer side.
  for (const [x, y, z, tilt] of [[0.022, 0.082, 0.066, 0.5], [0.118, 0.05, 0.062, 0.35]] as const) {
    const m = new THREE.Matrix4().makeRotationX(tilt).setPosition(x, y, z);
    parts.push(dye(new THREE.BoxGeometry(0.036, 0.034, 0.013).applyMatrix4(m), (_x, _y, _z, c) => c.set('#aab2bb')));
    parts.push(dye(new THREE.BoxGeometry(0.026, 0.016, 0.02).translate(0, 0.012, 0.004).applyMatrix4(m), (_x, _y, _z, c) => c.set('#e06a35')));
  }
  return mergeGeometries(parts.map((p) => { const g = p.index ? p.toNonIndexed() : p; g.deleteAttribute('uv'); return g; }));
}

/**
 * Jacket panels, painted per pixel from where the cloth lay before it was bent: dark shoulders and cuffs,
 * a seam between the panels, the zip and two pocket outlines.
 */
export function panels(own = false): Node {
  return Fn(() => {
    const cut: Node = varying(positionGeometry);
    const a = abs(cut.z).toVar();
    const w = max(fwidth(cut.y).add(fwidth(a)), 0.0008).toVar();
    // Seen by their wearer, sleeves are one colour up to where they end.
    const line = float(0.40).sub(max(0, a.sub(0.2)).mul(0.35)).add(own ? step(0.3, a) : 0).toVar();
    const deep = vec3(0.028, 0.032, 0.040);
    const seam = vec3(0.17, 0.035, 0.012);
    const over = (x: Node): Node => smoothstep(w.negate(), w, x);
    const within = (x: Node, r: number): Node => smoothstep(r, w.add(r), x).oneMinus();
    const cloth = mix(vec3(0.56, 0.095, 0.028), deep, max(over(cut.y.sub(line)), over(a.sub(0.525)))).toVar();
    cloth.assign(mix(cloth, seam, within(abs(cut.y.sub(line).add(0.012)), 0.0025).mul(0.75).mul(step(a, 0.52))));
    const front = step(0.05, cut.x);
    cloth.assign(mix(cloth, deep, within(a, 0.007).mul(0.85).mul(front)));
    cloth.assign(mix(cloth, seam, within(abs(length(vec2(cut.y.sub(0.02), a.sub(0.1).mul(0.55))).sub(0.045)), 0.002).mul(0.7).mul(front)));
    return vec4(cloth, 1);
  })() as Node;
}

/** Loosely closed winter glove; fingers along +y, thumb toward +x, with a ribbed gauntlet drawn over the sleeve. */
export function gloveShape(): { hand: THREE.BufferGeometry; cuff: THREE.BufferGeometry } {
  // Little finger to index: each tapers, has its own length, and curls round an unseen grip.
  const fingers = [[0.036, 0.8], [0.012, 0.97], [-0.012, 1.02], [-0.036, 0.92]].map(([z, l]) => {
    const a: P3 = [-0.006, 0.036, z]; const b: P3 = [0.004, 0.036 + 0.036 * l, z * 1.04]; const c: P3 = [0.03, 0.036 + 0.058 * l, z * 1.0]; const d: P3 = [0.055, 0.036 + 0.047 * l, z * 0.94];
    return [limb(a, b, 0.0142, 0.0135), limb(b, c, 0.0135, 0.0125), limb(c, d, 0.0125, 0.0105)];
  });
  const thumb = [limb([0.008, -0.022, 0.03], [0.036, 0.006, 0.046], 0.019, 0.0165), limb([0.036, 0.006, 0.046], [0.056, 0.034, 0.036], 0.0165, 0.0125)];
  const cuff = limb([0, -0.118, 0], [0, -0.036, 0], 0.073, 0.045);
  const hand = surface((x, y, z) => {
    let d = blob(x + 0.002, y - 0.008, z, 0.027, 0.056, 0.05);
    // Padded knuckles across the back of the hand.
    d = join(d, limb([-0.016, 0.03, -0.034], [-0.016, 0.03, 0.034], 0.013, 0.013)(x, y, z), 0.01);
    for (const f of fingers) { let one = f[0](x, y, z); one = join(one, f[1](x, y, z), 0.006); one = join(one, f[2](x, y, z), 0.005); d = join(d, one, y > 0.045 ? 0.0015 : 0.006); }
    d = join(d, join(thumb[0](x, y, z), thumb[1](x, y, z), 0.008), 0.01);
    return join(d, limb([0, -0.05, 0], [0, -0.02, 0], 0.034, 0.034)(x, y, z), 0.014);
  }, [-0.09, -0.1, -0.09], [0.1, 0.12, 0.09], 0.0052);
  // The cuff is a piece of its own: it follows the forearm while the hand turns at the wrist.
  const gauntlet = surface((x, y, z) => {
    // Gauntlet: elastic ribs at the wrist, then a flared, hemmed cuff.
    const ribs = 0.0022 * Math.sin(y * 420) * step01(-0.088, -0.08, y) * step01(-0.036, -0.044, y);
    return cut(cuff(x, y, z) + 0.005 * Math.exp(-(((y + 0.06) / 0.016) ** 2)) - ribs, -(y + 0.12), 0.004);
  }, [-0.09, -0.14, -0.09], [0.09, 0.03, 0.09], 0.0055);
  const leather = col('#22262c'); const pad = col('#3a4149'); const rib = col('#14181d'); const cuffColor = col('#c9502c');
  const paint = (x: number, y: number, z: number, c: THREE.Color) => {
    c.copy(leather).lerp(pad, step01(-0.012, -0.02, x) * step01(0.0, 0.012, y) * step01(0.046, 0.04, Math.abs(z)));
    c.lerp(rib, step01(-0.036, -0.044, y) * (0.55 + 0.45 * Math.sin(y * 420)));
    c.lerp(cuffColor, step01(-0.086, -0.09, y) * step01(-0.112, -0.108, y));
  };
  return { hand: dye(hand, paint), cuff: dye(gauntlet, paint) };
}

/** Helmet, face, neck gaiter and goggles, looking toward +x with the head's centre at the origin. */
export function headShapes(): { helmet: THREE.BufferGeometry; face: THREE.BufferGeometry; frame: THREE.BufferGeometry; lens: THREE.BufferGeometry; strap: THREE.BufferGeometry } {
  const box: [P3, P3] = [[-0.19, -0.3, -0.16], [0.2, 0.18, 0.16]];
  const shell: Shape = (x, y, z) => blob(x + 0.008, y - 0.02, z, 0.146, 0.134, 0.122);
  const helmet = surface((x, y, z) => {
    let d = shell(x, y, z);
    // Ear pads reach down at the sides; the front is open from the brow.
    d = join(d, blob(x + 0.015, y + 0.06, Math.abs(z) - 0.09, 0.055, 0.07, 0.024), 0.02);
    const opening = Math.max(-(x - 0.035 + 0.25 * (y - 0.03)), y - 0.052);
    d = cut(d, -opening, 0.014);
    // Brim and vents.
    d = join(d, blob(x - 0.122, y - 0.063, z, 0.035, 0.007, 0.085), 0.012);
    for (const v of [-0.045, 0, 0.045]) d = cut(d, -blob(x - 0.0, y - 0.15, z - v, 0.045, 0.018, 0.009), 0.006);
    return cut(d, -(y + 0.09 + 0.25 * x), 0.012);
  }, ...box, 0.0085);
  const hard = col('#e9e6de'); const trim = col('#22262c');
  dye(helmet, (_x, y, z, c) => c.copy(hard).lerp(trim, step01(0.013, 0.007, Math.abs(z)) * step01(0.05, 0.06, y) * 0.9));
  const face = surface((x, y, z) => {
    let d = blob(x - 0.012, y + 0.035, z, 0.1, 0.125, 0.082);
    d = join(d, blob(x - 0.112, y + 0.045, z, 0.02, 0.026, 0.014), 0.02);
    d -= 0.0025 * Math.sin(y * 120 + 3 * Math.sin(z * 22)) * step01(-0.06, -0.09, y);
    return join(d, limb([-0.035, -0.23, 0], [-0.005, -0.08, 0], 0.052, 0.07)(x, y, z), 0.03);
  }, ...box, 0.0085);
  const cheek = col('#c98e6c'); const wool = col('#1f3b45');
  dye(face, (x, y, z, c) => c.copy(cheek).lerp(wool, step01(-0.058, -0.064, y + 0.012 * Math.cos(z * 30) - 0.05 * Math.max(0, 0.05 - x))));
  const visor = (r: number, tall: number, wide: number): Shape => (x, y, z) => cut(blob(x + 0.02, y - 0.006, z, 0.142 + r, 0.2, 0.103 + r), Math.max(Math.abs(y - 0.006 + 0.012 * Math.exp(-((z / 0.018) ** 2))) - tall, wide - x), 0.012);
  const frame = surface(visor(0, 0.045, 0.028), ...box, 0.0075);
  const lens = surface(visor(0.006, 0.034, 0.05), ...box, 0.0075);
  // The strap runs over the shell to the back of the head.
  const strap = surface((x, y, z) => cut(Math.max(shell(x, y, z) - 0.0055, -(shell(x, y, z) + 0.006)), Math.max(Math.abs(y - 0.012 + 0.12 * x) - 0.017, x - 0.075), 0.004), ...box, 0.0065);
  return { helmet, face, frame, lens, strap };
}

/** Fine ripstop weave with soft rumples, for bump mapping. */
export function fabricBump(): THREE.Texture {
  const n = 256;
  const data = new Uint8Array(n * n * 4);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const u = (i / n) * Math.PI * 2;
    const v = (j / n) * Math.PI * 2;
    const rumple = Math.sin(v * 3 + 1.8 * Math.sin(u * 2) + Math.sin(u * 3 + v)) * 0.5 + Math.sin(u * 5 - 2 * Math.sin(u + v * 2)) * 0.3;
    const weave = Math.sin(u * 64) * Math.sin(v * 64);
    const rip = i % 16 === 0 || j % 16 === 0 ? 1 : 0;
    const k = (j * n + i) * 4;
    data.fill(128 + rumple * 52 + weave * 9 + rip * 12, k, k + 4);
  }
  const t = new THREE.DataTexture(data, n, n);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}
