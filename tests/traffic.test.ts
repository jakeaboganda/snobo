import { describe, expect, it } from 'vitest';
import { neutralFrame } from '../src/input/types.ts';
import { CollisionResolver, HARD_IMPACT, impact, PLAYER_MASS } from '../src/physics/CollisionResolver.ts';
import { SnowField } from '../src/snow/SnowField.ts';
import { COURSES } from '../src/terrain/courses.ts';
import { Mountain } from '../src/terrain/Mountain.ts';
import { bySkill, BY_SKILL, skillAt, type Agent, type RiderKind } from '../src/traffic/riders.ts';
import { relief, type Relief, type SlopeCondition } from '../src/terrain/micro.ts';
import { STREAM, Traffic, type Subject } from '../src/traffic/Traffic.ts';
import { rider, run } from './helpers.ts';

const DT = 1 / 120;
const m = Mountain.create(COURSES[0], null);
const hill = { spline: m.spline, from: 75, to: m.spline.length - 24, sample: m.sample.bind(m), relief: (_x: number, _z: number, _s: number, _d: number, out: Relief) => { out.h = out.crud = out.ice = 0; return out; } };
const roughHill = (kind: SlopeCondition) => ({ ...hill, relief: (x: number, z: number, s: number, d: number, out: Relief) => relief(kind, x, z, s, d, 24, 17, 1, out) });
const subject = (s: number, d = 0, vs = 0, onSnow = true): Subject => { const p = m.spline.at(s, d); return { s, d, x: p.x, z: p.z, vs, vd: 0, onSnow }; };
function crowd(seed = 3, at = subject(900)): Traffic { const t = new Traffic(hill); t.reset(seed, at); return t; }
/** Keep one rider and put them somewhere exact. */
function alone(kind: RiderKind, set: Partial<Agent>, more: [RiderKind, Partial<Agent>][] = []): { t: Traffic; a: Agent[] } {
  const t = crowd();
  const a = [[kind, set] as const, ...more].map(([k, v]) => {
    const g = t.agents.find((o) => o.kind === k)!;
    t.agents.splice(t.agents.indexOf(g), 1);
    return Object.assign(g, v);
  });
  t.agents.splice(0, t.agents.length, ...a);
  t.step(0, subject(870, 20, 0, false));
  return { t, a };
}

