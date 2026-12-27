import * as THREE from 'three/webgpu';
import { attribute, dot, float, Fn, frontFacing, fwidth, If, log2, max, min, mix, normalGeometry, select, smoothstep, texture, uv, varying, vec2, vec3, vec4 } from '../rendering/tsl.ts';
import type { Node } from './atmosphere.ts';
import type { Biome } from '../resorts/types.ts';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const SIZE = 1024;
const HALF = SIZE / 2;
/** Atlas quarters as (u0, v0, u1, v1), with a margin so mipmaps do not bleed between them. */
type Region = readonly [number, number, number, number];
const pad = 0.008;
const region = (u: number, v: number, w = 0.5, h = 0.5): Region => [u + pad, v + pad, u + w - pad, v + h - pad];
const BOUGH = region(0, 0.5);
const SNOWY = region(0.5, 0.5);
const TWIGS = region(0, 0);
const BARK = region(0.5, 0.25, 0.25, 0.25);
const BIRCH = region(0.75, 0.25, 0.25, 0.25);
const DRIFT = region(0.5, 0, 0.25, 0.25);

export const rand = (seed: number) => () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};
type Rnd = () => number;
const TAU = Math.PI * 2;

/** Fir boughs bare and snow-laden, winter twigs, two barks and plain snow, drawn once. */
let drawn: HTMLCanvasElement | null = null;
export function treeAtlas(): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture((drawn ??= drawAtlas()));
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
function drawAtlas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const g = canvas.getContext('2d')!;
  g.lineCap = 'round';

  // A bough seen from above: a stem with side shoots, each a brush of needles.
  const shoots: { x: number; y: number; a: number; l: number }[] = [];
  const rnd = rand(97);
  for (let t = 0.03; t < 0.97; t += 0.046 + rnd() * 0.014) {
    const reach = 0.41 * Math.sin(Math.PI * Math.min(1, 0.16 + t * 0.88)) ** 0.7;
    for (const side of [-1, 1]) shoots.push({ x: HALF / 2 + (rnd() - 0.5) * 6, y: t * HALF, a: Math.PI / 2 - side * (0.95 - 0.35 * t + (rnd() - 0.5) * 0.22), l: reach * HALF * (0.62 + rnd() * 0.5) });
  }
  shoots.push({ x: HALF / 2, y: 0, a: Math.PI / 2, l: HALF * 0.97 });
  const along = (s: (typeof shoots)[number], d: number) => {
    const bend = (d / HALF) * 0.35 * Math.sign(Math.PI / 2 - s.a);
    return [s.x + Math.cos(s.a + bend) * d, s.y + Math.sin(s.a + bend) * d] as const;
  };
  const needles = (r: Rnd, density: number) => {
    for (const s of shoots) {
      g.strokeStyle = '#3d2f26';
      g.lineWidth = s.l > HALF * 0.9 ? 5 : 2.2;
      g.beginPath();
      for (let d = 0; d <= s.l; d += 12) g.lineTo(...along(s, d));
      g.stroke();
      for (let d = 2; d < s.l; d += 1.5 / density) {
        const [x, y] = along(s, d);
        const len = (8 + r() * 8) * (1 - 0.4 * (d / s.l));
        const a = s.a + (r() < 0.5 ? 1 : -1) * (0.45 + r() * 0.75);
        const light = r();
        g.strokeStyle = `rgb(${24 + light * 34}, ${44 + light * 42}, ${34 + light * 26})`;
        g.lineWidth = 1.5 + r() * 0.9;
        g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len); g.stroke();
      }
    }
  };
  // Canvas y runs down and texture v runs up, so flip each tile: the stem's base lands at v = 0.
  const tile = (x: number, y: number, w: number, h: number, draw: () => void) => {
    g.save();
    g.beginPath(); g.rect(x, y, w, h); g.clip();
    g.translate(x, y + h); g.scale(1, -1);
    draw();
    g.restore();
  };
  tile(0, 0, HALF, HALF, () => needles(rand(5), 1));
  tile(HALF, 0, HALF, HALF, () => {
    needles(rand(5), 0.4);
    // Snow settles in lumps along the shoots, heaviest near the stem.
    const r = rand(23);
    for (const pass of [0, 1]) {
      for (const s of shoots) {
        for (let d = 4; d < s.l * 0.9; d += 5) {
          if (r() < 0.12) continue;
          const [x, y] = along(s, d);
          const size = (10.5 - 6 * (d / s.l)) * (0.75 + r() * 0.75) + (s.l > HALF * 0.9 ? 6 : 2);
          const v = 226 + r() * 26;
          g.fillStyle = pass ? `rgb(${v}, ${v + 2}, ${Math.min(255, v + 5)})` : '#b7c8dc';
          g.beginPath();
          g.ellipse(x + (r() - 0.5) * 5 + (pass ? -1.5 : 1.5), y + (r() - 0.5) * 5 + (pass ? 1.5 : -1.5), size * (pass ? 0.86 : 1.05), size * (pass ? 0.72 : 0.92), r() * 3, 0, TAU);
          g.fill();
        }
      }
    }
  });
  tile(0, HALF, HALF, HALF, () => {
    const r = rand(41);
    const twig = (x: number, y: number, a: number, l: number, w: number, depth: number) => {
      const x1 = x + Math.cos(a) * l;
      const y1 = y + Math.sin(a) * l;
      const k = 70 + r() * 40;
      g.strokeStyle = `rgb(${k + 22}, ${k + 8}, ${k})`;
      g.lineWidth = w;
      g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo((x + x1) / 2 + (r() - 0.5) * l * 0.2, (y + y1) / 2, x1, y1); g.stroke();
      if (w > 1.6 && r() < 0.8) {
        g.strokeStyle = 'rgba(238, 244, 250, 0.95)';
        g.lineWidth = w * 0.7;
        g.beginPath(); g.moveTo(x - w * 0.4, y); g.lineTo(x1 - w * 0.4, y1); g.stroke();
      }
      if (depth === 0) return;
      for (const at of [0.35, 0.6, 0.82, 1]) twig(x + (x1 - x) * at, y + (y1 - y) * at, a + (r() < 0.5 ? -1 : 1) * (0.3 + r() * 0.5), l * (0.36 + r() * 0.2), Math.max(1.1, w * 0.52), depth - 1);
    };
    twig(HALF / 2, 0, Math.PI / 2, HALF * 0.5, 6, 3);
    twig(HALF / 2, HALF * 0.1, Math.PI / 2 + 0.6, HALF * 0.38, 4, 3);
    twig(HALF / 2, HALF * 0.14, Math.PI / 2 - 0.6, HALF * 0.38, 4, 3);
  });
  const q = SIZE / 4;
  const bark = (x: number, base: string, draw: (r: Rnd) => void) => tile(x, HALF, q, q, () => { g.fillStyle = base; g.fillRect(0, 0, q, q); draw(rand(x + 7)); });
  bark(HALF, '#4c3d33', (r) => {
    for (let i = 0; i < 420; i++) { const v = 40 + r() * 70; g.fillStyle = `rgba(${v + 14}, ${v}, ${v - 8}, 0.6)`; g.fillRect(r() * q, r() * q, 2 + r() * 5, 10 + r() * 34); }
  });
  bark(HALF + q, '#d8d2c8', (r) => {
    for (let i = 0; i < 150; i++) { const v = 60 + r() * 60; g.fillStyle = `rgba(${v + 10}, ${v}, ${v - 6}, ${0.25 + r() * 0.6})`; g.fillRect(r() * q, r() * q, 8 + r() * 46, 1.5 + r() * 4); }
  });
  tile(HALF, HALF + q, q, q, () => { g.fillStyle = '#eef4fa'; g.fillRect(0, 0, q, q); });

  // Edges a little soft, so shrunken and enlarged needles alike end gently. In one go: a blur per stroke takes seconds.
  const out = document.createElement('canvas');
  out.width = out.height = SIZE;
  const o = out.getContext('2d')!;
  o.filter = 'blur(0.7px)';
  o.drawImage(canvas, 0, 0);
  return out;
}

