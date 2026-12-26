import { existsSync, readFileSync } from 'node:fs';
import type { ResortArea, ResortIndex } from '../../src/resorts/types.ts';
import { gridFromBuffer } from '../../src/terrain/load.ts';
import { Mountain, type BakedTerrain } from '../../src/terrain/Mountain.ts';
import { ensureBaked, findBaked } from '../../scripts/dem/resorts.ts';

const index = JSON.parse(readFileSync('public/resorts/index.json', 'utf8')) as ResortIndex;
export const entry = (slug: string) => index.resorts.find((r) => r.slug === slug)!;
export const area = (slug: string) => JSON.parse(readFileSync(`public/resorts/areas/${slug}.json`, 'utf8')) as ResortArea;

/** A real resort on its real terrain, or null when its heights are neither cached nor to be had. */
export async function openResort(slug: string, run?: string): Promise<Mountain | null> {
  const r = entry(slug);
  const got = (await findBaked(r)) ?? (await ensureBaked(r).catch(() => null));
  if (!got) return null;
  const read = (name: string) => { const b = readFileSync(`${got.dir}/${name}`); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; };
  const c = got.meta.context!;
  const baked: BakedTerrain = { meta: got.meta, grid: gridFromBuffer(read(`${slug}.f32`), got.meta), context: existsSync(`${got.dir}/${c.file}`) ? gridFromBuffer(read(c.file), c) : null };
  return Mountain.resort(area(slug), baked, run);
}
