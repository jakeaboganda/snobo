import * as THREE from 'three';
import type { Mountain } from '../terrain/Mountain.ts';
import { castShade, Forest, LONGEST, stamper, shadeTexture, type ShadeMap, type TreeSpot } from './Forest.ts';
import { random } from './random.ts';
import { kindAt, kindsOf, treeline } from './trees.ts';

/** Side of one square of forest, metres; the grid trees grow on; how far away they are drawn. */
const SQUARE = 160;
const STEP = 8;
const REACH = 1100;
const CAPACITY = 34000;
/** The shade map covers 16 by 16 squares and wraps round as the viewer moves. */
const AROUND = 16;
const TEXEL = 1.25;
const CELLS = SQUARE / TEXEL;
const MAP = AROUND * CELLS;
const mod = (a: number, n: number) => ((a % n) + n) % n;

/** The forest of a whole mountain, planted around the viewer. The same square always grows the same trees. */
export class OpenForest {
  readonly forest: Forest;
  private readonly made = new Map<string, TreeSpot[]>();
  /** Squares of ground under a lift line, which is kept clear. */
  private readonly cleared: Uint8Array;
  private readonly cw: number;
  private readonly ch: number;
  private readonly data = new Uint8Array(MAP * MAP);
  private readonly map: ShadeMap = { texture: shadeTexture(this.data, MAP, MAP), box: new THREE.Vector4(0, 0, 1 / (MAP * TEXEL), 1 / (MAP * TEXEL)), far: REACH };
  private readonly piece = new THREE.DataTexture(new Uint8Array(CELLS * CELLS), CELLS, CELLS, THREE.RedFormat);
  private readonly to = new THREE.Vector2();
  /** Which square each part of the shade map now shows. */
  private readonly shown = new Map<string, string>();
  private readonly from = new THREE.Vector2(Infinity, 0);
  private queue: [number, number][] = [];
  private pending = 0;
  private waited = 0;
  private reach = REACH;
  private readonly line: number;

