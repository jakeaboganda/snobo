import * as THREE from 'three';
import type { DemTerrainField } from '../terrain/DemTerrainField.ts';
import { atmospheric, shared } from './atmosphere.ts';
import { CARD, laden, photograph, photoTarget, SHAPES, treeAtlas } from './trees.ts';

export interface TreeSpot { x: number; y: number; z: number; turn: number; width: number; height: number; /** Index into SHAPES. */ kind: number; tone: number }

/** Bins divide the squares an open mountain's forest comes in. */
const BIN = 40;
export const NEAR = 75;
const POOL = 700;
const VARIANTS = SHAPES.length;

/** Trees of one square, ready to be copied into the picture mesh. */
interface Stand { matrix: Float32Array; color: Float32Array; kind: Float32Array; bins: string[] }

/** Keep leaves from thinning out as they shrink: smaller mip levels average their gaps in. */
const FULLER = (w: number, h: number) => `#include <map_fragment>
  { vec2 texel = fwidth(vMapUv) * vec2(${w.toFixed(1)}, ${h.toFixed(1)}); diffuseColor.a = min(1.0, diffuseColor.a * (1.0 + 0.32 * max(0.0, log2(max(texel.x, texel.y))))); }`;

/** Every tree on the hill: a detailed pool around the camera, and one mesh of pictures for all the others. */
export class Forest {
  readonly group = new THREE.Group();
  private readonly photo: THREE.InstancedMesh;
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
  constructor(kinds: ReadonlySet<number>, private readonly capacity: number, range: number, renderer: THREE.WebGLRenderer) {
    this.shapes = SHAPES.map((s, i) => (kinds.has(i) ? s.make() : null));
    const near = atmospheric(new THREE.MeshLambertMaterial({ map: this.atlas, vertexColors: true, side: THREE.DoubleSide, alphaTest: 0.42, alphaToCoverage: true }), 'tree-5', (s) => {
      laden(s);
      s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', FULLER(1024, 1024))
        // Boughs are lit as one soft crown, whichever side of a card faces the camera.
        .replace('#include <normal_fragment_begin>', 'vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal;');
    });
    // Distant trees are pictures of the near ones, turned to face the camera and shaded as if round.
    const far = atmospheric(new THREE.MeshLambertMaterial({ map: this.photos.texture, alphaTest: 0.42, alphaToCoverage: true }), 'tree-photo-2', (s) => {
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aKind; vec3 cardAcross; vec3 cardFront;')
        .replace('#include <uv_vertex>', `#include <uv_vertex>
          vMapUv.x = (aKind + (instanceMatrix[0].x > 0.0 ? uv.x : 1.0 - uv.x)) / ${VARIANTS.toFixed(1)};
          cardFront = normalize(vec3(cameraPosition.x - instanceMatrix[3].x, 0.0, cameraPosition.z - instanceMatrix[3].z) + vec3(1e-4));
          cardAcross = vec3(cardFront.z, 0.0, -cardFront.x);`)
        .replace('#include <defaultnormal_vertex>', `#include <defaultnormal_vertex>
          transformedNormal = (viewMatrix * vec4(normalize(cardFront * 0.55 + cardAcross * sign(position.x) * 0.8 + vec3(0.0, 0.55, 0.0)), 0.0)).xyz;`)
        .replace('#include <project_vertex>', `
          vec3 cardAt = instanceMatrix[3].xyz + cardAcross * position.x * length(instanceMatrix[0].xyz) + vec3(0.0, position.y * instanceMatrix[1].y, 0.0);
          float away = distance(instanceMatrix[3].xz, uTreeCenter.xz);
          if (away < uTreeNear || away > ${range.toFixed(1)}) cardAt = instanceMatrix[3].xyz;
          vec4 mvPosition = viewMatrix * vec4(cardAt, 1.0);
          gl_Position = projectionMatrix * mvPosition;`);
      s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', FULLER(256 * VARIANTS, 512));
    });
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
    card.setAttribute('aKind', new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1));
    this.photo = new THREE.InstancedMesh(card, far, capacity);
    this.photo.setColorAt(0, this.c.set('#fff'));
    this.photo.count = 0;
    this.photo.frustumCulled = false;
    this.group.add(this.photo);
  }

  /** Take the pictures of the trees; again if the GPU has lost them. */
  capture(renderer: THREE.WebGLRenderer): void { photograph(renderer, this.shapes, this.atlas, this.photos); }

  has(key: string): boolean { return this.stands.has(key); }

  /** Plant a square of trees. Nothing shows until `commit`. */
  plant(key: string, spots: readonly TreeSpot[]): void {
    const st: Stand = { matrix: new Float32Array(spots.length * 16), color: new Float32Array(spots.length * 3), kind: Float32Array.from(spots, (t) => t.kind), bins: [] };
    spots.forEach((t, i) => {
      this.place(t).toArray(st.matrix, i * 16);
      this.shade(t).toArray(st.color, i * 3);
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
    const { instanceMatrix: m, instanceColor: c, geometry } = this.photo;
    const kind = geometry.getAttribute('aKind') as THREE.InstancedBufferAttribute;
    let n = 0;
    for (const st of this.stands.values()) {
      const count = Math.min(st.kind.length, this.capacity - n);
      m.array.set(st.matrix.subarray(0, count * 16), n * 16);
      c!.array.set(st.color.subarray(0, count * 3), n * 3);
      kind.array.set(st.kind.subarray(0, count), n);
      n += count;
    }
    for (const [a, size] of [[m, 16], [c!, 3], [kind, 1]] as const) { a.clearUpdateRanges(); a.addUpdateRange(0, n * size); a.needsUpdate = true; }
    this.photo.count = n;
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
    for (const m of [...this.pools, this.photo]) m?.dispose();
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

export function shadeTexture(data: Uint8Array, nx: number, nz: number): THREE.DataTexture {
  const texture = new THREE.DataTexture(data, nx, nz, THREE.RedFormat);
  texture.unpackAlignment = 1;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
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
