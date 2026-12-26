import * as THREE from 'three';
import type { Mountain } from '../terrain/Mountain.ts';
import type { ShadeMap } from './Forest.ts';
import { patchGeometry, ReliefMap, reliefUniforms } from './reliefMap.ts';
import type { SnowGridUniforms } from './snowGrid.ts';
import { createSnowMaterial, type ShadeUniforms } from './snowMaterial.ts';
import { finish, latticeHeight, NEAR, tileGeometry, type Ground, type Tile } from './TerrainMesh.ts';

/** Sizes of the squares and of their cells, coarse to fine, metres. Each square splits into four of the next. */
const SIZE = [1280, 640, 320, 160];
const CELL = [20, 10, 5, NEAR];
/** A square splits when the viewer is this close to it; the second list is for a headset. */
const SPLIT = [[1900, 800, 260], [800, 300, 70]];
/** Milliseconds per frame for building squares. */
const BUDGET = 2;
/** Squares not seen for this many looks are thrown away. */
const KEEP = 40;

interface Node { x: number; z: number; level: number; mesh: THREE.Mesh | null; work: Generator<void, Tile> | null; kids: Node[] | null; seen: number }

/** The snow of a whole resort: a few hundred square kilometres of detail would not fit, so it is built around the viewer. */
export class OpenTerrain implements Ground {
  readonly group = new THREE.Group();
  private readonly shade: ShadeUniforms = { uShade: { value: new THREE.DataTexture(new Uint8Array(4), 1, 1) }, uShadeBox: { value: new THREE.Vector4(0, 0, 1, 1) }, uShadeFar: { value: 1e9 } };
  private readonly material: THREE.MeshStandardMaterial;
  private readonly bumps: ReliefMap;
  private readonly patch: THREE.Mesh;
  private readonly roots: Node[] = [];
  private readonly from = new THREE.Vector2(Infinity, 0);
  private queue: Node[] = [];
  private look = 0;
  private thin = false;

  constructor(private readonly mountain: Mountain, snow: SnowGridUniforms, renderer: THREE.WebGLRenderer) {
    const relief = reliefUniforms();
    this.material = createSnowMaterial(this.shade, snow, relief, false);
    this.bumps = new ReliefMap(mountain, relief, renderer);
    this.patch = new THREE.Mesh(patchGeometry(), createSnowMaterial(this.shade, snow, relief, true));
    this.patch.frustumCulled = false;
    this.patch.receiveShadow = true;
    this.patch.matrixAutoUpdate = false;
    this.group.add(this.patch);
    const { field } = mountain;
    for (let z = field.minZ; z < field.maxZ - 1; z += SIZE[0]) {
      for (let x = field.minX; x < field.maxX - 1; x += SIZE[0]) {
        const n = this.node(x, z, 0);
        this.build(n);
        this.roots.push(n);
      }
    }
  }

  private node(x: number, z: number, level: number): Node { return { x, z, level, mesh: null, work: null, kids: null, seen: 0 }; }

  /** Work on a square until `end`. True when it is ready. */
  private build(n: Node, end = Infinity): boolean {
    if (n.mesh) return true;
    n.work ??= tileGeometry(this.mountain, n.x, n.z, SIZE[n.level], CELL[n.level]);
    if (end === Infinity) this.show(n, finish(n.work));
    else for (;;) {
      const r = n.work.next();
      if (r.done) { this.show(n, r.value); break; }
      if (performance.now() > end) return false;
    }
    return true;
  }

  private show(n: Node, t: Tile): void {
    n.work = null;
    n.mesh = new THREE.Mesh(t.geometry, this.material);
    n.mesh.receiveShadow = true;
    n.mesh.matrixAutoUpdate = false;
    n.mesh.visible = false;
    this.group.add(n.mesh);
  }

  private static readonly away = (n: Node, x: number, z: number) => { const s = SIZE[n.level]; return Math.hypot(Math.max(0, n.x - x, x - n.x - s), Math.max(0, n.z - z, z - n.z - s)); };

