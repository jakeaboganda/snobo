/**
 * Build the Japanese resort catalog from OpenSkiData's daily GeoJSON export.
 *
 *   npm run sync-resorts                 # use the cached download if it is under a week old
 *   npm run sync-resorts -- --fresh      # download again (about 1 GB)
 *   npm run sync-resorts -- --bbox=S,W,N,E --slug=my-hill --name="My Hill" [--pref=20]
 *                                        # add one place straight from OpenStreetMap (Overpass)
 *
 * Writes public/resorts/index.json and public/resorts/areas/<slug>.json.
 */
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { buildCatalog, fromOverpass, JAPAN, type AreaProps, type Feature, type LiftProps, type RunProps, type Source } from '../../src/resorts/catalog.ts';
import { FEATURED } from '../../src/resorts/featured.ts';
import { CATALOG_ATTRIBUTION, type ResortArea, type ResortIndex, type ResortIndexEntry } from '../../src/resorts/types.ts';
import { heightLookup } from '../dem/bake.ts';

net.setDefaultAutoSelectFamilyAttemptTimeout(5000); // Node's 250 ms default is too short for distant hosts
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CACHE = path.join(ROOT, '.cache/openskidata');
const OUT = path.join(ROOT, 'public/resorts');
const AGENT = { 'User-Agent': 'snow-terrain-tool/1.0' };
const WEEK = 7 * 86400e3;
const FILES = ['ski_areas', 'runs', 'lifts'] as const;

const args = process.argv.slice(2);
const opt = (k: string) => args.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);

/** A cut-off download still parses line by line, so check that the collection is closed. */
async function complete(file: string): Promise<boolean> {
  const f = await open(file).catch(() => null);
  if (!f) return false;
  try {
    const { size } = await f.stat();
    const tail = Buffer.alloc(Math.min(64, size));
    await f.read(tail, 0, tail.length, size - tail.length);
    return /\]\s*\}\s*$/.test(tail.toString());
  } finally { await f.close(); }
}

