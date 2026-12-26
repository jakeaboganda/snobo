import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { athletic, bend, elbowPole, Idle, REACH, withinReach } from '../src/render/armIk.ts';
import { outfit } from '../src/render/body.ts';
import { SHAPES } from '../src/render/trees.ts';
import { PicoInputController, type XrSample } from '../src/xr/PicoInputController.ts';
import type { Legs } from '../src/input/lowerBody.ts';

const V = THREE.Vector3;
const UPPER = 0.29; const FORE = 0.27;
const up = new V(0, 1, 0); const out = new V(-1, 0, 0); const ahead = new V(0, 0, -1);

describe('arms seen by a camera', () => {
  const angle = (a: THREE.Vector3, b: THREE.Vector3) => (a.angleTo(b) * 180) / Math.PI;
  it('never locks an elbow: at least 22 degrees of bend whatever the camera says', () => {
    for (let i = 0; i < 500; i++) {
      const a = i * 2.399; const y = 1 - (2 * i) / 499; const r = Math.sqrt(1 - y * y);
      const u = new V(Math.cos(a) * r, y, Math.sin(a) * r);
      const f = u.clone().add(new V(Math.sin(i), Math.cos(i * 3), Math.sin(i * 7)).multiplyScalar((i % 5) * 0.1)).normalize();
      const [upper, fore] = athletic(u, f, out, up, ahead, 1);
      expect(angle(upper, fore)).toBeGreaterThanOrEqual(22);
      expect(upper.length()).toBeCloseTo(1, 6); expect(fore.length()).toBeCloseTo(1, 6);
    }
  });
  it('brings a T-pose down and forward, leaves an easy arm as it is, and lets a falling rider flail', () => {
    const [u, f] = athletic(out, out, out, up, ahead, 1);
    expect(u.y).toBeLessThan(-0.35);
    expect(f.dot(ahead)).toBeGreaterThan(0.4);
    const easy = [new V(-0.4, -0.8, -0.3).normalize(), new V(-0.2, -0.2, -0.95).normalize()] as const;
    const kept = athletic(easy[0], easy[1], out, up, ahead, 1);
    expect(angle(kept[0], easy[0]) + angle(kept[1], easy[1])).toBeLessThan(0.5);
    const flung = athletic(out, out, out, up, ahead, 0);
    expect(angle(flung[0], out) + angle(flung[1], out)).toBeLessThan(0.01);
  });
});

describe('arms that follow the hands', () => {
  it('keeps both arm lengths exact and never stretches past 98 %', () => {
    const shoulder = new V(-0.2, 1.4, 0);
    for (let i = 0; i < 400; i++) {
      const a = i * 2.399; const y = 1 - (2 * i) / 399; const r = Math.sqrt(1 - y * y);
      const target = shoulder.clone().addScaledVector(new V(Math.cos(a) * r, y, Math.sin(a) * r), 0.1 + (i % 20) * 0.06);
      const hand = withinReach(shoulder, target, UPPER + FORE);
      const elbow = bend(shoulder, hand, UPPER, FORE, elbowPole(up, out, ahead));
      expect(hand.distanceTo(shoulder)).toBeLessThanOrEqual(REACH * (UPPER + FORE) + 1e-9);
      expect(elbow.distanceTo(shoulder)).toBeCloseTo(UPPER, 6);
      expect(elbow.distanceTo(hand)).toBeCloseTo(FORE, 6);
    }
  });
  it('puts the hand exactly where asked within easy reach, and nears the limit without a jump', () => {
    const s = new V(); const L = UPPER + FORE;
    expect(withinReach(s, new V(0, 0, -0.4), L).z).toBe(-0.4);
    let before = 0;
    for (let d = 0.4; d < 1.2; d += 0.005) {
      const at = -withinReach(s, new V(0, 0, -d), L).z;
      expect(at).toBeGreaterThanOrEqual(before); if (before) expect(at - before).toBeLessThan(0.00501);
      before = at;
    }
  });
  it('hangs the elbow down, outward and a little behind', () => {
    const s = new V(-0.2, 1.4, 0); const hand = new V(-0.2, 1.4, -0.38);
    const e = bend(s, hand, UPPER, FORE, elbowPole(up, out, ahead));
    expect(e.y).toBeLessThan(1.3); expect(e.x).toBeLessThan(-0.25);
    const p = elbowPole(up, out, ahead);
    expect(p.z).toBeGreaterThan(0.1); expect(p.length()).toBeCloseTo(1, 9);
  });
  it('lets go of a controller that was put down, and picks it up at the first movement', () => {
    const idle = new Idle();
    for (let i = 0; i < 72 * 4; i++) expect(idle.step({ x: Math.sin(i) * 0.001, y: 1, z: 0 }, 1 / 72)).toBe(false);
    let gone = false;
    for (let i = 0; i < 72 * 4; i++) gone = idle.step({ x: 0, y: 1, z: 0 }, 1 / 72);
    expect(gone).toBe(true);
    expect(idle.step({ x: 0.01, y: 1, z: 0 }, 1 / 72)).toBe(false);
  });
});