  focus(renderer: THREE.WebGLRenderer, x: number, z: number): void {
    this.bumps.update(renderer, x, z);
    this.patch.visible = this.bumps.on;
    const moved = Math.hypot(x - this.from.x, z - this.from.y);
    // After a jump the snow around the rider has to be there at once.
    if (moved > 400) { this.arrange(x, z); this.queue.sort((a, b) => OpenTerrain.away(a, x, z) - OpenTerrain.away(b, x, z)); for (const n of this.queue) if (OpenTerrain.away(n, x, z) < 170) this.build(n); this.arrange(x, z); return; }
    if (this.queue.length) {
      const end = performance.now() + BUDGET;
      let done = false;
      while (this.queue.length && this.build(this.queue[0], end)) { this.queue.shift(); done = true; }
      if (done) this.arrange(x, z);
    } else if (moved > 12) this.arrange(x, z);
  }

  /** Decide which squares to show, and which to build next. */
  private arrange(x: number, z: number): void {
    this.from.set(x, z);
    this.look++;
    const split = SPLIT[this.thin ? 1 : 0];
    const { field } = this.mountain;
    const wanted: Node[] = [];
    const shown = new Set<THREE.Mesh>();
    /** Whether everything this square needs is there. */
    const visit = (n: Node): boolean => {
      n.seen = this.look;
      // A square already split stays so for a little longer, or it would flicker at the border.
      const near = n.level < 3 && OpenTerrain.away(n, x, z) < split[n.level] * (n.kids?.every((k) => k.mesh) ? 1.12 : 1);
      if (near) {
        if (!n.kids) {
          const h = SIZE[n.level + 1];
          n.kids = [[0, 0], [h, 0], [0, h], [h, h]].map(([a, b]) => this.node(n.x + a, n.z + b, n.level + 1)).filter((k) => k.x < field.maxX - 1 && k.z < field.maxZ - 1);
        }
        const ready = n.kids.filter((k) => { k.seen = this.look; if (k.mesh) return true; wanted.push(k); return false; }).length === n.kids.length;
        if (ready) { for (const k of n.kids) visit(k); return true; }
      }
      if (n.mesh) shown.add(n.mesh);
      return !!n.mesh;
    };
    for (const n of this.roots) visit(n);
    const sweep = (n: Node) => {
      if (n.mesh) n.mesh.visible = shown.has(n.mesh);
      if (!n.kids) return;
      for (const k of n.kids) sweep(k);
      if (n.kids.every((k) => !k.kids && this.look - k.seen > KEEP)) {
        for (const k of n.kids) if (k.mesh) { this.group.remove(k.mesh); k.mesh.geometry.dispose(); }
        n.kids = null;
      }
    };
    for (const n of this.roots) sweep(n);
    // Coarse squares first: they close the biggest holes in the detail.
    this.queue = wanted.sort((a, b) => a.level - b.level || OpenTerrain.away(a, x, z) - OpenTerrain.away(b, x, z));
  }

  get lite(): boolean { return this.thin; }
  set lite(on: boolean) { if (on !== this.thin) { this.thin = on; this.from.set(Infinity, 0); } }

  resurface(): void { this.bumps.reset(); }

  /** The map belongs to the forest here, which keeps it up to date. */
  setShade(map: ShadeMap): void {
    if (this.shade.uShade.value !== map.texture) this.shade.uShade.value.dispose();
    this.shade.uShade.value = map.texture;
    this.shade.uShadeBox.value.copy(map.box);
    this.shade.uShadeFar.value = map.far ?? 1e9;
  }

  renderedHeight(x: number, z: number): number { return latticeHeight(this.mountain, x, z) + this.bumps.drawn(x, z); }

  dispose(): void {
    const drop = (n: Node) => { n.mesh?.geometry.dispose(); n.kids?.forEach(drop); };
    this.roots.forEach(drop);
    this.patch.geometry.dispose();
    this.material.dispose();
    (this.patch.material as THREE.Material).dispose();
    this.bumps.dispose();
  }
}
