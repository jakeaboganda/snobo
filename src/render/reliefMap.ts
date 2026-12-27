import * as THREE from 'three/webgpu';
import { abs, clamp, cos, float, Fn, fract, If, max, mix, positionGeometry, select, sin, smoothstep, texture, uniform, vec2, vec3, normalize } from '../rendering/tsl.ts';
import { patchTexture } from '../rendering/patchTexture.ts';
import { vnoise, type Node } from './atmosphere.ts';
import { smoothFloats } from './snowGrid.ts';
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

const blank = () => new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType);
export const reliefUniforms = () => ({
  /** Bump height, loose piles, ice, and height of the smooth ground. */
  uRelief: texture(blank()),
  /** Per lattice point: distance across the run, its direction (x, z), distance past the edge. */
  uReliefRun: texture(blank()),
  /** Slope of the ground (x, z), the run's own kind of snow, distance down the run. */
  uReliefSlope: texture(blank()),
  /** Centre and half width of the finely meshed square; half width 0 when it is not in use. */
  uPatch: uniform(new THREE.Vector4()),
  uReliefOrigin: uniform(new THREE.Vector2()),
  /** Condition of the slope: see micro.ts. */
  uSlope: uniform(0),
});
export type ReliefUniforms = ReturnType<typeof reliefUniforms>;

