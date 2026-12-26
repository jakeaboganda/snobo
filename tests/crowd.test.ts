import { describe, expect, it } from 'vitest';
import { COURSES } from '../src/terrain/courses.ts';
import { Mountain } from '../src/terrain/Mountain.ts';
import { relief, type Relief, type SlopeCondition } from '../src/terrain/micro.ts';
import { BLIND, DENSITY, HIDDEN, SHOULDER, SPACING, Traffic, type Subject } from '../src/traffic/Traffic.ts';
import type { RiderKind } from '../src/traffic/riders.ts';

/** Minutes of traffic at a time; kept apart from traffic.test.ts so the two run side by side. */
const DT = 1 / 120;
const m = Mountain.create(COURSES[0], null);
const hill = { spline: m.spline, from: 75, to: m.spline.length - 24, sample: m.sample.bind(m), relief: (_x: number, _z: number, _s: number, _d: number, out: Relief) => { out.h = out.crud = out.ice = 0; return out; } };
const roughHill = (kind: SlopeCondition) => ({ ...hill, relief: (x: number, z: number, s: number, d: number, out: Relief) => relief(kind, x, z, s, d, 24, 17, 1, out) });
const subject = (s: number, d = 0, vs = 0, onSnow = true): Subject => { const p = m.spline.at(s, d); return { s, d, x: p.x, z: p.z, vs, vd: 0, onSnow, vx: p.tx * vs, vz: p.tz * vs, tx: p.tx, tz: p.tz }; };
function crowd(seed = 3, at = subject(900)): Traffic { const t = new Traffic(hill); t.reset(seed, at); return t; }

describe('crowd over time', () => {
  it('keeps everyone on the groomed run for five minutes, without bunching up', () => {
    const t = crowd();
    let s = 500;
    let overlaps = 0;
    let checks = 0;
    const bad: string[] = [];
    const fastest: Partial<Record<RiderKind, number>> = {};
    for (let i = 0; i < 120 * 300; i++) {
      s = Math.min(1900, s + 5 * DT);
      t.step(DT, subject(s, 0, 5));
      if (i % 30) continue;
      for (const a of t.agents) {
        // Plain comparisons: a million calls of `expect` would take longer than the ride.
        if (!Number.isFinite(a.x + a.z + a.rel + a.speed)) bad.push(`${a.id} is nowhere`);
        if (!(Math.abs(a.d) <= m.spline.widthAt(a.s))) bad.push(`${a.id} left the run`);
        if (/trees|powder/.test(m.getSurfaceAt(a.x, a.z))) bad.push(`${a.id} is in the woods`);
        fastest[a.kind] = Math.max(fastest[a.kind] ?? 0, a.speed);
        for (const b of t.agents) {
          if (b.id <= a.id || (a.kind === 'sitter' && b.kind === 'sitter') || a.s > hill.to - 40) continue;
          checks++;
          if (Math.abs(a.x - b.x) < 0.7 && Math.hypot(a.x - b.x, a.z - b.z) < 0.7) overlaps++;
        }
      }
    }
    expect(bad).toEqual([]);
    expect(overlaps / (checks / t.agents.length)).toBeLessThan(0.02);
    expect(fastest.expert).toBeGreaterThan(10);
    expect(fastest.expert).toBeLessThan(18);
    expect(fastest.novice).toBeLessThan(5);
    expect(fastest.sitter).toBe(0);
  }, 20000);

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
        if (a.act === 'rest' && a.until < 1e8) stops.set(a.id, (stops.get(a.id) ?? 0) + DT);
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
      const out = { falls: { low: 0, high: 0 }, speed: { low: 0, high: 0 }, air: 0, dip: { low: 0, high: 0 } };
      // One crowd falls too seldom to tell the slopes apart for certain.
      for (const seed of [4, 5, 6]) {
      const t = new Traffic(roughHill(kind), 120);
      t.reset(seed, subject(900));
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
  }, 30_000);

  it('never lines riders up across the run like a wall', () => {
    const t = crowd(4, subject(hill.from));
    let walls = 0;
    let checks = 0;
    for (let i = 0; i < 120 * 240; i++) {
      t.step(DT, subject(hill.from));
      if (i % 120) continue;
      for (let s = hill.from; s < hill.to - 40; s += 4) { checks++; if (t.agents.filter((a) => a.s >= s && a.s < s + 4).length >= 4) walls++; }
    }
    expect(walls / checks).toBeLessThan(0.002);
  });

  it('brings people back at the top or far below, never beside the player', () => {
    const t = crowd(5, subject(700));
    const was = t.agents.map((a) => a.s);
    let back = 0;
    for (let i = 0; i < 120 * 200; i++) {
      t.step(DT, subject(700));
      t.agents.forEach((a, k) => {
        if (Math.abs(a.s - was[k]) > 5) { back++; expect(a.s < 700 - HIDDEN.up + 1 || a.s > 700 + HIDDEN.down - 1).toBe(true); }
        was[k] = a.s;
      });
    }
    expect(back).toBeGreaterThan(10);
  });

  it('spreads people over the whole run with 8 to 12 m between them', () => {
    for (const [name, count] of Object.entries(DENSITY)) for (const seed of [1, 2, 3]) {
      const t = new Traffic(hill, count);
      t.reset(seed, subject(hill.from));
      let nearest = 99;
      const quarters = [0, 0, 0, 0];
      for (const a of t.agents) {
        quarters[Math.min(3, Math.floor(((a.s - hill.from) / (hill.to - 30 - hill.from)) * 4))]++;
        for (const o of t.agents) if (o.id < a.id) nearest = Math.min(nearest, Math.hypot(a.s - o.s, a.d - o.d));
      }
      expect(nearest, name).toBeGreaterThanOrEqual(SPACING.least);
      for (const n of quarters) expect(n / count, name).toBeGreaterThan(0.15);
    }
  });

  it('seats people only at the edges, never just below a blind roller', () => {
    const bumpy = { ...hill, sample: (x: number, z: number, out: { h: number; hx: number; hz: number }) => { const q = m.spline.nearest(x, z, { s: 0, d: 0, tx: 0, tz: 0 }); out.h = -q.s * 0.25 + 4 * Math.sin(q.s / 20); out.hx = out.hz = 0; return out; } };
    const t = new Traffic(bumpy, DENSITY.benchmark);
    expect(t.crests.length).toBeGreaterThan(5);
    let seen = 0;
    for (let seed = 0; seed < 20; seed++) {
      t.reset(seed, subject(900));
      for (const a of t.agents) if (a.kind === 'sitter') {
        seen++;
        expect(Math.abs(a.d)).toBeGreaterThanOrEqual(SHOULDER * m.spline.widthAt(a.s));
        expect(t.crests.some((c) => a.s > c && a.s < c + BLIND)).toBe(false);
      }
    }
    expect(seen).toBe(20 * 20);
  });
});
