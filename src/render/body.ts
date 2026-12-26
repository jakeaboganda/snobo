import * as THREE from 'three';

const V = THREE.Vector3;
type V3 = THREE.Vector3;
/** Signed distance to a shape, metres: negative inside. */
type Shape = (x: number, y: number, z: number) => number;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const step01 = (a: number, b: number, v: number) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };
/** Union with a rounded join `k` metres wide. */
const join = (a: number, b: number, k: number) => { const h = clamp01(0.5 + (0.5 * (b - a)) / k); return b + (a - b) * h - k * h * (1 - h); };
const cut = (a: number, b: number, k: number) => -join(-a, -b, k);
const blob = (x: number, y: number, z: number, rx: number, ry: number, rz: number) => {
  const k = Math.hypot(x / rx, y / ry, z / rz);
  const g = Math.hypot(x / (rx * rx), y / (ry * ry), z / (rz * rz));
  return g > 1e-6 ? (k * (k - 1)) / g : -Math.min(rx, ry, rz);
};
type P3 = readonly [number, number, number];
/** Tapered limb from `a` to `b`; `fold` adds creases from the position along and around it. */
const limb = (a: P3, b: P3, r0: number, r1: number, fold?: (t: number, turn: number) => number): Shape => {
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
function surface(f: Shape, lo: P3, hi: P3, cell: number): THREE.BufferGeometry {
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
const REST = [side(-1), side(1)];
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

const mix3 = (a: P3, b: P3, t: number): P3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
/** Segment each bone influences, for skin weights. */
const REACH: [P3, P3, number][] = [
  [[0, -0.03, 0], [0, 0.06, 0], 0.1], [[0, 0.12, 0], [0, 0.24, 0], 0.12], [[0, 0.32, 0], [0, 0.6, 0], 0.13],
  ...REST.map((r): [P3, P3, number] => [r.knee, mix3(r.knee, r.hip, 0.85), 0.085]), ...REST.map((r): [P3, P3, number] => [mix3(r.ankle, r.knee, -0.1), r.knee, 0.075]),
  ...REST.map((r): [P3, P3, number] => [mix3(r.shoulder, r.elbow, 0.12), r.elbow, 0.065]), ...REST.map((r): [P3, P3, number] => [r.elbow, r.hand, 0.055]),
];

/** Tie each vertex to its nearest bones. */
function skin(g: THREE.BufferGeometry): THREE.BufferGeometry {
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

function jacketShape(fine: boolean): Shape {
  const k = fine ? 1 : 0;
  const arms = REST.flatMap((r, i) => [
    limb(mix3(r.shoulder, r.elbow, -0.05), r.elbow, 0.081, 0.069, creases(0.0034 * k, i * 2 + 1, 0, 0.5)),
    limb(r.elbow, mix3(r.elbow, r.hand, 0.92), 0.069, 0.058, creases(0.0034 * k, i * 2 + 1, 0.5, 1)),
  ]);
  const yoke = limb([-0.012, 0.462, -0.13], [-0.012, 0.462, 0.13], 0.088, 0.088);
  return (x, y, z) => {
    // Trunk: broad chest, eased waist, a hem that hangs clear of the hips.
    const sag = k * (0.0042 * Math.sin(y * 44 + 2 * Math.sin(z * 11) + x * 9) * (step01(0.3, 0.05, y) + 0.3) + 0.002 * Math.sin(z * 58 + y * 17));
    let d = join(blob(x + 0.005, y - 0.32, z, 0.148, 0.235, 0.2), blob(x, y - 0.03, z, 0.158, 0.27, 0.192), 0.09);
    d = join(d, yoke(x, y, z), 0.06) - sag;
    for (const a of arms) d = join(d, a(x, y, z), 0.035);
    // Stand-up collar and the hood lying behind it.
    d = join(d, limb([-0.012, 0.52, 0], [0, 0.6, 0], 0.082, 0.078)(x, y, z), 0.03);
    d = join(d, blob(x + 0.105, y - 0.52, z, 0.062, 0.07, 0.115), 0.025);
    // Open bottom edge and neck.
    d = cut(d, -(y + 0.085 + 0.008 * Math.sin(z * 16)), 0.02);
    return cut(d, y - 0.6, 0.012);
  };
}

function pantsShape(fine: boolean): Shape {
  const k = fine ? 1 : 0;
  const legs = REST.map((r, i) => {
    const thigh = limb(mix3(r.knee, r.hip, 1.02), r.knee, 0.1, 0.087, creases(0.004 * k, i * 2 + 2, 0, 0.5));
    const shin = limb(r.knee, mix3(r.knee, r.ankle, 0.94), 0.089, 0.098, creases(0.0046 * k, i * 2 + 2, 0.5, 1));
    // Keep the thighs apart below the seat, or a wide stance would stretch the cloth between them into a skirt.
    const own = i ? 1 : -1;
    const gap = fine ? 0.02 : 0.036;
    return (x: number, y: number, z: number) => cut(cut(join(thigh(x, y, z), shin(x, y, z), 0.03), -(y + 0.845), 0.012), gap * step01(-0.09, -0.15, y) - own * z - 0.2 * step01(-0.12, -0.08, y), 0.02);
  });
  return (x, y, z) => join(blob(x, y - 0.0, z, 0.128, 0.13, 0.158), join(legs[0](x, y, z), legs[1](x, y, z), 0.02), 0.05);
}

const col = (s: string) => new THREE.Color(s);

/** Outer clothing for the player, about 1.2 cm between vertices. */
export function outfit(): { jacket: THREE.BufferGeometry; sleeves: THREE.BufferGeometry; pants: THREE.BufferGeometry } {
  const jacket = skin(surface(jacketShape(true), [-0.22, -0.2, -0.72], [0.22, 0.64, 0.72], 0.0125));
  // The arms alone, for looking out through the rider's own eyes.
  const index = jacket.getIndex()!.array;
  const bone = jacket.getAttribute('skinIndex');
  const arm = (v: number) => bone.getX(v) >= B.upper;
  const kept: number[] = [];
  for (let i = 0; i < index.length; i += 3) if (arm(index[i]) && arm(index[i + 1]) && arm(index[i + 2])) kept.push(index[i], index[i + 1], index[i + 2]);
  const sleeves = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(jacket.attributes)) sleeves.setAttribute(name, a);
  sleeves.setIndex(kept);
  const pants = skin(surface(pantsShape(true), [-0.2, -0.9, -0.3], [0.22, 0.19, 0.3], 0.0125));
  const cloth = col('#2c3a4b'); const patch = col('#1b242f');
  dye(pants, (x, y, z, c) => {
    c.copy(cloth).lerp(patch, Math.max(step01(-0.7, -0.712, y), x < -0.02 ? step01(0.02, 0, y) * step01(-0.16, -0.14, y) : 0));
    // Outer seam.
    c.lerp(patch, 0.7 * step01(0.008, 0.003, Math.abs(x - 0.01)) * step01(0.14, 0.16, Math.abs(z)));
  });
  return { jacket, sleeves, pants };
}

/** Which instance colour a vertex takes: `aPart.x` the first, `aPart.y` the second, otherwise its own. */
function parts(g: THREE.BufferGeometry, pick: (x: number, y: number, z: number, own: THREE.Color) => 0 | 1 | 2): THREE.BufferGeometry {
  const p = g.getAttribute('position');
  const part = new Float32Array(p.count * 2);
  let i = 0;
  dye(g, (x, y, z, c) => { const k = pick(x, y, z, c.setRGB(0, 0, 0)); if (k) part[i * 2 + k - 1] = 1; i++; });
  g.setAttribute('aPart', new THREE.BufferAttribute(part, 2));
  g.deleteAttribute('uv');
  return g;
}

/** Whole clothed figure for everybody else, in one light mesh with the same bones. */
export function bystander(): THREE.BufferGeometry {
  const j = jacketShape(false);
  const p = pantsShape(false);
  const feet = REST.map((r) => limb([r.ankle[0] - 0.03, r.ankle[1] - 0.0, r.ankle[2]], [r.ankle[0] + 0.12, r.ankle[1] - 0.02, r.ankle[2]], 0.07, 0.062));
  const mitts = REST.map((r) => limb(mix3(r.elbow, r.hand, 0.95), mix3(r.elbow, r.hand, 1.25), 0.052, 0.046));
  const extra: Shape = (x, y, z) => Math.min(feet[0](x, y, z), feet[1](x, y, z), mitts[0](x, y, z), mitts[1](x, y, z));
  const g = skin(surface((x, y, z) => Math.min(j(x, y, z), p(x, y, z), extra(x, y, z)), [-0.24, -1.02, -0.76], [0.26, 0.68, 0.76], 0.04));
  return parts(g, (x, y, z, own) => {
    const jd = j(x, y, z); const pd = p(x, y, z); const ed = extra(x, y, z);
    if (ed <= jd && ed <= pd) { own.set('#1c1f24'); return 0; }
    return jd <= pd ? 1 : 2;
  });
}

/** Their helmet, goggles and lower face, looking toward +x. */
export function bystanderHead(): THREE.BufferGeometry {
  const shell: Shape = (x, y, z) => cut(blob(x + 0.006, y - 0.015, z, 0.142, 0.136, 0.122), -Math.max(-(x - 0.03), y - 0.05), 0.012);
  const goggles: Shape = (x, y, z) => cut(blob(x + 0.01, y - 0.004, z, 0.142, 0.2, 0.108), Math.max(Math.abs(y - 0.004) - 0.042, 0.02 - x), 0.012);
  const face: Shape = (x, y, z) => join(blob(x - 0.012, y + 0.035, z, 0.1, 0.125, 0.082), limb([-0.03, -0.22, 0], [-0.005, -0.08, 0], 0.068, 0.07)(x, y, z), 0.03);
  const g = surface((x, y, z) => Math.min(shell(x, y, z), goggles(x, y, z), face(x, y, z)), [-0.18, -0.3, -0.16], [0.18, 0.18, 0.16], 0.02);
  return parts(g, (x, y, z, own) => {
    const s = shell(x, y, z); const o = goggles(x, y, z); const f = face(x, y, z);
    if (o <= s && o <= f) { own.set('#14100d'); return 0; }
    if (s <= f) return 1;
    own.set(y > -0.065 && x > 0 ? '#c08a6a' : '#2b3138');
    return 0;
  });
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

/** Snowboard boot, toes toward +x, sole at y = 0. */
export function bootShape(): THREE.BufferGeometry {
  const foot = limb([-0.045, 0.062, 0], [0.125, 0.052, 0], 0.056, 0.047);
  const shaft = limb([-0.045, 0.09, 0], [-0.03, 0.235, 0], 0.063, 0.071);
  const g = surface((x, y, z) => {
    let d = join(foot(x, y * 0.95, z), shaft(x, y, z), 0.05);
    d -= 0.0035 * Math.max(0, Math.sin(y * 130 + x * 20)) * step01(0.0, 0.03, x + 0.02) * step01(0.05, 0.08, y);
    const sole = Math.max(Math.abs(y - 0.012) - 0.012, Math.hypot(Math.max(0, Math.abs(x - 0.035) - 0.09), z) - 0.057);
    return cut(join(d, sole, 0.006), Math.max(-y, y - 0.235), 0.01);
  }, [-0.14, -0.02, -0.1], [0.21, 0.27, 0.1], 0.0085);
  const body = col('#23262c'); const rubber = col('#0d0e10'); const trim = col('#8d8f92');
  return dye(g, (x, y, z, c) => { c.copy(body).lerp(rubber, step01(0.03, 0.022, y)); if (y > 0.2) c.lerp(trim, 0.35); if (x > 0.02 && Math.abs(z) < 0.018 && y > 0.07) c.lerp(trim, 0.5 * step01(0.2, 0.6, Math.sin(y * 260))); });
}

/**
 * Jacket panels, painted per pixel from where the cloth lay before it was bent: dark shoulders and cuffs,
 * a seam between the panels, the zip and two pocket outlines.
 */
export function panels(sh: THREE.WebGLProgramParametersWithUniforms): void {
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vCut;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvCut = position;');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vCut;').replace('#include <color_fragment>', `#include <color_fragment>
    {
      float a = abs(vCut.z), w = max(fwidth(vCut.y) + fwidth(a), 0.0008);
      float line = 0.40 - 0.35 * max(0.0, a - 0.2);
      vec3 deep = vec3(0.028, 0.032, 0.040), seam = vec3(0.17, 0.035, 0.012);
      vec3 cloth = mix(vec3(0.56, 0.095, 0.028), deep, max(smoothstep(-w, w, vCut.y - line), smoothstep(-w, w, a - 0.525)));
      cloth = mix(cloth, seam, 0.75 * smoothstep(0.0025 + w, 0.0025, abs(vCut.y - line + 0.012)) * step(a, 0.52));
      if (vCut.x > 0.05) {
        cloth = mix(cloth, deep, 0.85 * smoothstep(0.007 + w, 0.007, a));
        cloth = mix(cloth, seam, 0.7 * smoothstep(0.002 + w, 0.002, abs(length(vec2(vCut.y - 0.02, (a - 0.1) * 0.55)) - 0.045)));
      }
      diffuseColor.rgb = cloth;
    }`);
}

/** Loosely closed glove; fingers along +y, thumb toward +x. */
export function gloveShape(): THREE.BufferGeometry {
  const fingers = [-0.03, -0.01, 0.01, 0.03].map((z) => limb([0, 0.03, z], [0.028, 0.078 - Math.abs(z) * 0.25, z * 0.9], 0.0145, 0.0125));
  const curl = [-0.03, -0.01, 0.01, 0.03].map((z) => limb([0.028, 0.078 - Math.abs(z) * 0.25, z * 0.9], [0.058, 0.05, z * 0.85], 0.013, 0.0115));
  const thumb = limb([0.01, -0.005, 0.03], [0.05, 0.035, 0.03], 0.017, 0.014);
  const g = surface((x, y, z) => {
    let d = blob(x, y - 0.01, z, 0.028, 0.05, 0.046);
    for (const f of fingers) d = join(d, f(x, y, z), 0.008);
    for (const f of curl) d = join(d, f(x, y, z), 0.005);
    d = join(d, thumb(x, y, z), 0.014);
    return join(d, cut(limb([0, -0.1, 0], [0, -0.03, 0], 0.052, 0.04)(x, y, z), -(y + 0.1), 0.006), 0.012);
  }, [-0.08, -0.12, -0.08], [0.1, 0.12, 0.08], 0.0062);
  const leather = col('#1d2025'); const cuff = col('#c9502c');
  return dye(g, (_x, y, _z, c) => c.copy(leather).lerp(cuff, step01(-0.052, -0.058, y) * step01(-0.092, -0.086, y)));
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
