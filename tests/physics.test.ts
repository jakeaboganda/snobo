import { describe, expect, it } from 'vitest';
import { carveRadius, decamber } from '../src/physics/CarvingPhysics.ts';
import { KeyboardController } from '../src/input/KeyboardController.ts';
import { DemoRider } from '../src/drills/DemoRider.ts';
import { TelemetryRecorder } from '../src/drills/Telemetry.ts';
import { COURSES } from '../src/terrain/courses.ts';
import { Mountain } from '../src/terrain/Mountain.ts';
import { CarvingPhysics, PHYSICS_DT } from '../src/physics/CarvingPhysics.ts';
import { neutralFrame } from '../src/input/types.ts';
import { Ragdoll } from '../src/render/bodyPhysics.ts';
import { rider, run } from './helpers.ts';

describe('sidecut geometry', () => {
  it('tightens with edge angle as R cos(edge)', () => {
    expect(carveRadius(8.2, 0)).toBeCloseTo(8.2);
    expect(carveRadius(8.2, 60)).toBeCloseTo(4.1);
    expect(carveRadius(8.2, 89)).toBeCloseTo(carveRadius(8.2, 72));
  });
  it('tightens further under load, less so for stiff boards', () => {
    expect(carveRadius(8.2, 45, 2)).toBeLessThan(carveRadius(8.2, 45, 1));
    expect(decamber(2, 2)).toBeLessThan(decamber(2, 1));
  });
});

describe('carving', () => {
  it('follows the sidecut arc within a clean slip angle', () => {
    const p = rider(0, 5.5);
    run(p, 0.6, { edgeAngleTarget: 45 });
    const s = p.state;
    expect(s.pureCarve).toBe(true);
    expect(s.speed / s.yawRate).toBeCloseTo(s.carveRadius, 0);
    expect(s.yawRate).toBeGreaterThan(0); // regular toe side turns right
  });
  it('higher edge angle turns harder', () => {
    const turn = (e: number) => { const p = rider(0, 7); run(p, 0.8, { edgeAngleTarget: e }); return p.state.yaw; };
    expect(turn(55)).toBeGreaterThan(turn(35));
    expect(turn(35)).toBeGreaterThan(turn(15));
  });
  it('turns the other way for heel side and for goofy riders', () => {
    const yaw = (e: number, stance: 'regular' | 'goofy') => { const p = rider(0, 7, 'firm_corduroy', { stance }); run(p, 0.5, { edgeAngleTarget: e }); return p.state.yaw; };
    expect(yaw(-40, 'regular')).toBeLessThan(-0.2);
    expect(yaw(40, 'goofy')).toBeLessThan(-0.2);
  });
  it('glides straight on a flat base, and small angles do not steer', () => {
    const p = rider(12, 6);
    run(p, 2, { edgeAngleTarget: 4 });
    expect(Math.abs(p.state.x)).toBeLessThan(0.5);
    expect(p.state.turnSide).toBe(0);
    expect(p.state.speed).toBeGreaterThan(8);
  });
  it('never exceeds human loads and stays finite under violent input', () => {
    const p = rider(28, 12);
    let max = 0;
    run(p, 20, (t) => ({ edgeAngleTarget: 72 * Math.sign(Math.sin(t * 5)), foreAftWeight: Math.sin(t * 3), shoulderTwist: 60 * Math.sin(t * 7), kneeFlex: (Math.sin(t * 11) + 1) / 2, verticalVelocity: 2 * Math.sin(t * 9) }),
      () => { max = Math.max(max, p.state.gForce); });
    expect(Number.isFinite(p.state.x + p.state.y + p.state.z + p.state.yaw + p.state.speed)).toBe(true);
    expect(max).toBeLessThan(3.2);
  });
});

