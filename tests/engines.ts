import { existsSync, readFileSync } from 'node:fs';
import { WasmCore } from '../src/engine/WasmCore.ts';
import { COURSES } from '../src/terrain/courses.ts';
import { gridFromBuffer } from '../src/terrain/load.ts';
import { Mountain } from '../src/terrain/Mountain.ts';

export const MODULE = new URL('../public/wasm/carve_sim.wasm', import.meta.url);
export const hasModule = existsSync(MODULE);
let compiled: WebAssembly.Module | null = null;

/** The real terrain of a course where it has been baked, otherwise the procedural one. */
export function mountainOf(id: string): Mountain {
  const course = COURSES.find((c) => c.id === id)!;
  const file = (ext: string) => new URL(`../public/terrain/${course.region}${ext}`, import.meta.url);
  if (!existsSync(file('.f32'))) return Mountain.create(course, null);
  const meta = JSON.parse(readFileSync(file('.meta.json'), 'utf8'));
  const raw = readFileSync(file('.f32'));
  return Mountain.create(course, { meta, context: null, grid: gridFromBuffer(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer, meta) });
}

export function coreFor(m: Mountain): WasmCore {
  compiled ??= new WebAssembly.Module(readFileSync(MODULE));
  return new WasmCore(compiled, m);
}
