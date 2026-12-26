import * as THREE from 'three';
import type { RiderState } from '../physics/CarvingPhysics.ts';

const MAX = 2200;

/** Snow thrown off the edge: a whisper when carving, a directional plume when skidding. */
export class Spray {
  readonly points: THREE.Points;
  private readonly pos = new Float32Array(MAX * 3);
  private readonly life = new Float32Array(MAX * 2); // remaining fraction, size
  private readonly vel = new Float32Array(MAX * 3);
  private readonly ttl = new Float32Array(MAX);
  private next = 0;
  private debt = 0;
  readonly material: THREE.ShaderMaterial;

  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aLife', new THREE.BufferAttribute(this.life, 2).setUsage(THREE.DynamicDrawUsage));
    this.material = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, uniforms: { uScale: { value: 800 } },
      vertexShader: `attribute vec2 aLife; varying float vLife, vMist; uniform float uScale;
        void main(){ vLife = aLife.x; vMist = smoothstep(0.10, 0.26, aLife.y); vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aLife.x > 0.0 ? min(220.0, aLife.y * (1.0 + vMist * 1.6 * (1.0 - aLife.x) + 0.5 * (1.0 - aLife.x)) * uScale / max(0.3, -mv.z)) : 0.0;
          gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `varying float vLife, vMist;
        void main(){ float r = length(gl_PointCoord - 0.5) * 2.0; float a = (1.0 - smoothstep(0.1, 1.0, r)) * min(1.0, vLife * 1.6) * 0.62;
          if (a < 0.01) discard;
          // Big puffs are thin mist, small ones solid clods; both brighten where the sun shines through.
          a *= mix(1.0, 0.36, vMist);
          gl_FragColor = vec4(mix(vec3(0.60, 0.73, 0.92), vec3(1.0, 0.99, 0.97), 1.0 - gl_PointCoord.y * 0.8), a);
          #include <colorspace_fragment>
        }`,
    });
    this.points = new THREE.Points(g, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 3;
  }

  update(s: RiderState, dt: number, depth: number): void {
    const engaged = s.turnSide !== 0;
    const skid = s.fall ? 0.8 : Math.min(1, Math.max(0, (s.slip - 5) / 18));
    const carve = engaged && s.speed > 3 ? 26 * Math.min(1, s.requiredG) : 0;
    const powder = depth * s.speed * 26;
    this.debt += dt * (carve + (engaged ? skid * s.speed * 130 : 0) + powder);
    if (s.fall && s.fall.phase === 'down') this.debt += dt * s.speed * (s.fall.t < 0.35 ? 260 : 90);
    // Skidding pushes snow the way the board is sliding; carving flicks it off the outside of the arc.
    const out = engaged ? -s.turnSide : Math.random() < 0.5 ? 1 : -1;
    while (this.debt >= 1) {
      this.debt--;
      const i = this.next;
      this.next = (i + 1) % MAX;
      const along = (Math.random() - 0.65) * 1.2;
      const r = () => Math.random() - 0.5;
      this.pos[i * 3] = s.x + s.fx * along + s.rx * s.turnSide * 0.12;
      this.pos[i * 3 + 1] = s.y + s.fy * along + 0.05;
      this.pos[i * 3 + 2] = s.z + s.fz * along + s.rz * s.turnSide * 0.12;
      const push = (0.5 + skid * 3.2 + depth) * (0.5 + Math.random());
      const carry = 0.25 + skid * 0.45;
      this.vel[i * 3] = s.vx * carry + s.rx * out * push + r() * 0.9;
      this.vel[i * 3 + 1] = s.vy * carry + 0.7 + skid * 2.4 * Math.random() + depth * 1.4 * Math.random();
      this.vel[i * 3 + 2] = s.vz * carry + s.rz * out * push + r() * 0.9;
      this.ttl[i] = 0.35 + Math.random() * 0.35 + skid * 0.35;
      this.life[i * 2] = 1;
      this.life[i * 2 + 1] = 0.03 + Math.random() * 0.05 + (skid + depth) * 0.12 * Math.random() + (Math.random() < (skid + depth) * 0.22 ? 0.2 + 0.25 * Math.random() : 0);
    }
    this.advance(dt);
  }

  /** Snow off somebody else's edge. `strength` runs from a clean carve, 0, to a full slide, 1. */
  puff(x: number, y: number, z: number, vx: number, vz: number, strength: number, side: number, dt: number): void {
    const speed = Math.hypot(vx, vz);
    const want = dt * (4 + strength * 150) * Math.min(1.4, speed / 6);
    let n = Math.floor(want) + (Math.random() < want % 1 ? 1 : 0);
    while (n-- > 0) {
      const i = this.next;
      this.next = (i + 1) % MAX;
      const r = () => Math.random() - 0.5;
      const k = side / Math.max(0.5, speed);
      const push = (0.3 + 1.8 * strength) * Math.random();
      this.pos.set([x + r() * 0.8, y + 0.05, z + r() * 0.8], i * 3);
      this.vel.set([vx * 0.5 - vz * k * push + r(), 0.6 + 1.9 * strength * Math.random(), vz * 0.5 + vx * k * push + r()], i * 3);
      this.ttl[i] = 0.35 + Math.random() * 0.5;
      this.life[i * 2] = 1;
      this.life[i * 2 + 1] = 0.04 + Math.random() * 0.06 + (Math.random() < strength * 0.3 ? 0.2 * Math.random() : 0);
    }
  }

  /** Move every particle on by `dt`. */
  advance(dt: number): void {
    for (let i = 0; i < MAX; i++) {
      if (this.life[i * 2] <= 0) continue;
      this.life[i * 2] = Math.max(0, this.life[i * 2] - dt / this.ttl[i]);
      const drag = Math.exp(-dt * 2.2);
      this.vel[i * 3] *= drag;
      this.vel[i * 3 + 1] = this.vel[i * 3 + 1] * drag - 6 * dt;
      this.vel[i * 3 + 2] *= drag;
      for (let k = 0; k < 3; k++) this.pos[i * 3 + k] += this.vel[i * 3 + k] * dt;
    }
    this.points.geometry.getAttribute('position').needsUpdate = true;
    this.points.geometry.getAttribute('aLife').needsUpdate = true;
  }

  reset(): void {
    this.life.fill(0);
    this.debt = 0;
  }
  dispose(): void {
    this.points.geometry.dispose();
    this.material.dispose();
  }
}

/** Falling snow in a box that wraps around the camera. */
export function createSnowfall(): THREE.Points {
  const n = 5000;
  const seed = new Float32Array(n * 3).map(() => Math.random());
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(seed, 3));
  const p = new THREE.Points(g, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, uniforms: { uTime: { value: 0 }, uCam: { value: new THREE.Vector3() }, uScale: { value: 800 } },
    vertexShader: `uniform float uTime; uniform vec3 uCam; uniform float uScale; varying float vA;
      void main(){ vec3 box = vec3(44.0, 26.0, 44.0);
        vec3 p = position * box + vec3(uTime * 0.7 + sin(uTime + position.y * 40.0) * 0.4, -uTime * 1.5, uTime * 0.3);
        p = mod(p - uCam, box) - box * 0.5;
        vec4 mv = viewMatrix * vec4(p + uCam, 1.0);
        vA = smoothstep(0.6, 2.5, -mv.z) * (1.0 - smoothstep(14.0, 22.0, -mv.z));
        gl_PointSize = 0.035 * uScale / max(0.5, -mv.z); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `varying float vA; void main(){ float r = length(gl_PointCoord - 0.5) * 2.0; float a = (1.0 - smoothstep(0.3, 1.0, r)) * vA * 0.85; if (a < 0.02) discard; gl_FragColor = vec4(1.0, 1.0, 1.0, a); }`,
  }));
  p.frustumCulled = false;
  p.renderOrder = 4;
  return p;
}
