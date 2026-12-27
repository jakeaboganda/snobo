import * as THREE from 'three/webgpu';
import type { RiderState } from '../physics/CarvingPhysics.ts';
import { shared, sheer, vnoise, type Node } from './atmosphere.ts';
import { swirl } from '../rendering/particles/wind.ts';
import { atan, cameraPosition, cos, dot, Fn, float, fract, instancedBufferAttribute, instanceIndex, length, max, min, mix, normalize, positionView, positionWorld, cameraViewMatrix, select, sin, smoothstep, sqrt, step, uv, varying, vec2, vec3, vec4, If } from '../rendering/tsl.ts';

const MAX = 8000;
/** Particles wider than this are mist, narrower ones clods. */
export const MIST = 0.16;

/** Snow in the air, however it is moved. */
export interface AirSnow {
  readonly count: number;
  readonly objects: THREE.Object3D[];
  /** Snow off the player's edge: a whisper when carving, a directional plume when skidding. */
  ride(s: RiderState, dt: number, depth: number): void;
  /** Snow off somebody else's edge. `strength` runs from a clean carve, 0, to a full slide, 1. */
  puff(x: number, y: number, z: number, vx: number, vz: number, strength: number, side: number, dt: number): void;
  step(dt: number, eye: THREE.Vector3, heightAt: (x: number, z: number) => number): void;
  reset(): void;
}

/** The same snow moved by the processor, for WebGL2 and headsets. */
export class Spray implements AirSnow {
  readonly count = MAX;
  readonly objects: THREE.Object3D[];
  private readonly points: THREE.Sprite;
  private readonly place: THREE.InstancedBufferAttribute;
  private readonly age: THREE.InstancedBufferAttribute;
  private readonly pos = new Float32Array(MAX * 3);
  private readonly life = new Float32Array(MAX * 2); // remaining fraction, size
  private readonly vel = new Float32Array(MAX * 3);
  private readonly ttl = new Float32Array(MAX);
  private next = 0;
  private debt = 0;

  constructor() {
    this.place = new THREE.InstancedBufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.age = new THREE.InstancedBufferAttribute(this.life, 2).setUsage(THREE.DynamicDrawUsage);
    const life: Node = instancedBufferAttribute(this.age);
    this.points = new THREE.Sprite(snowSprite(instancedBufferAttribute(this.place), life.x, life.y));
    this.points.count = MAX;
    this.points.frustumCulled = false;
    this.points.renderOrder = 3;
    this.objects = [this.points];
  }

  ride(s: RiderState, dt: number, depth: number): void {
    const engaged = s.turnSide !== 0;
    const skid = s.fall ? 0.8 : Math.min(1, Math.max(0, (s.slip - 5) / 18));
    const carve = engaged && s.speed > 3 ? 90 * Math.min(1, s.requiredG) : 0;
    const powder = depth * s.speed * 60;
    this.debt += dt * (carve + (engaged ? skid * s.speed * 260 : 0) + powder);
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
  }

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

  step(dt: number): void {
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
    this.place.needsUpdate = this.age.needsUpdate = true;
  }

  reset(): void {
    this.life.fill(0);
    this.debt = 0;
  }
  dispose(): void {
    this.points.material.dispose();
  }
}

/**
 * One flake, clod or puff as a sprite that faces the camera. `life` runs from 1 to 0, `size` is in metres:
 * wider than `MIST` is hanging dust, narrower a lump. Given the height of the `ground` below it, dust melts softly into the snow.
 */