describe("the rider's own body and the trees", () => {
  it('has no chest, collar or shoulders in the way of the eyes', () => {
    const p = outfit().torso.getAttribute('position');
    for (let i = 0; i < p.count; i++) if (Math.abs(p.getZ(i)) < 0.2) expect(p.getY(i)).toBeLessThan(0.31);
  });
  it('lights every bough as part of one round crown', () => {
    const g = SHAPES[0].make(); const p = g.getAttribute('position'); const n = g.getAttribute('normal'); const uv = g.getAttribute('uv');
    let boughs = 0;
    for (let i = 0; i < p.count; i++) {
      if (uv.getY(i) < 0.5) continue;
      boughs++;
      const at = new V(p.getX(i), p.getY(i) - 4.6, p.getZ(i)).normalize();
      expect(at.multiplyScalar(0.8).add(new V(0, 0.2, 0)).normalize().dot(new V(n.getX(i), n.getY(i), n.getZ(i)))).toBeGreaterThan(0.9999);
    }
    expect(boughs).toBeGreaterThan(1000);
  });
});

describe('a phone helping the headset', () => {
  const ride = (legs: Legs | null, lean = 5, seconds = 1.5, quiet = 0) => {
    const c = new PicoInputController('regular'); c.control = 'body';
    let t = 0;
    const person = (deg: number): XrSample => { const a = (deg * Math.PI) / 180; return { t, head: { x: Math.sin(a) * 1.6, y: Math.cos(a) * 1.6, z: 0, yaw: 0, pitch: 0, roll: 0 }, left: null, right: null, hips: null }; };
    c.begin(); for (let i = 0; i < 72; i++) { t += 1 / 72; c.feed(person(0)); c.update(1 / 72); } c.settle();
    let f = c.update(0);
    for (let i = 0; i < (seconds + quiet) * 72; i++) { t += 1 / 72; if (legs && i < seconds * 72) c.feedLegs(legs); c.feed(person(lean)); f = c.update(1 / 72); }
    return { edge: f.edgeAngleTarget, flex: f.kneeFlex, broken: c.waistBreak };
  };
  const legs = (o: Partial<Legs> = {}): Legs => ({ angulation: 0, bend: 0, fore: 0, fold: 0, waistBreak: false, ...o });
  it('reads bent knees that the headset alone cannot tell from a nod', () => {
    expect(ride(legs({ bend: 60 }), 0).flex).toBeGreaterThan(ride(null, 0).flex + 0.2);
  });
  it('adds the edge that hips and knees make', () => {
    expect(ride(legs({ angulation: 15 })).edge).toBeGreaterThan(ride(legs()).edge + 3);
  });
  it('limits the edge while the rider folds at the waist', () => {
    const whole = ride(legs(), 15); const folded = ride(legs({ waistBreak: true, fold: 40 }), 15);
    expect(folded.broken).toBe(true);
    expect(folded.edge).toBeLessThan(whole.edge - 5);
  });
  it('goes back to the headset alone once the phone is quiet', () => {
    const alone = ride(null, 5, 1.5, 3); const after = ride(legs({ angulation: 20, waistBreak: true }), 5, 1.5, 3);
    expect(after.broken).toBe(false);
    expect(after.edge).toBeCloseTo(alone.edge, 0);
  });
  it('grows every kind of tree whole', () => {
    for (const shape of SHAPES) expect(shape.make().getAttribute('position').array.every(Number.isFinite)).toBe(true);
  });
});
