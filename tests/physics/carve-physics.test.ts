import { describe, expect, it } from 'vitest';
import { TelemetryRecorder } from '../../src/drills/Telemetry.ts';
import { neutralFrame, type RiderControlFrame } from '../../src/input/types.ts';
import { BOARDS, boardParams } from '../../src/physics/boards.ts';
import { angulationLimit, comHeight, equilibrium, G, naturalEdge, stabilityMargin } from '../../src/physics/carveModel.ts';
import { CarvingPhysics, DEFAULT_BOARD, PHYSICS_DT } from '../../src/physics/CarvingPhysics.ts';
import { ReplayLog } from '../../src/physics/ReplayLog.ts';
import { ReplayPlayer } from '../../src/physics/ReplayPlayer.ts';
import { SnowField } from '../../src/snow/SnowField.ts';
import { COURSES } from '../../src/terrain/courses.ts';
import { Mountain } from '../../src/terrain/Mountain.ts';
import { plane, rider, run } from '../helpers.ts';

const C = 12;
const within = (v: number, want: number, tol: number) => { expect(v).toBeGreaterThanOrEqual(want - tol); expect(v).toBeLessThanOrEqual(want + tol); };
const RAD = Math.PI / 180;

/** Ride the real solver on flat ground with speed held constant, and return the settled state. */
function settled(speed: number, c: Partial<RiderControlFrame>, seconds = 1.4, board = {}) {
  const p = rider(0, speed, 'firm_corduroy', { sidecutRadius: C, ...board });
  run(p, seconds, c, () => {
    const k = speed / Math.max(0.1, p.state.speed);
    p.state.vx *= k; p.state.vy *= k; p.state.vz *= k; p.state.speed = speed;
  });
  return p;
}
const pathRadius = (p: CarvingPhysics) => p.state.speed ** 2 / Math.abs(p.state.lateralAccel);

describe('1. pure inclination, 9 m/s', () => {
  it('balances at 43.5 degrees on an 8.7 m arc', () => {
    const theta = naturalEdge(9, C)!;
    within(theta, 43.5, 0.3);
    within(equilibrium(theta, 9, C).radius, 8.7, 0.15);
    expect(equilibrium(theta, 9, C).delta).toBeCloseTo(0, 6);
    expect(equilibrium(theta, 9, C).radius).toBeCloseTo(Math.sqrt(C * C - 9 ** 4 / G ** 2), 6);
  });
  it('the solver settles on the same arc, with no angulation', () => {
    const p = settled(9, { edgeAngleTarget: naturalEdge(9, C)! });
    within(p.state.naturalEdge!, 43.5, 0.3);
    within(pathRadius(p), 8.7, 0.15);
    within(p.state.angulation, 0, 0.6);
    expect(p.state.pureCarve).toBe(true);
  });
});

describe('2. angulation, 9 m/s', () => {
  it('50 degrees of edge needs 46.9 of lean and 3.1 of angulation', () => {
    const e = equilibrium(50, 9, C);
    within(e.theta, 46.9, 0.3); within(e.delta, 3.1, 0.3); within(e.radius, 7.7, 0.15);
  });
  it('the solver finds that split itself', () => {
    const p = settled(9, { edgeAngleTarget: 50 });
    within(p.state.inclination, 46.9, 0.3); within(p.state.angulation, 3.1, 0.3); within(pathRadius(p), 7.7, 0.15);
  });
});

describe('3. convergence at 10 m/s', () => {
  it('leans to 58.2 degrees naturally, and 65 needs only 1.5 of angulation', () => {
    within(naturalEdge(10, C)!, 58.25, 0.3);
    within(equilibrium(naturalEdge(10, C)!, 10, C).radius, 6.3, 0.15);
    const e = equilibrium(65, 10, C);
    within(e.theta, 63.5, 0.3); within(e.delta, 1.5, 0.3);
    expect(e.delta).toBeLessThan(equilibrium(50, 9, C).delta);
  });
  it('has no natural angle at all once V^2 exceeds C g', () => {
    expect(naturalEdge(Math.sqrt(C * G) + 0.01, C)).toBeNull();
    expect(naturalEdge(Math.sqrt(C * G) - 0.01, C)).toBeGreaterThan(85);
  });
  it('balances on a slope too: lean matches the slope-frame force for any heading', () => {
    for (const gSide of [-3, -1, 1, 3]) {
      const g = G * Math.cos(20 * RAD);
      const theta = naturalEdge(8.5, C, g, gSide)!;
      expect(equilibrium(theta, 8.5, C, g, gSide).theta).toBeCloseTo(theta, 6);
    }
  });
});

