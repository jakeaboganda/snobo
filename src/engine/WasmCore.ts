import type { LiftLine } from '../resort/LiftSystem.ts';
import type { Station } from '../resort/stations.ts';
import { SNOW_CELLS, type Rect, type SnowSource } from '../snow/SnowField.ts';
import type { Mountain } from '../terrain/Mountain.ts';
import { PisteNetwork } from '../terrain/PisteNetwork.ts';
import type { PisteSpline } from '../terrain/PisteSpline.ts';
import type { SurfaceType } from '../terrain/surface.ts';
import { AGENT_STRIDE, CONTROL_SIZE, MOST_AGENTS, OPTION_SIZE, OUT_CLOCK, OUT_SIZE, SURFACE_NAMES } from './layout.ts';

interface Exports {
  memory: WebAssembly.Memory;
  __wasm_call_ctors?(): void;
  blood_alloc(size: number, align: number): number;
  blood_free(ptr: number, size: number): void;
  sim_new(grid: number, gridLen: number, world: number, worldLen: number): bigint;
  sim_free(h: bigint): number;
  sim_start(h: bigint, snow: number, n: number, options: number, o: number, out: number, k: number): void;
  sim_step(h: bigint, snow: number, n: number, control: number, c: number, out: number, k: number): void;
  sim_replay(h: bigint, snow: number, n: number, ticks: number, out: number, k: number): number;
  sim_keep(h: bigint, snow: number, n: number): void;
  sim_jump(h: bigint, snow: number, n: number, tick: number, exact: number, out: number, k: number): number;
  sim_trim(h: bigint, tick: number): void;
  sim_dirty(h: bigint, out: number, k: number): number;
  sim_paint(h: bigint, snow: number, n: number, x: number, z: number, radius: number, loose: number, pack: number, trench: number, ice: number): void;
  sim_ground(h: bigint, x: number, z: number, out: number, k: number): void;
  sim_agents(h: bigint, out: number, k: number): number;
}

const SNOW_LENGTH = SNOW_CELLS * SNOW_CELLS * 4;
const RECTS = 256;

/** Compile the simulation once; every mountain then gets its own core. */
export async function loadModule(url: string): Promise<WebAssembly.Module> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return WebAssembly.compile(await res.arrayBuffer());
}

/**
 * One mountain in WebAssembly memory. The input, output, rider and snow buffers are allocated once in
 * there and seen from here as typed arrays, so a tick copies nothing and allocates nothing.
 */
export class WasmCore implements SnowSource {
  data!: Float32Array;
  control!: Float64Array;
  options!: Float64Array;
  out!: Float64Array;
  riders!: Float64Array;
  private rects!: Float64Array;
  private readonly e: Exports;
  private readonly handle: bigint;
  private readonly at: Record<'snow' | 'control' | 'options' | 'out' | 'riders' | 'rects', number>;
  private seen: ArrayBuffer | null = null;

  get clock(): number { return this.out[OUT_CLOCK]; }

  constructor(module: WebAssembly.Module, mountain: Mountain) {
    // The module imports nothing: no clock, no random numbers, no way out.
    this.e = new WebAssembly.Instance(module, {}).exports as unknown as Exports;
    this.e.__wasm_call_ctors?.();
    this.at = {
      snow: this.alloc(SNOW_LENGTH * 4), control: this.alloc(CONTROL_SIZE * 8), options: this.alloc(OPTION_SIZE * 8),
      out: this.alloc(OUT_SIZE * 8), riders: this.alloc(MOST_AGENTS * AGENT_STRIDE * 8), rects: this.alloc(RECTS * 4 * 8),
    };
    const { grid } = mountain.field;
    const world = describe(mountain);
    const g = this.alloc(grid.data.length * 4);
    const w = this.alloc(world.length * 8);
    new Float32Array(this.e.memory.buffer, g, grid.data.length).set(grid.data);
    new Float64Array(this.e.memory.buffer, w, world.length).set(world);
    this.handle = this.e.sim_new(g, grid.data.length, w, world.length);
    this.e.blood_free(g, grid.data.length * 4);
    this.e.blood_free(w, world.length * 8);
    if (!this.handle) throw new Error('The WebAssembly simulation could not be created');
    this.look();
    this.data.fill(0);
  }

  private alloc(size: number): number {
    const p = this.e.blood_alloc(size, 16) >>> 0;
    if (!p) throw new Error('Out of WebAssembly memory');
    return p;
  }

  /** Growing the memory detaches every view of it, so take them again when it has. */
  private look(): void {
    const { buffer } = this.e.memory;
    if (buffer === this.seen) return;
    this.seen = buffer;
    const { at } = this;
    this.data = new Float32Array(buffer, at.snow, SNOW_LENGTH);
    this.control = new Float64Array(buffer, at.control, CONTROL_SIZE);
    this.options = new Float64Array(buffer, at.options, OPTION_SIZE);
    this.out = new Float64Array(buffer, at.out, OUT_SIZE);
    this.riders = new Float64Array(buffer, at.riders, MOST_AGENTS * AGENT_STRIDE);
    this.rects = new Float64Array(buffer, at.rects, RECTS * 4);
  }

