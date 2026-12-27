import * as THREE from 'three/webgpu';
import { abs, attribute, distance, float, floor, Fn, fract, mix, positionWorld, sin, smoothstep, varying, vec3, vec4 } from '../rendering/tsl.ts';
import { shared, sheer, type Node } from './atmosphere.ts';
import { GRID_FADE, type SnowGridUniforms } from './snowGrid.ts';
import type { RiderState } from '../physics/CarvingPhysics.ts';

const SEGMENTS = 4000;
const STEP = 0.22;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/**
 * The long trail behind the live snow grid: a dark pencil line when carving, a wide smear when skidding.
 * Near the rider the grid itself is drawn, so this fades in only where the grid fades out.
 */
export class SnowTrack {
  readonly mesh: THREE.Mesh;
  private readonly pos = new Float32Array(SEGMENTS * 12);
  private readonly data = new Float32Array(SEGMENTS * 12); // across, skid, strength per vertex
  private head = 0;
  private used = 0;
  private last: { lx: number; ly: number; lz: number; rx: number; ry: number; rz: number; x: number; z: number; skid: number; strength: number } | null = null;
  private readonly geometry = new THREE.BufferGeometry();

  constructor(private readonly heightAt: (x: number, z: number) => number, grid: SnowGridUniforms) {
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('aData', new THREE.BufferAttribute(this.data, 3).setUsage(THREE.DynamicDrawUsage));
    const index = new Uint32Array(SEGMENTS * 6);
    for (let i = 0; i < SEGMENTS; i++) index.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 2, i * 4 + 1, i * 4 + 3], i * 6);
    this.geometry.setIndex(new THREE.BufferAttribute(index, 1));
    this.geometry.setDrawRange(0, 0);
    const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    const d: Node = varying(attribute('aData', 'vec3'));
    mat.colorNode = Fn(() => {
      const far = smoothstep(GRID_FADE[0], GRID_FADE[1], distance(positionWorld.xz as Node, grid.uSnowCenter as Node));
      const a = abs(d.x).toVar();
      // Pencil: a deep blue groove with a bright lip. Skid: pale scraped field with grey streaks and dark berms.
      const groove = smoothstep(0.35, 0.75, a).oneMinus().toVar();
      const pencil = mix(vec3(0.93, 0.97, 1), vec3(0.17, 0.28, 0.46), groove);
      const pencilA = mix(smoothstep(0.75, 1, a).oneMinus().mul(0.55), float(0.95), groove);
      const streak = fract((sin(floor(d.x.mul(14)).mul(91.7)) as Node).mul(43758.5));
      const berm = smoothstep(0.80, 0.90, a).mul(smoothstep(0.94, 1, a).oneMinus()).toVar();
      const smear = mix(mix(vec3(0.60, 0.67, 0.75), vec3(0.80, 0.85, 0.90), streak), vec3(0.44, 0.53, 0.66), berm);
      const smearA = mix(float(0.72), float(0.95), berm).mul(smoothstep(0.96, 1, a).oneMinus());
      return vec4(mix(pencil, smear, d.y).mul(shared.uDay.mul(0.9).add(0.1)), mix(pencilA, smearA, d.y).mul(d.z).mul(far));
    })();
    this.mesh = new THREE.Mesh(this.geometry, sheer(mat));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.mesh.visible = false;
  }

  /** `toeSide` is +1 when the toe edge is on the right (regular), -1 for goofy. */
  update(s: RiderState, boardLength: number, toeSide: number): void {
    const { last } = this;
    if (last && Math.hypot(s.x - last.x, s.z - last.z) < STEP) return;
    const speed = Math.hypot(s.vx, s.vz);
    if (speed < 0.15) return;
    const skid = s.fall ? 1 : s.turnSide ? clamp01((s.slip - 5) / 8) : 0;
    const flat = s.turnSide === 0 && !s.fall;
    const width = s.fall ? 1.15 : flat ? 0.24 : 0.085 + boardLength * Math.sin((Math.min(90, s.slip) * Math.PI) / 180) * (0.25 + 0.75 * skid);
    const strength = flat ? 0.13 : 0.75 + 0.25 * clamp01(Math.abs(s.edgeAngle) / 40);
    // Perpendicular to travel, centred on the working edge.
    const px = -s.vz / speed;
    const pz = s.vx / speed;
    // Slides across the base as the board rolls, so edge changes leave a continuous line.
    const offset = toeSide * Math.max(-1, Math.min(1, s.edgeAngle / 14)) * 0.12;
    const cx = s.x + s.rx * offset;
    const cz = s.z + s.rz * offset;
    const lx = cx - px * width * 0.5; const lz = cz - pz * width * 0.5;
    const rx = cx + px * width * 0.5; const rz = cz + pz * width * 0.5;
    const next = { lx, ly: this.heightAt(lx, lz) + 0.012, lz, rx, ry: this.heightAt(rx, rz) + 0.012, rz, x: s.x, z: s.z, skid, strength };
    if (last && Math.hypot(s.x - last.x, s.z - last.z) < 3) {
      const i = this.head;
      this.pos.set([last.lx, last.ly, last.lz, last.rx, last.ry, last.rz, next.lx, next.ly, next.lz, next.rx, next.ry, next.rz], i * 12);
      this.data.set([-1, last.skid, last.strength, 1, last.skid, last.strength, -1, next.skid, next.strength, 1, next.skid, next.strength], i * 12);
      for (const name of ['position', 'aData']) {
        const attr = this.geometry.getAttribute(name) as THREE.BufferAttribute;
        attr.addUpdateRange(i * 12, 12);
        attr.needsUpdate = true;
      }
      this.head = (i + 1) % SEGMENTS;
      this.used = Math.min(SEGMENTS, this.used + 1);
      this.geometry.setDrawRange(0, this.used * 6);
      this.mesh.visible = true;
    }
    this.last = next;
  }

  /** Called once the renderer has uploaded pending ranges. */
  flushed(): void {
    for (const name of ['position', 'aData']) (this.geometry.getAttribute(name) as THREE.BufferAttribute).clearUpdateRanges();
  }

  reset(): void {
    this.head = this.used = 0;
    this.last = null;
    this.mesh.visible = false;
    this.geometry.setDrawRange(0, 0);
  }

  dispose(): void {
    this.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
