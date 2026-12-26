import * as THREE from 'three';
import type { SurfaceSample } from '../terrain/DemTerrainField.ts';
import type { Mountain } from '../terrain/Mountain.ts';
import type { PisteQuery, PisteSpline } from '../terrain/PisteSpline.ts';
import { noise2 } from '../terrain/procedural.ts';
import { atmospheric, NOISE, WOODS } from './atmosphere.ts';
import type { ShadeMap } from './Forest.ts';
import type { SnowGridUniforms } from './snowGrid.ts';
import { patchGeometry, ReliefMap, reliefUniforms } from './reliefMap.ts';
import { createSnowMaterial, type ShadeUniforms } from './snowMaterial.ts';

export const NEAR = 2;
const TILE = 320;
/** For a headset: how far from the viewer tiles are drawn with every, every second and every fourth vertex, metres. */
const FULL = 80;
const HALF = 230;

/** What the rest of the renderer needs from the snow, however it is put together. */
export interface Ground {
  readonly group: THREE.Group;
  focus(renderer: THREE.WebGLRenderer, x: number, z: number): void;
  lite: boolean;
  resurface(): void;
  setShade(map: ShadeMap): void;
  renderedHeight(x: number, z: number): number;
  dispose(): void;
}

/** Chunked terrain: 2 m cells along the run, coarser away from it, with skirts hiding LOD seams. */
export class TerrainMesh implements Ground {
  readonly group = new THREE.Group();
  private readonly shade: ShadeUniforms = { uShade: { value: new THREE.DataTexture(new Uint8Array(4), 1, 1) }, uShadeBox: { value: new THREE.Vector4(0, 0, 1, 1) }, uShadeFar: { value: 1e9 } };
  private readonly material: THREE.MeshStandardMaterial;
  /** Bumps around the rider, and the fine mesh that shows them. */
  private readonly bumps: ReliefMap;
  private readonly patch: THREE.Mesh;
  private readonly q: PisteQuery = { s: 0, d: 0, tx: 0, tz: 0 };

  private readonly tiles: { mesh: THREE.Mesh; x: number; z: number; w: number; d: number; nx: number; nz: number }[] = [];
  private batch: { mesh: THREE.BatchedMesh; ids: number[][]; now: number[] } | null = null;
  private readonly from = new THREE.Vector2(Infinity, 0);

  constructor(private readonly mountain: Mountain, snow: SnowGridUniforms, renderer: THREE.WebGLRenderer) {
    const relief = reliefUniforms();
    this.material = createSnowMaterial(this.shade, snow, relief, false);
    this.bumps = new ReliefMap(mountain, relief, renderer);
    this.patch = new THREE.Mesh(patchGeometry(), createSnowMaterial(this.shade, snow, relief, true));
    this.patch.frustumCulled = false;
    this.patch.receiveShadow = true;
    this.patch.matrixAutoUpdate = false;
    const { field, spline } = mountain;
    const nearRun = (x: number, z: number, size: number, reach: number) => {
      const half = size / 2;
      if (mountain.stations.some((st) => Math.hypot(st.x - x - half, st.z - z - half) < half * 1.42 + reach + 24)) return true;
      const q = spline.nearest(x + half, z + half, this.q);
      return Math.hypot(q.d, Math.max(0, -q.s, q.s - spline.length)) < half * 1.42 + spline.halfWidth + reach;
    };
    for (let z = field.minZ; z < field.maxZ; z += TILE) {
      for (let x = field.minX; x < field.maxX; x += TILE) {
        if (!nearRun(x, z, TILE, 90)) {
          this.group.add(this.chunk(x, z, TILE, 10));
          continue;
        }
        for (let j = 0; j < 4; j++) {
          for (let i = 0; i < 4; i++) {
            const cx = x + (i * TILE) / 4;
            const cz = z + (j * TILE) / 4;
            if (cx >= field.maxX || cz >= field.maxZ) continue;
            this.group.add(this.chunk(cx, cz, TILE / 4, nearRun(cx, cz, TILE / 4, 14) ? NEAR : 5));
          }
        }
      }
    }
    this.group.add(this.patch);
  }

