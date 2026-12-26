import * as THREE from 'three';
import type { DemTerrainField } from '../terrain/DemTerrainField.ts';
import { atmospheric, shared } from './atmosphere.ts';
import { birch, CARD, fir, photograph, photoTarget, treeAtlas } from './trees.ts';

export interface TreeSpot { x: number; y: number; z: number; turn: number; width: number; height: number; birch: boolean; tone: number }

const CELL = 220;
const BIN = 45;
const NEAR = 75;
const POOL = 700;
const VARIANTS = 3;

/** Keep leaves from thinning out as they shrink: smaller mip levels average their gaps in. */
const FULLER = (w: number, h: number) => `#include <map_fragment>
  { vec2 texel = fwidth(vMapUv) * vec2(${w.toFixed(1)}, ${h.toFixed(1)}); diffuseColor.a = min(1.0, diffuseColor.a * (1.0 + 0.32 * max(0.0, log2(max(texel.x, texel.y))))); }`;

/** Every tree on the hill: a detailed pool around the camera, light instances everywhere else. */
export class Forest {
  readonly group = new THREE.Group();
  private readonly cells: { mesh: THREE.InstancedMesh; x: number; z: number }[] = [];
  private readonly bins = new Map<string, TreeSpot[]>();
  private readonly pools: THREE.InstancedMesh[] = [];
  private readonly center = new THREE.Vector3(Infinity, 0, 0);
  private readonly m = new THREE.Matrix4();
  private readonly c = new THREE.Color();
  private readonly disposables: { dispose(): void }[] = [];

  private readonly atlas = treeAtlas();
  private readonly shapes = [31, 77, 131].map(fir).concat([birch(3)]);
  private readonly photos = photoTarget(VARIANTS + 1);

  constructor(readonly spots: TreeSpot[], private readonly range: number, renderer: THREE.WebGLRenderer) {
    const near = atmospheric(new THREE.MeshLambertMaterial({ map: this.atlas, vertexColors: true, side: THREE.DoubleSide, alphaTest: 0.42, alphaToCoverage: true }), 'tree', (s) => {
      s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', FULLER(1024, 1024))
        // Boughs are lit as one soft crown, whichever side of a card faces the camera.
        .replace('#include <normal_fragment_begin>', 'vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal;');
    });
    // Distant trees are pictures of the near ones, turned to face the camera and shaded as if round.
    const far = atmospheric(new THREE.MeshLambertMaterial({ map: this.photos.texture, alphaTest: 0.42, alphaToCoverage: true }), 'tree-photo', (s) => {
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aKind; vec3 cardAcross; vec3 cardFront;')
        .replace('#include <uv_vertex>', `#include <uv_vertex>
          vMapUv.x = (aKind + (instanceMatrix[0].x > 0.0 ? uv.x : 1.0 - uv.x)) / ${(VARIANTS + 1).toFixed(1)};
          cardFront = normalize(vec3(cameraPosition.x - instanceMatrix[3].x, 0.0, cameraPosition.z - instanceMatrix[3].z) + vec3(1e-4));
          cardAcross = vec3(cardFront.z, 0.0, -cardFront.x);`)
        .replace('#include <defaultnormal_vertex>', `#include <defaultnormal_vertex>
          transformedNormal = (viewMatrix * vec4(normalize(cardFront * 0.55 + cardAcross * sign(position.x) * 0.8 + vec3(0.0, 0.55, 0.0)), 0.0)).xyz;`)
        .replace('#include <project_vertex>', `
          vec3 cardAt = instanceMatrix[3].xyz + cardAcross * position.x * length(instanceMatrix[0].xyz) + vec3(0.0, position.y * instanceMatrix[1].y, 0.0);
          if (distance(instanceMatrix[3].xz, uTreeCenter.xz) < uTreeNear) cardAt = instanceMatrix[3].xyz;
          vec4 mvPosition = viewMatrix * vec4(cardAt, 1.0);
          gl_Position = projectionMatrix * mvPosition;`);
      s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', FULLER(1024, 512));
    });
    const card = new THREE.PlaneGeometry(CARD.width, CARD.height).translate(0, CARD.height / 2 + CARD.base, 0);
    const nearGeo = this.shapes;
    this.disposables.push(near, far, card, this.atlas, this.photos, ...nearGeo);
    this.capture(renderer);
    for (const g of nearGeo) {
      const mesh = new THREE.InstancedMesh(g, near, POOL);
      mesh.setColorAt(0, this.c.set('#fff'));
      mesh.castShadow = true;
      mesh.frustumCulled = false;
      mesh.count = 0;
      this.pools.push(mesh);
      this.group.add(mesh);
    }
    const cells = new Map<string, TreeSpot[]>();
    for (const t of spots) {
      const bin = `${Math.floor(t.x / BIN)},${Math.floor(t.z / BIN)}`;
      this.bins.get(bin)?.push(t) ?? this.bins.set(bin, [t]);
      const key = `${Math.floor(t.x / CELL)},${Math.floor(t.z / CELL)}`;
      let c = cells.get(key);
      if (!c) cells.set(key, (c = []));
      c.push(t);
    }
    for (const [key, list] of cells) {
      const [cx, cz] = key.split(',').map((v) => (Number(v) + 0.5) * CELL);
      const g = card.clone();
      g.setAttribute('aKind', new THREE.InstancedBufferAttribute(Float32Array.from(list, (t) => Forest.kind(t)), 1));
      this.disposables.push(g);
      const mesh = new THREE.InstancedMesh(g, far, list.length);
      list.forEach((t, i) => this.write(mesh, i, t));
      mesh.computeBoundingSphere();
      this.group.add(mesh);
      this.cells.push({ mesh, x: cx, z: cz });
    }
  }

