import * as THREE from 'three';
import type { SurfaceSample } from '../terrain/DemTerrainField.ts';
import type { Mountain } from '../terrain/Mountain.ts';
import { CONDITIONS, GROOMED, noRelief } from '../terrain/micro.ts';
import type { PisteQuery } from '../terrain/PisteSpline.ts';

/** Cells per side of the map, metres per cell, and cells in one tile of the terrain lattice. */
const N = 512;
const CELL = 0.25;
const TILE = 8;
const TILES = N / TILE;
const LATTICE = CELL * TILE;
/** Half width of the finely meshed square, metres. The map reaches further, so there is always room to scroll. */
export const PATCH_HALF = 48;
const INNER_HALF = 20;

export interface ReliefUniforms {
  /** Bump height, loose piles, ice, and height of the smooth ground. */
  uRelief: { value: THREE.Texture };
  /** Per lattice point: distance across the run, its direction (x, z), distance past the edge. */
  uReliefRun: { value: THREE.Texture };
  /** Slope of the ground (x, z), the run's own kind of snow, distance down the run. */
  uReliefSlope: { value: THREE.Texture };
  /** Centre and half width of the finely meshed square; half width 0 when it is not in use. */
  uPatch: { value: THREE.Vector4 };
  uReliefOrigin: { value: THREE.Vector2 };
  /** Condition of the slope: see micro.ts. */
  uSlope: { value: number };
}

const blank = () => new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType);
export const reliefUniforms = (): ReliefUniforms => ({
  uRelief: { value: blank() }, uReliefRun: { value: blank() }, uReliefSlope: { value: blank() },
  uPatch: { value: new THREE.Vector4() }, uReliefOrigin: { value: new THREE.Vector2() }, uSlope: { value: 0 },
});

interface Layer { data: Float32Array; shown: THREE.DataTexture; source: THREE.DataTexture; n: number }

/**
 * The bumps around the rider as a picture, worked out by the very function the solver rides on. A wrapping
 * window: as the rider moves on, only the strips that come into view are filled in and sent.
 */
export class ReliefMap {
  private readonly fine: Layer;
  private readonly run: Layer;
  private readonly slope: Layer;
  private readonly at = { x: 0, z: 0, ready: false };
  private readonly s: SurfaceSample = { h: 0, hx: 0, hz: 0 };
  private readonly q: PisteQuery = { s: 0, d: 0, tx: 0, tz: 1 };
  private readonly r = noRelief();
  private readonly region = new THREE.Box2();
  private readonly to = new THREE.Vector2();