  /** Bring the bumps to where the rider is; `x`, `z` is the middle of what is worth showing in detail. */
  focus(renderer: THREE.WebGLRenderer, x: number, z: number): void {
    this.bumps.update(renderer, x, z);
    this.patch.visible = this.bumps.on;
    if (this.batch && this.from.distanceTo(new THREE.Vector2(x, z)) > 12) this.level(x, z);
  }

  /**
   * All tiles as one batch with three levels of detail, for a headset: it draws everything twice and has a
   * fraction of the power. The flat screen keeps full detail to the horizon.
   */
  get lite(): boolean { return !!this.batch; }
  set lite(on: boolean) {
    if (on === !!this.batch) return;
    if (!on) {
      this.group.remove(this.batch!.mesh);
      this.batch!.mesh.dispose();
      this.batch = null;
      for (const t of this.tiles) this.group.add(t.mesh);
      return;
    }
    const levels = this.tiles.map((t) => [t.mesh.geometry, thinned(t.mesh.geometry, t.nx, t.nz, 2), thinned(t.mesh.geometry, t.nx, t.nz, 4)]);
    const sum = (f: (g: THREE.BufferGeometry) => number) => levels.flat().reduce((n, g) => n + f(g), 0);
    const mesh = new THREE.BatchedMesh(this.tiles.length, sum((g) => g.getAttribute('position').count), sum((g) => g.index!.count), this.material);
    mesh.receiveShadow = true;
    mesh.frustumCulled = false; // each tile is checked on its own
    const ids = levels.map((l) => l.map((g) => mesh.addGeometry(g)));
    for (const i of ids) mesh.addInstance(i[2]);
    for (const l of levels) for (const g of l) g.dispose(); // frees graphics memory; the full tiles come back when needed
    for (const t of this.tiles) this.group.remove(t.mesh);
    this.group.add(mesh);
    this.batch = { mesh, ids, now: ids.map(() => 2) };
    this.from.set(Infinity, 0);
  }

  private level(x: number, z: number): void {
    const { mesh, ids, now } = this.batch!;
    this.from.set(x, z);
    this.tiles.forEach((t, i) => {
      const off = Math.hypot(Math.max(0, t.x - x, x - t.x - t.w), Math.max(0, t.z - z, z - t.z - t.d));
      const l = off < FULL ? 0 : off < HALF ? 1 : 2;
      if (l !== now[i]) { mesh.setGeometryIdAt(i, ids[i][l]); now[i] = l; }
    });
  }

  /** The slope has been given another condition. */
  resurface(): void { this.bumps.reset(); }

  setShade(map: ShadeMap): void {
    this.shade.uShade.value.dispose();
    this.shade.uShade.value = map.texture;
    this.shade.uShadeBox.value.copy(map.box);
  }

  private chunk(x0: number, z0: number, size: number, cell: number): THREE.Mesh {
    const { geometry, nx, nz } = finish(tileGeometry(this.mountain, x0, z0, size, cell));
    const mesh = new THREE.Mesh(geometry, this.material);
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    this.tiles.push({ mesh, x: x0, z: z0, w: nx * cell, d: nz * cell, nx, nz });
    return mesh;
  }

  /** Height of the *rendered* triangles beside the run, bumps included, so tracks and board sit exactly on the snow. */
  renderedHeight(x: number, z: number): number { return latticeHeight(this.mountain, x, z) + this.bumps.drawn(x, z); }

  dispose(): void {
    for (const t of this.tiles) t.mesh.geometry.dispose();
    this.batch?.mesh.dispose();
    this.patch.geometry.dispose();
    this.material.dispose();
    (this.patch.material as THREE.Material).dispose();
    this.bumps.dispose();
    this.shade.uShade.value.dispose();
  }
}

export interface Tile { geometry: THREE.BufferGeometry; nx: number; nz: number }

