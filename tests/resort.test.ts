import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DemoRider } from '../src/drills/DemoRider.ts';
import { neutralFrame, type RiderControlFrame } from '../src/input/types.ts';
import { DEFAULT_BOARD, PHYSICS_DT } from '../src/physics/CarvingPhysics.ts';
import { ReplayLog } from '../src/physics/ReplayLog.ts';
import { ReplayPlayer } from '../src/physics/ReplayPlayer.ts';
import { HANGER } from '../src/resort/LiftSystem.ts';
import type { Phase } from '../src/resort/ResortLoopState.ts';
import { ResortSim, type SimOptions } from '../src/resort/ResortSim.ts';
import { SnowField } from '../src/snow/SnowField.ts';
import { COURSES, type Course } from '../src/terrain/courses.ts';
import { gridFromBuffer } from '../src/terrain/load.ts';
import { Mountain } from '../src/terrain/Mountain.ts';

const cache = new Map<string, Mountain>();
/** Real terrain when it has been baked, otherwise the procedural stand-in. */
function mountain(course: Course): Mountain {
  let m = cache.get(course.id);
  if (!m) {
    const file = (ext: string) => new URL(`../public/terrain/${course.region}${ext}`, import.meta.url);
    if (existsSync(file('.f32'))) {
      const meta = JSON.parse(readFileSync(file('.meta.json'), 'utf8'));
      const raw = readFileSync(file('.f32'));
      m = Mountain.create(course, { meta, context: null, grid: gridFromBuffer(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer, meta) });
    } else m = Mountain.create(course, null);
    cache.set(course.id, m);
  }
  return m;
}
const champion = COURSES.find((c) => c.id === 'champion-a')!;

function open(course: Course, options: Partial<SimOptions> = {}, field: SnowField | null = null): ResortSim {
  const m = mountain(course);
  const sim = new ResortSim(m, { ...DEFAULT_BOARD }, field, { flow: 'loop', traffic: false, seed: 7, ...options });
  const at = m.spline.at(m.runStart + 10);
  sim.reset(at.x, at.z, Math.atan2(at.tx, -at.tz), 4);
  return sim;
}
/** Run until `done`, or fail after `max` seconds. */
function until(sim: ResortSim, control: (t: number) => RiderControlFrame, done: () => boolean, max = 60): number {
  let t = 0;
  while (!done() && t < max) { sim.step(control(t)); sim.clear(); t += PHYSICS_DT; }
  expect(done(), `still ${sim.loop?.data.phase} after ${max} s`).toBe(true);
  return t;
}
const phase = (sim: ResortSim, p: Phase) => () => sim.loop!.data.phase === p;
const still = () => ({ ...neutralFrame() });
/** Jump the chair forward and get to the moment the rider stands up. */
function toUnload(sim: ResortSim): void {
  const bot = new DemoRider(sim.mountain.spline);
  until(sim, () => ({ ...bot.update(sim.state, PHYSICS_DT), skip: phase(sim, 'LIFT_RIDE')() }), phase(sim, 'LIFT_UNLOAD_ONE_FOOT'));
}

describe.each(COURSES.map((c) => [c.id, c] as const))('lifts on %s', (_id, course) => {
  it('hang from the real towers clear of the snow, at seat height in the stations', () => {
    const m = mountain(course);
    expect(m.route.length).toBeGreaterThan(0);
    for (const l of m.route) {
      const g = { x: 0, y: 0, z: 0, tx: 0, ty: 0, tz: 0 };
      const seat = (s: number) => { l.gripAt(s, g); return g.y - HANGER - m.field.getHeightAt(g.x, g.z); };
      for (const s of [l.loadS, l.unloadS]) expect(Math.abs(seat(s) - 0.5)).toBeLessThan(0.2);
      for (let s = 0; s < l.length; s += 3) expect(seat(s)).toBeGreaterThan(0.2);
      let last = l.distanceAt(0);
      for (let t = 0.5; t < l.rideTime; t += 0.5) { const s = l.distanceAt(t); expect(s).toBeGreaterThan(last); last = s; }
      expect(l.distanceAt(l.rideTime)).toBeCloseTo(l.unloadS, 1);
      // The cable is one closed loop without jumps.
      l.gripAt(0, g);
      let p = { ...g };
      for (let s = 0.5; s <= l.loop + 0.5; s += 0.5) { l.gripAt(s, g); expect(Math.hypot(g.x - p.x, g.y - p.y, g.z - p.z)).toBeLessThan(0.75); p = { ...g }; }
    }
  });

  it('carries a rider through the whole loop and back into the corral', () => {
    const sim = open(course);
    const bot = new DemoRider(sim.mountain.spline);
    const seen: Phase[] = [];
    let falls = 0;
    let t = 0;
    let jump = 0;
    let before = { x: sim.state.x, z: sim.state.z };
    for (; t < 700 && sim.loop!.data.runs === 0; t += PHYSICS_DT) {
      const p = sim.loop!.data.phase;
      if (seen[seen.length - 1] !== p) seen.push(p);
      const c = { ...bot.update(sim.state, PHYSICS_DT), skip: p === 'LIFT_RIDE' };
      sim.step(c);
      if (sim.events.includes('fall')) falls++;
      const s = sim.state;
      if (![s.x, s.y, s.z, s.vx, s.yaw, s.air].every(Number.isFinite)) throw new Error(`Not a number in ${p}`);
      // Only the skip and the walk between two lifts may move the rider in one go.
      if (!sim.moments.includes('skip') && !sim.moments.includes('transfer')) jump = Math.max(jump, Math.hypot(s.x - before.x, s.z - before.z));
      before = { x: s.x, z: s.z };
      sim.clear();
    }
    const leg: Phase[] = ['BASE_CORRAL_SKATE', 'LIFT_LOAD', 'LIFT_RIDE', 'LIFT_UNLOAD_ONE_FOOT'];
    expect(seen).toEqual([...sim.mountain.route.flatMap(() => leg), 'STRAP_IN', 'RIDING']);
    expect(sim.loop!.data.runs).toBe(1);
    expect(falls).toBe(0);
    expect(jump).toBeLessThan(0.35);
    expect(sim.loop!.data.phase).toBe('BASE_CORRAL_SKATE');
  }, 60000);
});

