import { expect } from 'vitest';
import { DemoRider } from '../src/drills/DemoRider.ts';
import type { SimEngine } from '../src/engine/SimEngine.ts';
import { EXTRA_KEYS, STATE_KEYS } from '../src/engine/layout.ts';
import { WasmSim } from '../src/engine/WasmSim.ts';
import { type RiderControlFrame } from '../src/input/types.ts';
import { PRESETS } from '../src/board/config.ts';
import { boardOf } from '../src/board/physics.ts';
import { PHYSICS_DT } from '../src/physics/CarvingPhysics.ts';
import { ResortSim, type SimOptions } from '../src/resort/ResortSim.ts';
import { SnowField } from '../src/snow/SnowField.ts';
import type { SlopeCondition } from '../src/terrain/micro.ts';
import type { Mountain } from '../src/terrain/Mountain.ts';
import { coreFor, mountainOf } from './engines.ts';

const RIDER = ['s', 'd', 'rel', 'board', 'speed', 'lean', 'slip', 'pole', 'startle', 'x', 'z', 't', 'hue', 'skill', 'crud', 'ice', 'lift', 'stance'] as const;

export function dice(seed: number): () => number {
  let r = seed;
  return () => { r = (r * 1103515245 + 12345) & 0x7fffffff; return r / 0x7fffffff; };
}

/** A capable rider who loses the plot every few seconds, so that falls, skids and crashes are covered too. */
export function clumsy(m: Mountain, sim: SimEngine, seed: number): () => RiderControlFrame {
  const bot = new DemoRider(m.spline, 58, seed % 2 ? -1 : 1, sim.traffic?.agents);
  const rnd = dice(seed);
  let wild: Partial<RiderControlFrame> | null = null;
  let left = 0;
  return () => {
    const c = { ...bot.update(sim.state, PHYSICS_DT), skip: sim.loop?.data.phase === 'LIFT_RIDE' && sim.loop.data.t > 15 };
    if (left-- <= 0) {
      left = 20 + rnd() * 200;
      wild = rnd() < 0.4 ? {
        edgeAngleTarget: rnd() * 144 - 72, foreAftWeight: rnd() * 2 - 1, shoulderTwist: rnd() < 0.4 ? rnd() * 80 - 40 : 0, kneeFlex: rnd(), verticalVelocity: rnd() < 0.3 ? rnd() * 4 - 2 : 0,
        hipAngulation: rnd(), balance: rnd() < 0.1 ? rnd() * 2.6 - 1.3 : 0, bank: rnd() * 40 - 12, look: rnd() * 80 - 40, inclination: rnd() < 0.2 ? rnd() * 60 : null, armSpread: rnd(), lostBalance: rnd() < 0.02 ? 'step' : null,
      } : null;
    }
    return wild ? { ...c, ...wild } : c;
  };
}

export function start(sim: SimEngine, m: Mountain): { x: number; z: number; yaw: number; speed: number } {
  const at = m.spline.at(m.runStart + 10);
  const s = { x: at.x, z: at.z, yaw: Math.atan2(at.tx, -at.tz), speed: 4 };
  sim.reset(s.x, s.z, s.yaw, s.speed);
  return s;
}

const happened = (s: SimEngine) => JSON.stringify([s.events, s.moments, s.meetings.map((m) => ({ ...m, x: 0, z: 0, speed: 0 })), s.state.failure, s.state.surface, s.state.binding, s.state.washing, s.state.fall && [s.state.fall.kind, s.state.fall.cause, s.state.fall.phase, s.state.fall.side], s.loop && [s.loop.data.phase, s.loop.data.grades, s.loop.data.leg, s.loop.data.runs, s.loop.data.chair, s.loop.mayLoad()]]);

/** Ride both engines side by side with the same input and compare every number, bit for bit. */
export function compare(id: string | Mountain, flow: SimOptions['flow'], seed: number, riders: number, seconds: number, slope: SlopeCondition, more: Partial<SimOptions> = {}): { ts: ResortSim; phases: Set<string>; legs: Set<number>; runs: Set<string> } {
  const m = typeof id === 'string' ? mountainOf(id) : id;
  const seen = { phases: new Set<string>(), legs: new Set<number>(), runs: new Set<string>() };
  const board = boardOf({ ...PRESETS[seed % PRESETS.length], stance: seed % 2 ? 'goofy' : 'regular', sidecutType: seed % 3 ? 'radial' : 'progressive' });
  const options: SimOptions = { flow, traffic: true, seed, begin: 'corral', riders, slope, ...more };
  const field = new SnowField();
  const core = coreFor(m);
  const ts = new ResortSim(m, board, field, options);
  const wasm = new WasmSim(m, board, core, options);
  start(ts, m);
  start(wasm, m);
  const next = clumsy(m, ts, seed);
  const same = (a: number | null, b: number | null, what: string, tick: number) => { if (a !== b && !Object.is(a, b)) expect(b, `${what} at tick ${tick}`).toBe(a); };
  for (let i = 0; i < seconds * 120; i++) {
    const c = next();
    ts.step(c);
    wasm.step(c);
    const a = happened(ts);
    if (ts.loop) { seen.phases.add(ts.loop.data.phase); seen.legs.add(ts.loop.data.leg); }
    if (m.network) seen.runs.add(m.network.pieceAt(ts.q.s).id);
    if (a !== happened(wasm)) expect(happened(wasm), `tick ${i}`).toBe(a);
    for (const k of [...STATE_KEYS, ...EXTRA_KEYS]) same(ts.state[k], wasm.state[k], k, i);
    if (i % 20 === 0) {
      ts.sync();
      wasm.sync();
      ts.traffic!.agents.forEach((r, n) => {
        const o = wasm.traffic!.agents[n];
        if (o.act !== r.act || o.kind !== r.kind || o.side !== r.side || o.ski !== r.ski) expect([o.act, o.kind, o.side, o.ski], `rider ${n} at tick ${i}`).toEqual([r.act, r.kind, r.side, r.ski]);
        for (const k of RIDER) same(r[k], o[k], `rider ${n} ${k}`, i);
        for (const k of Object.keys(r.pose) as (keyof typeof r.pose)[]) same(r.pose[k], o.pose[k], `rider ${n} pose ${k}`, i);
      });
    }
    ts.clear();
    wasm.clear();
  }
  let different = 0;
  for (let i = 0; i < field.data.length; i++) if (field.data[i] !== core.data[i]) different++;
  expect(different).toBe(0);
  return { ts, ...seen };
}