export function finish<T>(g: Generator<void, T>): T { for (;;) { const r = g.next(); if (r.done) return r.value; } }

/** One square of snow with skirts, a row at a time so that it can be spread over several frames. */
export function* tileGeometry(m: Mountain, x0: number, z0: number, size: number, cell: number): Generator<void, Tile> {
  const { field, spline } = m;
  const s: SurfaceSample = { h: 0, hx: 0, hz: 0 };
  const q: PisteQuery = { s: 0, d: 0, tx: 0, tz: 0 };
  const others = m.others.filter((o) => touches(o, x0 - 25, z0 - 25, size + 50));
  const nx = Math.max(1, Math.round(Math.min(size, field.maxX - x0) / cell));
  const nz = Math.max(1, Math.round(Math.min(size, field.maxZ - z0) / cell));
  const stride = nx + 3; // one skirt vertex on each side
  const count = stride * (nz + 3);
  const pos = new Float32Array(count * 3);
  const nor = new Float32Array(count * 3);
  const run = new Float32Array(count * 3);
  const snow = new Float32Array(count * 2);
  const micro = new Float32Array(count * 4);
  let k = 0;
  for (let j = -1; j <= nz + 1; j++) {
    for (let i = -1; i <= nx + 1; i++, k++) {
      const skirt = i < 0 || j < 0 || i > nx || j > nz;
      const x = x0 + Math.min(nx, Math.max(0, i)) * cell;
      const z = z0 + Math.min(nz, Math.max(0, j)) * cell;
      field.sample(x, z, s);
      const inv = 1 / Math.hypot(s.hx, 1, s.hz);
      pos.set([x, s.h - (skirt ? cell * 0.8 + 1 : 0), z], k * 3);
      nor.set([-s.hx * inv, inv, -s.hz * inv], k * 3);
      spline.nearest(x, z, q);
      let off = spline.beyond(q);
      const terms = m.reliefTerms(x, z, q);
      if (m.network) {
        // Moguls and ungroomed runs keep their own snow whatever the day has done: a note to the shader.
        terms[1] += 100 * m.snowAt(q.s);
        // Between two runs distances along them jump, so coarse cells there show no bumps at all.
        terms[3] *= Math.min(1, Math.max(0, ((q.seam ?? 1000) - cell * 0.7) / cell));
      }
      micro.set(terms, k * 4);
      let { d, tx, tz } = q;
      if (off > 0) {
        for (const o of others) {
          o.nearest(x, z, q);
          const oo = Math.hypot(q.d, Math.max(0, -q.s, q.s - o.length)) - o.halfWidth;
          if (oo < off) { off = oo; d = q.d; tx = q.tx; tz = q.tz; }
        }
      }
      if (off > -3) for (const st of m.stationsNear(x, z)) {
        const by = st.beyond(x, z);
        if (by < off) { off = by; tx = st.ux; tz = st.uz; d = st.local(x, z).r; }
      }
      run.set([d, -tz, tx], k * 3);
      snow.set([Math.min(1, Math.max(0, (1.5 - off) / 3)), Math.min(1, Math.max(0, off / 6))], k * 2);
    }
    yield;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('aRun', new THREE.BufferAttribute(run, 3));
  g.setAttribute('aSnow', new THREE.BufferAttribute(snow, 2));
  g.setAttribute('aMicro', new THREE.BufferAttribute(micro, 4));
  const index = new Uint32Array((nx + 2) * (nz + 2) * 6);
  let n = 0;
  for (let j = 0; j < nz + 2; j++) {
    for (let i = 0; i < nx + 2; i++) {
      const a = j * stride + i;
      // Diagonal from (i+1, j) to (i, j+1); `latticeHeight` below relies on it.
      index.set([a, a + stride, a + 1, a + 1, a + stride, a + stride + 1], n);
      n += 6;
    }
  }
  g.setIndex(new THREE.BufferAttribute(index, 1));
  return { geometry: g, nx, nz };
}

/** Height of the finest terrain triangles, bumps left out. */
export function latticeHeight({ field }: Mountain, x: number, z: number): number {
  const gx = (x - field.minX) / NEAR;
  const gz = (z - field.minZ) / NEAR;
  const ix = Math.floor(gx);
  const iz = Math.floor(gz);
  const u = gx - ix;
  const v = gz - iz;
  const at = (i: number, j: number) => field.getHeightAt(field.minX + (ix + i) * NEAR, field.minZ + (iz + j) * NEAR);
  const b = at(1, 0);
  const c = at(0, 1);
  if (u + v <= 1) {
    const a = at(0, 0);
    return a + (b - a) * u + (c - a) * v;
  }
  const d = at(1, 1);
  return d + (c - d) * (1 - u) + (b - d) * (1 - v);
}

/** The same tile with every `step`th vertex, edges and skirts kept. */
export function thinned(g: THREE.BufferGeometry, nx: number, nz: number, step: number): THREE.BufferGeometry {
  // Grid lines run from -1 to n + 1, the outer two being the skirt.
  const kept = (n: number) => { const l = [-1]; for (let i = 0; i < n; i += step) l.push(i); return [...l, n, n + 1]; };
  const us = kept(nx); const vs = kept(nz);
  const pick = vs.flatMap((j) => us.map((i) => (j + 1) * (nx + 3) + i + 1));
  const out = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(g.attributes)) {
    const size = a.itemSize; const from = a.array; const to = new Float32Array(pick.length * size);
    pick.forEach((v, k) => { for (let c = 0; c < size; c++) to[k * size + c] = from[v * size + c]; });
    out.setAttribute(name, new THREE.BufferAttribute(to, size));
  }
  const index: number[] = []; const w = us.length;
  for (let j = 0; j < vs.length - 1; j++) for (let i = 0; i < w - 1; i++) { const a = j * w + i; index.push(a, a + w, a + 1, a + 1, a + w, a + w + 1); }
  out.setIndex(new THREE.BufferAttribute(new Uint32Array(index), 1));
  return out;
}

