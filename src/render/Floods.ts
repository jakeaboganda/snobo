import * as THREE from 'three/webgpu';
import type { Mountain } from '../terrain/Mountain.ts';
import { sheer, type Node } from './atmosphere.ts';
import { float, Fn, positionViewDirection, normalView, uniform, uv, varying, vec3, vec4, abs, pow, smoothstep } from '../rendering/tsl.ts';

const HEIGHT = 13;
/** Metres of run between lamps, which stand on alternating sides. */
const APART = 38;
/** Lamps that really light the scene: the nearest ones. */
const LIT = 6;
/** Beyond this a lamp is only a bright dot. */
const REACH = 105;

/** Floodlights for night skiing: towers beside the run, pools of warm light on the snow, and faint cones in the cold air. */
export class Floods {
  readonly group = new THREE.Group();
  private readonly spots: { x: number; y: number; z: number; tx: number; ty: number; tz: number }[] = [];
  private readonly lights = Array.from({ length: LIT }, () => { const l = new THREE.SpotLight('#ffeccb', 0, REACH, 1.02, 0.85, 1.5); return l; });
  /** Lit for one frame by day, so that materials are made ready for lamps from the start. */
  readonly lamps = new THREE.Group();
  private shown = false;
  private readonly on = uniform(0);
  private readonly parts: { dispose(): void }[] = [];

  constructor(m: Mountain) {
    const { spline, field } = m;
    const step = Math.max(1, Math.round(APART / (spline.length / Math.max(1, spline.count - 1))));
    for (let i = Math.floor(step / 2), k = 0; i < spline.count - 1 && this.spots.length < 400; i += step, k++) {
      const x = spline.xs[i]; const z = spline.zs[i];
      const dx = spline.xs[i + 1] - x; const dz = spline.zs[i + 1] - z;
      const len = Math.hypot(dx, dz) || 1;
      const side = (k % 2 ? 1 : -1) * (spline.halfWidth + 3.5);
      const px = x - (dz / len) * side; const pz = z + (dx / len) * side;
      this.spots.push({ x: px, y: field.getHeightAt(px, pz) + HEIGHT, z: pz, tx: x + (dx / len) * 8, ty: field.getHeightAt(x, z), tz: z + (dz / len) * 8 });
    }
    const n = Math.max(1, this.spots.length);
    const pole = new THREE.CylinderGeometry(0.11, 0.17, HEIGHT + 1.5, 10).translate(0, -(HEIGHT + 1.5) / 2, 0);
    const head = new THREE.BoxGeometry(1.5, 0.75, 0.28);
    const cone = new THREE.CylinderGeometry(0.5, 7.5, 15, 28, 1, true).translate(0, -7.5, 0);
    const steel = new THREE.MeshStandardMaterial({ color: '#6b7278', roughness: 0.6, metalness: 0.4 });
    const lamp = new THREE.MeshStandardNodeMaterial({ color: '#30343a' });
    lamp.emissiveNode = vec3(1, 0.86, 0.62).mul(this.on.mul(14));
    const beam = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, fog: false });
    const down: Node = varying(uv().y);
    beam.colorNode = Fn(() => {
      // Thin at the rim and toward the ground, so the cone has no edge.
      const face = pow(abs(normalView.dot(positionViewDirection)), 2.2);
      return vec4(vec3(1, 0.88, 0.68).mul(this.on), face.mul(smoothstep(0, 0.9, down)).mul(float(0.05)));
    })();
    sheer(beam);
    const set = (g: THREE.BufferGeometry, mat: THREE.Material, aim: boolean): THREE.InstancedMesh => {
      const mesh = new THREE.InstancedMesh(g, mat, n);
      const o = new THREE.Object3D();
      this.spots.forEach((s, i) => {
        o.position.set(s.x, s.y, s.z); o.rotation.set(0, 0, 0);
        if (aim) o.lookAt(s.tx, s.ty, s.tz);
        if (g === cone) o.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), new THREE.Vector3(s.tx - s.x, s.ty - s.y, s.tz - s.z).normalize());
        o.updateMatrix(); mesh.setMatrixAt(i, o.matrix);
      });
      mesh.count = this.spots.length;
      mesh.frustumCulled = false;
      this.parts.push(g, mat, mesh);
      this.group.add(mesh);
      return mesh;
    };
    set(pole, steel, false); set(head, lamp, true); set(cone, beam, false).renderOrder = 5;
    for (const l of this.lights) this.lamps.add(l, l.target);
    this.group.visible = false;
  }

  /** `power` 0 switches everything off. The lamps nearest to `eye` do the lighting, fading in and out at the edge of their reach. */
  update(eye: THREE.Vector3, power: number): void {
    this.on.value = power;
    this.group.visible = power > 0.01;
    this.lamps.visible = this.group.visible || !this.shown;
    this.shown = true;
    if (!this.lamps.visible) return;
    const near = this.spots.map((s) => ({ s, d: Math.hypot(s.x - eye.x, s.z - eye.z) })).sort((a, b) => a.d - b.d).slice(0, LIT);
    const edge = Math.max(40, (near[LIT - 1]?.d ?? REACH) + 1);
    this.lights.forEach((l, i) => {
      const f = near[i];
      l.intensity = f ? power * 640 * Math.min(1, (edge - f.d) / 22 + 0.02) : 0;
      if (f) { l.position.set(f.s.x, f.s.y, f.s.z); l.target.position.set(f.s.tx, f.s.ty, f.s.tz); }
    });
  }

  dispose(): void { for (const p of this.parts) p.dispose(); for (const l of this.lights) l.dispose(); }
}