describe('grip loss', () => {
  const maxSlip = (c: Parameters<typeof run>[2], surface?: Parameters<typeof rider>[2]) => {
    const p = rider(12, 9, surface);
    let slip = 0;
    run(p, 0.6, { edgeAngleTarget: 50 });
    run(p, 0.7, c, () => { slip = Math.max(slip, p.state.slip); });
    return { slip, p };
  };
  it('holds when stacked, washes out under counter-rotation', () => {
    const clean = maxSlip({ edgeAngleTarget: 50 });
    expect(clean.slip).toBeLessThan(5);
    const twisted = maxSlip({ edgeAngleTarget: 50, shoulderTwist: -45 });
    expect(twisted.slip).toBeGreaterThan(12);
    expect(twisted.p.events).toContain('washout');
    expect(twisted.p.state.speed).toBeLessThan(clean.p.state.speed);
  });
  it('washes out on the tail on firm snow', () => {
    expect(maxSlip({ edgeAngleTarget: 50, foreAftWeight: -0.8 }).p.events).toContain('washout');
  });
  it('rewards slightly aft weight in powder and punishes the nose', () => {
    const go = (fa: number) => { const p = rider(18, 8, 'deep_powder'); run(p, 4, { foreAftWeight: fa }); return p; };
    expect(go(-0.4).state.speed).toBeGreaterThan(go(0.5).state.speed + 1);
    expect(go(0.6).events).toContain('nose-dive');
  });
  it('locks the edge sooner with nose pressure at initiation', () => {
    const lock = (fa: number) => { const p = rider(12, 8); run(p, 0.4, { foreAftWeight: fa }); run(p, 0.25, { foreAftWeight: fa, edgeAngleTarget: 40 }); return p.state.edgeLock; };
    expect(lock(0.35)).toBeGreaterThan(lock(-0.1) + 0.15);
  });
  it('catches an edge when snapping onto the downhill side mid-skid, but not after flattening', () => {
    const skid = () => { const p = rider(15, 10); run(p, 0.5, { edgeAngleTarget: 45 }); run(p, 0.5, { edgeAngleTarget: 45, shoulderTwist: -50 }); return p; };
    const snap = skid();
    run(snap, 0.5, { edgeAngleTarget: -50 });
    expect(snap.events).toContain('edge-catch');
    expect(snap.state.fall?.kind).toBe('edge-catch');
    const patient = skid();
    run(patient, 1.4, { edgeAngleTarget: 0 });
    run(patient, 0.6, { edgeAngleTarget: -40 });
    expect(patient.events).not.toContain('edge-catch');
  });
});

describe('falling', () => {
  const hold = (code: string, pitch = 15, speed = 8) => {
    const p = rider(pitch, speed);
    const k = new KeyboardController(null);
    k.press(code);
    let t = 0;
    while (!p.state.fall && t < 10) { p.step(k.update(PHYSICS_DT)); t += PHYSICS_DT; }
    return { p, k, t };
  };
  it('sits you down when the heel edge is held too far, sooner than toe side', () => {
    const heel = hold('KeyA');
    const toe = hold('KeyD');
    expect(heel.p.state.fall?.kind).toBe('heel');
    expect(toe.p.state.fall?.kind).toBe('toe');
    expect(heel.t).toBeGreaterThan(1.5);
    expect(heel.t).toBeLessThan(toe.t);
  });
  it('drops you when leaning hard with no speed to hold you up', () => {
    const p = rider(5, 1.5);
    run(p, 2.5, { edgeAngleTarget: -60 }, undefined);
    expect(p.events).toContain('fall');
  });
  it('does not drop you in a normal carve', () => {
    const p = rider(15, 8);
    run(p, 12, (t) => ({ edgeAngleTarget: 52 * Math.sin(t * 2.6) }));
    expect(p.events).not.toContain('fall');
  });
  it('slides to a stop on any slope, waits until ready, then gets up riding', () => {
    for (const pitch of [8, 32]) {
      const p = rider(pitch, 14);
      run(p, 0.05, { lostBalance: 'step' });
      expect(p.state.fall?.kind).toBe('step');
      run(p, 9, { ready: false });
      expect(p.state.fall?.phase).toBe('down');
      expect(p.state.speed).toBeLessThan(0.3);
      run(p, 1.8, { ready: true });
      expect(p.state.fall).toBeNull();
      expect(p.events).toContain('recover');
      expect(p.state.speed).toBeGreaterThan(1);
    }
  });
  it('falls when the webcam rider tips past their feet, but not when they save it', () => {
    const p = rider(12, 8);
    run(p, 0.08, { balance: -1.2 });
    run(p, 1, { balance: -0.5 });
    expect(p.state.fall).toBeNull();
    run(p, 0.35, { balance: -1.2 });
    expect(p.state.fall?.kind).toBe('heel');
  });
});