  constructor(private readonly mountain: Mountain, readonly uniforms: ReliefUniforms, renderer: THREE.WebGLRenderer) {
    const smooth = renderer.extensions.has('OES_texture_float_linear');
    const layer = (n: number): Layer => {
      const data = new Float32Array(n * n * 4);
      const make = () => new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.FloatType);
      const shown = make();
      shown.wrapS = shown.wrapT = THREE.RepeatWrapping;
      shown.magFilter = shown.minFilter = smooth ? THREE.LinearFilter : THREE.NearestFilter;
      return { data, shown, source: make(), n };
    };
    this.fine = layer(N);
    this.run = layer(TILES);
    this.slope = layer(TILES);
    uniforms.uRelief.value = this.fine.shown;
    uniforms.uReliefRun.value = this.run.shown;
    uniforms.uReliefSlope.value = this.slope.shown;
    uniforms.uReliefOrigin.value.set(mountain.field.minX, mountain.field.minZ);
  }

  get on(): boolean { return this.mountain.bumpy; }

  /** Start again: the condition of the slope has changed. */
  reset(): void { this.at.ready = false; }

  /** Keep the window around a point, looking ahead of the camera. */
  update(renderer: THREE.WebGLRenderer, x: number, z: number): void {
    const { uniforms: u, mountain: { field, condition } } = this;
    u.uSlope.value = CONDITIONS.findIndex((c) => c.id === condition);
    if (!this.on) { u.uPatch.value.set(0, 0, 0, 0); return; }
    const cx = Math.round((x - field.minX) / LATTICE);
    const cz = Math.round((z - field.minZ) / LATTICE);
    u.uPatch.value.set(field.minX + cx * LATTICE, field.minZ + cz * LATTICE, PATCH_HALF, 1);
    const half = TILES / 2;
    const { at } = this;
    if (!at.ready || Math.abs(cx - at.x) > 6 || Math.abs(cz - at.z) > 6) {
      at.x = cx; at.z = cz; at.ready = true;
      this.fill(cx - half, cz - half, TILES, TILES);
      for (const l of [this.fine, this.run, this.slope]) l.shown.needsUpdate = true;
      return;
    }
    while (at.x !== cx) {
      const step = Math.sign(cx - at.x);
      at.x += step;
      this.strip(renderer, step > 0 ? at.x + half - 1 : at.x - half, at.z - half, 1, TILES);
    }
    while (at.z !== cz) {
      const step = Math.sign(cz - at.z);
      at.z += step;
      this.strip(renderer, at.x - half, step > 0 ? at.z + half - 1 : at.z - half, TILES, 1);
    }
  }

  private strip(renderer: THREE.WebGLRenderer, ti: number, tj: number, w: number, h: number): void {
    this.fill(ti, tj, w, h);
    // A strip runs the whole way round the window in one direction, so its texels are one rectangle.
    const x0 = w === 1 ? ((ti % TILES) + TILES) % TILES : 0;
    const y0 = h === 1 ? ((tj % TILES) + TILES) % TILES : 0;
    for (const l of [this.fine, this.run, this.slope]) {
      const k = l.n / TILES;
      this.region.min.set(x0 * k, y0 * k);
      this.region.max.set((x0 + w) * k, (y0 + h) * k);
      renderer.copyTextureToTexture(l.source, l.shown, this.region, this.to.set(x0 * k, y0 * k));
    }
  }

  /** Work out tiles ti.., tj.. of the terrain lattice. */
  private fill(ti: number, tj: number, w: number, h: number): void {
    const { mountain, s, q, r } = this;
    const inside: PisteQuery = { s: 0, d: 0, tx: 0, tz: 1, seam: 1000 };
    const { field, spline } = mountain;
    // One extra row and column: a tile is blended between its four corners.
    const cols = w + 1;
    const corner = new Float64Array(cols * (h + 1) * 3);
    // On an open mountain: which run each corner is on, or -1 near the border between two.
    const run = mountain.network ? new Int32Array(cols * (h + 1)) : null;
    for (let j = 0; j <= h; j++) {
      for (let i = 0; i <= w; i++) {
        const x = field.minX + (ti + i) * LATTICE;
        const z = field.minZ + (tj + j) * LATTICE;
        field.sample(x, z, s);
        spline.nearest(x, z, q);
        corner.set([s.h, q.s, q.d], (j * cols + i) * 3);
        if (run) run[j * cols + i] = (q.seam ?? 0) > 17 ? mountain.network!.pieceAt(q.s).lo : -1;
        if (i === w || j === h) continue;
        const k = (((tj + j) & (TILES - 1)) * TILES + ((ti + i) & (TILES - 1))) * 4;
        let off = spline.beyond(q);
        const { s: down } = q;
        let { d, tx, tz } = q;
        if (off > -3) for (const st of mountain.stationsNear(x, z)) {
          const by = st.beyond(x, z);
          if (by < off) { off = by; tx = st.ux; tz = st.uz; d = st.local(x, z).r; }
        }
        this.run.data.set([d, tx, tz, off], k);
        this.slope.data.set([s.hx, s.hz, mountain.snowAt(down), down], k);
      }
    }
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        const o = (j * cols + i) * 3;
        const c = j * cols + i;
        const whole = !run || (run[c] >= 0 && run[c] === run[c + 1] && run[c] === run[c + cols] && run[c] === run[c + cols + 1]);
        const at = (v: number, k: number) => corner[o + v + (k & 1 ? 3 : 0) + (k & 2 ? cols * 3 : 0)];
        for (let b = 0; b < TILE; b++) {
          const gz = (tj + j) * TILE + b;
          const z = field.minZ + gz * CELL;
          for (let a = 0; a < TILE; a++) {
            const gx = (ti + i) * TILE + a;
            const x = field.minX + gx * CELL;
            const u = a / TILE;
            const v = b / TILE;
            // The same two triangles the coarse terrain is drawn with, so the two meet without a step.
            const y = u + v <= 1 ? at(0, 0) + (at(0, 1) - at(0, 0)) * u + (at(0, 2) - at(0, 0)) * v
              : at(0, 3) + (at(0, 2) - at(0, 3)) * (1 - u) + (at(0, 1) - at(0, 3)) * (1 - v);
            const mix = (n: number) => (at(n, 0) * (1 - u) + at(n, 1) * u) * (1 - v) + (at(n, 2) * (1 - u) + at(n, 3) * u) * v;
            if (!run) mountain.reliefOn(x, z, mix(1), mix(2), r);
            else if (whole) { inside.s = mix(1); inside.d = mix(2); mountain.reliefAt(x, z, inside, r); } else mountain.relief(x, z, r);
            const k = ((gz & (N - 1)) * N + (gx & (N - 1))) * 4;
            const { data } = this.fine;
            data[k] = r.h; data[k + 1] = r.crud; data[k + 2] = r.ice; data[k + 3] = y;
          }
        }
      }
    }
  }

  /** Height of the bumps as drawn here: they sink into the coarse terrain at the edge of the patch. */
  drawn(x: number, z: number): number {
    if (!this.on || !this.at.ready) return 0;
    const { x: cx, y: cz, z: half } = this.uniforms.uPatch.value;
    const away = Math.max(Math.abs(x - cx), Math.abs(z - cz));
    if (away >= half) return 0;
    const t = Math.min(1, Math.max(0, (away - half + 8) / 7));
    const { field } = this.mountain;
    const gx = (x - field.minX) / CELL;
    const gz = (z - field.minZ) / CELL;
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    const h = (i: number, j: number) => this.fine.data[(((iz + j) & (N - 1)) * N + ((ix + i) & (N - 1))) * 4];
    const u = gx - ix;
    const v = gz - iz;
    const y = u + v <= 1 ? h(0, 0) + (h(1, 0) - h(0, 0)) * u + (h(0, 1) - h(0, 0)) * v : h(1, 1) + (h(0, 1) - h(1, 1)) * (1 - u) + (h(1, 0) - h(1, 1)) * (1 - v);
    return y * (1 - t * t * (3 - 2 * t));
  }

  dispose(): void { for (const l of [this.fine, this.run, this.slope]) { l.shown.dispose(); l.source.dispose(); } }
}