describe('traffic', () => {
  it('fills the hill with 25 to 45 riders of every skill, better ones on steeper runs', () => {
    for (const w of [10, 17, 19, 24, 28, 60]) { const n = Traffic.sizeFor(w); expect(n).toBeGreaterThanOrEqual(25); expect(n).toBeLessThanOrEqual(45); }
    const t = crowd();
    for (const k of ['novice', 'developing', 'intermediate', 'advanced', 'expert', 'sitter'] as RiderKind[]) expect(t.agents.filter((a) => a.kind === k).length, k).toBeGreaterThan(0);
    const share = (pitch: number) => Array.from({ length: 100 }, (_, i) => skillAt((i + 0.5) / 100, pitch)).filter((v) => v > 0.88).length;
    expect(share(26)).toBeGreaterThan(share(12) + 4);
    expect(bySkill(BY_SKILL.speed, 0)).toBe(1.9);
    expect(bySkill(BY_SKILL.speed, 1)).toBe(14.5);
  });

  it('keeps everyone on the groomed run and near the player for five minutes, without bunching up', () => {
    const t = crowd();
    let s = 500;
    let overlaps = 0;
    let checks = 0;
    const fastest: Partial<Record<RiderKind, number>> = {};
    for (let i = 0; i < 120 * 300; i++) {
      s = Math.min(1900, s + 5 * DT);
      t.step(DT, subject(s, 0, 5));
      if (i % 30) continue;
      for (const a of t.agents) {
        expect(Number.isFinite(a.x + a.z + a.rel + a.speed)).toBe(true);
        expect(Math.abs(a.d)).toBeLessThanOrEqual(m.spline.widthAt(a.s));
        expect(m.getSurfaceAt(a.x, a.z)).not.toMatch(/trees|powder/);
        expect(a.s - s).toBeLessThan(STREAM.down + 20);
        fastest[a.kind] = Math.max(fastest[a.kind] ?? 0, a.speed);
        for (const b of t.agents) {
          if (b.id <= a.id || (a.kind === 'sitter' && b.kind === 'sitter') || a.s > hill.to - 40) continue;
          checks++;
          if (Math.hypot(a.x - b.x, a.z - b.z) < 0.7) overlaps++;
        }
      }
    }
    expect(overlaps / (checks / t.agents.length)).toBeLessThan(0.02);
    expect(fastest.expert).toBeGreaterThan(10);
    expect(fastest.expert).toBeLessThan(18);
    expect(fastest.novice).toBeLessThan(5);
    expect(fastest.sitter).toBe(0);
  });

  it('moves in recognisably different ways', () => {
    const t = crowd();
    const turns = new Map<number, number>();
    const stops = new Map<number, number>();
    const slip = new Map<number, number>();
    const side = new Map(t.agents.map((a) => [a.id, a.side]));
    for (let i = 0; i < 120 * 60; i++) {
      t.step(DT, subject(900));
      for (const a of t.agents) {
        if (a.side !== side.get(a.id)) { side.set(a.id, a.side); turns.set(a.id, (turns.get(a.id) ?? 0) + 1); }
        if (a.act === 'rest') stops.set(a.id, (stops.get(a.id) ?? 0) + DT);
        slip.set(a.id, (slip.get(a.id) ?? 0) + a.slip / 7200);
      }
    }
    const mean = (k: RiderKind, map: Map<number, number>) => { const g = t.agents.filter((a) => a.kind === k); return g.reduce((n, a) => n + (map.get(a.id) ?? 0), 0) / g.length; };
    expect(mean('novice', stops) + mean('developing', stops)).toBeGreaterThan(3);
    expect(mean('expert', stops)).toBeLessThan(3);
    expect(mean('intermediate', turns)).toBeGreaterThan(12);
    expect(mean('novice', slip)).toBeGreaterThan(10);
    expect(mean('novice', slip)).toBeGreaterThan(2 * mean('expert', slip));
    expect(mean('expert', slip)).toBeLessThan(8);
  });

  it('throws the unsure about on rough snow and lets good riders ride through it', () => {
    const go = (kind: SlopeCondition) => {
      const t = new Traffic(roughHill(kind), 120);
      t.reset(4, subject(900));
      const out = { falls: { low: 0, high: 0 }, speed: { low: 0, high: 0 }, air: 0, dip: { low: 0, high: 0 } };
      const act = new Map<number, string>();
      for (let i = 0; i < 120 * 60; i++) {
        t.step(DT, subject(900, 40, 0, false));
        for (const a of t.agents) {
          const who = a.skill < 0.45 ? 'low' : a.skill > 0.7 ? 'high' : null;
          if (!who || a.kind === 'sitter') continue;
          if (a.act === 'tumble' && act.get(a.id) !== 'tumble') out.falls[who]++;
          act.set(a.id, a.act);
          if (a.act === 'ride') out.speed[who] += a.speed;
          if (a.lift > 0) out.air++;
        }
      }
      return out;
    };
    const smooth = go('fresh');
    const chop = go('chop');
    expect(chop.falls.low).toBeGreaterThan(2 * smooth.falls.low);
    expect(chop.falls.low).toBeGreaterThan(5 * Math.max(1, chop.falls.high));
    expect(chop.speed.low).toBeLessThan(smooth.speed.low * 0.97);
    expect(smooth.air).toBe(0);
    expect(chop.air).toBeGreaterThan(100);
  });

  it('gives the same crowd for the same seed and a different one otherwise', () => {
    const go = (seed: number) => { const t = crowd(seed); for (let i = 0; i < 3000; i++) t.step(DT, subject(900 + i * 0.05, 0, 6)); return JSON.stringify(t.save()); };
    expect(go(5)).toBe(go(5));
    expect(go(5)).not.toBe(go(6));
  });

  it('makes the uphill rider wait 200 to 350 ms, then give way', () => {
    const { t, a: [fast, slow] } = alone('expert', { s: 900, d: 0, rel: 0, side: 1, speed: 13, hold: 0 }, [['sitter', { s: 919, d: 6 }]]);
    expect(fast.react).toBeGreaterThanOrEqual(0.2);
    expect(fast.react).toBeLessThanOrEqual(0.35);
    let near = 99;
    let sighted = 0;
    let first = 0;
    for (let i = 0; i < 360; i++) {
      t.step(DT, subject(870, 20, 0, false));
      if (first) { /* already reacting */ } else if (!fast.seen) sighted = 0;
      else if (!sighted) sighted = i * DT;
      if (fast.avoid && !first) first = i * DT;
      near = Math.min(near, Math.hypot(fast.x - slow.x, fast.z - slow.z));
    }
    expect(first - sighted).toBeGreaterThan(0.19);
    expect(first - sighted).toBeLessThan(0.41);
    expect(near).toBeGreaterThan(1.2);
    expect(slow.seen).toBe(0);
  });

  it('never looks uphill', () => {
    const { t, a: [slow] } = alone('intermediate', { s: 930, d: 0, rel: 0, speed: 7 });
    for (let i = 0; i < 100; i++) t.step(DT, subject(slow.s - 5, slow.d, 12));
    expect(slow.avoid).toBeNull();
    expect(slow.seen).toBe(0);
  });

  it('stands every rider on the snow with a pose that fits their skill', () => {
    const t = new Traffic(roughHill('mogul'), 200);
    t.reset(4, subject(900));
    const twist = { low: 0, high: 0 };
    for (let i = 0; i < 1200; i++) {
      t.step(DT, subject(900, 40, 0, false));
      if (i % 40) continue;
      t.strike();
      for (const { pose: p, ...a } of t.agents) {
        const ground = roughHill('mogul').relief(a.x, a.z, a.s, a.d, { h: 0, crud: 0, ice: 0 }).h + m.sample(a.x, a.z, { h: 0, hx: 0, hz: 0 }).h;
        expect(p.y).toBeCloseTo(ground + a.lift, 9);
        for (const v of Object.values(p)) expect(Number.isFinite(v)).toBe(true);
        expect(p.knee).toBeGreaterThanOrEqual(0);
        expect(p.knee).toBeLessThanOrEqual(1);
        if (a.act === 'ride' && a.skill > 0.88) twist.high = Math.max(twist.high, p.twist * a.board);
        if (a.act === 'ride' && a.kind === 'developing') twist.low = Math.min(twist.low, p.twist * a.side);
      }
    }
    // Experts turn their shoulders back to the fall line; the unsure throw them against the turn.
    expect(twist.high).toBeLessThanOrEqual(0);
    expect(twist.low).toBeLessThan(-0.3);
  });

  it('gives way to the player when the player is below', () => {
    let near = 99;
    const { t, a: [fast] } = alone('expert', { s: 900, d: 0, rel: 0, side: 1, speed: 13, hold: 0 });
    for (let i = 0; i < 360; i++) { const p = subject(926 + i * 0.02, 0.4, 2.4); t.step(DT, p); near = Math.min(near, Math.hypot(fast.x - p.x, fast.z - p.z)); }
    expect(near).toBeGreaterThan(1.2);
  });

  it('cuts tracks into the snow the player rides, thin for experts and wide for novices', () => {
    const cells = (kind: RiderKind, set: Partial<Agent>) => {
      const field = new SnowField();
      const { t, a: [g] } = alone(kind, set);
      field.follow(g.x, g.z);
      const from = g.s;
      for (let i = 0; i < 150; i++) { t.step(DT, subject(g.s - 60, 0, 0, false)); t.mark(field); }
      let n = 0;
      for (let k = 2; k < field.data.length; k += 4) if (field.data[k] > 0.001) n++;
      return { n: n / Math.max(1, Math.hypot(g.s - from, 1)), rects: field.takeDirty().length };
    };
    const carve = cells('expert', { ski: false, s: 900, d: 0, rel: 0.3, side: 1, speed: 12, hold: 0, slip: 0, target: 14 });
    const slide = cells('novice', { ski: false, s: 900, d: 0, speed: 2.5, t: 0, until: 9 });
    expect(carve.n).toBeGreaterThan(10);
    expect(slide.n).toBeGreaterThan(carve.n);
    expect(carve.rects).toBeLessThan(12);
  });

  it('puts some sitters below blind rollers when the hill has any', () => {
    const bumpy = { ...hill, sample: (x: number, z: number, out: { h: number; hx: number; hz: number }) => { const q = m.spline.nearest(x, z, { s: 0, d: 0, tx: 0, tz: 0 }); out.h = -q.s * 0.25 + 4 * Math.sin(q.s / 20); out.hx = out.hz = 0; return out; } };
    const t = new Traffic(bumpy);
    expect(t.crests.length).toBeGreaterThan(5);
    let hidden = 0;
    for (let seed = 0; seed < 40; seed++) {
      t.reset(seed, subject(900));
      for (const a of t.agents) if (a.kind === 'sitter' && t.crests.some((c) => a.s > c + 5 && a.s < c + 14) && Math.abs(a.d) < m.spline.halfWidth - 5) hidden++;
    }
    expect(hidden).toBeGreaterThan(8);
  });
});