describe('4. stance height', () => {
  it('leaves the edge force alone and widens the stability margin', () => {
    const tall = settled(8, { edgeAngleTarget: 42, kneeFlex: 0.02 });
    const low = settled(8, { edgeAngleTarget: 42, kneeFlex: 0.9 });
    expect(low.state.comHeight).toBeLessThan(tall.state.comHeight - 0.2);
    const force = (p: CarvingPhysics) => Math.hypot(p.state.gEff, p.state.lateralAccel);
    expect(force(low)).toBeCloseTo(force(tall), 3);
    expect(low.state.stability).toBeGreaterThan(tall.state.stability + 3);
  });
  it('a laid-out body keeps almost no margin on rough, steep snow', () => {
    const steep = { roughness: 0.5, ice: 0.3, pitch: 30, pump: 0 };
    const laid = { hipAngulation: 1, kneeFlex: 0, bank: 25 };
    const compact = { hipAngulation: 1, kneeFlex: 0.8, bank: -5 };
    expect(stabilityMargin(laid, steep)).toBeLessThan(2.5);
    expect(stabilityMargin(compact, steep)).toBeGreaterThan(3 * stabilityMargin(laid, steep));
    expect(comHeight(1)).toBeLessThan(comHeight(0));
    expect(angulationLimit(compact, false)).toBeGreaterThan(angulationLimit(laid, false) + 10);
  });
});

describe('5. failure modes', () => {
  it('over-inclining falls to the inside', () => {
    const p = rider(0, 6, 'firm_corduroy', { sidecutRadius: C });
    run(p, 3, { edgeAngleTarget: 55, inclination: 55 });
    expect(p.events).toContain('fall');
    const q = rider(0, 6, 'firm_corduroy', { sidecutRadius: C });
    let fell: typeof q.state.fall = null;
    run(q, 3, { edgeAngleTarget: 55, inclination: 55 }, () => { fell ??= q.state.fall && { ...q.state.fall }; });
    expect(fell).toMatchObject({ kind: 'toe', cause: 'inside', side: 1 });
  });
  it('the same edge made with angulation instead of lean stays up', () => {
    const p = rider(0, 7.5, 'firm_corduroy', { sidecutRadius: C });
    run(p, 1.5, { edgeAngleTarget: 50 });
    expect(p.events).not.toContain('fall');
    expect(p.state.angulation).toBeGreaterThan(8);
  });
  it('under-inclining drifts wide on a bigger arc, slipping and losing speed', () => {
    const ok = rider(0, 9, 'firm_corduroy', { sidecutRadius: C });
    const upright = rider(0, 9, 'firm_corduroy', { sidecutRadius: C });
    let cause: string | null = null;
    let wide = Infinity;
    run(ok, 1, { edgeAngleTarget: 50 });
    run(upright, 1, { edgeAngleTarget: 50, inclination: 12 }, () => { cause ??= upright.state.failure; });
    wide = pathRadius(upright);
    expect(cause).toBe('outside');
    expect(upright.state.slip).toBeGreaterThan(ok.state.slip + 5);
    expect(wide).toBeGreaterThan(pathRadius(ok) * 1.5);
    expect(upright.state.speed).toBeLessThan(ok.state.speed - 0.3);
    expect(upright.events).not.toContain('fall');
  });
  it('too fast for the sidecut feathers wide instead of holding an impossible rail', () => {
    expect(settled(15, { edgeAngleTarget: 58 }).state.slip).toBeGreaterThan(settled(9, { edgeAngleTarget: 58 }).state.slip + 4);
  });
  it('asking more than the snow can hold shears out, and twisting is named as such', () => {
    const cause = (c: Partial<RiderControlFrame>, ice: number) => {
      const field = new SnowField();
      const p = new CarvingPhysics(plane(0), { ...DEFAULT_BOARD, sidecutRadius: C }, field);
      p.reset(0, 0, 0, 10);
      field.paint(0, 0, 20, { ice });
      const seen = new Set<string>();
      run(p, 1.2, { edgeAngleTarget: 58, ...c }, () => { if (p.state.failure) seen.add(p.state.failure); });
      return seen;
    };
    expect(cause({}, 1)).toContain('shear');
    expect(cause({}, 0)).not.toContain('shear');
    expect(cause({ shoulderTwist: -45 }, 0)).toContain('counter-rotation');
    expect(cause({ foreAftWeight: -0.9 }, 0)).toContain('tail');
  });
});

