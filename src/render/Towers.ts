import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { GAUGE } from '../resort/stations.ts';
import { moves } from './bake.ts';
import { kit, restretch } from './kit.ts';
import { box, tint } from './shapes.ts';

interface Stand { x: number; z: number; ground: number; top: number; yaw: number }
/** Modelled in full this near to the camera, metres, and at most so many. */
const NEAR = 140;
const POOL = 8;
/** In the model the sheaves turn at 8.9 m, and the mast between these heights is what gives. */
const SHEAVE = 8.9; const FOOT = 2.6; const HEAD = 8.5;

/** The towers of every lift: a plain shape far off, the full model close by. */
export class Towers {
  readonly group = new THREE.Group();
  private readonly stands: Stand[] = [];
  private readonly posts: THREE.InstancedMesh;
  private readonly arms: THREE.InstancedMesh;
  private readonly model = kit('lift_tower')?.geometry ?? null;
  private readonly near: { mesh: THREE.Mesh; of: Stand | null }[] = [];
  private readonly from = new THREE.Vector2(Infinity, 0);
  private readonly m = new THREE.Matrix4();

  constructor(stands: readonly Stand[], solid: THREE.Material, private readonly far: number) {
    this.stands = [...stands];
    const sheave = (x: number) => [box(0.22, 0.2, 2.2, x, 0.06, 0, '#39434e'), ...[-0.9, -0.45, 0, 0.45, 0.9].map((z) => tint(new THREE.CylinderGeometry(0.2, 0.2, 0.12, 10).rotateZ(Math.PI / 2).translate(x, -0.12, z), '#20262c'))];
    const arm = mergeGeometries([box(GAUGE * 2 + 0.9, 0.34, 0.42, 0, 0.35, 0, '#7f8c98'), ...sheave(-GAUGE), ...sheave(GAUGE), box(0.08, 0.5, 0.08, -GAUGE, 0.2, 0, '#7f8c98'), box(0.08, 0.5, 0.08, GAUGE, 0.2, 0, '#7f8c98')]);
    const post = tint(new THREE.CylinderGeometry(0.34, 0.5, 1, 10).translate(0, 0.5, 0), '#7f8c98');
    this.posts = moves(new THREE.InstancedMesh(post, solid, Math.max(1, stands.length)));
    this.arms = moves(new THREE.InstancedMesh(arm, solid, Math.max(1, stands.length)));
    this.posts.frustumCulled = this.arms.frustumCulled = false;
    this.group.add(this.posts, this.arms);
    if (this.model) for (let i = 0; i < Math.min(POOL, stands.length); i++) {
      const mesh = moves(new THREE.Mesh(this.model.clone(), solid));
      mesh.visible = false;
      this.group.add(mesh);
      this.near.push({ mesh, of: null });
    }
  }

  update(eye: THREE.Vector3): void {
    if (Math.hypot(eye.x - this.from.x, eye.z - this.from.y) < 8) return;
    this.from.set(eye.x, eye.z);
    const off = (t: Stand) => Math.hypot(t.x - eye.x, t.z - eye.z);
    const close = new Set(this.stands.filter((t) => off(t) < NEAR).sort((a, b) => off(a) - off(b)).slice(0, this.near.length));
    for (const n of this.near) if (n.of && !close.has(n.of)) { n.of = null; n.mesh.visible = false; }
    for (const t of close) {
      if (this.near.some((n) => n.of === t)) continue;
      const free = this.near.find((n) => !n.of)!;
      free.of = t; free.mesh.visible = true;
      const h = t.top - t.ground + 0.13;
      const foot = Math.min(FOOT, h * 0.5);
      const lift = h - SHEAVE;
      restretch(free.mesh.geometry, (y) => (y <= foot ? y : y >= HEAD ? y + lift : foot + ((y - foot) / (HEAD - foot)) * (HEAD + lift - foot)), this.model!);
      free.mesh.geometry.computeBoundingSphere();
      free.mesh.position.set(t.x, t.ground, t.z);
      free.mesh.rotation.y = t.yaw;
    }
    let n = 0;
    for (const t of this.stands) {
      if (close.has(t) || off(t) > this.far) continue;
      this.posts.setMatrixAt(n, this.m.makeScale(1, t.top - t.ground + 1.5, 1).setPosition(t.x, t.ground - 1, t.z));
      this.arms.setMatrixAt(n++, this.m.makeRotationY(t.yaw).setPosition(t.x, t.top + 0.25, t.z));
    }
    this.posts.count = this.arms.count = n;
    this.posts.instanceMatrix.needsUpdate = this.arms.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    for (const m of [this.posts, this.arms]) { m.geometry.dispose(); m.dispose(); }
    for (const n of this.near) n.mesh.geometry.dispose();
    this.model?.dispose();
  }
}
export type { Stand };