/**
 * A square of snow that travels with the rider: 25 cm cells close by, 50 cm around them. `position.y` is a
 * note to the shader: 1 or 2 for a vertex that must sit midway between its neighbours in x or z, -1 for the skirt.
 */
export function patchGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const index: number[] = [];
  const ids = new Map<string, number>();
  const vertex = (x: number, z: number, note: number) => {
    const key = `${x},${z},${note}`;
    let id = ids.get(key);
    if (id === undefined) { ids.set(key, (id = pos.length / 3)); pos.push(x, note, z); }
    return id;
  };
  const quad = (a: number, b: number, c: number, d: number) => index.push(a, c, b, b, c, d);
  const grid = (half: number, cell: number, hole: number, note: (x: number, z: number) => number) => {
    const n = (2 * half) / cell;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = -half + i * cell;
      const z = -half + j * cell;
      if (x >= -hole && x < hole && z >= -hole && z < hole) continue;
      const v = (a: number, b: number) => vertex(x + a * cell, z + b * cell, note(x + a * cell, z + b * cell));
      quad(v(0, 0), v(1, 0), v(0, 1), v(1, 1));
    }
  };
  const odd = (v: number) => Math.abs(Math.round(v / CELL)) % 2 === 1;
  grid(INNER_HALF, CELL, 0, (x, z) => (Math.abs(z) === INNER_HALF && odd(x) ? 1 : Math.abs(x) === INNER_HALF && odd(z) ? 2 : 0));
  grid(PATCH_HALF, CELL * 2, INNER_HALF, () => 0);
  const H = PATCH_HALF;
  const e = CELL * 2;
  for (let v = -H; v < H; v += e) {
    const rim = (x0: number, z0: number, x1: number, z1: number) => quad(vertex(x0, z0, 0), vertex(x1, z1, 0), vertex(x0, z0, -1), vertex(x1, z1, -1));
    rim(v + e, -H, v, -H); rim(v, H, v + e, H); rim(-H, v, -H, v + e); rim(H, v + e, H, v);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  // Worked out in the shader, but without this attribute three.js shades the mesh flat.
  g.setAttribute('normal', new THREE.Int8BufferAttribute(new Int8Array(pos.length).fill(0).map((_, i) => (i % 3 === 1 ? 127 : 0)), 3, true));
  g.setIndex(index);
  return g;
}

