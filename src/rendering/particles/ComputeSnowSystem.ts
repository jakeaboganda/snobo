import * as THREE from 'three/webgpu';
import type { RiderState } from '../../physics/CarvingPhysics.ts';
import { shared, type Node } from '../../render/atmosphere.ts';
import { MIST, snowSprite, type AirSnow } from '../../render/particles.ts';
import { abs, bool, clamp, exp, float, floor, Fn, fract, If, instancedArray, instanceIndex, int, ivec2, length, Loop, max, mix, select, sin, step, texture, uint, uniform, uniformArray, vec3, vec4 } from '../tsl.ts';
import { swirl } from './wind.ts';

/** Snow off edges, then snow the wind carries over the ground. */
const THROWN = 38_000;
const BLOWN = 14_000;
export const PARTICLES = THROWN + BLOWN;
/** Most places snow can leave the ground from in one frame. */
const SOURCES = 48;
const FIELDS = 4;
/** Heights of the ground around the viewer: points along each side, and metres between them. */
const GROUND = 80;
const APART = 2;
/** The blown snow lives in a square this wide around the viewer, metres. */
const BOX = 56;

/** Fifty thousand particles, moved entirely on the GPU. The processor only says where snow leaves the ground. */
export class ComputeSnowSystem implements AirSnow {
  readonly count = PARTICLES;
  readonly objects: THREE.Object3D[];
  private readonly place = instancedArray(PARTICLES, 'vec4'); // position, life left (1..0)
  private readonly motion = instancedArray(PARTICLES, 'vec4'); // velocity, size
  private readonly extra = instancedArray(PARTICLES, 'vec4'); // lifetime, has bounced, ground below, chance
  private readonly from = Array.from({ length: SOURCES * FIELDS }, () => new THREE.Vector4());
  private readonly sources: Node = uniformArray(this.from, 'vec4');
  private readonly uStart = uniform(0, 'uint');
  private readonly uBorn = uniform(0, 'uint');
  private readonly uSources = uniform(0, 'int');
  private readonly uDt = uniform(0);
  private readonly uSeed = uniform(0);
  private readonly uEye = uniform(new THREE.Vector3());
  /** How hard it blows, 0..1. */
  readonly wind = uniform(0.3);
  private readonly heights = new Float32Array(GROUND * GROUND * 4);
  private readonly map: THREE.DataTexture;
  private readonly uMap = uniform(new THREE.Vector2(1e9, 1e9));
  private readonly kernel: THREE.ComputeNode;
  private readonly clear: THREE.ComputeNode;
  private used = 0;
  private born = 0;
  private next = 0;
  private debt = 0;
  private frame = 0;
  private blank = true;

  constructor(private readonly renderer: THREE.WebGPURenderer) {
    this.map = new THREE.DataTexture(this.heights, GROUND, GROUND, THREE.RGBAFormat, THREE.FloatType);
    this.map.needsUpdate = true;
    const heightAt = Fn(([p]: Node[]) => {
      const g = p.sub(this.uMap).div(APART).toVar();
      const c = floor(clamp(g, 0, GROUND - 1.001)).toVar();
      const f = g.sub(c).toVar();
      const at = (i: number, j: number): Node => (texture(this.map) as Node).load(ivec2(int(c.x).add(i), int(c.y).add(j))).r;
      const inside = g.x.greaterThan(0).and(g.y.greaterThan(0)).and(g.x.lessThan(GROUND - 1)).and(g.y.lessThan(GROUND - 1));
      return select(inside, mix(mix(at(0, 0), at(1, 0), f.x), mix(at(0, 1), at(1, 1), f.x), f.y), float(-1e6));
    });
    this.kernel = this.move(heightAt as unknown as (p: Node) => Node).compute(PARTICLES);
    this.clear = Fn(() => {
      this.place.element(instanceIndex).assign(vec4(0));
      this.motion.element(instanceIndex).assign(vec4(0));
      this.extra.element(instanceIndex).assign(vec4(0));
    })().compute(PARTICLES);
    const at = this.place.toAttribute() as Node;
    const go = this.motion.toAttribute() as Node;
    const sprite = new THREE.Sprite(snowSprite(at.xyz, at.w, go.w, (this.extra.toAttribute() as Node).z));
    sprite.count = PARTICLES;
    sprite.frustumCulled = false;
    sprite.renderOrder = 3;
    this.objects = [sprite];
  }

