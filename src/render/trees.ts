import * as THREE from 'three';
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
export function treeAtlas(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const g = canvas.getContext('2d')!;
  g.lineCap = 'round';

  // A bough seen from above: a stem with side shoots, each a brush of needles.
  const shoots: { x: number; y: number; a: number; l: number }[] = [];
  const rnd = rand(97);
  for (let t = 0.03; t < 0.97; t += 0.034) {
    const reach = 0.47 * Math.sin(Math.PI * Math.min(1, 0.16 + t * 0.88)) ** 0.7;
    for (const side of [-1, 1]) shoots.push({ x: HALF / 2 + (rnd() - 0.5) * 6, y: t * HALF, a: Math.PI / 2 - side * (0.95 - 0.35 * t + (rnd() - 0.5) * 0.22), l: reach * HALF * (0.8 + rnd() * 0.32) });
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
        const len = (9 + r() * 7) * (1 - 0.45 * (d / s.l));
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
        for (let d = 4; d < s.l * 0.93; d += 5) {
          if (r() < 0.12) continue;
          const [x, y] = along(s, d);
          const size = (8.5 - 5 * (d / s.l)) * (0.75 + r() * 0.75) + (s.l > HALF * 0.9 ? 6 : 2);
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

  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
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
  const g = new THREE.SphereGeometry(1, 14, 5, 0, TAU, 0, Math.PI / 2).scale(r, 0.42, r).translate(0, -0.02, 0);
  const uv = g.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (DRIFT[0] + DRIFT[2]) / 2, (DRIFT[1] + DRIFT[3]) / 2);
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(uv.count * 3).fill(1), 3));
  return g;
}

/** Maries' fir under a winter's snow, about 11.5 m. */
export function fir(seed: number): THREE.BufferGeometry {
  const r = rand(seed);
  const m = new Mesh();
  const lean = (r() - 0.5) * 0.25;
  const axis = (y: number) => new THREE.Vector3(lean * (y / 11) ** 2, y, 0);
  m.tube([0, 3, 6, 9, 11.4].map((y) => axis(y - 0.3)), (t) => 0.2 * (1 - t) + 0.015, 6, BARK, 0.6);
  const levels = 20;
  let turn = r() * TAU;
  for (let i = 0; i < levels; i++) {
    const t = i / (levels - 1);
    const y0 = 1.5 + 9.3 * t ** 0.94;
    const count = t > 0.9 ? 4 : 5;
    for (let k = 0; k < count; k++) {
      turn += TAU / count + (r() - 0.5) * 0.5;
      const len = (2.35 * (1 - t) ** 0.78 + 0.26) * (0.78 + r() * 0.4);
      const out = new THREE.Vector3(Math.cos(turn), 0, Math.sin(turn));
      const side = new THREE.Vector3(-out.z, 0, out.x);
      const y = y0 + (r() - 0.5) * 0.35;
      // Young shoots reach up; old ones sag under the load and lift again at the tip.
      const rise = 0.42 * t ** 1.5 - 0.42 * (1 - t);
      const path = [0, 0.36, 0.7, 1].map((u) => axis(y).addScaledVector(out, u * len).add(new THREE.Vector3(0, len * (rise * u - 0.42 * (1 - 0.5 * t) * u * u + 0.12 * u ** 4), 0)));
      const wide = Math.max(0.2, len * (0.38 + r() * 0.1));
      const normal = (lift: number) => (p: THREE.Vector3) => new THREE.Vector3(p.x, 0, p.z).normalize().multiplyScalar(0.8).add(new THREE.Vector3(0, lift, 0)).normalize();
      const light = 0.85 + r() * 0.3;
      m.bough(path, () => wide, side, 0.42, BOUGH, (u, e) => (0.3 + 0.62 * u + 0.12 * e) * light, normal(0.35));
      if (r() < 0.94) {
        const cap = 0.05 + 0.05 * r();
        m.bough(path.map((p, n) => p.clone().addScaledVector(out, n ? -0.03 * len : 0).add(new THREE.Vector3(0, cap, 0))), () => wide * 0.93, side, 0.36, SNOWY, (u, e) => 0.62 + 0.36 * u + 0.05 * e, normal(0.95));
      }
    }
  }
  return mergeGeometries([m.build(), mound(1.4)]);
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
export function photograph(renderer: THREE.WebGLRenderer, trees: readonly THREE.BufferGeometry[], atlas: THREE.Texture, target: THREE.WebGLRenderTarget): void {
  const scene = new THREE.Scene();
  const cam = new THREE.OrthographicCamera(-CARD.width / 2, CARD.width / 2, CARD.height, 0, 0.1, 40);
  cam.position.set(0, CARD.base, 20);
  const mat = new THREE.MeshBasicMaterial({ map: atlas, vertexColors: true, alphaTest: 0.4, side: THREE.DoubleSide, toneMapped: false });
  const mesh = new THREE.Mesh(trees[0], mat);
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
export function photoTarget(count: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(PX * count, PX * 2, { type: THREE.HalfFloatType, samples: 4, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, anisotropy: 4 });
}
