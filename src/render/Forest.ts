import * as THREE from 'three/webgpu';
import { abs, attribute, cameraPosition, cameraViewMatrix, distance, float, Fn, normalize, normalLocal, positionGeometry, select, sign, texture, transformNormalToView, uv, varying, vec2, vec3, vec4 } from '../rendering/tsl.ts';
import type { DemTerrainField } from '../terrain/DemTerrainField.ts';
import { shared, type Node } from './atmosphere.ts';
import { CARD, fullerAlpha, laden, photograph, photoTarget, SHAPES, treeAtlas } from './trees.ts';

export interface TreeSpot { x: number; y: number; z: number; turn: number; width: number; height: number; /** Index into SHAPES. */ kind: number; tone: number }

/** Bins divide the squares an open mountain's forest comes in. */
const BIN = 40;
export const NEAR = 75;
const POOL = 700;
const VARIANTS = SHAPES.length;

/** Trees of one square, ready to be copied into the picture mesh. */
interface Stand { spot: Float32Array; size: Float32Array; tint: Float32Array; bins: string[] }

/** What each picture carries: place and kind, width (negative when mirrored) and height, tint. */
const FIELDS = [['aSpot', 4], ['aSize', 2], ['aTint', 3]] as const;
/** This renderer keeps drawn pictures top row first. */
const renderTargetUv = (at: Node): Node => vec2(at.x, at.y.oneMinus());

/** Every tree on the hill: a detailed pool around the camera, and one mesh of pictures for all the others. */
export class Forest {
  readonly group = new THREE.Group();
  private readonly photo: THREE.Mesh<THREE.InstancedBufferGeometry>;
  private near = NEAR;
  private readonly bins = new Map<string, TreeSpot[]>();
  private readonly stands = new Map<string, Stand>();
  private readonly pools: (THREE.InstancedMesh | null)[] = [];
  private readonly center = new THREE.Vector3(Infinity, 0, 0);
  private readonly m = new THREE.Matrix4();
  private readonly c = new THREE.Color();
  private readonly disposables: { dispose(): void }[] = [];

  private readonly atlas = treeAtlas();
  private readonly shapes: (THREE.BufferGeometry | null)[];
  private readonly photos = photoTarget(VARIANTS);

