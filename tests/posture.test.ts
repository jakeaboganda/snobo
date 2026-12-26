import { describe, expect, it } from 'vitest';
import { averageMetrics, buildCalibration, ergonomicEdge, measure, poseIsUsable, PoseFilter, PostureAnalyzer, WAIST_BREAK_EDGE_CAP, type Landmark, type PoseSample } from '../src/input/biomechanics.ts';
import { OneEuroFilter } from '../src/input/OneEuroFilter.ts';

interface Body { hip?: number; knee?: number; shoulder?: number; drop?: number; twist?: number; leadKnee?: number; time?: number; toe?: 1 | -1 }

/** Side-on rider in a 16:9 frame. Lateral values are fractions of frame height toward the toes. */
function pose({ hip = 0, knee = 0, shoulder = hip, drop = 0, twist = 0, leadKnee = 0, time = 0, toe = -1 }: Body = {}): PoseSample {
  const aspect = 16 / 9;
  const at = (lat: number, y: number): Landmark => ({ x: 0.5 + (lat * toe) / aspect, y, z: 0, visibility: 0.95 });
  const image: Landmark[] = Array.from({ length: 33 }, () => at(0, 0.5));
  const world: Landmark[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0 }));
  for (const i of [11, 12]) image[i] = at(shoulder, 0.25 + drop);
  for (const i of [23, 24]) image[i] = at(hip, 0.5 + drop);
  for (const i of [25, 26]) image[i] = at(knee, 0.7 + drop / 2);
  for (const i of [27, 28]) image[i] = at(0, 0.9);
  for (const i of [29, 30]) image[i] = at(-0.03, 0.93);
  for (const i of [31, 32]) image[i] = at(0.09, 0.94);
  const yaw = (r: number, half: number, l: number, rr: number, y: number) => {
    // Left side faces the camera (-z).
    const a = -Math.PI / 2 + (r * Math.PI) / 180;
    world[l] = { x: Math.cos(a) * half, y, z: Math.sin(a) * half };
    world[rr] = { x: -Math.cos(a) * half, y, z: -Math.sin(a) * half };
  };
  yaw(twist, 0.18, 11, 12, -0.5);
  yaw(0, 0.12, 23, 24, 0);
  // Relaxed arms and a face turned to the camera.
  world[13] = { x: 0, y: -0.3, z: -0.3 }; world[15] = { x: 0.1 * toe, y: -0.1, z: -0.4 };
  world[14] = { x: 0, y: -0.3, z: 0.3 }; world[16] = { x: 0.1 * toe, y: -0.1, z: 0.4 };
  world[0] = { x: 0, y: -0.68, z: -0.12 }; world[7] = { x: 0.08, y: -0.7, z: 0 }; world[8] = { x: -0.08, y: -0.7, z: 0 };
  world[25] = { x: -0.1 - leadKnee, y: 0.4, z: -0.2 };
  world[26] = { x: -0.1, y: 0.4, z: 0.2 };
  world[27] = { x: 0, y: 0.8, z: -0.25 };
  world[28] = { x: 0, y: 0.8, z: 0.25 };
  return { image, world, aspect, time };
}

const cal = (toe: 1 | -1 = -1) => buildCalibration('regular', measure(pose({ toe }), 'regular'),
  measure(pose({ hip: 0.08, knee: 0.07, toe }), 'regular'), measure(pose({ hip: -0.07, knee: -0.03, shoulder: -0.05, drop: 0.05, toe }), 'regular'));

describe('One-Euro filter', () => {
  it('suppresses jitter at rest yet tracks a fast move within 50 ms', () => {
    const f = new OneEuroFilter(1.6, 14);
    let k = 7;
    const rnd = () => ((k = (k * 16807) % 2147483647) / 2147483647 - 0.5) * 0.006;
    let out = 0;
    const rest: number[] = [];
    for (let i = 0; i < 90; i++) { out = f.filter(0.5 + rnd(), i / 30); if (i > 20) rest.push(out - 0.5); }
    expect(Math.sqrt(rest.reduce((a, b) => a + b * b, 0) / rest.length)).toBeLessThan(0.0011); // raw rms 0.0017
    // Hips sweeping 0.15 frame-heights in 300 ms: lag along the ramp stays under 50 ms.
    const speed = 0.5;
    let lag = 0;
    for (let i = 1; i <= 9; i++) { const truth = 0.5 + (speed * i) / 30; out = f.filter(truth, 3 + i / 30 - 1 / 30); lag = (truth - out) / speed; }
    expect(lag).toBeLessThan(0.05);
  });
});