  /** Take the pictures of the trees; again if the GPU has lost them. */
  capture(renderer: THREE.WebGLRenderer): void { photograph(renderer, this.shapes, this.atlas, this.photos); }

  /** Which shape a tree has, near or far. */
  private static kind(t: TreeSpot): number { return t.birch ? VARIANTS : Math.floor(t.turn * 100) % VARIANTS; }

  private write(mesh: THREE.InstancedMesh, i: number, t: TreeSpot): void {
    const s = Math.sin(t.turn) * t.width;
    const c = Math.cos(t.turn) * t.width;
    mesh.setMatrixAt(i, this.m.set(c, 0, s, t.x, 0, t.height, 0, t.y, -s, 0, c, t.z, 0, 0, 0, 1));
    mesh.setColorAt(i, this.c.setRGB(0.84 + 0.16 * t.tone, 0.88 + 0.12 * t.tone, 0.92 + 0.08 * t.tone));
  }

  update(camera: THREE.Vector3): void {
    if (Math.hypot(camera.x - this.center.x, camera.z - this.center.z) < 9) return;
    this.center.copy(camera);
    shared.uTreeCenter.value.copy(camera);
    shared.uTreeNear.value = NEAR;
    for (const c of this.cells) c.mesh.visible = Math.hypot(c.x - camera.x, c.z - camera.z) < this.range;
    const count = this.pools.map(() => 0);
    const reach = Math.ceil(NEAR / BIN);
    const bx = Math.floor(camera.x / BIN);
    const bz = Math.floor(camera.z / BIN);
    for (let i = -reach; i <= reach; i++) {
      for (let j = -reach; j <= reach; j++) {
        for (const t of this.bins.get(`${bx + i},${bz + j}`) ?? []) {
          if (Math.hypot(t.x - camera.x, t.z - camera.z) >= NEAR) continue;
          const k = Forest.kind(t);
          if (count[k] < POOL) this.write(this.pools[k], count[k]++, t);
        }
      }
    }
    this.pools.forEach((mesh, k) => {
      mesh.count = count[k];
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
    });
  }

  dispose(): void {
    for (const m of [...this.pools, ...this.cells.map((c) => c.mesh)]) m.dispose();
    for (const d of this.disposables) d.dispose();
  }
}

export interface ShadeMap { texture: THREE.DataTexture; box: THREE.Vector4 }

/** Paint every tree's shadow into one map of the hill; real-time shadows only reach about 40 m. */
export function bakeTreeShade(spots: readonly TreeSpot[], field: DemTerrainField, sun: THREE.Vector3): ShadeMap {
  const w = field.maxX - field.minX;
  const h = field.maxZ - field.minZ;
  const texel = Math.max(1.4, Math.max(w, h) / 4096);
  const nx = Math.ceil(w / texel);
  const nz = Math.ceil(h / texel);
  const data = new Uint8Array(nx * nz);
  const stamp = (x: number, z: number, r: number, strength: number) => {
    const reach = r + texel;
    const i1 = Math.min(nx - 1, Math.floor((x + reach - field.minX) / texel));
    const j1 = Math.min(nz - 1, Math.floor((z + reach - field.minZ) / texel));
    for (let j = Math.max(0, Math.floor((z - reach - field.minZ) / texel)); j <= j1; j++) {
      for (let i = Math.max(0, Math.floor((x - reach - field.minX) / texel)); i <= i1; i++) {
        const d = Math.hypot(field.minX + (i + 0.5) * texel - x, field.minZ + (j + 0.5) * texel - z);
        const v = Math.min(1, Math.max(0, (reach - d) / texel)) * strength * 255;
        const k = j * nx + i;
        if (v > data[k]) data[k] = v;
      }
    }
  };
  const flat = Math.hypot(sun.x, sun.z) || 1;
  const dx = -sun.x / flat;
  const dz = -sun.z / flat;
  const climb = sun.y / flat;
  for (const t of spots) {
    const top = (t.birch ? 7.5 : 11.3) * t.height;
    const crown = 2.3 * t.width;
    // Ground falling away from the sun stretches the shadow; ground rising to meet it cuts it short.
    const slope = (field.getHeightAt(t.x + dx * 14, t.z + dz * 14) - field.getHeightAt(t.x, t.z)) / 14;
    const length = Math.min(45, top / Math.max(0.12, climb + slope));
    stamp(t.x, t.z, 1.1 * t.width, t.birch ? 0.25 : 0.5);
    for (let s = 0; s < length; s += texel) {
      const up = s / length;
      const r = t.birch ? 0.7 : crown * Math.min(1, (1 - up) * 1.15);
      stamp(t.x + dx * s, t.z + dz * s, r, t.birch ? 0.3 : 0.92);
    }
  }
  const texture = new THREE.DataTexture(data, nx, nz, THREE.RedFormat);
  texture.unpackAlignment = 1;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return { texture, box: new THREE.Vector4(field.minX, field.minZ, 1 / (nx * texel), 1 / (nz * texel)) };
}