  /** `kinds` are the shapes that can occur, `capacity` the most trees there can be at once. */
  constructor(kinds: ReadonlySet<number>, private readonly capacity: number, range: number, renderer: THREE.WebGPURenderer) {
    this.shapes = SHAPES.map((s, i) => (kinds.has(i) ? s.make() : null));
    const near = new THREE.MeshLambertNodeMaterial({ side: THREE.DoubleSide, alphaTest: 0.42, alphaToCoverage: true });
    near.colorNode = laden(this.atlas, true);
    // Boughs are lit as one soft crown, whichever side of a card faces the camera.
    near.normalNode = normalize(varying(transformNormalToView(normalLocal)));
    // Distant trees are pictures of the near ones, turned to face the camera and shaded as if round.
    const far = new THREE.MeshLambertNodeMaterial({ alphaTest: 0.42, alphaToCoverage: true });
    const spot: Node = attribute('aSpot', 'vec4');
    const size: Node = attribute('aSize', 'vec2');
    const front: Node = normalize(vec3(cameraPosition.x.sub(spot.x), 0, cameraPosition.z.sub(spot.z)).add(1e-4));
    const across: Node = vec3(front.z, 0, front.x.negate());
    far.positionNode = Fn(() => {
      const away = distance(spot.xz, shared.uTreeCenter.xz as Node).toVar();
      const shown = select(away.lessThan(shared.uTreeNear).or(away.greaterThan(range)), float(0), float(1));
      return (spot.xyz as Node).add(across.mul(positionGeometry.x).mul(abs(size.x)).add(vec3(0, positionGeometry.y.mul(size.y), 0)).mul(shown));
    })();
    const lit: Node = varying(normalize(front.mul(0.55).add(across.mul(sign(positionGeometry.x)).mul(0.8)).add(vec3(0, 0.55, 0))));
    far.normalNode = cameraViewMatrix.transformDirection(lit);
    far.colorNode = Fn(() => {
      const mirrored = select(size.x.greaterThan(0), uv().x, uv().x.oneMinus());
      const at: Node = varying(vec2(spot.w.add(mirrored).div(VARIANTS), uv().y));
      const pic: Node = (texture(this.photos.texture, renderTargetUv(at)) as Node).toVar();
      return vec4(pic.rgb.mul(varying(attribute('aTint', 'vec3'))), fullerAlpha(pic.a, at, 256 * VARIANTS, 512));
    })();
    const card = new THREE.PlaneGeometry(CARD.width, CARD.height).translate(0, CARD.height / 2 + CARD.base, 0);
    const nearGeo = this.shapes.filter((g) => g !== null);
    this.disposables.push(near, far, card, this.atlas, this.photos, ...nearGeo);
    this.capture(renderer);
    for (const g of this.shapes) {
      if (!g) { this.pools.push(null); continue; }
      const mesh = new THREE.InstancedMesh(g, near, POOL);
      mesh.setColorAt(0, this.c.set('#fff'));
      mesh.castShadow = true;
      mesh.frustumCulled = false;
      mesh.count = 0;
      this.pools.push(mesh);
      this.group.add(mesh);
    }
    const strip = new THREE.InstancedBufferGeometry();
    strip.setIndex(card.getIndex());
    for (const [name, a] of Object.entries(card.attributes)) strip.setAttribute(name, a);
    for (const [name, n] of FIELDS) strip.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(capacity * n), n));
    strip.instanceCount = 0;
    this.disposables.push(strip);
    this.photo = new THREE.Mesh(strip, far);
    this.photo.matrixAutoUpdate = false;
    this.photo.frustumCulled = false;
    this.group.add(this.photo);
  }

  /** Take the pictures of the trees; again if the GPU has lost them. */
  capture(renderer: THREE.WebGPURenderer): void { photograph(renderer, this.shapes, this.atlas, this.photos); }

  has(key: string): boolean { return this.stands.has(key); }

  /** Plant a square of trees. Nothing shows until `commit`. */
  plant(key: string, spots: readonly TreeSpot[]): void {
    const st: Stand = { spot: new Float32Array(spots.length * 4), size: new Float32Array(spots.length * 2), tint: new Float32Array(spots.length * 3), bins: [] };
    spots.forEach((t, i) => {
      st.spot.set([t.x, t.y, t.z, t.kind], i * 4);
      st.size.set([Math.cos(t.turn) > 0 ? t.width : -t.width, t.height], i * 2);
      this.shade(t).toArray(st.tint, i * 3);
      const bin = `${Math.floor(t.x / BIN)},${Math.floor(t.z / BIN)}`;
      const list = this.bins.get(bin);
      if (list) list.push(t); else { this.bins.set(bin, [t]); st.bins.push(bin); }
    });
    this.stands.set(key, st);
  }

  fell(key: string): void {
    for (const b of this.stands.get(key)?.bins ?? []) this.bins.delete(b);
    this.stands.delete(key);
  }
  keys(): IterableIterator<string> { return this.stands.keys(); }

  /** Send every tree now standing to the graphics card. */
  commit(): void {
    const { geometry } = this.photo;
    const [spot, size, tint] = FIELDS.map(([name]) => geometry.getAttribute(name) as THREE.InstancedBufferAttribute);
    let n = 0;
    for (const st of this.stands.values()) {
      const count = Math.min(st.size.length / 2, this.capacity - n);
      spot.array.set(st.spot.subarray(0, count * 4), n * 4);
      size.array.set(st.size.subarray(0, count * 2), n * 2);
      tint.array.set(st.tint.subarray(0, count * 3), n * 3);
      n += count;
    }
    for (const a of [spot, size, tint]) { a.clearUpdateRanges(); a.addUpdateRange(0, n * a.itemSize); a.needsUpdate = true; }
    geometry.instanceCount = n;
    this.photo.visible = n > 0;
    this.center.set(Infinity, 0, 0);
  }

  private place(t: TreeSpot): THREE.Matrix4 {
    const s = Math.sin(t.turn) * t.width;
    const c = Math.cos(t.turn) * t.width;
    return this.m.set(c, 0, s, t.x, 0, t.height, 0, t.y, -s, 0, c, t.z, 0, 0, 0, 1);
  }
  private shade(t: TreeSpot): THREE.Color { return this.c.setRGB(0.84 + 0.16 * t.tone, 0.88 + 0.12 * t.tone, 0.92 + 0.08 * t.tone); }

  private write(mesh: THREE.InstancedMesh, i: number, t: TreeSpot): void {
    mesh.setMatrixAt(i, this.place(t));
    mesh.setColorAt(i, this.shade(t));
  }

  /** Detailed trees cost most, so a headset gets them closer in only. */
  set lite(on: boolean) { this.near = on ? 42 : NEAR; this.center.set(Infinity, 0, 0); }

  update(camera: THREE.Vector3): void {
    if (Math.hypot(camera.x - this.center.x, camera.z - this.center.z) < 9) return;
    this.center.copy(camera);
    shared.uTreeCenter.value.copy(camera);
    shared.uTreeNear.value = this.near;
    const count = this.pools.map(() => 0);
    const reach = Math.ceil(this.near / BIN);
    const bx = Math.floor(camera.x / BIN);
    const bz = Math.floor(camera.z / BIN);
    for (let i = -reach; i <= reach; i++) {
      for (let j = -reach; j <= reach; j++) {
        for (const t of this.bins.get(`${bx + i},${bz + j}`) ?? []) {
          if (Math.hypot(t.x - camera.x, t.z - camera.z) >= this.near) continue;
          const pool = this.pools[t.kind];
          if (pool && count[t.kind] < POOL) this.write(pool, count[t.kind]++, t);
        }
      }
    }
    this.pools.forEach((mesh, k) => {
      if (!mesh) return;
      mesh.visible = count[k] > 0;
      mesh.count = count[k];
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
    });
  }

  dispose(): void {
    for (const m of this.pools) m?.dispose();
    for (const d of this.disposables) d.dispose();
  }
}