  constructor(private readonly m: Mountain, private readonly sun: THREE.Vector3, renderer: THREE.WebGLRenderer, private readonly keepOut: { x: number; z: number; r: number } | null) {
    const { field, area } = m;
    this.forest = new Forest(kindsOf(m.biome), CAPACITY, REACH - 20, renderer);
    this.map.texture.wrapS = this.map.texture.wrapT = THREE.RepeatWrapping;
    this.piece.unpackAlignment = 1;
    this.line = area ? treeline(area.biome, (area.bbox.south + area.bbox.north) / 2, (area.bbox.west + area.bbox.east) / 2) : 1720;
    this.cw = Math.ceil((field.maxX - field.minX) / STEP) + 1;
    this.ch = Math.ceil((field.maxZ - field.minZ) / STEP) + 1;
    this.cleared = new Uint8Array(this.cw * this.ch);
    for (const l of m.lifts) for (let i = 1; i < l.points.length; i++) {
      const a = l.points[i - 1];
      const b = l.points[i];
      const n = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 5);
      for (let k = 0; k <= n; k++) {
        const cx = (a.x + ((b.x - a.x) * k) / n - field.minX) / STEP;
        const cz = (a.z + ((b.z - a.z) * k) / n - field.minZ) / STEP;
        for (const dz of [-0.5, 0.5]) for (const dx of [-0.5, 0.5]) {
          const i1 = Math.floor(cx + dx);
          const j1 = Math.floor(cz + dz);
          if (i1 >= 0 && j1 >= 0 && i1 < this.cw && j1 < this.ch) this.cleared[j1 * this.cw + i1] = 1;
        }
      }
    }
  }

  get shade(): ShadeMap { return this.map; }

  /** Fewer trees for a headset. */
  set lite(on: boolean) { this.reach = on ? 620 : REACH; this.forest.lite = on; this.from.set(Infinity, 0); }

  /** The trees of one square. */
  private grow(i: number, j: number): TreeSpot[] {
    const key = `${i},${j}`;
    const known = this.made.get(key);
    if (known) return known;
    const { m } = this;
    const { field } = m;
    const spots: TreeSpot[] = [];
    this.made.set(key, spots);
    const x0 = i * SQUARE;
    const z0 = j * SQUARE;
    if (!field.contains(x0 + SQUARE / 2, z0 + SQUARE / 2, -SQUARE)) return spots;
    const rnd = random(Math.imul(i, 73856093) ^ Math.imul(j, 19349663));
    const q = { s: 0, d: 0, tx: 0, tz: 0 };
    for (let b = 0; b < SQUARE / STEP; b++) for (let a = 0; a < SQUARE / STEP; a++) {
      const x = x0 + (a + rnd()) * STEP;
      const z = z0 + (b + rnd()) * STEP;
      const luck = rnd();
      if (luck > 0.7 || !field.contains(x, z, 15)) continue;
      const off = m.spline.beyond(m.spline.nearest(x, z, q)) - 1 - m.course.powderWidth * 0.6;
      if (off < 0) continue;
      // Dense beside the runs, where it is seen from close by; thinner in the depths of the forest.
      if (luck > (off < 55 ? 0.66 : off < 130 ? 0.66 - 0.5 * ((off - 55) / 75) : off < 420 ? 0.16 : 0.09)) continue;
      const c = Math.floor((z - field.minZ) / STEP) * this.cw + Math.floor((x - field.minX) / STEP);
      if (this.cleared[c] || m.atStation(x, z, 7)) continue;
      if (this.keepOut && Math.hypot(x - this.keepOut.x, z - this.keepOut.z) < this.keepOut.r) continue;
      const y = field.getHeightAt(x, z);
      // Trees grow sparse and short toward the treeline.
      const up = (this.line - y) / 180;
      if (up < 1 && rnd() > Math.max(0, up)) continue;
      const width = (0.6 + rnd() * 0.75) * (up < 1 ? 0.55 + 0.45 * up : 1);
      spots.push({ x, y: y - 0.25, z, turn: rnd() * 6.28, width, height: width * (0.9 + rnd() * 0.35), kind: kindAt(m.biome, y, off, rnd), tone: rnd() });
    }
    return spots;
  }

  /** Shadows on one square, its neighbours' among them. */
  private paint(i: number, j: number, renderer: THREE.WebGLRenderer | null): void {
    const spot = `${mod(i, AROUND)},${mod(j, AROUND)}`;
    if (this.shown.get(spot) === `${i},${j}`) return;
    this.shown.set(spot, `${i},${j}`);
    const part = this.piece.image.data as Uint8Array;
    part.fill(0);
    const x0 = i * SQUARE;
    const z0 = j * SQUARE;
    const stamp = stamper(part, CELLS, CELLS, x0, z0, TEXEL);
    const pad = LONGEST + 5;
    for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) for (const t of this.grow(i + a, j + b)) {
      if (t.x > x0 - pad && t.x < x0 + SQUARE + pad && t.z > z0 - pad && t.z < z0 + SQUARE + pad) castShade(t, this.m.field, this.sun, TEXEL * 1.4, stamp);
    }
    const px = mod(i, AROUND) * CELLS;
    const py = mod(j, AROUND) * CELLS;
    for (let r = 0; r < CELLS; r++) this.data.set(part.subarray(r * CELLS, (r + 1) * CELLS), (py + r) * MAP + px);
    if (renderer) renderer.copyTextureToTexture(this.piece, this.map.texture, null, this.to.set(px, py));
    else this.map.texture.needsUpdate = true;
  }

  update(renderer: THREE.WebGLRenderer, camera: THREE.Vector3): void {
    const moved = Math.hypot(camera.x - this.from.x, camera.z - this.from.y);
    if (moved > 40) {
      this.from.set(camera.x, camera.z);
      const ci = Math.floor(camera.x / SQUARE);
      const cj = Math.floor(camera.z / SQUARE);
      const n = Math.ceil(this.reach / SQUARE);
      const away = (i: number, j: number) => Math.hypot((i + 0.5) * SQUARE - camera.x, (j + 0.5) * SQUARE - camera.z);
      const want: [number, number][] = [];
      for (let j = cj - n; j <= cj + n; j++) for (let i = ci - n; i <= ci + n; i++) if (away(i, j) < this.reach + 40 && !this.forest.has(`${i},${j}`)) want.push([i, j]);
      this.queue = want.sort((a, b) => away(...a) - away(...b));
      for (const key of [...this.forest.keys()]) {
        const [i, j] = key.split(',').map(Number);
        if (away(i, j) > this.reach + 220) { this.forest.fell(key); this.pending++; }
      }
      for (const key of [...this.made.keys()]) { const [i, j] = key.split(',').map(Number); if (away(i, j) > REACH + 600) this.made.delete(key); }
      // After a jump, everything close by at once.
      if (moved > 500) {
        const near = this.queue.filter(([i, j]) => away(i, j) < 520);
        this.queue = this.queue.slice(near.length);
        for (const [i, j] of near) { this.paint(i, j, null); this.forest.plant(`${i},${j}`, this.grow(i, j)); }
        this.forest.commit();
        this.pending = 0;
      }
    }
    // One square a frame.
    const next = this.queue.shift();
    if (next) {
      this.paint(...next, renderer);
      this.forest.plant(`${next[0]},${next[1]}`, this.grow(...next));
      this.pending++;
    }
    this.waited++;
    if (this.pending && (this.waited > 30 || (!this.queue.length && this.waited > 5))) { this.forest.commit(); this.pending = this.waited = 0; }
    this.forest.update(camera);
  }

  dispose(): void { this.forest.dispose(); this.map.texture.dispose(); this.piece.dispose(); }
}