/** For any stage that wants to know where the patch is, or what is under it. */
export const RELIEF_GLSL = `
  uniform sampler2D uRelief, uReliefRun, uReliefSlope; uniform vec4 uPatch; uniform vec2 uReliefOrigin;
  float patchFade(vec2 p){ vec2 a = abs(p - uPatch.xy); return 1.0 - smoothstep(uPatch.z - 8.0, uPatch.z - 1.0, max(a.x, a.y)); }
  vec4 reliefTexel(vec2 p){ return texture2D(uRelief, (p - uReliefOrigin) * ${(1 / (N * CELL)).toFixed(8)} + ${(0.5 / N).toFixed(8)}); }
  vec4 latticeTexel(sampler2D t, vec2 p){ return texture2D(t, (p - uReliefOrigin) * ${(1 / (TILES * LATTICE)).toFixed(8)} + ${(0.5 / TILES).toFixed(8)}); }`;

/** Vertex stage of the patch. Gives `patchAt`, `patchNormal`, `patchRun` and `patchSnow`. */
export const PATCH_VERTEX = `
  vec2 patchXZ = position.xz + uPatch.xy;
  vec4 patchCell = reliefTexel(patchXZ);
  if (position.y > 0.5) { vec2 side = position.y < 1.5 ? vec2(${CELL}, 0.0) : vec2(0.0, ${CELL}); patchCell = 0.5 * (reliefTexel(patchXZ - side) + reliefTexel(patchXZ + side)); }
  vec3 patchAt = vec3(patchXZ.x, patchCell.w + patchCell.x * patchFade(patchXZ) - (position.y < -0.5 ? 1.2 : 0.0), patchXZ.y);
  vec4 patchSlope = latticeTexel(uReliefSlope, patchXZ);
  vec3 patchNormal = normalize(vec3(-patchSlope.x, 1.0, -patchSlope.y));
  vec4 patchLine = latticeTexel(uReliefRun, patchXZ);
  vec3 patchRun = vec3(patchLine.x, -patchLine.z, patchLine.y);
  vec2 patchSnow = vec2(clamp((1.5 - patchLine.w) / 3.0, 0.0, 1.0), clamp(patchLine.w / 6.0, 0.0, 1.0));`;

/** `iceStreak` of micro.ts. */
const ICE_GLSL = `
  float iceStreak(float s, float d, float width, float pitch, float wear){
    float u = (d + 6.0 * (vnoise(vec2(s * 0.019 + 7.0, d * 0.07 + 3.0)) - 0.5)) * 0.21;
    float v = (s + 14.0 * (vnoise(vec2(s * 0.033 + 51.0, d * 0.09 + 17.0)) - 0.5)) * 0.05;
    float n = vnoise(vec2(u, v)) * 0.55 + vnoise(vec2(u * 2.3 + 40.0, v * 2.3)) * 0.3 + vnoise(vec2(u * 3.9, v * 3.9 + 9.0)) * 0.15;
    float brake = smoothstep(0.2, 0.7, (d / width) * sin(s * 0.136591 - 0.5));
    return smoothstep(0.52, 0.82, n + wear + 0.13 * smoothstep(15.0, 24.0, pitch) + 0.07 * brake);
  }`;