  private move(heightAt: (p: Node) => Node): Node {
    const { place, motion, extra, uDt, uSeed, uEye, uStart, uBorn, uSources, sources, wind } = this;
    return Fn(() => {
      const i = instanceIndex;
      const p = place.element(i).toVar();
      const v = motion.element(i).toVar();
      const e = extra.element(i).toVar();
      const chance = (k: number): Node => fract(sin(float(i).mul(0.7548776 + k * 0.1373).add(uSeed.mul(7.31 + k)).add(k * 3.7)).mul(43758.5453));

      If(i.lessThan(uint(THROWN)), () => {
        // Newborn: take the place of the oldest.
        const order = i.add(uint(THROWN)).sub(uStart).mod(uint(THROWN)).toVar();
        If(order.lessThan(uBorn), () => {
          const s = int(0).toVar();
          Loop({ start: int(0), end: int(SOURCES), type: 'int', condition: '<' }, ({ i: k }: { i: Node }) => {
            If(k.lessThan(uSources).and(float(order).greaterThanEqual(sources.element(k.mul(FIELDS).add(3)).w)), () => { s.assign(k.add(1)); });
          });
          const a = sources.element(s.mul(FIELDS)).toVar();
          const b = sources.element(s.mul(FIELDS).add(1)).toVar();
          const c = sources.element(s.mul(FIELDS).add(2)).toVar();
          const d = sources.element(s.mul(FIELDS).add(3)).toVar();
          const r1 = chance(1).toVar(); const r2 = chance(2).toVar(); const r3 = chance(3).toVar(); const r4 = chance(4).toVar();
          const strength = d.z;
          const mist = step(chance(5), c.w);
          const push = c.z.mul(r2.add(0.35));
          // Dust is torn off and left behind; lumps are thrown along.
          v.assign(vec4(b.xyz.mul(mix(1, 0.62, mist)), 0));
          v.x.addAssign(c.x.mul(push).add(r3.sub(0.5).mul(1.1)));
          v.z.addAssign(c.y.mul(push).add(r4.sub(0.5).mul(1.1)));
          v.y.addAssign(b.w.mul(chance(6).mul(0.9).add(0.25)));
          v.w.assign(mix(float(0.007).add(r4.mul(r4).mul(0.018)).add(strength.mul(chance(7).pow(5)).mul(0.03)), float(MIST + 0.04).add(chance(7).mul(strength.mul(0.36).add(0.1))), mist));
          // Spread over the way travelled since the last frame, so a fast rider leaves a plume and not puffs.
          const late = chance(8).mul(uDt).toVar();
          p.assign(vec4(a.xyz.add(vec3(d.x, 0, d.y).mul(r1.sub(0.65).mul(a.w))).sub(b.xyz.mul(late)).add(v.xyz.mul(late)), 1));
          e.assign(vec4(mix(r3.mul(0.55).add(0.4), r3.mul(0.7).add(0.55), mist).mul(strength.mul(0.55).add(0.8)), 0, p.y, r2));
        }).ElseIf(p.w.greaterThan(0), () => {
          const mist = step(MIST, v.w).toVar();
          p.w.assign(max(0, p.w.sub(uDt.div(max(0.05, e.x)))));
          const air: Node = swirl(p.xyz, shared.uTime).mul(wind.mul(2.6).add(0.5)).add(vec3(wind.mul(2.2), 0, wind.mul(1.1)));
          const drag = exp(uDt.mul(mix(-0.55, -3.2, mist)));
          v.xyz.assign(mix(air.mul(mix(0.1, 1, mist)), v.xyz, drag));
          v.y.subAssign(mix(9.4, 0.75, mist).mul(uDt));
          p.xyz.addAssign(v.xyz.mul(uDt));
          const ground = heightAt(p.xz).toVar();
          e.z.assign(ground);
          If(p.y.lessThan(ground.add(0.012)).and(ground.greaterThan(-1e5)), () => {
            p.y.assign(ground.add(0.012));
            If(mist.lessThan(0.5).and(e.y.lessThan(0.5)), () => {
              // A lump bounces once, then stays where it lands until it fades.
              e.y.assign(1);
              v.xyz.assign(vec3(v.x.mul(0.45), abs(v.y).mul(0.32), v.z.mul(0.45)));
            }).Else(() => { v.xyz.mulAssign(vec3(mix(0, 0.9, mist), 0, mix(0, 0.9, mist))); });
          });
        });
      }).Else(() => {
        // Spindrift: ankle-high streams that follow the ground and gather in gusts.
        If(p.w.lessThanEqual(0), () => {
          p.assign(vec4(uEye.x.add(chance(1).sub(0.5).mul(BOX)), uEye.y, uEye.z.add(chance(2).sub(0.5).mul(BOX)), 1));
          e.assign(vec4(chance(3).mul(0.5).add(0.1), 0, 0, chance(4)));
        });
        const gust = sin(p.x.mul(0.11).sub(shared.uTime.mul(0.9)).add(sin(p.z.mul(0.17)).mul(1.7))).mul(0.5).add(0.5).toVar();
        const air: Node = vec3(3.1, 0, 1.7).mul(wind.mul(1.5).add(0.45)).mul(gust.mul(0.9).add(0.5)).add(swirl(p.xyz.mul(vec3(1, 2, 1)), shared.uTime).mul(1.5));
        p.x.addAssign(air.x.mul(uDt));
        p.z.addAssign(air.z.mul(uDt));
        // Leaving the square on one side is coming in on the other.
        const off: Node = p.xz.sub(uEye.xz).div(BOX).add(0.5).toVar();
        p.xz.assign(fract(off).sub(0.5).mul(BOX).add(uEye.xz));
        const ground = heightAt(p.xz).toVar();
        const hover = e.x.mul(gust.mul(1.1).add(0.35)).add(sin(shared.uTime.mul(2.1).add(e.w.mul(40))).mul(0.05));
        p.y.assign(ground.add(max(0.03, hover)));
        e.z.assign(ground);
        const away = length(p.xz.sub(uEye.xz)).toVar();
        const seen = clamp(gust.mul(1.7).sub(0.55).add(wind.mul(0.5)), 0, 1).mul(clamp(float(BOX * 0.5).sub(away).div(5), 0, 1)).mul(clamp(wind.mul(1.6), 0, 1));
        // One in nine is a wisp, the rest are single crystals.
        const wisp = bool(e.w.lessThan(0.11));
        v.w.assign(select(wisp, e.w.mul(3).add(0.24), e.w.mul(0.011).add(0.005)));
        p.w.assign(max(0.0001, seen.mul(select(wisp, 0.4, 1))));
      });
      place.element(i).assign(p);
      motion.element(i).assign(v);
      extra.element(i).assign(e);
    })();
  }