describe('posture effects', () => {
  const fallTime = (c: Partial<ReturnType<typeof neutralFrame>>) => {
    const p = rider(6, 3.5);
    let t = 0;
    let first = Infinity;
    run(p, 8, { edgeAngleTarget: -56, ...c }, () => { t += PHYSICS_DT; if (p.state.fall) first = Math.min(first, t); });
    return first;
  };
  it('banking and locked legs topple sooner; level shoulders and wide arms hold on longer', () => {
    const base = fallTime({});
    expect(base).toBeLessThan(8);
    expect(fallTime({ bank: 25 })).toBeLessThan(base);
    expect(fallTime({ kneeFlex: 0 })).toBeLessThan(base);
    expect(fallTime({ bank: -14 })).toBeGreaterThan(base);
    expect(fallTime({ armSpread: 1 })).toBeGreaterThan(fallTime({ armSpread: 0 }));
  });
  it('banking costs grip, and looking into the turn locks the edge sooner', () => {
    const go = (c: Partial<ReturnType<typeof neutralFrame>>, seconds = 0.8) => { const p = rider(12, 9); run(p, seconds, { edgeAngleTarget: 50, ...c }); return p.state; };
    expect(go({ bank: 28 }).availableG).toBeLessThan(go({}).availableG);
    expect(go({ look: 40 }, 0.2).edgeLock).toBeGreaterThan(go({ look: -40 }, 0.2).edgeLock);
  });
  it('shoulders leading the turn tighten it slightly, trailing ones open it', () => {
    const yaw = (shoulderTwist: number) => { const p = rider(8, 8); run(p, 0.8, { edgeAngleTarget: 40, shoulderTwist }); return p.state.yaw; };
    expect(yaw(12)).toBeGreaterThan(yaw(0));
    expect(yaw(-12)).toBeLessThan(yaw(0));
  });
});

describe('ragdoll', () => {
  it('stays finite, above the snow and in one piece', () => {
    const pose = [0, .2, -.27, 0, .2, .27, .3, .5, -.3, .3, .5, .3, 0, .8, -.1, 0, .8, .1, .1, 1.3, -.19, .1, 1.3, .19, .1, 1.6, 0, .2, 1.1, -.4, .2, 1.1, .4, .3, 1, -.6, .3, 1, .6];
    const r = new Ragdoll();
    r.start(pose, (j) => (j < 2 ? [2, 0, 0] : [9, -1, 3]));
    const thigh = r.distance(2, 4);
    const a = { x: 0, z: 0, vx: 7, vz: 0 };
    for (let i = 0; i < 240; i++) { a.x += a.vx / 60; a.vx *= 0.97; r.step(1 / 60, (x) => -0.3 * x, a); }
    expect(Array.from(r.p).every(Number.isFinite)).toBe(true);
    for (let j = 0; j < 13; j++) expect(r.p[j * 3 + 1]).toBeGreaterThan(-0.3 * r.p[j * 3] - 0.05);
    expect(r.distance(2, 4)).toBeCloseTo(thigh, 1);
    expect(Math.abs(r.p[12] - a.x)).toBeLessThan(1.5);
  });
});

