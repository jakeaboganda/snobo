/**
 * Bake GSI Japan elevation tiles into a local metric heightmap.
 *
 *   npm run fetch-dem                  # the built-in training runs
 *   npm run fetch-dem -- akakura-kanko # one of them
 *   npm run fetch-dem -- --id=myrun --bbox=S,W,N,E [--origin=LAT,LON]
 */
import path from 'node:path';
import { GSI_ATTRIBUTION } from '../src/geo/gsi.ts';
import { REGIONS, type Region } from '../src/geo/regions.ts';
import { bake, describe, ROOT, save } from './dem/bake.ts';

function parseArgs(args: string[]): Region[] {
  const opt = (k: string) => args.find((s) => s.startsWith(`--${k}=`))?.slice(k.length + 3);
  const nums = (s: string, n: number) => {
    const v = s.split(',').map(Number);
    if (v.length !== n || v.some((q) => !Number.isFinite(q))) throw new Error(`Expected ${n} comma-separated numbers, got "${s}"`);
    return v;
  };
  const box = opt('bbox');
  if (box) {
    const [south, west, north, east] = nums(box, 4);
    if (south >= north || west >= east) throw new Error('--bbox must be S,W,N,E');
    const id = opt('id') ?? 'custom';
    if (!/^[\w-]+$/.test(id)) throw new Error('--id may only contain letters, digits, - and _');
    const o = opt('origin');
    const [lat, lon] = o ? nums(o, 2) : [(south + north) / 2, (west + east) / 2];
    return [{ id, name: id, bbox: { south, north, west, east }, origin: { lat, lon } }];
  }
  const ids = args.filter((s) => !s.startsWith('--'));
  return (ids.length ? ids : Object.keys(REGIONS)).map((id) => {
    if (!REGIONS[id]) throw new Error(`Unknown region "${id}". Known: ${Object.keys(REGIONS).join(', ')}`);
    return REGIONS[id];
  });
}

try {
  for (const r of parseArgs(process.argv.slice(2))) {
    const b = await bake(r);
    await save(path.join(ROOT, 'public/terrain'), b);
    console.log(describe(b));
  }
  console.log(GSI_ATTRIBUTION);
} catch (err) {
  console.error(`fetch-dem failed: ${(err as Error).message}`);
  process.exitCode = 1;
}
