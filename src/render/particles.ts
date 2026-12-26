import * as THREE from 'three';
import type { RiderState } from '../physics/CarvingPhysics.ts';
import { shared } from './atmosphere.ts';

const MAX = 2600;
/** Particles wider than this are mist, narrower ones clods. */
const MIST = 0.16;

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
      transparent: true, depthWrite: false,
      uniforms: { uScale: { value: 800 }, uSunDir: shared.uSunDir, uClear: shared.uClear },
      vertexShader: `attribute vec2 aLife; varying float vLife, vMist, vSeed; varying vec3 vSun, vWay; uniform float uScale; uniform vec3 uSunDir;
        void main(){ vLife = aLife.x; vMist = step(${MIST}, aLife.y); vSeed = fract(float(gl_VertexID) * 0.618034);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vSun = (viewMatrix * vec4(uSunDir, 0.0)).xyz; vWay = normalize(mv.xyz);
          // Mist spreads as it hangs in the air; clods keep their size.
          float size = aLife.y * mix(1.0, 1.0 + 2.6 * (1.0 - aLife.x), vMist);
          gl_PointSize = aLife.x > 0.0 ? min(300.0, size * uScale / max(0.3, -mv.z)) : 0.0;
          gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `varying float vLife, vMist, vSeed; varying vec3 vSun, vWay; uniform float uClear;
        float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7)) + vSeed * 43.0) * 43758.5453); }
        float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f); return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
        void main(){
          vec2 q = (gl_PointCoord - 0.5) * vec2(2.0, -2.0);
          float r = length(q);
          vec3 sun = vec3(1.55, 1.44, 1.26) * uClear; vec3 sky = mix(vec3(0.62), vec3(0.36, 0.45, 0.60), uClear);
          float a; vec3 c;
          if (vMist > 0.5) {
            // Ice dust: ragged, thin, and brightest when the sun stands behind it.
            float t = 6.2832 * vSeed; vec2 w = mat2(cos(t), sin(t), -sin(t), cos(t)) * q;
            a = (1.0 - smoothstep(0.05, 1.0, r)) * (0.25 + 1.1 * n(w * 2.4) * n(w * 5.1 + 7.0)) * smoothstep(0.0, 0.55, vLife) * 0.34;
            float ahead = max(0.0, dot(vWay, vSun));
            c = sky + sun * (0.34 + 0.9 * pow(ahead, 5.0) + 2.2 * pow(ahead, 40.0));
          } else {
            // Clods: lumps with a lit and a shaded side.
            float edge = 0.62 + 0.38 * n(vec2(atan(q.y, q.x) * 1.6 + 9.0, vSeed * 9.0));
            a = (1.0 - smoothstep(edge - 0.22, edge, r)) * min(1.0, vLife * 4.0);
            vec3 nrm = vec3(q, sqrt(max(0.05, 1.0 - r * r)));
            c = sky * (0.75 + 0.25 * q.y) + sun * max(0.0, dot(normalize(nrm), vSun)) * 0.62 + sun * 0.08;
          }
          if (a < 0.008) discard;
          gl_FragColor = vec4(c, a);
          #include <tonemapping_fragment>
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
      // Two kinds of snow leave the edge: dust that hangs, and lumps that fly.
      if (Math.random() < 0.34 + 0.12 * skid) {
        this.life[i * 2 + 1] = MIST + 0.06 + (0.12 + 0.34 * (skid + depth)) * Math.random();
        this.ttl[i] *= 1.9;
      } else this.life[i * 2 + 1] = 0.012 + 0.03 * Math.random() ** 2 + (skid + depth) * 0.045 * Math.random() ** 3;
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
      if (Math.random() < 0.4) {
        this.life[i * 2 + 1] = MIST + 0.05 + (0.1 + 0.4 * strength) * Math.random();
        this.ttl[i] *= 1.6;
      } else this.life[i * 2 + 1] = 0.015 + (0.03 + 0.05 * strength) * Math.random() ** 2;
    }
  }

  /** Move every particle on by `dt`. */
  advance(dt: number): void {
    for (let i = 0; i < MAX; i++) {
      if (this.life[i * 2] <= 0) continue;
      this.life[i * 2] = Math.max(0, this.life[i * 2] - dt / this.ttl[i]);
      const mist = this.life[i * 2 + 1] > MIST;
      const drag = Math.exp(-dt * (mist ? 3.4 : 0.7));
      this.vel[i * 3] *= drag;
      this.vel[i * 3 + 1] = this.vel[i * 3 + 1] * drag - (mist ? 1.1 : 9.8) * dt;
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