/** micro.ts for the far distance, where the map does not reach. (height, piles, ice); `m` is run position, half width, pitch, keep. */
export const FAR_RELIEF_GLSL = `${ICE_GLSL}
  // Only a fresh slope: elsewhere the ice comes with the bumps.
  float freshIce(float d, vec4 m){ return m.w > 0.0 ? m.w * (1.0 - smoothstep(m.y + 2.0, m.y + 9.0, abs(d))) * iceStreak(m.x, d, m.y, m.z, ${GROOMED.toFixed(3)}) : 0.0; }
  vec3 farRelief(vec2 p, float d, vec4 m){
    float on = m.w * (1.0 - smoothstep(m.y + 2.0, m.y + 9.0, abs(d)));
    if (slopeNow < 0.5 || on <= 0.0) return vec3(0.0);
    bool isChop = slopeNow < 1.5, isMogul = slopeNow > 1.5 && slopeNow < 2.5, isStorm = slopeNow > 2.5;
    float chop = isChop ? 1.0 : isMogul ? 0.35 : 0.5;
    float steep = smoothstep(5.0, 13.0, m.z);
    float broad = vnoise(p * 0.37 + vec2(17.0, 5.0));
    float band = 1.0 - smoothstep(0.15 * m.y, 0.7 * m.y, abs(d - 0.5 * m.y * sin(m.x * 0.136591)));
    float ice = (isChop ? 1.0 : isMogul ? 0.8 : 0.35) * iceStreak(m.x, d, m.y, m.z, 0.0);
    float pile = smoothstep(0.42, 0.8, vnoise(p * 0.85) * 0.6 + broad * 0.4);
    float busy = (0.4 + 0.6 * band) * (0.3 + 0.7 * steep);
    float h = chop * (busy * (0.12 + 0.23 * broad) * pile + 0.02 * vnoise(p * 2.1 + vec2(9.0, 0.0)));
    float crud = chop * busy * pile;
    if (isStorm) {
      float deep = 0.35 + 0.65 * steep;
      float crest = vnoise(p * 0.5 + vec2(3.0, 60.0));
      float pocket = vnoise(p * 0.3 + vec2(0.0, 90.0));
      h += deep * 0.42 * smoothstep(0.3, 0.8, crest);
      crud = max(crud, deep * (0.3 + 0.6 * pocket));
      ice = max(ice, 0.6 * smoothstep(0.72, 0.88, crest) * (1.0 - pocket));
    }
    h *= 1.0 - 0.85 * ice; crud *= 1.0 - ice;
    if (isMogul) {
      float where = steep * max(smoothstep(0.3, 0.6, abs(d) / m.y), smoothstep(18.0, 24.0, m.z));
      vec2 w = p + 2.2 * (vec2(vnoise(p * 0.17 + vec2(0.0, 11.0)), vnoise(p * 0.17 + vec2(23.0, 0.0))) - 0.5);
      vec2 a = mod(w, 3.8) * 1.653470;
      float bump = 0.5 + 0.5 * cos(a.x) * cos(a.y);
      h += where * (0.4 + 0.25 * vnoise(p * 0.11 + vec2(0.0, 31.0))) * bump * bump * (3.0 - 2.0 * bump);
      ice = max(ice, 0.75 * where * (1.0 - smoothstep(0.1, 0.4, bump)));
      crud = max(crud * (1.0 - where), 0.5 * where * smoothstep(0.5, 0.9, bump));
    }
    return vec3(h, crud, ice) * on;
  }`;