export interface ShadeMap { texture: THREE.DataTexture; box: THREE.Vector4; /** How far from the camera it reaches, when it moves along. */ far?: number }

type Stamp = (x: number, z: number, r: number, strength: number) => void;

/** The shadow of one tree, as a row of discs `step` metres apart. */
export function castShade(t: TreeSpot, field: DemTerrainField, sun: THREE.Vector3, step: number, stamp: Stamp): void {
  const flat = Math.hypot(sun.x, sun.z) || 1;
  const dx = -sun.x / flat;
  const dz = -sun.z / flat;
  const shape = SHAPES[t.kind];
  const top = shape.top * t.height;
  const crown = shape.crown * t.width;
  // Ground falling away from the sun stretches the shadow; ground rising to meet it cuts it short.
  const slope = (field.getHeightAt(t.x + dx * 14, t.z + dz * 14) - field.getHeightAt(t.x, t.z)) / 14;
  const length = Math.min(LONGEST, top / Math.max(0.12, sun.y / flat + slope));
  stamp(t.x, t.z, 1.1 * t.width, shape.bare ? 0.25 : 0.5);
  for (let s = 0; s < length; s += step) {
    const up = s / length;
    stamp(t.x + dx * s, t.z + dz * s, shape.bare ? 0.7 : crown * Math.min(1, (1 - up) * 1.15), shape.bare ? 0.3 : 0.92);
  }
}
/** No shadow reaches further than this, metres. */
export const LONGEST = 45;

/** Writes discs into the part of a map that starts at (x0, z0), keeping the darkest. */
export function stamper(data: Uint8Array, nx: number, nz: number, x0: number, z0: number, texel: number): Stamp {
  return (x, z, r, strength) => {
    const reach = r + texel;
    const i1 = Math.min(nx - 1, Math.floor((x + reach - x0) / texel));
    const j1 = Math.min(nz - 1, Math.floor((z + reach - z0) / texel));
    for (let j = Math.max(0, Math.floor((z - reach - z0) / texel)); j <= j1; j++) {
      for (let i = Math.max(0, Math.floor((x - reach - x0) / texel)); i <= i1; i++) {
        const d = Math.hypot(x0 + (i + 0.5) * texel - x, z0 + (j + 0.5) * texel - z);
        const v = Math.min(1, Math.max(0, (reach - d) / texel)) * strength * 255;
        const k = j * nx + i;
        if (v > data[k]) data[k] = v;
      }
    }
  };
}

/** A map that is patched as the viewer moves goes without mip levels, which only a full upload would renew. */
export function shadeTexture(data: Uint8Array, nx: number, nz: number, mips = true): THREE.DataTexture {
  const texture = new THREE.DataTexture(data, nx, nz, THREE.RedFormat);
  texture.unpackAlignment = 1;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  texture.generateMipmaps = mips;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

/** Paint every tree's shadow into one map of the hill; real-time shadows only reach about 40 m. */
export function bakeTreeShade(spots: readonly TreeSpot[], field: DemTerrainField, sun: THREE.Vector3): ShadeMap {
  const w = field.maxX - field.minX;
  const h = field.maxZ - field.minZ;
  const texel = Math.max(1.4, Math.max(w, h) / 4096);
  const nx = Math.ceil(w / texel);
  const nz = Math.ceil(h / texel);
  const data = new Uint8Array(nx * nz);
  const stamp = stamper(data, nx, nz, field.minX, field.minZ, texel);
  for (const t of spots) castShade(t, field, sun, texel, stamp);
  return { texture: shadeTexture(data, nx, nz), box: new THREE.Vector4(field.minX, field.minZ, 1 / (nx * texel), 1 / (nz * texel)) };
}
