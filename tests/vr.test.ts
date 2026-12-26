import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { Stance } from '../src/input/types.ts';
import { bake, moves } from '../src/render/bake.ts';
import { thinned } from '../src/render/TerrainMesh.ts';
import { FirstPersonRig, MAX_BANK } from '../src/render/FirstPersonRig.ts';
import { Haptics, hum, rattle } from '../src/xr/haptics.ts';
import { neckOf, PicoInputController, type XrHand, type XrSample } from '../src/xr/PicoInputController.ts';
import { anglesOf, vignetteFor } from '../src/xr/VrSession.ts';

const HZ = 72;
interface Pose { lean?: number; drop?: number; ahead?: number; yaw?: number; pitch?: number; twist?: number; hands?: boolean; left?: Partial<XrHand>; right?: Partial<XrHand> }
/** Somebody 1.6 m to the eyes, nose of the board toward -z, leaning `lean` degrees to their board's right. */
function person(t: number, stance: Stance, p: Pose = {}): XrSample {
  const a = ((p.lean ?? 0) * Math.PI) / 180; const tall = 1.6 - (p.drop ?? 0);
  const x = Math.sin(a) * tall; const y = Math.cos(a) * tall; const z = -(p.ahead ?? 0);
  const lead = stance === 'regular' ? 'left' : 'right';
  const tw = ((p.twist ?? 0) * Math.PI) / 180;
  const hand = (which: 'left' | 'right'): XrHand | null => {
    if (p.hands === false) return null;
    const k = which === lead ? 0.4 : -0.4;
    const pos = { x: x * 0.8 + Math.sin(tw) * k, y: y - 0.6, z: z - Math.cos(tw) * k };
    return { pos, aim: pos, dir: { x: 0, y: 0, z: -1 }, stickX: 0, stickY: 0, trigger: 0, grip: 0, lower: 0, upper: 0, ...p[which] };
  };
  return { t, head: { x, y, z, yaw: ((p.yaw ?? 0) * Math.PI) / 180, pitch: ((p.pitch ?? 0) * Math.PI) / 180, roll: 0 }, left: hand('left'), right: hand('right'), hips: null };
}
function ready(stance: Stance, control: 'body' | 'controller' = 'body', guess: Stance = stance) {
  const c = new PicoInputController(guess); c.control = control;
  let t = 0;
  const run = (seconds: number, p: Pose | ((u: number) => Pose) = {}) => {
    let f = c.update(0);
    for (let i = 0; i < seconds * HZ; i++) { t += 1 / HZ; c.feed(person(t, stance, typeof p === 'function' ? p(i / HZ) : p)); for (let k = 0; k < 2; k++) f = c.update(1 / HZ / 2); }
    return f;
  };
  c.begin(); run(1); const neutral = c.settle();
  return { c, run, neutral };
}

describe('standing body-lean', () => {
  it('finds out which foot leads from the hands', () => {
    expect(ready('regular', 'body', 'goofy').neutral!.stance).toBe('regular');
    expect(ready('goofy', 'body', 'regular').neutral!.stance).toBe('goofy');
  });
  it('stays flat in the neutral stance and while the head turns or nods', () => {
    const { run } = ready('regular');
    expect(Math.abs(run(1).edgeAngleTarget)).toBeLessThan(1);
    for (const yaw of [-60, 60]) expect(Math.abs(run(1, { yaw }).edgeAngleTarget)).toBeLessThan(16);
    expect(Math.abs(run(1, { pitch: -45 }).edgeAngleTarget)).toBeLessThan(3);
  });
  it('tips the edge on the side leaned to, whichever foot leads', () => {
    // Toes point to the board's right for regular riders and to its left for goofy ones.
    expect(ready('regular').run(1, { lean: 12 }).edgeAngleTarget).toBeGreaterThan(20);
    expect(ready('regular').run(1, { lean: -12 }).edgeAngleTarget).toBeLessThan(-20);
    expect(ready('goofy').run(1, { lean: 12 }).edgeAngleTarget).toBeLessThan(-20);
    expect(ready('goofy').run(1, { lean: -12 }).edgeAngleTarget).toBeGreaterThan(20);
  });
  it('reads crouching as knee bend and standing up quickly as a pop', () => {
    const { run } = ready('regular');
    const stand = run(1).kneeFlex;
    expect(run(1, { drop: 0.3 }).kneeFlex).toBeGreaterThan(stand + 0.3);
    let up = 0; run(0.25, (u) => { up = Math.max(up, 0); return { drop: 0.3 * (1 - u / 0.25) }; });
    expect(run(0.02).verticalVelocity).toBeGreaterThan(0.3);
  });
  it('reads weight toward the nose, and shoulders turned against the board', () => {
    const { run } = ready('regular');
    expect(run(1, { ahead: 0.15 }).foreAftWeight).toBeGreaterThan(0.35);
    const a = run(1, { twist: 35 }).shoulderTwist; const b = run(1, { twist: -35 }).shoulderTwist;
    expect(Math.abs(a)).toBeGreaterThan(15); expect(Math.sign(a)).toBe(-Math.sign(b));
  });
  it('warns before the wearer topples, and works without controllers', () => {
    expect(Math.abs(ready('regular').run(1, { lean: 34 }).balance)).toBeGreaterThan(0.4);
    expect(ready('regular').run(1, { lean: 12, hands: false }).edgeAngleTarget).toBeGreaterThan(20);
  });
  it('comes back to a flat board when tracking stops', () => {
    const { c, run } = ready('regular');
    run(1, { lean: 14 });
    let f = c.update(0); for (let i = 0; i < 360; i++) f = c.update(1 / 120);
    expect(Math.abs(f.edgeAngleTarget)).toBeLessThan(2);
  });
  it('cannot set a stance without having seen anybody', () => {
    const c = new PicoInputController(); c.begin(); expect(c.settle()).toBeNull();
  });
});