/** Indexed strips with hand-set normals and baked light. */
class Mesh {
  private readonly p: number[] = [];
  private readonly n: number[] = [];
  private readonly c: number[] = [];
  private readonly t: number[] = [];
  private readonly i: number[] = [];
  /** A strip of `path` points, `2 * half` wide and folded like a roof along the middle. */
  bough(path: readonly THREE.Vector3[], half: (t: number) => number, side: THREE.Vector3, fold: number, uv: Region, shade: (t: number, edge: number) => number, normal: (p: THREE.Vector3) => THREE.Vector3): void {
    const start = this.p.length / 3;
    path.forEach((q, k) => {
      const t = k / (path.length - 1);
      for (const e of [-1, 0, 1]) {
        const w = half(t);
        const v = q.clone().addScaledVector(side, e * w);
        v.y -= Math.abs(e) * w * fold;
        this.p.push(v.x, v.y, v.z);
        const n = normal(v);
        this.n.push(n.x, n.y, n.z);
        const s = shade(t, Math.abs(e));
        this.c.push(s, s, s);
        this.t.push(uv[0] + (uv[2] - uv[0]) * (e + 1) / 2, uv[1] + (uv[3] - uv[1]) * t);
      }
      if (k === 0) return;
      const a = start + (k - 1) * 3;
      for (const o of [0, 1]) this.i.push(a + o, a + o + 1, a + o + 3, a + o + 1, a + o + 4, a + o + 3);
    });
  }
  /** Round limb through `path`. */
  tube(path: readonly THREE.Vector3[], radius: (t: number) => number, sides: number, uv: Region, shade = 0.8): void {
    const start = this.p.length / 3;
    path.forEach((q, k) => {
      const d = (path[k + 1] ?? q).clone().sub(path[k - 1] ?? q).normalize();
      const u = new THREE.Vector3(d.y, -d.x, 0.13).cross(d).normalize();
      const w = u.clone().cross(d);
      const t = k / (path.length - 1);
      for (let s = 0; s <= sides; s++) {
        const a = (s / sides) * TAU;
        const n = u.clone().multiplyScalar(Math.cos(a)).addScaledVector(w, Math.sin(a));
        const r = radius(t);
        this.p.push(q.x + n.x * r, q.y + n.y * r, q.z + n.z * r);
        this.n.push(n.x, n.y, n.z);
        this.c.push(shade, shade, shade);
        this.t.push(uv[0] + (uv[2] - uv[0]) * (s / sides), uv[1] + (uv[3] - uv[1]) * ((t * path.length * 0.4) % 1));
      }
      if (k === 0) return;
      const row = sides + 1;
      const a = start + (k - 1) * row;
      for (let s = 0; s < sides; s++) this.i.push(a + s, a + s + row, a + s + 1, a + s + 1, a + s + row, a + s + row + 1);
    });
  }
  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.t, 2));
    g.setIndex(this.i);
    return g;
  }
}