async function download(name: string): Promise<string> {
  const file = path.join(CACHE, `${name}.geojson`);
  const age = await stat(file).then((s) => Date.now() - s.mtimeMs, () => Infinity);
  if (!args.includes('--fresh') && age < WEEK && (await complete(file))) return file;
  await mkdir(CACHE, { recursive: true });
  const url = `https://tiles.openskimap.org/geojson/${name}.geojson`;
  console.log(`Downloading ${url}`);
  const res = await fetch(url, { headers: AGENT });
  if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`);
  await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), createWriteStream(`${file}.part`));
  if (!(await complete(`${file}.part`))) throw new Error(`${name}.geojson arrived incomplete; run the command again`);
  await rename(`${file}.part`, file);
  return file;
}

/** The export has one feature per line, so the 900 MB file never has to be in memory. */
async function japanese<P extends { places?: { iso3166_1Alpha2: string }[]; skiAreas?: unknown }>(file: string): Promise<Feature<P>[]> {
  const out: Feature<P>[] = [];
  let lines = 0;
  for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
    const at = line.indexOf('{"geometry"');
    if (at < 0) continue;
    lines++;
    if (!line.includes('"JP"')) {
      // Features without a country: fall back to position.
      if (line.includes('"iso3166_1Alpha2"')) continue;
      const c = /\[(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(line);
      if (!c || +c[2] < JAPAN.south || +c[2] > JAPAN.north || +c[1] < JAPAN.west || +c[1] > JAPAN.east) continue;
    }
    const f = JSON.parse(line.slice(at).replace(/,\s*$/, '')) as Feature<P>;
    const places = f.properties.places;
    if (places?.length && !places.some((p) => p.iso3166_1Alpha2 === 'JP')) continue;
    if (Array.isArray(f.properties.skiAreas)) f.properties.skiAreas = f.properties.skiAreas.map((a: { properties: { id: string } }) => a.properties.id);
    out.push(f);
  }
  if (!lines) throw new Error(`${path.basename(file)} has an unexpected layout`);
  return out;
}

const save = (file: string, data: unknown) => writeFile(file, `${JSON.stringify(data)}\n`);

async function everything(): Promise<void> {
  const files = await Promise.all(FILES.map(download));
  const [areas, runs, lifts] = await Promise.all([japanese<AreaProps>(files[0]), japanese<RunProps>(files[1]), japanese<LiftProps>(files[2])]);
  const { index, areas: bundles } = buildCatalog({ areas, runs, lifts });
  const missing = FEATURED.filter((f) => !index.some((r) => r.slug === f.slug));
  if (missing.length) throw new Error(`Featured resorts missing from the data: ${missing.map((f) => f.slug).join(', ')}`);
  if (index.length < 150) throw new Error(`Only ${index.length} resorts found; refusing to replace the catalog`);

  // Places added by hand with --bbox survive a sync.
  const custom = await readFile(path.join(OUT, 'custom.json'), 'utf8').then((s) => JSON.parse(s) as ResortIndexEntry[], () => []);
  const kept = custom.filter((c) => !bundles.has(c.slug));
  await mkdir(path.join(OUT, 'areas'), { recursive: true });
  const names = new Set([...bundles.keys(), ...kept.map((c) => c.slug)].map((s) => `${s}.json`));
  for (const f of await readdir(path.join(OUT, 'areas'))) if (f.endsWith('.json') && !names.has(f)) await rm(path.join(OUT, 'areas', f));
  await Promise.all([...bundles.values()].map((a) => save(path.join(OUT, 'areas', `${a.slug}.json`), a)));
  await writeIndex([...index, ...kept]);

  const sum = (k: 'runCount' | 'liftCount') => index.reduce((s, r) => s + r[k], 0);
  console.log(`${index.length} resorts, ${sum('runCount')} runs, ${sum('liftCount')} lifts`);
  for (const r of index.filter((q) => q.featuredTier)) {
    const own = bundles.get(r.slug)!.runs.filter((q) => !q.neighbour);
    console.log(`${r.nameEn.padEnd(30)} ${String(r.runCount).padStart(4)} runs ${String(r.liftCount).padStart(3)} lifts  ${r.minElevM}-${r.maxElevM} m  ${r.totalPisteKm} km  steepest ${Math.max(...own.map((q) => q.maxPitchDeg))}°`);
  }
}

async function writeIndex(resorts: ResortIndexEntry[]): Promise<void> {
  const index: ResortIndex = { attribution: CATALOG_ATTRIBUTION, generated: new Date().toISOString().slice(0, 10), resorts };
  await save(path.join(OUT, 'index.json'), index);
  console.log(`index.json: ${(gzipSync(JSON.stringify(index)).length / 1024).toFixed(0)} KB gzipped`);
}

async function onePlace(box: string): Promise<void> {
  const b = box.split(',').map(Number);
  const [south, west, north, east] = b;
  if (b.length !== 4 || b.some((v) => !Number.isFinite(v)) || south >= north || west >= east) throw new Error('--bbox must be S,W,N,E');
  if (south < JAPAN.south || north > JAPAN.north || west < JAPAN.west || east > JAPAN.east) throw new Error('--bbox must lie in Japan, where the height data is');
  if (north - south > 0.2 || east - west > 0.25) throw new Error('--bbox is larger than one mountain (limit 0.2° by 0.25°)');
  const slug = opt('slug') ?? 'custom';
  if (!/^[a-z0-9-]+$/.test(slug)) throw new Error('--slug may only contain a-z, 0-9 and -');
  const q = `[out:json][timeout:60];(way["piste:type"~"downhill"](${b.join()});way["aerialway"](${b.join()}););out tags geom;`;
  const res = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: new URLSearchParams({ data: q }), headers: AGENT });
  if (!res.ok) throw new Error(`Overpass HTTP ${res.status}`);
  const { elements } = (await res.json()) as { elements: Parameters<typeof fromOverpass>[0] };
  const heightAt = await heightLookup({ south, west, north, east });
  const src: Source = fromOverpass(elements, heightAt, { id: slug, name: opt('name') ?? slug, pref: (opt('pref') ?? '20').padStart(2, '0') });
  const { index, areas } = buildCatalog(src);
  if (!index.length) throw new Error('No downhill runs are mapped in that box');
  const entry: ResortIndexEntry = { ...index[0], slug };
  const old = await readFile(path.join(OUT, 'index.json'), 'utf8').then((s) => (JSON.parse(s) as ResortIndex).resorts, () => []);
  const custom = await readFile(path.join(OUT, 'custom.json'), 'utf8').then((s) => JSON.parse(s) as ResortIndexEntry[], () => []);
  if (old.some((r) => r.slug === slug) && !custom.some((r) => r.slug === slug)) throw new Error(`"${slug}" is already a catalog resort; choose another --slug`);
  await mkdir(path.join(OUT, 'areas'), { recursive: true });
  await save(path.join(OUT, 'areas', `${slug}.json`), { ...[...areas.values()][0], slug } satisfies ResortArea);
  await save(path.join(OUT, 'custom.json'), [...custom.filter((r) => r.slug !== slug), entry]);
  await writeIndex([...old.filter((r) => r.slug !== slug), entry]);
  console.log(`${entry.nameEn}: ${entry.runCount} runs, ${entry.liftCount} lifts`);
}

try {
  const box = opt('bbox');
  await (box ? onePlace(box) : everything());
  console.log(CATALOG_ATTRIBUTION);
} catch (err) {
  console.error(`sync-resorts failed: ${(err as Error).message}`);
  process.exitCode = 1;
}
