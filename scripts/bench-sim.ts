// Compares the two builds of the simulation. Usage: npm run bench:sim [-- ticks riders condition resort]
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import type { SimEngine } from '../src/engine/SimEngine.ts';
import { WasmSim } from '../src/engine/WasmSim.ts';
import type { RiderControlFrame } from '../src/input/types.ts';
import { DEFAULT_BOARD } from '../src/physics/boards.ts';
import { PHYSICS_DT } from '../src/physics/CarvingPhysics.ts';
import { DemoRider } from '../src/drills/DemoRider.ts';
import { ResortSim, type SimOptions } from '../src/resort/ResortSim.ts';
import { SnowField } from '../src/snow/SnowField.ts';
import type { SlopeCondition } from '../src/terrain/micro.ts';
import { openResort } from '../tests/resorts/open.ts';
import { coreFor, MODULE, mountainOf } from '../tests/engines.ts';

const ticks = Number(process.argv[2]) || 10_000;
const riders = Number(process.argv[3]) || 250;
const slope = (process.argv[4] ?? 'chop') as SlopeCondition;
const slug = process.argv[5];
const m = slug ? (await openResort(slug))! : mountainOf('joshi-hotel-main');
if (m.network) {
  // The longest run, which has the most of the mountain around it.
  m.choose([...m.network.pieces].filter((p) => p.run).sort((a, b) => b.s1 - b.s0 - a.s1 + a.s0)[0].id);
}
const options: SimOptions = { flow: 'quick', traffic: true, seed: 5, riders, slope };
const made = performance.now();
const core = coreFor(m);
const build = performance.now() - made;
const engines: SimEngine[] = [new ResortSim(m, { ...DEFAULT_BOARD }, new SnowField(), options), new WasmSim(m, { ...DEFAULT_BOARD }, core, options)];
const at = m.spline.at(m.runStart + 10);
const yaw = Math.atan2(at.tx, -at.tz);

// One recorded ride drives both, so neither pays for the scripted rider and both do the same work.
const inputs: RiderControlFrame[] = [];
{
  const [ts] = engines;
  ts.reset(at.x, at.z, yaw, 4);
  const bot = new DemoRider(m.spline, 58, 1, ts.traffic!.agents);
  for (let i = 0; i < ticks; i++) { inputs.push({ ...bot.update(ts.state, PHYSICS_DT) }); ts.step(inputs[i]); ts.clear(); }
}

interface Result { mean: number; p50: number; p99: number; max: number; frame99: number }
function ride(sim: SimEngine): Result {
  sim.reset(at.x, at.z, yaw, 4);
  const took = new Float64Array(ticks);
  for (let i = 0; i < ticks; i++) {
    const t = performance.now();
    sim.step(inputs[i]);
    took[i] = performance.now() - t;
    sim.clear();
  }
  // Two ticks make a frame at 60 FPS.
  const frames = Float64Array.from({ length: ticks >> 1 }, (_, i) => took[2 * i] + took[2 * i + 1]).sort();
  const mean = took.reduce((a, b) => a + b, 0) / ticks;
  took.sort();
  return { mean, p50: took[ticks >> 1], p99: took[Math.floor(ticks * 0.99)], max: took[ticks - 1], frame99: frames[Math.floor(frames.length * 0.99)] };
}

console.log(`${ticks} ticks at 120 Hz, ${riders} riders, live snow, ${slope}, ${m.course.title}${m.network ? ` (${m.network.pieces.length} runs and paths, ${m.route.length} lifts; core built in ${build.toFixed(0)} ms)` : ''}. Best of 3 after a warm-up, in ms.\n`);
const best = new Map<string, Result>();
for (const e of engines) ride(e);
for (let round = 0; round < 3; round++) for (const e of engines) { const r = ride(e); if (!best.has(e.kind) || r.mean < best.get(e.kind)!.mean) best.set(e.kind, r); }
console.log('engine        mean/tick    p50      p99      worst    p99/frame');
for (const [k, r] of best) console.log(`${(k === 'ts' ? 'TypeScript' : 'Blood WASM').padEnd(12)}  ${[r.mean, r.p50, r.p99, r.max, r.frame99].map((v) => v.toFixed(4).padStart(7)).join('  ')}`);
console.log(`\nBlood is ${(best.get('ts')!.mean / best.get('wasm')!.mean).toFixed(1)}x as fast per tick.`);
const gap = Math.hypot(engines[0].state.x - engines[1].state.x, engines[0].state.z - engines[1].state.z);
console.log(`The two finish ${gap < 1e-6 ? 'less than a micrometre' : `${gap.toFixed(6)} m`} apart.`);
const sim = engines[1] as WasmSim;
let worst = 0;
for (let i = 0; i < 40; i++) {
  const to = Math.floor(((i * 7919) % 1000) / 1000 * ticks);
  const t = performance.now();
  for (let k = sim.jump(to); k < to; k++) sim.again();
  worst = Math.max(worst, performance.now() - t);
  sim.clear();
}
console.log(`Scrubbing to any moment of the replay takes at most ${worst.toFixed(0)} ms.`);
const file = readFileSync(MODULE);
console.log(`carve_sim.wasm: ${(file.length / 1024).toFixed(0)} KB, ${(gzipSync(file, { level: 9 }).length / 1024).toFixed(0)} KB gzipped. Memory in use: ${(core.bytes / 1048576).toFixed(0)} MB.`);