  /** One place snow is thrown from this frame. */
  private source(n: number, x: number, y: number, z: number, spread: number, vx: number, vy: number, vz: number, up: number, ox: number, oz: number, push: number, mist: number, ax: number, az: number, strength: number): void {
    const count = Math.min(Math.floor(n), 1400, THROWN / 4 - this.born);
    if (count <= 0 || this.used >= SOURCES) return;
    const o = this.used++ * FIELDS;
    this.born += count;
    this.from[o].set(x, y, z, spread);
    this.from[o + 1].set(vx, vy, vz, up);
    this.from[o + 2].set(ox, oz, push, mist);
    // The last number is where the next source begins.
    this.from[o + 3].set(ax, az, Math.min(1.6, strength), this.born);
  }

  ride(s: RiderState, dt: number, depth: number): void {
    const engaged = s.turnSide !== 0;
    const down = s.fall?.phase === 'down';
    const skid = s.fall ? 0.8 : Math.min(1, Math.max(0, (s.slip - 5) / 18));
    const carve = engaged && s.speed > 3 ? 2300 * Math.min(1.4, s.requiredG) * Math.min(1.5, s.speed / 9) : 0;
    this.debt += dt * (s.hop > 0.03 ? 0 : carve + (engaged ? skid * s.speed * 1500 : 0) + depth * s.speed * 520);
    if (down) this.debt += dt * s.speed * (s.fall!.t < 0.35 ? 3200 : 900);
    const n = Math.floor(this.debt);
    this.debt -= n;
    const carry = 0.3 + skid * 0.4;
    const out = engaged ? -s.turnSide : 0;
    this.source(n, s.x + s.rx * s.turnSide * 0.12, s.y + 0.04, s.z + s.rz * s.turnSide * 0.12, 1.25, s.vx * carry, s.vy * carry, s.vz * carry,
      1.5 + Math.min(1.4, s.speed / 11) + skid * 1.7 + depth * 1.5, s.rx * out, s.rz * out, 1.7 + skid * 2.6 + depth, 0.06 - 0.038 * skid + 0.02 * depth, s.fx, s.fz, Math.min(1, 0.25 + skid + depth));
  }