describe('6. snow memory and replay', () => {
  it('ice lowers the hardest turn the edge can hold', () => {
    const hold = (ice: number) => {
      const field = new SnowField();
      const p = new CarvingPhysics(plane(0), { ...DEFAULT_BOARD }, field);
      p.reset(0, 0, 0, 9);
      field.paint(0, 0, 18, { ice });
      let g = 0;
      run(p, 0.8, { edgeAngleTarget: 58 }, () => { g = Math.max(g, p.state.availableG); });
      return g;
    };
    expect(hold(0.9)).toBeLessThan(hold(0) * 0.8);
  });
  it('riding changes the snow, and the changed snow changes the next ride', () => {
    const field = new SnowField();
    const p = new CarvingPhysics(plane(0), { ...DEFAULT_BOARD }, field);
    p.reset(0, 0, 0, 8);
    run(p, 0.5, { edgeAngleTarget: 45, shoulderTwist: -50 });
    const { x, z, vx, vz, speed } = p.state;
    // Look back over the track from the board, then at the snow it has not reached.
    const skidded = { ...field.sample(x, z, -vx / speed, -vz / speed, 'soft_groomer') };
    expect(skidded.ice).toBeGreaterThan(0.1);
    expect(skidded.trench).toBeGreaterThan(0.002);
    expect(field.sample(x, z, vx / speed, vz / speed, 'soft_groomer').trench).toBe(0);
  });
  it('packed powder drags less than fresh powder', () => {
    const go = (compaction: number) => {
      const field = new SnowField();
      const p = new CarvingPhysics(plane(12, 'deep_powder'), { ...DEFAULT_BOARD }, field);
      p.reset(0, 0, 0, 8);
      if (compaction) field.paint(0, 0, 24, { compaction });
      run(p, 1.5, { foreAftWeight: -0.35 });
      return p.state.speed;
    };
    expect(go(0.9)).toBeGreaterThan(go(0) + 0.3);
  });
  it('the grid scrolls with the rider without leaving old marks behind', () => {
    const field = new SnowField();
    const p = new CarvingPhysics(plane(15), { ...DEFAULT_BOARD }, field);
    p.reset(0, 0, 0, 10);
    run(p, 12, (t) => ({ edgeAngleTarget: 45 * Math.sin(t * 2.4) }));
    expect(Math.hypot(p.state.x, p.state.z)).toBeGreaterThan(60);
    // Ahead of the rider nothing has been ridden, though the memory has been reused by now.
    const { vx, vz, speed, x, z } = p.state;
    for (let d = 4; d < 24; d += 2) expect(field.sample(x + (vx / speed) * d, z + (vz / speed) * d, 0, -1, 'soft_groomer').trench).toBe(0);
  });
  it('replays a run on real snow and terrain to the same spot and purity', () => {
    const m = Mountain.create(COURSES[0], null);
    const field = new SnowField();
    const p = new CarvingPhysics(m, boardParams('freestyle', 'goofy'), field);
    const at = m.spline.at(10);
    const start = { x: at.x, z: at.z, yaw: Math.atan2(at.tx, -at.tz), speed: 4 };
    p.reset(start.x, start.z, start.yaw, start.speed);
    const log = new ReplayLog(start, p.board);
    const first = new TelemetryRecorder();
    // One shared, mutated frame, as the keyboard controller does.
    const f = neutralFrame();
    for (let i = 0; i < 120 * 25; i++) {
      const t = i * PHYSICS_DT;
      Object.assign(f, { edgeAngleTarget: 56 * Math.sin(t * 2.2), shoulderTwist: t % 9 > 8 ? 45 : 0, kneeFlex: 0.4 + 0.3 * Math.sin(t * 4), verticalVelocity: Math.cos(t * 4), foreAftWeight: 0.3 * Math.sin(t) });
      p.step(f);
      log.record(f, p.state);
      first.record(p.state, f, p.events, false, PHYSICS_DT);
      p.events.length = 0;
    }
    const end = { ...p.state };
    const purity = first.report('', '', true, null).purity;
    // Dirty the solver first: a rewind has to clear everything.
    for (let round = 0; round < 2; round++) {
      log.rewind(p);
      const again = new TelemetryRecorder();
      let drift = 0;
      for (let i = 0; i < log.ticks; i++) {
        const c = log.inputAt(i);
        p.step(c);
        drift = Math.max(drift, log.drift(i, p.state));
        again.record(p.state, c, p.events, false, PHYSICS_DT);
        p.events.length = 0;
      }
      expect(p.state.x).toBe(end.x);
      expect(p.state.z).toBe(end.z);
      expect(p.state.speed).toBe(end.speed);
      expect(drift).toBeLessThan(0.001);
      expect(again.report('', '', true, null).purity).toBe(purity);
    }
    expect(log.stateAt(600).speed).toBeGreaterThan(0);
  });
});