interface Layer { data: Float32Array; shown: THREE.DataTexture; n: number }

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

  constructor(private readonly mountain: Mountain, readonly uniforms: ReliefUniforms, renderer: THREE.WebGPURenderer) {
    const smooth = smoothFloats(renderer);
    const layer = (n: number): Layer => {
      const data = new Float32Array(n * n * 4);
      const shown = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.FloatType);
      shown.wrapS = shown.wrapT = THREE.RepeatWrapping;
      shown.magFilter = shown.minFilter = smooth ? THREE.LinearFilter : THREE.NearestFilter;
      return { data, shown, n };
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
  update(renderer: THREE.WebGPURenderer, x: number, z: number): void {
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

  private strip(renderer: THREE.WebGPURenderer, ti: number, tj: number, w: number, h: number): void {
    this.fill(ti, tj, w, h);
    // A strip runs the whole way round the window in one direction, so its texels are one rectangle.
    const x0 = w === 1 ? ((ti % TILES) + TILES) % TILES : 0;
    const y0 = h === 1 ? ((tj % TILES) + TILES) % TILES : 0;
    for (const l of [this.fine, this.run, this.slope]) {
      const k = l.n / TILES;
      patchTexture(renderer, l.shown, x0 * k, y0 * k, w * k, h * k);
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

  dispose(): void { for (const l of [this.fine, this.run, this.slope]) l.shown.dispose(); }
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
export function reliefLookup(u: ReliefUniforms) {
  const n = u as Record<keyof ReliefUniforms, Node>;
  return {
    patchFade: (p: Node): Node => { const a: Node = abs(p.sub(n.uPatch.xy)).toVar(); return smoothstep(n.uPatch.z.sub(8), n.uPatch.z.sub(1), max(a.x, a.y)).oneMinus(); },
    reliefTexel: (p: Node): Node => n.uRelief.sample(p.sub(n.uReliefOrigin).div(N * CELL).add(0.5 / N)).level(0),
    latticeTexel: (t: Node, p: Node): Node => t.sample(p.sub(n.uReliefOrigin).div(TILES * LATTICE).add(0.5 / TILES)).level(0),
    /** One cell of the map, unfiltered, wrapped. */
    cell: (at: Node): Node => n.uRelief.load(at.bitAnd(N - 1)),
    perMetre: 1 / CELL,
  };
}

/** Vertex stage of the patch: where each vertex is, and what the terrain it replaces would have passed on. */
export function patchVertex(u: ReliefUniforms) {
  const { patchFade, reliefTexel, latticeTexel } = reliefLookup(u);
  const n = u as Record<keyof ReliefUniforms, Node>;
  const note: Node = positionGeometry.y;
  const xz: Node = (positionGeometry.xz as Node).add(n.uPatch.xy);
  const slope = latticeTexel(n.uReliefSlope, xz);
  const line = latticeTexel(n.uReliefRun, xz);
  return {
    at: Fn(() => {
      const p = xz.toVar();
      const c = reliefTexel(p).toVar();
      If(note.greaterThan(0.5), () => {
        const side = select(note.lessThan(1.5), vec2(CELL, 0), vec2(0, CELL)).toVar();
        c.assign(reliefTexel(p.sub(side)).add(reliefTexel(p.add(side))).mul(0.5));
      });
      return vec3(p.x, c.w.add(c.x.mul(patchFade(p))).sub(select(note.lessThan(-0.5), float(1.2), float(0))), p.y);
    })() as Node,
    normal: normalize(vec3(slope.x.negate(), 1, slope.y.negate())) as Node,
    run: vec3(line.x, line.z.negate(), line.y) as Node,
    snow: vec2(clamp(float(1.5).sub(line.w).div(3), 0, 1), clamp(line.w.div(6), 0, 1)) as Node,
    kind: slope.z as Node,
    down: slope.w as Node,
  };
}

/** `iceStreak` of micro.ts. */
const iceStreak: Node = Fn(([s, d, width, pitch, wear]: Node[]) => {
  const u = d.add(vnoise(vec2(s.mul(0.019).add(7), d.mul(0.07).add(3))).sub(0.5).mul(6)).mul(0.21).toVar();
  const v = s.add(vnoise(vec2(s.mul(0.033).add(51), d.mul(0.09).add(17))).sub(0.5).mul(14)).mul(0.05).toVar();
  const n = vnoise(vec2(u, v)).mul(0.55).add(vnoise(vec2(u.mul(2.3).add(40), v.mul(2.3))).mul(0.3)).add(vnoise(vec2(u.mul(3.9), v.mul(3.9).add(9))).mul(0.15));
  const brake = smoothstep(0.2, 0.7, d.div(width).mul(sin(s.mul(0.136591).sub(0.5))));
  return smoothstep(0.52, 0.82, n.add(wear).add(smoothstep(15, 24, pitch).mul(0.13)).add(brake.mul(0.07)));
}).setLayout({ name: 'iceStreak', type: 'float', inputs: ['s', 'd', 'width', 'pitch', 'wear'].map((name) => ({ name, type: 'float' })) });

const onRun = (d: Node, m: Node): Node => m.w.mul(smoothstep(m.y.add(2), m.y.add(9), abs(d)).oneMinus());

/** Only a fresh slope: elsewhere the ice comes with the bumps. `m` is run position, half width, pitch, keep. */
export const freshIce = (d: Node, m: Node): Node => onRun(d, m).mul(iceStreak(m.x, d, m.y, m.z, GROOMED));

/** micro.ts for the far distance, where the map does not reach: (height, piles, ice). `slope` is the condition there. */
export const farRelief: Node = Fn(([p, d, m, slope]: Node[]) => {
  const on = onRun(d, m).toVar();
  const isChop = slope.lessThan(1.5);
  const isStorm = slope.greaterThan(2.5);
  const isMogul = isChop.not().and(isStorm.not());
  const pick = (a: number, b: number, c: number): Node => select(isChop, float(a), select(isMogul, float(b), float(c)));
  const chop = pick(1, 0.35, 0.5).toVar();
  const steep = smoothstep(5, 13, m.z).toVar();
  const broad = vnoise(p.mul(0.37).add(vec2(17, 5))).toVar();
  const band = smoothstep(m.y.mul(0.15), m.y.mul(0.7), abs(d.sub(m.y.mul(0.5).mul(sin(m.x.mul(0.136591)))))).oneMinus();
  const ice = pick(1, 0.8, 0.35).mul(iceStreak(m.x, d, m.y, m.z, 0)).toVar();
  const pile = smoothstep(0.42, 0.8, vnoise(p.mul(0.85)).mul(0.6).add(broad.mul(0.4))).toVar();
  const busy = band.mul(0.6).add(0.4).mul(steep.mul(0.7).add(0.3)).toVar();
  const h = chop.mul(busy.mul(broad.mul(0.23).add(0.12)).mul(pile).add(vnoise(p.mul(2.1).add(vec2(9, 0))).mul(0.02))).toVar();
  const crud = chop.mul(busy).mul(pile).toVar();
  If(isStorm, () => {
    const deep = steep.mul(0.65).add(0.35);
    const crest = vnoise(p.mul(0.5).add(vec2(3, 60))).toVar();
    const pocket = vnoise(p.mul(0.3).add(vec2(0, 90))).toVar();
    h.addAssign(deep.mul(0.42).mul(smoothstep(0.3, 0.8, crest)));
    crud.assign(max(crud, deep.mul(pocket.mul(0.6).add(0.3))));
    ice.assign(max(ice, smoothstep(0.72, 0.88, crest).mul(pocket.oneMinus()).mul(0.6)));
  });
  h.mulAssign(ice.mul(0.85).oneMinus());
  crud.mulAssign(ice.oneMinus());
  If(isMogul, () => {
    const where = steep.mul(max(smoothstep(0.3, 0.6, abs(d).div(m.y)), smoothstep(18, 24, m.z))).toVar();
    const w = p.add(vec2(vnoise(p.mul(0.17).add(vec2(0, 11))), vnoise(p.mul(0.17).add(vec2(23, 0)))).sub(0.5).mul(2.2));
    const a: Node = fract(w.div(3.8)).mul(3.8 * 1.653470).toVar();
    const bump = cos(a.x).mul(cos(a.y)).mul(0.5).add(0.5).toVar();
    h.addAssign(where.mul(vnoise(p.mul(0.11).add(vec2(0, 31))).mul(0.25).add(0.4)).mul(bump).mul(bump).mul(float(3).sub(bump.mul(2))));
    ice.assign(max(ice, where.mul(0.75).mul(smoothstep(0.1, 0.4, bump).oneMinus())));
    crud.assign(max(crud.mul(where.oneMinus()), where.mul(0.5).mul(smoothstep(0.5, 0.9, bump))));
  });
  return mix(vec3(0), vec3(h, crud, ice).mul(on), select(slope.lessThan(0.5), float(0), float(1)));
}).setLayout({ name: 'farRelief', type: 'vec3', inputs: [{ name: 'p', type: 'vec2' }, { name: 'd', type: 'float' }, { name: 'm', type: 'vec4' }, { name: 'slope', type: 'float' }] });