describe('collisions', () => {
  it('conserves momentum and splits glancing from hard at 4.5 m/s', () => {
    const a = { x: 0, z: 0, vx: 3, vz: 1, mass: PLAYER_MASS };
    const b = { x: 0.6, z: 0.3, vx: -1, vz: 0, mass: 60 };
    const hit = impact(a, b);
    expect(a.mass * hit.a[0] + b.mass * hit.b[0]).toBeCloseTo(0, 9);
    expect(a.mass * hit.a[1] + b.mass * hit.b[1]).toBeCloseTo(0, 9);
    expect(hit.a[0]).toBeLessThan(0);
    expect(hit.tier).toBe(1);
    expect(impact({ ...a, vx: 6 }, b).tier).toBe(2);
    expect(HARD_IMPACT).toBe(4.5);
  });

  const carving = (over: object) => { const p = rider(14, 8.5); run(p, 1.2, { edgeAngleTarget: 42, ...over }); expect(p.state.fall).toBeNull(); return p; };
  it('lets a low, balanced rider absorb a knock that takes down a stiff one', () => {
    const low = carving({ kneeFlex: 0.85, bank: -4 });
    const stiff = carving({ kneeFlex: 0, bank: 10 });
    expect(low.bump(1.1, 0.4, 'bump')).toBe('absorbed');
    expect(low.state.fall).toBeNull();
    expect(['washout', 'fall']).toContain(stiff.bump(1.1, 0.4, 'bump'));
    run(low, 1.5, { edgeAngleTarget: 42, kneeFlex: 0.85, bank: -4 });
    expect(low.state.fall).toBeNull();
    run(stiff, 0.3, { edgeAngleTarget: 42, kneeFlex: 0, bank: 10 });
    expect(stiff.state.fall !== null || stiff.state.slip > 5).toBe(true);
  });

  const meet = (speed: number, kind: RiderKind = 'intermediate', offset = 0.2, set: Partial<Agent> = {}) => {
    const { t, a: [g] } = alone(kind, { s: 900, d: 0, rel: 0, speed: 0, ...set });
    const p = rider(10, speed);
    p.state.x = g.x - g.tx * 4 - g.tz * offset; p.state.z = g.z - g.tz * 4 + g.tx * offset;
    const c = new CollisionResolver();
    const seen: string[] = [];
    let cause = '';
    for (let i = 0; i < 240; i++) {
      if (!p.state.fall) { p.state.vx = g.tx * speed; p.state.vz = g.tz * speed; p.state.speed = speed; p.state.x += p.state.vx * DT; p.state.z += p.state.vz * DT; } else p.step(neutralFrame());
      const q = t.project(p.state.x, p.state.z);
      c.step(p, t, { s: q.s, d: q.d, x: p.state.x, z: p.state.z, vs: speed, vd: 0, onSnow: true });
      for (const e of c.meetings) { seen.push(e.type); if ('cause' in e) cause = e.cause; }
    }
    return { seen, cause, p, g, t };
  };
  it('throws both riders down in a hard collision and blames the uphill one', () => {
    const r = meet(9);
    expect(r.seen).toEqual(['crash']);
    expect(r.cause).toBe('uphill');
    expect(r.p.state.fall?.kind).toBe('crash');
    expect(r.g.act).toBe('tumble');
    // The other rider slides, sits up, stands, dusts off and rides on.
    const acts = new Set<string>();
    for (let i = 0; i < 120 * 17; i++) { r.t.step(DT, subject(880, 20, 0, false)); acts.add(r.g.act); }
    expect([...acts]).toEqual(['tumble', 'sit', 'rise', 'dust', 'ride']);
    expect(r.g.speed).toBeGreaterThan(1);
  });
  it('names a clipped trail sitter', () => { expect(meet(9, 'sitter', 0.2, { act: 'parked' }).cause).toBe('sitter'); });
  it('counts one close call within 1.2 m, and a clean pass with more room', () => {
    const near = meet(9, 'intermediate', 1);
    expect(near.seen).toEqual(['close']);
    expect(near.g.startle).toBeGreaterThan(0);
    expect(meet(9, 'intermediate', 3).seen).toEqual(['pass']);
  });
});