export function snowSprite(at: Node, life: Node, size: Node, ground: Node | null = null): THREE.SpriteNodeMaterial {
  const mat = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, fog: false });
  const mist: Node = step(MIST, size);
  mat.positionNode = at;
  // Mist spreads as it hangs in the air; clods keep their size.
  mat.scaleNode = select(life.greaterThan(0), size.mul(mix(1, life.oneMinus().mul(2.6).add(1), mist)), 0);
  const vLife: Node = varying(life);
  const vMist: Node = varying(mist);
  const vGround: Node | null = ground && varying(ground);
  const seed: Node = varying(fract(float(instanceIndex).mul(0.618034)));
  mat.colorNode = Fn(() => {
    const q = uv().sub(0.5).mul(2).toVar();
    const r = length(q).toVar();
    const toSun = normalize(cameraViewMatrix.mul(vec4(shared.uSunDir, 0)).xyz).toVar();
    const sun = shared.uHaze.mul(1.5).mul(shared.uClear).mul(shared.uDay);
    const sky = mix(vec3(0.60, 0.65, 0.71), vec3(0.36, 0.45, 0.60), shared.uClear).toVar();
    // At night the lamps that light the snow on the ground light it in the air as well.
    sky.assign(mix(vec3(0.62, 0.58, 0.51), sky, shared.uDay));
    const a = float(0).toVar();
    const c = vec3(0).toVar();
    If(vMist.greaterThan(0.5), () => {
      // Ice dust: ragged, thin, and brightest when the sun stands behind it.
      const t = seed.mul(6.2832);
      const w = vec2(q.x.mul(cos(t)).sub(q.y.mul(sin(t))), q.x.mul(sin(t)).add(q.y.mul(cos(t)))).add(seed.mul(43)).toVar();
      a.assign(smoothstep(0.05, 1, r).oneMinus().mul(vnoise(w.mul(2.4)).mul(vnoise(w.mul(5.1).add(7))).mul(1.1).add(0.25)).mul(smoothstep(0, 0.55, vLife)).mul(vGround ? 0.24 : 0.34));
      if (vGround) a.mulAssign(smoothstep(0, 0.3, positionWorld.y.sub(vGround)).mul(0.9).add(0.1));
      a.mulAssign(smoothstep(0.3, 1.6, positionView.z.negate()));
      const ahead = max(0, dot(normalize(positionView), toSun)).toVar();
      c.assign(sky.add(sun.mul(ahead.pow(5).mul(0.9).add(ahead.pow(40).mul(2.2)).add(0.34))));
    }).Else(() => {
      // Clods: lumps with a lit and a shaded side.
      const edge = vnoise(vec2(atan(q.y, q.x).mul(1.6).add(9), seed.mul(9))).mul(0.38).add(0.62).toVar();
      a.assign(smoothstep(edge.sub(0.22), edge, r).oneMinus().mul(min(1, vLife.mul(4))).mul(smoothstep(0.8, 2.6, positionView.z.negate())));
      const n = normalize(vec3(q, sqrt(max(0.05, r.mul(r).oneMinus()))));
      c.assign(sky.mul(q.y.mul(0.3).add(1.05)).add(sun.mul(max(0, dot(n, toSun).add(0.35)).mul(0.52).add(0.1))));
    });
    return vec4(c, a);
  })();
  return sheer(mat);
}

export const SNOWFALL = 9000;
/** Falling snow in a box that wraps around the camera. */
export function createSnowfall(): THREE.Sprite {
  const n = SNOWFALL;
  const seed = instancedBufferAttribute(new THREE.InstancedBufferAttribute(new Float32Array(n * 3).map(() => Math.random()), 3));
  const mat = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, fog: false });
  const box = vec3(44, 26, 44);
  const t = shared.uTime;
  const drift = vec3(t.mul(1.1), t.mul(-1.5), t.mul(0.55));
  // Wrapped by hand: `mod` of a negative number differs between the two shader languages.
  const at = fract(seed.add(drift.sub(cameraPosition).div(box))).sub(0.5).mul(box).add(cameraPosition).toVar();
  mat.positionNode = at.add(swirl(at, t).mul(0.55));
  mat.scaleNode = seed.x.mul(0.022).add(0.02);
  mat.colorNode = Fn(() => {
    const far = positionView.z.negate().toVar();
    const a = smoothstep(1.2, 4.5, far).mul(smoothstep(14, 22, far).oneMinus()).mul(smoothstep(0.3, 1, length(uv().sub(0.5)).mul(2)).oneMinus()).mul(0.85);
    return vec4(mix(vec3(0.7, 0.66, 0.58), vec3(1), shared.uDay), a);
  })();
  const p = new THREE.Sprite(sheer(mat));
  p.count = n;
  p.frustumCulled = false;
  p.renderOrder = 4;
  return p;
}