function touches(o: PisteSpline, x: number, z: number, size: number): boolean {
  const pad = o.halfWidth;
  for (let i = 0; i < o.count; i += 5) {
    if (o.xs[i] > x - pad && o.xs[i] < x + size + pad && o.zs[i] > z - pad && o.zs[i] < z + size + pad) return true;
  }
  return false;
}

/** Low-resolution surrounding mountains: real DEM10B relief when baked, noise ridges otherwise. */
export function createBackdrop(m: Mountain): THREE.Mesh {
  const { field } = m;
  const ctx = m.context;
  const cell = ctx?.cellSize ?? 160;
  const w = ctx?.width ?? 163;
  const h = ctx?.height ?? 163;
  const ox = ctx?.originX ?? -13000;
  const oz = ctx?.originZ ?? -13000;
  let base = Infinity;
  for (let i = 0; i < field.grid.data.length; i += 97) base = Math.min(base, field.grid.data[i]);
  const cx = (field.minX + field.maxX) / 2;
  const cz = (field.minZ + field.maxZ) / 2;
  const height = (c: number, r: number) => {
    const cc = Math.min(w - 1, Math.max(0, c));
    const rr = Math.min(h - 1, Math.max(0, r));
    if (ctx) return ctx.data[rr * w + cc];
    const x = ox + cc * cell;
    const z = oz + rr * cell;
    const edge = field.getHeightAt(x, z); // clamps to the border, so the seam meets the detailed mesh
    const dist = Math.max(0, field.minX - x, x - field.maxX, field.minZ - z, z - field.maxZ);
    const t = Math.min(1, dist / 2500);
    const ridge = (1 - Math.abs(noise2(x / 2600, z / 2600))) * 900 + noise2(x / 700, z / 700) * 120;
    const far = Math.min(1, Math.max(0, (Math.hypot(x - cx, z - cz) - 4500) / 5000));
    return edge * (1 - t) + (base - 80 + ridge * far) * t;
  };
  const pos = new Float32Array(w * h * 3);
  const cover = new Float32Array(w * h * 3);
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const i = r * w + c;
      const x = ox + c * cell;
      const z = oz + r * cell;
      const y = height(c, r);
      const inside = field.contains(x, z, 5);
      pos.set([x, y - (inside ? 45 : 3), z], i * 3);
      const dx = height(c + 1, r) - height(c - 1, r);
      const dz = height(c, r + 1) - height(c, r - 1);
      const slope = Math.hypot(dx, dz) / (2 * cell);
      const trees = Math.min(1, slope * 3.2) * (y < 1750 ? 1 : Math.max(0, 1 - (y - 1750) / 350));
      // Lakes (Nojiri among them) are the only perfectly level cells in the DEM.
      const lake = ctx && Math.abs(dx) < 0.05 && Math.abs(dz) < 0.05 ? 1 : 0;
      cover.set([lake ? 0 : trees, lake, Math.min(1, Math.max(0, (slope - 0.62) / 0.5))], i * 3);
    }
  }
  const index: number[] = [];
  const quads = (step: number) => {
    for (let r = 0; r < h - 1; r += step) {
      for (let c = 0; c < w - 1; c += step) {
        const right = Math.min(w - 1, c + step); const down = Math.min(h - 1, r + step);
        const x = ox + c * cell;
        const z = oz + r * cell;
        if (field.contains(x, z, 160) && field.contains(ox + right * cell, oz + down * cell, 160)) continue;
        const a = r * w + c; const b = r * w + right; const d = down * w + c;
        index.push(a, d, b, b, d, down * w + right);
      }
    }
  };
  quads(1);
  const fine = index.length;
  quads(2);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aCover', new THREE.BufferAttribute(cover, 3));
  g.setIndex(index);
  g.setDrawRange(0, fine);
  g.computeVertexNormals();
  // The same mountains with a quarter of the triangles, for a headset.
  g.userData.lite = (on: boolean) => { if (on) g.setDrawRange(fine, Infinity); else g.setDrawRange(0, fine); };
  const mesh = new THREE.Mesh(g, atmospheric(new THREE.MeshLambertMaterial(), 'backdrop', (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aCover; varying vec3 vCover; varying vec3 vWorld;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCover = aCover; vWorld = position;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vCover; varying vec3 vWorld;${NOISE}${WOODS}`)
      .replace('#include <color_fragment>', `
        // The mesh cells are over 100 m wide, so forest edges, clearings and rock come from noise.
        float big = fbm(vWorld.xz * 0.0045);
        float fineFade = 1.0 - smoothstep(12.0, 60.0, length(fwidth(vWorld.xz)));
        float fine = mix(0.5, vnoise(vWorld.xz * 0.055), fineFade);
        float px = length(fwidth(vWorld.xz));
        float forest = woodsMask(vWorld.xz, vCover.x * 0.8 + (big - 0.5) * 0.9, px);
        float rock = smoothstep(0.45, 0.8, vCover.z + (big - 0.5) * 0.9 + (fine - 0.5) * 0.5);
        vec3 ground = mix(vec3(0.88, 0.92, 0.98), woodsColor(vWorld.xz, px), forest * 0.92);
        ground = mix(ground, vec3(0.27, 0.29, 0.33) * (0.7 + 0.6 * fine), rock * 0.7);
        diffuseColor.rgb = mix(ground, vec3(0.05, 0.13, 0.24), smoothstep(0.4, 0.6, vCover.y));`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        {
          float e = 24.0;
          float n0 = fbm(vWorld.xz * 0.006);
          vec2 g = vec2(fbm((vWorld.xz + vec2(e, 0.0)) * 0.006) - n0, fbm((vWorld.xz + vec2(0.0, e)) * 0.006) - n0);
          normal = normalize(normal + (viewMatrix * vec4(-g.x, 0.0, -g.y, 0.0)).xyz * 2.4 * (1.0 - vCover.y));
        }`);
  }));
  mesh.matrixAutoUpdate = false;
  return mesh;
}
