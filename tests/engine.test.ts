import { describe, expect, it } from 'vitest';
import { WasmSim } from '../src/engine/WasmSim.ts';
import { neutralFrame } from '../src/input/types.ts';
import { boardParams } from '../src/physics/boards.ts';
import { ReplayLog } from '../src/physics/ReplayLog.ts';
import { SNOW_CELLS } from '../src/snow/SnowField.ts';
import { COURSES } from '../src/terrain/courses.ts';
import { coreFor, hasModule, mountainOf } from './engines.ts';
import { clumsy, dice, start } from './parity.ts';

describe.skipIf(!hasModule)('the Blood engine', () => {
  it.each(COURSES.map((c) => [c.id]))('has the same ground as TypeScript on %s', (id) => {
    const m = mountainOf(id);
    const core = coreFor(m);
    const rnd = dice(3);
    for (let i = 0; i < 4000; i++) {
      const x = m.field.minX - 20 + rnd() * (m.field.maxX - m.field.minX + 40);
      const z = m.field.minZ - 20 + rnd() * (m.field.maxZ - m.field.minZ + 40);
      const b = core.ground(x, z);
      expect({ h: b.h, hx: b.hx, hz: b.hz }).toEqual(m.sample(x, z, { h: 0, hx: 0, hz: 0 }));
      expect(b.surface).toBe(m.getSurfaceAt(x, z));
    }
  });

  it('replays a run, scrubs through it, and returns to the live resort, all to the last bit', () => {
    const m = mountainOf('champion-a');
    const core = coreFor(m);
    const sim = new WasmSim(m, boardParams('carve', 'regular'), core, { flow: 'loop', traffic: true, seed: 9, begin: 'top', riders: 80, slope: 'mogul' });
    const next = clumsy(m, sim, 9);
    const at = start(sim, m);
    // The log of a second lap starts in the middle of the tape.
    for (let i = 0; i < 700; i++) { sim.sync(); sim.step(next()); sim.clear(); }
    const log = new ReplayLog(at, sim.board, sim.mark());
    const seen: string[] = [];
    const picture = () => { sim.sync(); return JSON.stringify([sim.state, sim.q, sim.traffic!.agents.map((a) => [a.x, a.z, a.act, a.lean])]); };
    for (let i = 0; i < 4000; i++) { sim.sync(); const c = next(); sim.step(c); log.record(c, sim.state); seen.push(picture()); sim.clear(); }
    const live = picture();
    const snow = core.data.slice();
    const aside = sim.save();
    for (let i = 0; i < 50; i++) { sim.step(neutralFrame()); sim.clear(); }
    sim.restore(aside);

    const p = sim.open(log);
    expect(p.tick).toBe(0);
    for (const to of [10, 3999, 25, 2100, 2099, 1300, 4000]) {
      let steps = 0;
      expect(p.seek(to, () => { steps++; sim.clear(); }, () => {})).toBe(true);
      expect(p.tick).toBe(to);
      expect(steps).toBeLessThanOrEqual(1200);
      expect(picture()).toBe(seen[to - 1]);
    }
    expect(p.done).toBe(true);
    p.seek(500, () => sim.clear(), () => {});
    sim.restore(aside);
    expect(picture()).toBe(live);
    expect(core.data.every((v, i) => v === snow[i])).toBe(true);
  }, 30_000);

  it('reports every changed cell of snow, and no memory grows while riding', () => {
    const m = mountainOf('joshi-hotel-main');
    const core = coreFor(m);
    const sim = new WasmSim(m, boardParams('carve', 'regular'), core, { flow: 'quick', traffic: true, seed: 2, riders: 250, slope: 'chop' });
    start(sim, m);
    const next = clumsy(m, sim, 4);
    const shown = new Float32Array(core.data.length);
    for (let f = 0; f < 900; f++) {
      for (let i = 0; i < 2; i++) { sim.sync(); sim.step(next()); sim.clear(); }
      const rects = core.takeDirty();
      expect(rects.length).toBeLessThan(60);
      for (const r of rects) for (let z = r.z0; z < r.z1; z++) { const o = (z * SNOW_CELLS + r.x0) * 4; shown.set(core.data.subarray(o, o + (r.x1 - r.x0) * 4), o); }
    }
    expect(shown.every((v, i) => v === core.data[i])).toBe(true);
    expect(core.bytes).toBeLessThan(64e6);
  }, 30_000);
});