describe('sticks and triggers', () => {
  it('steers to the side the stick points to', () => {
    expect(ready('regular', 'controller').run(1, { left: { stickX: 1 } }).edgeAngleTarget).toBeGreaterThan(50);
    expect(ready('goofy', 'controller').run(1, { left: { stickX: 1 } }).edgeAngleTarget).toBeLessThan(-50);
  });
  it('crouches, pops, leans forward and tilts further with the grips', () => {
    const { run } = ready('regular', 'controller');
    const stand = run(0.5).kneeFlex;
    expect(run(1, { left: { trigger: 1 } }).kneeFlex).toBeGreaterThan(stand + 0.4);
    run(1);
    expect(run(0.12, { right: { trigger: 1 } }).kneeFlex).toBeGreaterThan(0.6);
    run(1);
    expect(run(1, { left: { stickY: -1 } }).foreAftWeight).toBeGreaterThan(0.7);
    const plain = run(1, { left: { stickX: 1 } }).edgeAngleTarget;
    expect(run(1, { left: { stickX: 1, grip: 1 } }).edgeAngleTarget).toBeGreaterThan(plain + 5);
  });
  it('ignores the wearer moving about', () => { expect(Math.abs(ready('regular', 'controller').run(1, { lean: 15 }).edgeAngleTarget)).toBeLessThan(1); });
});

describe('haptics', () => {
  const s = { edgeAngle: 0, speed: 0, edgeLock: 0, chatter: 0, ice: 0, washing: false, hop: 0, binding: 'strapped' as const, fall: null };
  it('hums with speed and edge lock, and is quiet on a flat base', () => {
    expect(hum({ ...s, speed: 15 })).toBe(0);
    const slow = hum({ ...s, speed: 5, edgeAngle: 40, edgeLock: 1 });
    expect(hum({ ...s, speed: 18, edgeAngle: 40, edgeLock: 1 })).toBeGreaterThan(slow);
    expect(hum({ ...s, speed: 5, edgeAngle: 40, edgeLock: 0.2 })).toBeLessThan(slow);
  });
  it('knocks 15 to 25 times a second on ice, at any headset rate', () => {
    for (const rate of [72, 90]) for (const chatter of [0.2, 0.6, 1]) {
      const h = new Haptics(); let n = 0;
      for (let i = 0; i < rate * 4; i++) if (h.next({ ...s, speed: 12, edgeAngle: 45, ice: 1, chatter }, 1 / rate)) n++;
      expect(n / 4).toBeGreaterThanOrEqual(14.5); expect(n / 4).toBeLessThanOrEqual(25.5);
    }
    expect(rattle(s)).toBe(0);
  });
  it('hits hard once for a collision', () => {
    const h = new Haptics();
    h.hit([], [{ type: 'crash' } as never], s);
    expect(h.next(s, 1 / 72)!.intensity).toBe(1);
    expect(h.next(s, 1 / 72)).toBeNull();
  });
});

describe('eyes', () => {
  const at = (over: object) => ({ speed: 12, vx: 0, vy: 0, vz: -12, yaw: 0, yawRate: 0, lateralAccel: 0, binding: 'strapped', ...over }) as never;
  /** Largest jump in eye height between frames, and the height at the end. */
  const ride = (rig: FirstPersonRig, seconds: number, base: (t: number) => number, neck: number, s = at({})) => {
    let jump = 0; let before = rig.eye.y;
    for (let i = 0; i < seconds * 72; i++) { const y = base(i / 72); rig.update(s, new THREE.Vector3(0, y + neck, 0), y, 1 / 72); if (i) jump = Math.max(jump, Math.abs(rig.eye.y - before)); before = rig.eye.y; }
    return { jump, y: rig.eye.y };
  };
  it('soaks up chop but follows a crouch', () => {
    const rig = new FirstPersonRig();
    // Bumps 6 cm high, eight a second: the board moves up to 4 cm between frames.
    const { jump } = ride(rig, 3, (t) => 0.06 * Math.sin(t * 50), 1.5);
    expect(jump).toBeLessThan(0.012);
    const stand = ride(rig, 1, () => 0, 1.5).y;
    expect(stand - ride(rig, 0.4, () => 0, 1.1).y).toBeGreaterThan(0.36);
  });
  it('never banks more than two fifths of the lean', () => {
    const rig = new FirstPersonRig(); rig.bankStrength = 5;
    ride(rig, 3, () => 0, 1.5, at({ lateralAccel: 9.81 }));
    expect(rig.bank).toBeLessThanOrEqual((Math.PI / 4) * MAX_BANK + 1e-6);
    expect(rig.bank).toBeGreaterThan(0.2);
  });
  it('holds the heading still in a fall', () => {
    const rig = new FirstPersonRig(); ride(rig, 1, () => 0, 1.5);
    const { yaw } = rig;
    for (let i = 0; i < 100; i++) rig.update(at({ vx: 10, vz: 0 }), new THREE.Vector3(0, 1, 0), 0, 1 / 72, true);
    expect(rig.yaw).toBe(yaw);
  });
});