  get bytes(): number { return this.e.memory.buffer.byteLength; }

  start(): void { this.e.sim_start(this.handle, this.at.snow, SNOW_LENGTH, this.at.options, OPTION_SIZE, this.at.out, OUT_SIZE); this.look(); }
  step(): void { this.e.sim_step(this.handle, this.at.snow, SNOW_LENGTH, this.at.control, CONTROL_SIZE, this.at.out, OUT_SIZE); this.look(); }
  /** Ride recorded ticks again; returns how many there were. */
  replay(ticks: number): number { const n = this.e.sim_replay(this.handle, this.at.snow, SNOW_LENGTH, ticks, this.at.out, OUT_SIZE); this.look(); return n >>> 0; }
  keep(): void { this.e.sim_keep(this.handle, this.at.snow, SNOW_LENGTH); this.look(); }
  jump(tick: number, exact: boolean): number { const t = this.e.sim_jump(this.handle, this.at.snow, SNOW_LENGTH, tick, exact ? 1 : 0, this.at.out, OUT_SIZE); this.look(); return t; }
  trim(tick: number): void { this.e.sim_trim(this.handle, tick); }
  agents(): number { return this.e.sim_agents(this.handle, this.at.riders, MOST_AGENTS * AGENT_STRIDE) >>> 0; }

  /** Set a disc of snow directly, for tests. Layers left out keep their state. */
  paint(x: number, z: number, radius: number, s: { loose?: number; compaction?: number; trench?: number; ice?: number }): void {
    this.e.sim_paint(this.handle, this.at.snow, SNOW_LENGTH, x, z, radius, s.loose ?? -1, s.compaction ?? -1, s.trench ?? -1, s.ice ?? -1);
  }

  ground(x: number, z: number): { h: number; hx: number; hz: number; surface: SurfaceType } {
    this.e.sim_ground(this.handle, x, z, this.at.rects, 4);
    const [h, hx, hz, k] = this.rects;
    return { h, hx, hz, surface: SURFACE_NAMES[k] };
  }

  takeDirty(): Rect[] {
    const n = this.e.sim_dirty(this.handle, this.at.rects, RECTS * 4) >>> 0;
    this.look();
    const { rects } = this;
    return Array.from({ length: n }, (_, i) => ({ x0: rects[i * 4], z0: rects[i * 4 + 1], x1: rects[i * 4 + 2], z1: rects[i * 4 + 3] }));
  }
}

/** The mountain as one list of numbers, in the order `read_world` in terrain.blood takes them. */
function describe(m: Mountain): Float64Array {
  let out = new Float64Array(1 << 16);
  let n = 0;
  const room = (more: number) => { if (n + more > out.length) { const next = new Float64Array(Math.max(out.length * 2, n + more)); next.set(out.subarray(0, n)); out = next; } };
  const put = (...v: number[]) => { room(v.length); for (const x of v) out[n++] = x; };
  const list = (a: ArrayLike<number>) => { put(a.length); room(a.length); out.set(a, n); n += a.length; };
  const piste = (p: PisteSpline) => {
    put(p.length, p.halfWidth, p.links.lead, p.links.tail);
    [p.xs, p.zs, p.tx, p.tz].forEach(list);
    if (!(p instanceof PisteNetwork)) { put(0); return; }
    put(p.pieces.length);
    for (const q of p.pieces) put(q.lo, q.hi, q.next, q.half, q.level, q.snow, q.link ? 1 : 0);
    list(p.wide); list(p.owner);
    put(p.map.x0, p.map.z0, p.map.cell, p.map.w, p.map.h);
    list(p.map.first); list(p.map.second);
  };
  const station = (s: Station) => put(s.x, s.z, s.ux, s.uz, s.end === 'top' ? 1 : 0, s.exit);
  const lift = (l: LiftLine, i: number) => {
    station(l.base);
    station(l.top);
    put(l.length, l.loop, l.period, l.interval, l.rideTime, l.loadS, l.unloadS, l.loadClock);
    [l.px, l.py, l.pz, l.cum, l.clock, l.towers.map((t) => t.s)].forEach(list);
    put(m.exits[i].next, m.exits[i].s);
  };
  const { grid } = m.field;
  put(grid.width, grid.height, grid.cellSize, grid.originX, grid.originZ, SURFACE_NAMES.indexOf(m.course.surface), m.course.powderWidth);
  piste(m.spline);
  put(m.others.length); m.others.forEach(piste);
  put(m.stations.length); m.stations.forEach(station);
  put(m.route.length); m.route.forEach(lift);
  const map = m.stationMap;
  put(map ? 1 : 0);
  if (map) { put(map.x0, map.z0, 64, map.w, map.h); list(map.start); list(map.list); }
  return out.slice(0, n);
}