describe('lift station', () => {
  it('waits behind the line for a passing chair and only boards from the red line', () => {
    const sim = open(champion);
    const push = (t: number) => ({ ...neutralFrame(), foreAftWeight: t % 0.9 < 0.3 ? 0.7 : 0 });
    // Without pushing, nobody gets anywhere.
    for (let i = 0; i < 1200; i++) sim.step(still());
    expect(sim.loop!.data.along).toBeLessThan(4);
    expect(sim.loop!.data.phase).toBe('BASE_CORRAL_SKATE');
    until(sim, push, phase(sim, 'LIFT_LOAD'));
    expect(sim.loop!.data.ticket).toBe(true);
    until(sim, still, () => sim.state.air > 3, 30);
    expect(sim.state.binding).toBe('seated');
  });

  it('swings the chair over the sheaves but keeps it under control', () => {
    const sim = open(champion);
    const bot = new DemoRider(sim.mountain.spline);
    until(sim, () => bot.update(sim.state, PHYSICS_DT), phase(sim, 'LIFT_RIDE'));
    let sheaves = 0;
    let most = 0;
    while (sim.loop!.data.phase === 'LIFT_RIDE') {
      sim.step(still());
      sheaves += sim.moments.filter((e) => e === 'sheave').length;
      most = Math.max(most, Math.abs(sim.loop!.data.swing.a));
      sim.clear();
    }
    expect(sheaves).toBe(sim.loop!.line.towers.length);
    expect(most).toBeGreaterThan(0.03);
    expect(most).toBeLessThan(0.4);
  });

  it('grades a flat exit as clean', () => {
    const sim = open(champion);
    toUnload(sim);
    until(sim, still, phase(sim, 'RIDING'));
    expect(sim.loop!.data.grades).toEqual(['clean']);
  });

  it.each([
    ['too much edge', { edgeAngleTarget: 60 }, 'one-foot'],
    ['a twisted back foot', { shoulderTwist: 40 }, 'stomp-pad'],
  ] as const)('goes down with %s, then recovers', (_n, input, cause) => {
    const sim = open(champion);
    toUnload(sim);
    until(sim, () => ({ ...neutralFrame(), ...input }), () => sim.state.fall !== null, 5);
    expect(sim.state.fall!.cause).toBe(cause);
    until(sim, still, phase(sim, 'RIDING'), 90);
    expect(sim.loop!.data.grades).toEqual(['stumble']);
  });

  it('lets a rider steer gently below the limit', () => {
    const sim = open(champion);
    toUnload(sim);
    const yaw = sim.state.yaw;
    for (let i = 0; i < 200; i++) sim.step({ ...neutralFrame(), edgeAngleTarget: 24 });
    expect(sim.state.fall).toBeNull();
    expect(sim.state.yaw - yaw).toBeGreaterThan(0.15);
  });
});

describe('replay of the full resort', () => {
  it('repeats lifts, traffic and collisions exactly, from the start and from a save point', () => {
    const field = new SnowField();
    const sim = open(champion, { traffic: true, seed: 42 }, field);
    const m = sim.mountain;
    const start = m.spline.at(m.runStart + 10);
    const log = new ReplayLog({ x: start.x, z: start.z, yaw: Math.atan2(start.tx, -start.tz), speed: 4 }, { ...sim.board });
    const bot = new DemoRider(m.spline);
    const trace: string[] = [];
    const digest = () => {
      const s = sim.state;
      return [s.x, s.z, s.speed, s.fall?.cause, sim.loop!.data.swing.a, ...sim.traffic!.agents.slice(0, 12).flatMap((a) => [a.x, a.z, a.act])].join();
    };
    const meetings: string[] = [];
    const total = 120 * 75;
    for (let i = 0; i < total; i++) {
      const c = { ...bot.update(sim.state, PHYSICS_DT), skip: sim.loop!.data.phase === 'LIFT_RIDE' };
      sim.step(c);
      log.record(c, sim.state);
      for (const e of sim.meetings) meetings.push(`${i} ${JSON.stringify(e)}`);
      if (i % 500 === 0) trace.push(digest());
      sim.clear();
    }
    expect(sim.loop!.data.phase).toBe('RIDING');
    const end = digest();
    const again: string[] = [];
    const met: string[] = [];
    const player = new ReplayPlayer(log, sim);
    for (let i = 0; i < total; i++) {
      player.step();
      for (const e of sim.meetings) met.push(`${i} ${JSON.stringify(e)}`);
      if (i % 500 === 0) again.push(digest());
      sim.clear();
    }
    expect(again).toEqual(trace);
    expect(met).toEqual(meetings);
    expect(digest()).toBe(end);
    // Back to the middle and forward again.
    player.seek(5000, () => sim.clear(), () => {});
    player.seek(total, () => sim.clear(), () => {});
    expect(digest()).toBe(end);
  }, 60000);
});