/** Snow piled round the base, so trees sit in the snow rather than on it. */
function mound(r: number): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(1, 14, 5, 0, TAU, 0, Math.PI / 2);
  const p = g.getAttribute('position'); const n = g.getAttribute('normal');
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i); const z = p.getZ(i);
    const out = Math.hypot(x, z);
    // Highest at the trunk, then well below the snow before its rim, so that no edge shows on a slope.
    p.setXYZ(i, x * r, 0.26 * Math.exp(-((out / 0.42) ** 2)) - 0.75 * r * out * out * 0.62 - 0.02, z * r);
    n.setXYZ(i, x * 0.35, 1, z * 0.35);
  }
  g.normalizeNormals();
  const uv = g.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (DRIFT[0] + DRIFT[2]) / 2, (DRIFT[1] + DRIFT[3]) / 2);
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(uv.count * 3).fill(1), 3));
  return g;
}

/** Middle of the crown. Cards are lit as parts of one round tree, four fifths away from here and one fifth up. */
const CROWN = new THREE.Vector3(0, 4.6, 0);
const soft = (p: THREE.Vector3) => p.clone().sub(CROWN).normalize().multiplyScalar(0.8).add(new THREE.Vector3(0, 0.2, 0)).normalize();

/**
 * Snow lying on whatever faces the sky, and boughs that stay green, not black, inside the crown. For the trees
 * themselves and for their photographs, so both look alike. Goes after the texture and vertex colour are applied.
 */