describe('headset', () => {
  it('reads yaw clockwise and pitch upward', () => {
    const q = (y: number, x: number) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, 0, 'YXZ'));
    expect(anglesOf(q(-0.5, 0)).yaw).toBeCloseTo(0.5); expect(anglesOf(q(0, 0.3)).pitch).toBeCloseTo(0.3);
  });
  it('keeps the neck still while the head only turns', () => {
    const neck = { x: 0, y: 1.5, z: 0 };
    for (const yaw of [-1, 0, 1]) {
      const n = neckOf({ x: Math.sin(yaw) * 0.09, y: 1.59, z: -Math.cos(yaw) * 0.09, yaw, pitch: 0, roll: 0 });
      for (const k of ['x', 'y', 'z'] as const) expect(n[k]).toBeCloseTo(neck[k], 5);
    }
  });
  it('darkens the edges most in a fall, and not at all when switched off', () => {
    const s = { speed: 20, yawRate: 0.5, fall: null };
    expect(vignetteFor(s, 'medium')).toBeGreaterThan(vignetteFor({ ...s, speed: 5, yawRate: 0 }, 'medium'));
    expect(vignetteFor({ ...s, fall: {} as never }, 'low')).toBeGreaterThan(vignetteFor(s, 'strong') * 0.7);
    expect(vignetteFor({ ...s, fall: {} as never }, 'off')).toBe(0);
  });
});

describe('lighter scenery', () => {
  it('thins a terrain tile without moving its edges or tearing holes', () => {
    const nx = 10; const nz = 7; const pos: number[] = [];
    for (let j = -1; j <= nz + 1; j++) for (let i = -1; i <= nx + 1; i++) pos.push(Math.min(nx, Math.max(0, i)), i < 0 || j < 0 || i > nx || j > nz ? -3 : 0, Math.min(nz, Math.max(0, j)));
    const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    for (const step of [2, 4]) {
      const t = thinned(g, nx, nz, step); t.computeBoundingBox();
      expect(t.boundingBox!.min.toArray()).toEqual([0, -3, 0]); expect(t.boundingBox!.max.toArray()).toEqual([nx, 0, nz]);
      // Seen from above, the level triangles cover the tile exactly once.
      const p = t.getAttribute('position'); let area = 0;
      for (let k = 0; k < t.index!.count; k += 3) {
        const [a, b, c] = [0, 1, 2].map((n) => new THREE.Vector3().fromBufferAttribute(p, t.index!.getX(k + n)));
        if (a.y === 0 && b.y === 0 && c.y === 0) { const up = b.sub(a).cross(c.sub(a)).y; expect(up).toBeGreaterThan(0); area += up / 2; }
      }
      expect(area).toBeCloseTo(nx * nz, 4);
      expect(t.index!.count).toBeLessThan(((nx + 2) * (nz + 2) * 6) / (step === 2 ? 1.5 : 3));
    }
  });
  it('merges still parts where they stood and leaves moving ones alone', () => {
    const wood = new THREE.MeshBasicMaterial(); const root = new THREE.Group();
    const cube = () => new THREE.BoxGeometry(1, 1, 1);
    const holder = new THREE.Group(); holder.position.set(5, 0, 0); holder.add(new THREE.Mesh(cube(), wood));
    const many = new THREE.InstancedMesh(cube(), wood, 2); many.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 9, 0)); many.setMatrixAt(1, new THREE.Matrix4().makeScale(0, 0, 0));
    const wheel = moves(new THREE.Mesh(cube(), wood));
    root.add(holder, many, wheel);
    bake(root, wood);
    const merged = root.children.find((o) => o !== wheel && o instanceof THREE.Mesh) as THREE.Mesh;
    merged.geometry.computeBoundingBox();
    expect(merged.geometry.boundingBox!.max.toArray()).toEqual([5.5, 9.5, 0.5]);
    expect(merged.geometry.index!.count).toBe(72);
    expect(wheel.parent).toBe(root); expect(holder.children).toHaveLength(0);
  });
});