  puff(x: number, y: number, z: number, vx: number, vz: number, strength: number, side: number, dt: number): void {
    const speed = Math.hypot(vx, vz);
    const want = dt * (40 + strength * 1300) * Math.min(1.4, speed / 6);
    const n = Math.floor(want) + (Math.random() < want % 1 ? 1 : 0);
    const k = side / Math.max(0.5, speed);
    this.source(n, x, y + 0.04, z, 1.3, vx * 0.45, 0, vz * 0.45, 0.8 + 1.9 * strength, -vz * k, vx * k, 0.4 + 2 * strength, 0.03, vx / Math.max(0.5, speed), vz / Math.max(0.5, speed), Math.min(1.3, strength));
  }

  step(dt: number, eye: THREE.Vector3, heightAt: (x: number, z: number) => number): void {
    if (this.blank) { this.blank = false; this.renderer.compute(this.clear); }
    if (dt <= 0) { this.used = this.born = 0; return; }
    this.survey(eye, heightAt);
    this.uStart.value = this.next;
    this.uBorn.value = this.born;
    this.uSources.value = this.used;
    this.uDt.value = Math.min(0.05, dt);
    this.uSeed.value = (this.frame++ % 997) * 0.6180339;
    this.uEye.value.copy(eye);
    this.renderer.compute(this.kernel);
    this.next = (this.next + this.born) % THROWN;
    this.used = this.born = 0;
  }

  /** Read the ground around the viewer again once they have moved on. */
  private survey(eye: THREE.Vector3, heightAt: (x: number, z: number) => number): void {
    const half = (GROUND / 2) * APART;
    const at = this.uMap.value;
    if (Math.max(Math.abs(eye.x - half - at.x), Math.abs(eye.z - half - at.y)) < 24) return;
    at.set(Math.round((eye.x - half) / APART) * APART, Math.round((eye.z - half) / APART) * APART);
    for (let j = 0; j < GROUND; j++) for (let i = 0; i < GROUND; i++) this.heights[(j * GROUND + i) * 4] = heightAt(at.x + i * APART, at.y + j * APART);
    this.map.needsUpdate = true;
  }

  reset(): void { this.blank = true; this.used = this.born = 0; this.debt = 0; this.uMap.value.set(1e9, 1e9); }
}