export function laden(atlas: THREE.Texture, fuller: boolean): Node {
  return Fn(() => {
    const at: Node = uv();
    const pic: Node = (texture(atlas, at) as Node).toVar();
    // Keep leaves from thinning out as they shrink: smaller mip levels average their gaps in.
    if (fuller) pic.a.assign(fullerAlpha(pic.a, at, 1024, 1024));
    const c: Node = pic.rgb.mul(attribute('color', 'vec3')).toVar();
    // Trees only ever turn about the vertical, so this is the height of the world-space normal too.
    const sky: Node = varying(normalGeometry.y);
    If(at.y.greaterThan(0.5), () => {
      If(at.x.greaterThan(0.5), () => {
        // From below, the snow on a bough is only a dim glow behind its needles.
        c.mulAssign(select(frontFacing, vec3(1), vec3(0.24, 0.32, 0.31)));
      }).Else(() => {
        const needle = dot(c, vec3(0.4)).toVar();
        c.assign(max(c, vec3(0.012, 0.026, 0.016)).add(vec3(0.010, 0.020, 0.012)));
        c.assign(mix(c, vec3(0.74, 0.80, 0.88).mul(needle.mul(6).add(0.72)), select(frontFacing, float(0.7), float(0.08)).mul(smoothstep(0.35, 0.75, sky))));
      });
    });
    return vec4(c, pic.a);
  })() as Node;
}
export const fullerAlpha = (a: Node, at: Node, w: number, h: number): Node => {
  const texel: Node = fwidth(at).mul(vec2(w, h));
  return min(1, a.mul(max(0, log2(max(max(texel.x, texel.y), 1e-4))).mul(0.32).add(1)));
};

interface Conifer {
  height: number;
  /** Lowest branch, as a share of the height, and how many there are. */
  base: number;
  branches: number;
  /** Longest reach, metres, and how the outline narrows toward the top: 1 is a straight cone. */
  reach: number;
  outline: number;
  /** How much a branch near the ground hangs and one near the top reaches up. */
  sag: number;
  rise: number;
  /** Bend of the trunk, metres at the top. */
  bend: number;
  wide: number;
  snow: number;
}
const FIR: Conifer = { height: 11.4, base: 0.12, branches: 98, reach: 2.45, outline: 0.78, sag: 0.42, rise: 0.42, bend: 0.25, wide: 0.4, snow: 0.94 };
/** Japanese cedar: a tall narrow spire with a dense crown. */
const SUGI: Conifer = { height: 12, base: 0.2, branches: 112, reach: 1.75, outline: 0.55, sag: 0.3, rise: 0.6, bend: 0.12, wide: 0.52, snow: 0.8 };
/** Red pine: a crooked trunk, bare below, with an open, ragged top. */
const MATSU: Conifer = { height: 9.6, base: 0.46, branches: 46, reach: 2.6, outline: 0.42, sag: 0.05, rise: 0.35, bend: 1.3, wide: 0.55, snow: 0.9 };

/**
 * A snow-laden conifer. Branches climb the trunk one by one in a loose spiral, never in rings: each has its own
 * length, spacing and droop, the crown is fuller on one side, and the trunk leans a little.
 */