describe('unweighting', () => {
  it('drops load, speeds the edge change and releases camber energy', () => {
    const change = (unweight: boolean) => {
      const p = rider(10, 7.5);
      run(p, 1.2, { edgeAngleTarget: 58 });
      const energy = p.state.camberEnergy;
      const v = p.state.speed;
      let min = Infinity;
      let t = 0;
      run(p, 0.6, () => ({ edgeAngleTarget: -58, verticalVelocity: unweight && t < 0.1 ? -1.5 : 0 }), () => {
        min = Math.min(min, p.state.normalLoad * (1 - p.state.unweight));
        if (p.state.edgeAngle > -40) t += PHYSICS_DT;
      });
      return { energy, min, t, p, v };
    };
    const on = change(true);
    const off = change(false);
    expect(on.energy).toBeGreaterThan(0.2);
    expect(on.min).toBeLessThan(off.min);
    expect(on.min).toBeLessThan(0.45 * 9.81);
    expect(on.t).toBeLessThan(off.t);
    expect(on.p.events).toContain('unweight');
    expect(on.p.events).toContain('transition');
  });
});

describe('keyboard', () => {
  const drive = (k: KeyboardController, t: number) => { let f = k.update(1 / 120); for (let i = 1; i < t * 120; i++) f = k.update(1 / 120); return f; };
  it('ramps rather than snaps, and returns to neutral', () => {
    const k = new KeyboardController(null);
    k.press('KeyD');
    const early = drive(k, 0.05).edgeAngleTarget;
    expect(early).toBeGreaterThan(2);
    expect(early).toBeLessThan(20);
    expect(drive(k, 2).edgeAngleTarget).toBeGreaterThan(60);
    k.release('KeyD');
    expect(Math.abs(drive(k, 1.5).edgeAngleTarget)).toBeLessThan(1);
    k.press('ArrowLeft');
    expect(drive(k, 1).edgeAngleTarget).toBeLessThan(-40);
  });
  it('space retracts, releasing a crouch extends, and sinking slowly does neither', () => {
    const k = new KeyboardController(null);
    const extremes = (t: number) => { let lo = 0; let hi = 0; for (let i = 0; i < t * 120; i++) { const v = k.update(1 / 120).verticalVelocity; lo = Math.min(lo, v); hi = Math.max(hi, v); } return { lo, hi }; };
    expect(extremes(0.1).lo).toBeCloseTo(0);
    k.press('ShiftLeft');
    expect(extremes(1).lo).toBeGreaterThan(-0.75);
    k.release('ShiftLeft');
    expect(extremes(0.3).hi).toBeGreaterThan(0.75);
    extremes(1);
    k.press('Space');
    expect(extremes(0.2).lo).toBeLessThan(-0.75);
  });
});

describe('scripted full runs (procedural terrain)', () => {
  it.each(COURSES.map((c) => [c.id, c] as const))('%s is rideable top to bottom with mostly pure carves', (_id, course) => {
    const m = Mountain.create(course, null);
    const p = new CarvingPhysics(m);
    const start = m.spline.at(m.runStart + 8);
    p.reset(start.x, start.z, Math.atan2(start.tx, -start.tz), 4);
    const bot = new DemoRider(m.spline);
    const rec = new TelemetryRecorder();
    const q = { s: 0, d: 0, tx: 0, tz: 0 };
    let done = false;
    for (let i = 0; i < 120 * 420 && !done; i++) {
      const c = bot.update(p.state, PHYSICS_DT);
      p.step(c);
      rec.record(p.state, c, p.events, false, PHYSICS_DT);
      p.events.length = 0;
      done = m.spline.nearest(p.state.x, p.state.z, q).s > m.runEnd - 25;
    }
    const r = rec.report(course.title, 'free', done, null);
    expect(done).toBe(true);
    // Above V^2 = C g no lean balances the sidecut, so the steep pitches are feathered by design.
    expect(r.purity).toBeGreaterThan(0.75);
    expect(r.averageSpeed).toBeGreaterThan(5);
    expect(r.topSpeed).toBeLessThan(26);
    expect(r.tips.length).toBeGreaterThanOrEqual(2);
  });
});
