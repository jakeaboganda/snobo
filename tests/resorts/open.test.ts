import { describe, expect, it } from 'vitest';
import { neutralFrame } from '../../src/input/types.ts';
import { DEFAULT_BOARD } from '../../src/physics/boards.ts';
import { ResortSim, type SimOptions } from '../../src/resort/ResortSim.ts';
import type { Mountain } from '../../src/terrain/Mountain.ts';
import { DemoRider } from '../../src/drills/DemoRider.ts';
import { BUBBLE } from '../../src/traffic/Traffic.ts';
import { hasModule } from '../engines.ts';
import { compare } from '../parity.ts';
import { openResort } from './open.ts';

const kanko = await openResort('akakura-kanko');
const happo = await openResort('happo-one');
const run = (m: Mountain, options: Partial<SimOptions>) => new ResortSim(m, { ...DEFAULT_BOARD }, null, { flow: 'loop', traffic: true, seed: 3, riders: 90, slope: 'chop', ...options });

describe.skipIf(!hasModule || !kanko || !happo)('Blood and TypeScript on a whole mountain, bit for bit', () => {
  const longest = (m: Mountain) => [...m.network!.pieces].sort((a, b) => b.s1 - a.s1 - (a.s1 - a.s0) + a.s0 - b.s0)[0];
  it('lifts, arrivals and traffic', () => {
    const { phases } = compare(kanko!, 'loop', 7, 60, 100, 'chop', { lift: 1 });
    expect(phases.has('LIFT_RIDE')).toBe(true);
  }, 90_000);
  it('riding across junctions in a crowd', () => {
    const { runs } = compare(happo!, 'loop', 4, 120, 70, 'storm', { begin: 'top', start: longest(happo!).s0 + 5 });
    expect(runs.size).toBeGreaterThan(1);
  }, 90_000);
  it('fresh snow, where mogul fields still have moguls', () => {
    const p = happo!.network!.pieces.find((q) => q.snow === 1) ?? longest(happo!);
    compare(happo!, 'loop', 5, 60, 30, 'fresh', { begin: 'top', start: p.s0 + 40 });
  }, 90_000);
});

describe.skipIf(!happo)('an open mountain', () => {
  const m = happo!;

  it('starts everybody near the player, on runs that suit them', () => {
    const sim = run(m, { riders: 250, begin: 'top', start: m.network!.pieces[0].s0 + 200 });
    sim.reset(0, 0, 0, 0);
    const near = sim.traffic!.agents.filter((a) => Math.hypot(a.x - sim.player.x, a.z - sim.player.z) <= BUBBLE.fill + 60);
    expect(near.length).toBeGreaterThan(245);
    const { network } = m;
    const level = (test: (skill: number) => boolean) => {
      const l = sim.traffic!.agents.filter((a) => test(a.skill) && a.kind !== 'sitter').map((a) => network!.pieceAt(a.s).level);
      return l.reduce((a, b) => a + b, 0) / l.length;
    };
    expect(level((s) => s > 0.7)).toBeGreaterThan(level((s) => s < 0.35));
    for (const a of sim.traffic!.agents) expect(Math.abs(a.d)).toBeLessThanOrEqual(network!.widthAt(a.s));
  });

  it('keeps the crowd around a player who moves across the mountain, out of sight when it can', () => {
    const sim = run(m, { riders: 120, begin: 'top', start: m.network!.pieces[0].s0 + 5 });
    sim.reset(0, 0, 0, 0);
    const bot = new DemoRider(m.spline, 58, 1, sim.traffic!.agents);
    let appeared = Infinity;
    const was = sim.traffic!.agents.map((a) => [a.x, a.z]);
    for (let i = 0; i < 120 * 60; i++) {
      sim.step({ ...bot.update(sim.state, 1 / 120) });
      sim.traffic!.agents.forEach((a, k) => {
        if (Math.hypot(a.x - was[k][0], a.z - was[k][1]) > 20) appeared = Math.min(appeared, Math.hypot(a.x - sim.player.x, a.z - sim.player.z));
        was[k][0] = a.x; was[k][1] = a.z;
      });
      sim.clear();
    }
    const far = sim.traffic!.agents.filter((a) => Math.hypot(a.x - sim.player.x, a.z - sim.player.z) > BUBBLE.leave + 20);
    expect(far.length).toBeLessThan(6);
    expect(appeared).toBeGreaterThan(140);
  }, 60_000);

  it('lets a rider take any lift whose foot they come to', () => {
    m.route.forEach((l, i) => {
      const sim = run(m, { traffic: false, begin: 'top', start: 1 });
      sim.reset(0, 0, 0, 0);
      const p = l.base.at(-10, 6.5);
      sim.loop!.data.t = 9;
      sim.physics.reset(p.x + 3, p.z, 0, 0);
      sim.step(neutralFrame());
      expect(sim.loop!.data.phase, l.lift.name).toBe('BASE_CORRAL_SKATE');
      expect(Math.hypot(sim.loop!.line.base.x - l.base.x, sim.loop!.line.base.z - l.base.z), `${i}`).toBeLessThan(60);
    });
  });

  it('sets everybody off a lift on a run or the next lift', () => {
    m.exits.forEach((e, i) => {
      if (e.next >= 0) { expect(e.next).not.toBe(i); return; }
      const at = m.spline.at(e.s);
      const { top } = m.route[i];
      expect(Math.hypot(at.x - top.x, at.z - top.z)).toBeLessThan(230);
    });
  });
});