describe('pumping', () => {
  const pumped = (v: number) => {
    const p = settled(8, { edgeAngleTarget: 45 });
    let hi = 0; let lo = Infinity; let tight = Infinity;
    const steady = p.state.carveRadius;
    run(p, 0.8, (t) => ({ edgeAngleTarget: 45, verticalVelocity: t < 0.12 ? v : 0 }), () => {
      hi = Math.max(hi, p.state.gEff); lo = Math.min(lo, p.state.gEff); tight = Math.min(tight, p.state.carveRadius);
    });
    return { hi, lo, tight, steady };
  };
  it('extending presses the edge and tightens the arc, then floats', () => {
    const e = pumped(1.8);
    expect(e.hi).toBeGreaterThan(G * 1.2);
    expect(e.lo).toBeLessThan(G * 0.6);
    expect(e.tight).toBeLessThan(e.steady * 0.98);
  });
  it('overdoing it costs balance for a while', () => {
    const margin = (n: number) => {
      const p = rider(0, 8);
      run(p, n * 0.4 + 0.05, (t) => ({ edgeAngleTarget: 40, verticalVelocity: n && t % 0.4 < 0.15 ? 2.6 : 0 }));
      return p.state.stability;
    };
    expect(margin(5)).toBeLessThan(margin(0) - 2);
  });
});

describe('board quiver', () => {
  it('freestyle turns tighter, race needs more speed to lean and holds harder', () => {
    const [free, carve, race] = BOARDS;
    expect(naturalEdge(8, free.sidecutRadius)!).toBeGreaterThan(naturalEdge(8, carve.sidecutRadius)!);
    expect(naturalEdge(8, carve.sidecutRadius)!).toBeGreaterThan(naturalEdge(8, race.sidecutRadius)!);
    const ride = (id: (typeof BOARDS)[number]['id'], seconds: number) => { const p = rider(0, 8, 'firm_corduroy', boardParams(id, 'regular')); run(p, seconds, { edgeAngleTarget: 50 }); return p.state; };
    expect(ride('freestyle', 1).yaw).toBeGreaterThan(ride('race', 1).yaw);
    expect(ride('freestyle', 0.1).edgeAngle).toBeGreaterThan(ride('race', 0.1).edgeAngle);
    const reserve = (id: 'race' | 'freestyle') => { const s = ride(id, 0.6); return s.availableG / s.requiredG; };
    expect(reserve('race')).toBeGreaterThan(reserve('freestyle') * 1.1);
  });
});