describe('posture analysis', () => {
  it.each([1, -1] as const)('maps calibrated maxima to full edge on either camera side (toe %i)', (toe) => {
    const a = new PostureAnalyzer(cal(toe));
    expect(a.analyze(pose({ toe })).frame.edgeAngleTarget).toBeCloseTo(0);
    expect(a.analyze(pose({ toe, hip: 0.08, knee: 0.07, time: 1 })).frame.edgeAngleTarget).toBeCloseTo(65, 0);
    const heel = a.analyze(pose({ toe, hip: -0.07, knee: -0.03, shoulder: -0.05, drop: 0.05, time: 2 }));
    expect(heel.frame.edgeAngleTarget).toBeCloseTo(-65, 0);
    expect(heel.waistBreak).toBe(false);
  });
  it('is soft around neutral, monotonic and bounded', () => {
    expect(ergonomicEdge(0)).toBeCloseTo(0);
    // No dead zone, yet a small sway stays inside the snow's 7 degree flat zone.
    expect(ergonomicEdge(0.05)).toBeGreaterThan(1);
    expect(ergonomicEdge(0.05)).toBeLessThan(4);
    let last = -Infinity;
    for (let t = -1.5; t <= 1.5; t += 0.05) { const e = ergonomicEdge(t); expect(e).toBeGreaterThanOrEqual(last); last = e; }
    expect(ergonomicEdge(3)).toBe(74);
  });
  it('flags folding at the waist and caps the edge', () => {
    const a = new PostureAnalyzer(cal());
    const r = a.analyze(pose({ hip: -0.07, knee: -0.03, shoulder: 0.12, time: 1 }));
    expect(r.waistBreak).toBe(true);
    expect(Math.abs(r.frame.edgeAngleTarget)).toBeLessThanOrEqual(WAIST_BREAK_EDGE_CAP);
    expect(r.frame.hipAngulation).toBeLessThan(0.7);
  });
  it('does not mistake whole-body inclination for a waist break', () => {
    const r = new PostureAnalyzer(cal()).analyze(pose({ hip: 0.08, knee: 0.05, shoulder: 0.13, time: 1 }));
    expect(r.waistBreak).toBe(false);
  });
  it('measures counter-rotation beyond 20 degrees, positive to the rider\'s right', () => {
    const a = new PostureAnalyzer(cal());
    expect(a.analyze(pose({ twist: 12, time: 1 })).counterRotation).toBe(false);
    const r = a.analyze(pose({ twist: 32, time: 2 }));
    expect(r.counterRotation).toBe(true);
    // Lead (left) shoulder swinging toward camera -x is a clockwise turn, i.e. to the right.
    const right = pose({ twist: -32, time: 3 });
    expect(right.world[11].x).toBeLessThan(0);
    expect(r.frame.shoulderTwist).toBeCloseTo(-32, 0);
    expect(a.analyze(right).frame.shoulderTwist).toBeCloseTo(32, 0);
  });
  it('turns fast compression and extension into signed velocity', () => {
    const a = new PostureAnalyzer(cal());
    a.analyze(pose({ time: 0 }));
    a.analyze(pose({ time: 1 / 30, drop: 0.03 }));
    const down = a.analyze(pose({ time: 2 / 30, drop: 0.06 }));
    expect(down.frame.verticalVelocity).toBeLessThan(-0.75);
    expect(down.frame.kneeFlex).toBeGreaterThan(0.5);
    for (let i = 3; i < 6; i++) a.analyze(pose({ time: i / 30, drop: 0.06 }));
    a.analyze(pose({ time: 6 / 30, drop: 0.03 }));
    expect(a.analyze(pose({ time: 7 / 30 })).frame.verticalVelocity).toBeGreaterThan(0.75);
  });
  it('reads a bent lead knee as nose pressure', () => {
    const a = new PostureAnalyzer(cal());
    expect(a.analyze(pose({ leadKnee: 0.12, time: 1 })).frame.foreAftWeight).toBeGreaterThan(0.2);
  });
  it('rejects unusable calibrations and poses', () => {
    const n = measure(pose(), 'regular');
    expect(() => buildCalibration('regular', n, n, n)).toThrow(/barely moved/);
    const t = measure(pose({ hip: 0.08, knee: 0.07 }), 'regular');
    expect(() => buildCalibration('regular', n, t, t)).toThrow(/same way/);
    const hidden = pose();
    hidden.image[27].visibility = hidden.image[28].visibility = 0.1;
    expect(poseIsUsable(pose())).toBe(true);
    expect(poseIsUsable(hidden)).toBe(false);
  });
  it('ignores outlier frames when averaging', () => {
    const good = measure(pose(), 'regular');
    expect(averageMetrics([...Array(9).fill(good), { ...good, hipHeight: 9 }]).hipHeight).toBeCloseTo(good.hipHeight);
  });
  it('filters without mutating its input', () => {
    const f = new PoseFilter();
    const p = pose();
    f.apply(p);
    const moved = pose({ hip: 0.05, time: 1 / 30 });
    const before = moved.image[23].x;
    const out = f.apply(moved);
    expect(moved.image[23].x).toBe(before);
    expect(Math.abs(out.image[23].x - before)).toBeGreaterThan(0);
  });

  const run = (a: PostureAnalyzer, seconds: number, body: (t: number) => Body, t0 = 0, edit?: (p: PoseSample, t: number) => void) => {
    let last = a.analyze(pose({ ...body(0), time: t0 }));
    const lost = new Set<string>();
    let peak = 0;
    for (let i = 1; i <= seconds * 30; i++) {
      const p = pose({ ...body(i / 30), time: t0 + i / 30 });
      edit?.(p, i / 30);
      last = a.analyze(p);
      peak = Math.max(peak, Math.abs(last.frame.balance));
      if (last.frame.lostBalance) lost.add(last.frame.lostBalance);
    }
    return { last, lost, peak };
  };
  it('keeps normal linked turns inside the balance limits', () => {
    const r = run(new PostureAnalyzer(cal()), 8, (t) => { const k = Math.sin(t * 3); return { hip: k * (k > 0 ? 0.08 : 0.07), knee: k * 0.05, shoulder: k * 0.06, drop: 0.02 }; });
    expect(r.peak).toBeLessThan(1);
    expect(r.lost.size).toBe(0);
  });
  it('sees the body topple past the heels, and past the toes', () => {
    const back = run(new PostureAnalyzer(cal()), 0.6, (t) => ({ hip: -0.3 * t, knee: -0.1 * t, shoulder: -0.55 * t }));
    expect(back.last.frame.balance).toBeLessThan(-1);
    const front = run(new PostureAnalyzer(cal()), 0.8, (t) => ({ hip: 0.3 * t, knee: 0.1 * t, shoulder: 0.6 * t }));
    expect(front.last.frame.balance).toBeGreaterThan(1);
  });
  it('detects a step-out and a collapse, and needs a settled stance before getting up', () => {
    const a = new PostureAnalyzer(cal());
    const step = run(a, 0.5, () => ({}), 0, (p, t) => { if (t > 0.2) { p.image[27].x += 0.09; p.image[27].y -= 0.05; } });
    expect(step.lost.has('step')).toBe(true);
    expect(step.last.frame.ready).toBe(false);
    expect(run(new PostureAnalyzer(cal()), 0.6, (t) => ({ drop: 0.45 * t })).lost.has('down')).toBe(true);
    expect(run(a, 5, () => ({}), 2).last.frame.ready).toBe(true);
  });

  it.each([1, -1] as const)('mirrors arms, head and torso in the rider frame (toe %i)', (toe) => {
    const a = new PostureAnalyzer(cal(toe));
    const rest = a.analyze(pose({ toe })).frame.body!;
    expect(rest.headYaw).toBeCloseTo(0);
    expect(rest.arms[0].upper[2]).toBeGreaterThan(0); // lead arm reaches toward the nose
    expect(rest.arms[1].upper[2]).toBeLessThan(0);
    const p = pose({ toe, shoulder: 0.03, time: 1 });
    p.world[13] = { x: p.world[11].x + 0.3 * toe, y: p.world[11].y, z: p.world[11].z }; // lead arm straight out over the toes
    p.world[15] = { x: p.world[11].x + 0.55 * toe, y: p.world[11].y, z: p.world[11].z };
    p.world[0] = { x: 0.08 * toe, y: -0.7, z: -0.08 }; // face turned 45 degrees to the toe side
    const f = a.analyze(p).frame;
    expect(f.body!.arms[0].upper[0]).toBeGreaterThan(0.95);
    expect(f.body!.headYaw).toBeCloseTo(45, 0);
    expect(f.look).toBeCloseTo(45, 0);
    expect(f.body!.torsoLean).toBeGreaterThan(5);
    expect(f.armSpread).toBeGreaterThan(rest ? 0.6 : 0);
  });
  it('tells banked shoulders from angulated ones', () => {
    const banked = new PostureAnalyzer(cal()).analyze(pose({ hip: -0.06, knee: -0.03, shoulder: -0.2, time: 1 })).frame;
    const level = new PostureAnalyzer(cal()).analyze(pose({ hip: -0.06, knee: -0.03, shoulder: -0.05, time: 1 })).frame;
    expect(banked.bank).toBeGreaterThan(15);
    expect(level.bank).toBeLessThan(0);
  });
});