function conifer(seed: number, o: Conifer): THREE.BufferGeometry {
  const r = rand(seed);
  const m = new Mesh();
  for (let i = 0; i < 5; i++) r();
  const tilt = Math.tan(((1 + 3 * r()) * Math.PI) / 180);
  const toward = r() * TAU;
  const bend = o.bend * (r() < 0.5 ? -1 : 1);
  const axis = (y: number) => {
    const k = y / o.height;
    const off = tilt * Math.max(0, y) + bend * Math.sin(k * 2.3) * k;
    return new THREE.Vector3(Math.cos(toward) * off, y, Math.sin(toward) * off);
  };
  m.tube([0, 0.12, 0.25, 0.4, 0.55, 0.7, 0.85, 1].map((k) => axis(o.height * k - 0.3)), (t) => 0.23 * (1 - t) ** 1.15 + 0.014, 7, BARK, 0.6);
  // The side that gets the light and is out of the wind grows longer.
  const full = r() * TAU;
  let turn = r() * TAU;
  let t = 0;
  // Uneven steps up the trunk, tighter toward the top, scaled so the last one ends there.
  const steps = Array.from({ length: o.branches }, () => 0.25 + 1.5 * r() * r() + r() * 0.5);
  const sum = steps.reduce((a, b) => a + b, 0);
  for (let i = 0; i < o.branches; i++) {
    t = Math.min(1, t + steps[i] / sum);
    turn += 2.39996 + (r() - 0.5) * 1.1;
    const y = o.height * (o.base + (0.985 - o.base) * t ** 0.94);
    const len = (o.reach * (1 - t) ** o.outline + 0.24) * (0.62 + 0.5 * r() + (r() < 0.12 ? 0.22 : 0)) * (1 + 0.2 * Math.cos(turn - full));
    const out = new THREE.Vector3(Math.cos(turn), 0, Math.sin(turn));
    const side = new THREE.Vector3(-out.z, 0, out.x);
    // Snow weighs each branch down by its own 10 to 25 degrees, the old low ones most.
    const load = Math.tan(((10 + 15 * r()) * Math.PI) / 180) * (1 - 0.75 * t);
    const lift = o.rise * t ** 1.5 - o.sag * (1 - t);
    const path = [0, 0.36, 0.7, 1].map((u) => axis(y).addScaledVector(out, u * len).add(new THREE.Vector3(0, len * (lift * u - load * u * u + 0.1 * u ** 4), 0)));
    const wide = Math.max(0.2, len * (o.wide - 0.05 + r() * 0.13));
    const light = 0.82 + r() * 0.36;
    // Each bough twists a little about its stem, so no two lie in one plane.
    side.applyAxisAngle(out, (r() - 0.5) * 0.7);
    m.bough(path, () => wide, side, 0.42, BOUGH, (u, e) => (0.42 + 0.5 * u + 0.12 * e) * light, soft);
    if (r() < o.snow) {
      const cap = 0.04 + 0.07 * r();
      const much = 0.72 + 0.24 * r();
      m.bough(path.map((p, n) => p.clone().addScaledVector(out, n ? -0.03 * len : 0).add(new THREE.Vector3(0, cap, 0))), () => wide * much, side, 0.36, SNOWY, (u, e) => 0.66 + 0.32 * u + 0.05 * e, soft);
    }
  }
  return mergeGeometries([m.build(), mound(1.4)]);
}
export const fir = (seed: number) => conifer(seed, FIR);
export const sugi = (seed: number) => conifer(seed, SUGI);
export const matsu = (seed: number) => conifer(seed, MATSU);