describe('invariants on real terrain shapes', () => {
  it('never produces NaN, tunnels through the snow, or stays stuck after violent riding', () => {
    const m = Mountain.create(COURSES[1], null);
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let trial = 0; trial < 6; trial++) {
      const p = new CarvingPhysics(m, boardParams(BOARDS[trial % 3].id, trial % 2 ? 'goofy' : 'regular'), new SnowField());
      const at = m.spline.at(30 + trial * 60);
      p.reset(at.x, at.z, Math.atan2(at.tx, -at.tz), 6 + trial * 2);
      let c = neutralFrame();
      let stuck = 0;
      for (let i = 0; i < 120 * 20; i++) {
        if (i % 40 === 0) c = { ...neutralFrame(), edgeAngleTarget: (rnd() - 0.5) * 150, shoulderTwist: (rnd() - 0.5) * 120, foreAftWeight: rnd() * 2 - 1, kneeFlex: rnd(), verticalVelocity: (rnd() - 0.5) * 6, balance: rnd() < 0.04 ? 1.4 : 0, lostBalance: rnd() < 0.01 ? 'step' : null };
        p.step(c);
        const s = p.state;
        if (!Number.isFinite(s.x + s.y + s.z + s.speed + s.yaw + s.inclination + s.angulation + s.stability + s.gEff)) throw new Error(`NaN at tick ${i}`);
        if (Math.abs(s.y - m.field.getHeightAt(s.x, s.z)) > 1e-9 + s.speed * PHYSICS_DT) throw new Error(`left the snow at tick ${i}`);
        stuck = s.fall ? stuck + 1 : 0;
        expect(stuck).toBeLessThan(120 * 12);
      }
      // Whatever state that left, a calm rider gets going again.
      run(p, 14, { edgeAngleTarget: 0 });
      expect(p.state.fall).toBeNull();
      expect(p.state.speed).toBeGreaterThan(1);
    }
  });
  it('crosses rollers and pitch changes with continuous load and no snagging', () => {
    const wave = {
      sample: (x: number, z: number, out: { h: number; hx: number; hz: number }) => {
        out.h = 0.27 * z + 0.7 * Math.sin(z / 6) + 0.3 * Math.sin(x / 5); out.hx = 0.06 * Math.cos(x / 5); out.hz = 0.27 + (0.7 / 6) * Math.cos(z / 6); return out;
      },
      getSurfaceAt: () => 'firm_corduroy' as const,
    };
    const p = new CarvingPhysics(wave);
    p.reset(0, 0, 0, 7);
    let load = p.state.gEff; let speed = p.state.speed; let jump = 0; let jerk = 0;
    run(p, 6, { edgeAngleTarget: 0 }, () => {
      jump = Math.max(jump, Math.abs(p.state.gEff - load)); jerk = Math.max(jerk, Math.abs(p.state.speed - speed));
      load = p.state.gEff; speed = p.state.speed;
      expect(Math.abs(p.state.fx * p.state.nx + p.state.fy * p.state.ny + p.state.fz * p.state.nz)).toBeLessThan(1e-9);
    });
    expect(jump).toBeLessThan(0.6);
    expect(jerk).toBeLessThan(0.07);
  });

  it.each([0, 45, 90, 135, 180, 225, 270, 315])('a stopped rider facing %i degrees swings down the hill and glides off', (deg) => {
    // The hill falls toward a different compass point each time, so no heading is special.
    for (const down of [0.3, 1.9, 3.5, 5.1]) {
      const p = new CarvingPhysics({ sample: (x, z, o) => { o.hx = -0.25 * Math.sin(down); o.hz = 0.25 * Math.cos(down); o.h = o.hx * x + o.hz * z; return o; }, getSurfaceAt: () => 'off_piste_trees' });
      p.reset(0, 0, (deg * Math.PI) / 180, 0);
      run(p, 8, {});
      expect(Math.cos(p.state.yaw - down)).toBeGreaterThan(0.95);
      expect(p.state.speed).toBeGreaterThan(1.5);
    }
  });
});

describe('replay player', () => {
  it('jumping back and forth lands on exactly the recorded states, snow included', () => {
    const m = Mountain.create(COURSES[0], null);
    const p = new CarvingPhysics(m, boardParams('carve', 'regular'), new SnowField());
    const at = m.spline.at(10);
    const start = { x: at.x, z: at.z, yaw: Math.atan2(at.tx, -at.tz), speed: 4 };
    p.reset(start.x, start.z, start.yaw, start.speed);
    const log = new ReplayLog(start, { ...p.board });
    const f = neutralFrame();
    for (let i = 0; i < 120 * 50; i++) {
      f.edgeAngleTarget = 56 * Math.sin(i * PHYSICS_DT * 2.2);
      p.step(f);
      log.record(f, p.state);
      p.events.length = 0;
    }
    const player = new ReplayPlayer(log, p);
    for (const tick of [5500, 300, 2401, 6000, 2399, 4800]) {
      let jumps = 0;
      while (!player.seek(tick, () => {}, () => { jumps++; }, 5));
      expect(player.tick).toBe(tick);
      expect(log.drift(tick - 1, p.state)).toBeLessThan(1e-3); // the log keeps states as Float32
      expect(jumps).toBeLessThanOrEqual(1);
    }
    player.seek(log.ticks, () => {}, () => {});
    expect(player.done).toBe(true);
  });

  it('marks a fall once, even when its warning came first', () => {
    const p = new CarvingPhysics(plane(12), boardParams('carve', 'regular'));
    const start = { x: 0, z: 0, yaw: Math.PI / 2, speed: 5 };
    p.reset(start.x, start.z, start.yaw, start.speed);
    const log = new ReplayLog(start, { ...p.board });
    const f = { ...neutralFrame(), edgeAngleTarget: -63 };
    for (let i = 0; i < 1200 && !(p.state.fall && p.state.fall.t > 1); i++) { p.step(f); log.record(f, p.state); }
    expect(p.state.fall).not.toBeNull();
    expect(log.marks.filter((m) => m.fell)).toHaveLength(1);
    expect(log.marks.at(-1)!.fell).toBe(true);
  });
});
