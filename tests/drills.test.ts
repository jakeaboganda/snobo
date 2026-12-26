import { describe, expect, it } from 'vitest';
import { GarlandDrill, RhythmDrill, ZeroSkidDrill, type DrillContext } from '../src/drills/drills.ts';
import { coachingTips, TelemetryRecorder } from '../src/drills/Telemetry.ts';
import { neutralFrame } from '../src/input/types.ts';
import { PisteSpline } from '../src/terrain/PisteSpline.ts';
import { rider } from './helpers.ts';

const base = rider(12, 8).state;
const ctx = (o: Partial<Omit<DrillContext, 'state'>> & { state?: Partial<typeof base> } = {}): DrillContext =>
  ({ control: neutralFrame(), events: [], s: 0, d: 0, heading: 0, dt: 0.1, ...o, state: { ...base, ...o.state } });
const carving = { turnSide: 1, edgeAngle: 45, slip: 1, pureCarve: true };

describe('drills', () => {
  it('garland counts a clean J-turn and rejects early release', () => {
    const d = new GarlandDrill('toe', 1);
    d.update(ctx({ state: carving }));
    d.update(ctx({ state: carving, heading: 40 }));
    d.update(ctx({ state: carving, heading: 80 }));
    expect(d.reps).toBe(1);
    expect(d.cue).toBe('success');
    d.update(ctx({ state: carving }));
    for (let i = 0; i < 5; i++) d.update(ctx({ state: carving, heading: 20 }));
    d.update(ctx({ state: { edgeAngle: 0 }, heading: 30 }));
    expect(d.reps).toBe(1);
    expect(d.attempts).toBe(2);
    expect(d.cue).toBe('fail');
  });
  it('zero-skid multiplier builds, then resets on a wash or twist', () => {
    const d = new ZeroSkidDrill();
    for (let i = 0; i < 50; i++) d.update(ctx({ state: carving }));
    expect(d.multiplier).toBeGreaterThan(2);
    expect(d.score).toBeGreaterThan(0);
    d.update(ctx({ state: carving, control: { ...neutralFrame(), shoulderTwist: 40 } }));
    expect(d.multiplier).toBe(1);
  });
  it('rhythm scores gates passed on the correct side', () => {
    const d = new RhythmDrill(new PisteSpline([{ x: 0, z: 0 }, { x: 0, z: 400 }], 20));
    const [a, b] = d.gates;
    d.update(ctx({ s: a.s + 0.1, d: a.lateral + 1 }));
    expect(a.status).toBe('hit');
    d.update(ctx({ s: b.s + 0.1, d: -b.lateral }));
    expect(b.status).toBe('missed');
  });
});

describe('telemetry', () => {
  it('separates sides, counts incidents once and measures vertical', () => {
    const r = new TelemetryRecorder();
    const f = neutralFrame();
    const step = (n: number, s: Partial<typeof base>, c = f, waist = false) => { for (let i = 0; i < n; i++) r.record({ ...base, ...s }, c, [], waist, 0.1); };
    step(20, { ...carving, y: 100 });
    step(20, { ...carving, turnSide: -1, edgeAngle: -30, slip: 9, pureCarve: false, y: 60 }, { ...f, shoulderTwist: 30 }, true);
    const out = r.report('x', 'free', true, null);
    expect(out.toe.pureTime / out.toe.time).toBe(1);
    expect(out.heel.pureTime).toBe(0);
    expect(out.toe.maxEdge).toBe(45);
    expect(out.heel.maxEdge).toBe(30);
    expect(out.counterRotations).toBe(1);
    expect(out.waistBreaks).toBe(1);
    expect(out.verticalDrop).toBe(40);
    expect(out.streakSeconds).toBeCloseTo(2);
    const tips = coachingTips(out);
    expect(tips).toHaveLength(3);
    expect(tips.join(' ')).toMatch(/waist/);
  });
});