/** A fir buried in rime by the winter storms of Tohoku, `juhyo`: a lumpy white figure leaning into the wind. */
export function juhyo(seed: number): THREE.BufferGeometry {
  const r = rand(seed);
  const rings = 26;
  const sides = 20;
  const height = 6 + r() * 2;
  const lean = 0.5 + r() * 0.7;
  const lumps = Array.from({ length: 34 }, () => ({ a: r() * TAU, y: r() ** 0.8, w: 0.28 + r() * 0.42, h: 0.05 + r() * 0.09, d: 0.16 + r() * 0.34 }));
  const pos: number[] = [];
  const col: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  for (let j = 0; j <= rings; j++) {
    const t = j / rings;
    // Stout at the foot, swollen at the shoulders, and a round head.
    const body = (1.25 - 0.5 * t + 0.32 * Math.sin(t * 7 + seed)) * Math.sqrt(Math.max(0, 1 - t ** 7));
    for (let i = 0; i <= sides; i++) {
      const a = ((i % sides) / sides) * TAU;
      let bump = 0;
      for (const l of lumps) {
        const da = Math.atan2(Math.sin(a - l.a), Math.cos(a - l.a)) / l.w;
        const dy = (t - l.y) / l.h;
        // Rime builds up in shelves that hang over at the bottom.
        bump = Math.max(bump, l.d * Math.exp(-da * da - dy * dy * (dy < 0 ? 2.6 : 0.7)));
      }
      const rad = j === rings ? 0 : body + bump * (1 - 0.4 * t);
      pos.push(Math.cos(a) * rad + lean * t * t, t * height - 0.35, Math.sin(a) * rad);
      const s = 0.72 + 0.9 * bump + 0.1 * t;
      col.push(Math.min(1, s * 0.95), Math.min(1, s * 0.98), Math.min(1.04, s * 1.04));
      uv.push((DRIFT[0] + DRIFT[2]) / 2, (DRIFT[1] + DRIFT[3]) / 2);
    }
  }
  const row = sides + 1;
  for (let j = 0; j < rings; j++) for (let i = 0; i < sides; i++) { const a = j * row + i; index.push(a, a + row, a + 1, a + 1, a + row, a + row + 1); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  // The seam's two edges are one place and must be lit as one.
  const n = g.getAttribute('normal');
  for (let j = 0; j <= rings; j++) { const a = j * row; n.setXYZ(a + sides, n.getX(a), n.getY(a), n.getZ(a)); }
  return mergeGeometries([g, mound(1.7)]);
}

/** Bare beech or birch with real twigs, about 8.5 m. */
export function birch(seed: number): THREE.BufferGeometry {
  const r = rand(seed);
  const m = new Mesh();
  const bend = (r() - 0.5) * 1.1;
  const axis = (t: number) => new THREE.Vector3(bend * t * t, 7.6 * t - 0.3, 0.35 * Math.sin(t * 4 + seed));
  m.tube([0, 0.2, 0.4, 0.6, 0.8, 1].map(axis), (t) => 0.15 * (1 - t) ** 0.8 + 0.018, 7, BIRCH, 0.95);
  let turn = r() * TAU;
  for (let i = 0; i < 13; i++) {
    turn += 2.4 + (r() - 0.5) * 0.6;
    const t = 0.28 + (0.68 * i) / 12;
    const len = (3 - 2 * t) * (0.8 + r() * 0.4);
    const out = new THREE.Vector3(Math.cos(turn), 0, Math.sin(turn));
    const from = axis(t);
    const at = (u: number) => from.clone().addScaledVector(out, len * 0.62 * u).add(new THREE.Vector3(0, len * (0.55 * u + 0.28 * u * u), 0));
    m.tube([0, 0.35, 0.7, 1].map(at), (u) => 0.05 * (1 - t * 0.5) * (1 - u) + 0.008, 4, BIRCH, 0.8);
    const side = new THREE.Vector3(-out.z, 0, out.x);
    const up = (p: THREE.Vector3) => new THREE.Vector3(p.x, 1.2, p.z).normalize();
    for (const [u, tilt] of [[0.35, 0.5], [0.65, -0.6], [0.95, 0.1]] as const) {
      const s = side.clone().applyAxisAngle(out, tilt + r() * 0.5);
      const base = at(u);
      const tip = base.clone().add(at(1).sub(at(0.6)).multiplyScalar(1.5 + r() * 0.6));
      m.bough([base, tip], () => len * 0.3, s, 0, TWIGS, () => 1, up);
    }
  }
  return mergeGeometries([m.build(), mound(0.8)]);
}

/** Size of each captured picture in metres, and where it sits in the strip. */
export const CARD = { width: 6.4, height: 12.4, base: -0.5 } as const;
const PX = 256;

/** Photograph each tree from the side, so distant ones keep the same needles, snow and outline in two triangles. */
export function photograph(renderer: THREE.WebGPURenderer, trees: readonly (THREE.BufferGeometry | null)[], atlas: THREE.Texture, target: THREE.RenderTarget): void {
  const scene = new THREE.Scene();
  const cam = new THREE.OrthographicCamera(-CARD.width / 2, CARD.width / 2, CARD.height, 0, 0.1, 40);
  cam.position.set(0, CARD.base, 20);
  const mat = new THREE.MeshBasicNodeMaterial({ alphaTest: 0.4, side: THREE.DoubleSide, toneMapped: false, fog: false });
  mat.colorNode = laden(atlas, false);
  const mesh = new THREE.Mesh(trees.find((g) => g)!, mat);
  scene.add(mesh);
  const before = renderer.getRenderTarget();
  const clear = renderer.getClearColor(new THREE.Color());
  const alpha = renderer.getClearAlpha();
  const { autoClear } = renderer;
  // With a headset on, the renderer would use its two eyes instead of this camera.
  const { enabled } = renderer.xr;
  renderer.xr.enabled = false;
  renderer.setRenderTarget(target);
  // Transparent, but tree-coloured, so soft edges do not turn black.
  renderer.setClearColor('#7f938f', 0);
  renderer.autoClear = false;
  renderer.clear();
  trees.forEach((g, i) => {
    if (!g) return;
    mesh.geometry = g;
    target.viewport.set(i * PX, 0, PX, PX * 2);
    target.scissor.copy(target.viewport);
    target.scissorTest = true;
    renderer.setRenderTarget(target);
    renderer.render(scene, cam);
  });
  target.viewport.set(0, 0, target.width, target.height);
  target.scissorTest = false;
  renderer.setRenderTarget(before);
  renderer.setClearColor(clear, alpha);
  renderer.autoClear = autoClear;
  renderer.xr.enabled = enabled;
  mat.dispose();
}
export function photoTarget(count: number): THREE.RenderTarget {
  return new THREE.RenderTarget(PX * count, PX * 2, { type: THREE.HalfFloatType, samples: 4, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, anisotropy: 4 });
}

/** Every shape a tree can have. The order is that of the pictures in the strip. */
export interface Shape { make(): THREE.BufferGeometry; /** Height and crown radius at scale 1, for its shadow. */ top: number; crown: number; bare?: boolean }
export const SHAPES: readonly Shape[] = [
  { make: () => fir(31), top: 11.3, crown: 2.3 }, { make: () => fir(77), top: 11.3, crown: 2.3 },
  { make: () => sugi(131), top: 11.9, crown: 1.8 }, { make: () => sugi(59), top: 11.9, crown: 1.8 },
  { make: () => matsu(17), top: 9.5, crown: 2.4 },
  { make: () => birch(3), top: 7.5, crown: 1.2, bare: true }, { make: () => birch(11), top: 7.5, crown: 1.2, bare: true },
  { make: () => juhyo(5), top: 7, crown: 1.7 }, { make: () => juhyo(23), top: 7, crown: 1.7 },
];
type Species = 'fir' | 'sugi' | 'matsu' | 'birch' | 'juhyo';
const OF: Record<Species, readonly number[]> = { fir: [0, 1], sugi: [2, 3], matsu: [4], birch: [5, 6], juhyo: [7, 8] };
/** Which shapes a forest can need, so that others are never made. */
export const speciesOf = (b: Biome): Species[] => (b === 'juhyo' ? ['fir', 'birch', 'juhyo'] : b === 'birch' ? ['fir', 'birch'] : ['fir', 'sugi', 'matsu', 'birch']);
export const kindsOf = (b: Biome): Set<number> => new Set(speciesOf(b).flatMap((s) => OF[s]));

const ramp = (a: number, b: number, v: number) => Math.min(1, Math.max(0, (v - a) / (b - a)));
/**
 * What grows at a height, `edge` metres from the open snow. Cedar and pine cover the foot of Honshu's hills, fir and
 * birch the upper slopes; white birch lines the pistes; on Tohoku's ridges the wind turns the firs to rime.
 */
export function kindAt(b: Biome, y: number, edge: number, rnd: () => number): number {
  const u = rnd();
  const v = rnd();
  const high = ramp(850, 1250, y);
  const margin = 1 - ramp(6, 40, edge);
  let s: Species;
  if (b === 'juhyo' && v < ramp(1180, 1400, y)) s = 'juhyo';
  else if (b === 'birch') s = u < 0.38 + 0.3 * margin ? 'birch' : 'fir';
  else if (b === 'juhyo') s = u < 0.35 + 0.15 * margin ? 'birch' : 'fir';
  else {
    const white = b === 'cedar-birch' ? 0.2 + 0.32 * margin * (1 - 0.5 * high) : 0.12 + 0.1 * high;
    s = u < white ? 'birch' : v < high ? 'fir' : u > 0.93 ? 'matsu' : 'sugi';
  }
  const l = OF[s];
  return l[Math.floor(rnd() * l.length)];
}
/** Height above which nothing taller than a shrub grows, metres. */
export const treeline = (b: Biome, lat: number, lon: number): number => (b === 'birch' && lat > 41.4 ? 1150 : b === 'juhyo' || lat > 38.5 ? 1750 : lon < 137.95 ? 1720 : 2300);
