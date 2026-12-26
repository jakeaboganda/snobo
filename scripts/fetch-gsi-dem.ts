/**
 * Bake GSI Japan elevation tiles into a local metric heightmap.
 *
 *   npm run fetch-dem                  # all resorts
 *   npm run fetch-dem -- akakura-kanko # one resort
 *   npm run fetch-dem -- --id=myrun --bbox=S,W,N,E [--origin=LAT,LON]
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decode } from 'fast-png';
import { decodeGsiTile, fillFromCoarser, GSI_ATTRIBUTION, TileMosaic } from '../src/geo/gsi.ts';
import { EnuProjection, latLonToTile, tileRange, type BBox } from '../src/geo/projection.ts';
import { REGIONS, type Region, type TerrainMeta } from '../src/geo/regions.ts';

net.setDefaultAutoSelectFamilyAttemptTimeout(5000); // Node's 250 ms default is too short for distant hosts
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = path.join(ROOT, '.cache/gsi-tiles');
const OUT = path.join(ROOT, 'public/terrain');
const BASE = 'https://cyberjapandata.gsi.go.jp/xyz';
const MAX_PARALLEL = 4;
const CELL = 5;
const CONTEXT_CELL = 80;
const CONTEXT_RADIUS = 13000;
const CONTEXT_ZOOM = 11;

let active = 0;
const waiting: (() => void)[] = [];
async function limited<T>(job: () => Promise<T>): Promise<T> {
  if (active >= MAX_PARALLEL) await new Promise<void>((r) => waiting.push(r));
  else active++;
  try {
    return await job();
  } finally {
    const next = waiting.shift();
    if (next) next(); // hand the slot over
    else active--;
  }
}

/** Fetch one tile, or null if GSI has no coverage there (404). Both outcomes are cached. */
async function fetchTile(layer: string, z: number, x: number, y: number): Promise<Float32Array | null> {
  const file = path.join(CACHE, layer, `${z}`, `${x}`, `${y}.png`);
  let bytes = await readFile(file).catch(() => null);
  if (!bytes) {
    bytes = await limited(async () => {
      const url = `${BASE}/${layer}/${z}/${x}/${y}.png`;
      for (let attempt = 0; ; attempt++) {
        try {
          const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
          if (res.status === 404) return Buffer.alloc(0);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return Buffer.from(await res.arrayBuffer());
        } catch (err) {
          if (attempt >= 3) throw new Error(`${url}: ${(err as Error).message}`);
          await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
        }
      }
    });
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(`${file}.tmp`, bytes);
    await rename(`${file}.tmp`, file);
  }
  if (bytes.length === 0) return null;
  const png = decode(bytes);
  if (png.depth !== 8 || png.channels < 3) throw new Error(`Unexpected PNG format in ${file}`);
  return decodeGsiTile(png.data, png.channels);
}

async function loadLayer(mosaic: TileMosaic, layer: string): Promise<number> {
  const jobs: Promise<number>[] = [];
  for (let ty = mosaic.y0; ty < mosaic.y0 + mosaic.rows; ty++) {
    for (let tx = mosaic.x0; tx < mosaic.x0 + mosaic.cols; tx++) {
      jobs.push(fetchTile(layer, mosaic.zoom, tx, ty).then((t) => (t ? mosaic.fillTile(tx, ty, t) : 0)));
    }
  }
  return (await Promise.all(jobs)).reduce((a, b) => a + b, 0);
}

function mosaicFor(b: BBox, zoom: number): TileMosaic {
  const pad = 0.0008; // keep edge samples off the mosaic boundary
  const r = tileRange({ south: b.south - pad, north: b.north + pad, west: b.west - pad, east: b.east + pad }, zoom);
  return new TileMosaic(zoom, r.x0, r.y0, r.x1 - r.x0 + 1, r.y1 - r.y0 + 1);
}

function resample(m: TileMosaic, proj: EnuProjection, w: number, h: number, cell: number, x0: number, z0: number): Float32Array {
  const out = new Float32Array(w * h);
  for (let row = 0; row < h; row++) {
    for (let col = 0; col < w; col++) {
      const { lat, lon } = proj.toLatLon(x0 + col * cell, z0 + row * cell);
      const t = latLonToTile(lat, lon, m.zoom);
      out[row * w + col] = m.sampleTile(t.x, t.y);
    }
  }
  return out;
}

async function bake(region: Region): Promise<void> {
  const { bbox } = region;
  const proj = new EnuProjection(region.origin);
  const fine = mosaicFor(bbox, 15);
  const total = fine.data.length;
  const a = await loadLayer(fine, 'dem5a_png');
  const b = a < total ? await loadLayer(fine, 'dem5b_png') : 0;
  let c = 0;
  if (a + b < total) {
    const coarse = mosaicFor(bbox, 14);
    await loadLayer(coarse, 'dem_png');
    c = fillFromCoarser(fine, coarse);
  }

  const nw = proj.toLocal(bbox.north, bbox.west);
  const se = proj.toLocal(bbox.south, bbox.east);
  const width = Math.floor((se.x - nw.x) / CELL) + 1;
  const height = Math.floor((se.z - nw.z) / CELL) + 1;
  const grid = resample(fine, proj, width, height, CELL, nw.x, nw.z);
  let min = Infinity;
  let max = -Infinity;
  for (const v of grid) {
    if (Number.isNaN(v)) throw new Error(`${region.id}: NoData remains after all three DEM layers`);
    min = Math.min(min, v);
    max = Math.max(max, v);
  }

  // Backdrop: the real surrounding mountains at low resolution. Sea/lake voids become the regional minimum.
  const cs = proj.toLatLon(-CONTEXT_RADIUS, CONTEXT_RADIUS);
  const cn = proj.toLatLon(CONTEXT_RADIUS, -CONTEXT_RADIUS);
  const ctx = mosaicFor({ south: cs.lat, west: cs.lon, north: cn.lat, east: cn.lon }, CONTEXT_ZOOM);
  await loadLayer(ctx, 'dem_png');
  const cSize = Math.floor((2 * CONTEXT_RADIUS) / CONTEXT_CELL) + 1;
  const cGrid = resample(ctx, proj, cSize, cSize, CONTEXT_CELL, -CONTEXT_RADIUS, -CONTEXT_RADIUS);
  for (let i = 0; i < cGrid.length; i++) if (Number.isNaN(cGrid[i])) cGrid[i] = min;

  const meta: TerrainMeta = {
    id: region.id, name: region.name, width, height, cellSize: CELL, originX: nw.x, originZ: nw.z,
    origin: region.origin, minElevation: min, maxElevation: max,
    source: 'GSI DEM5A / DEM5B / DEM10B', attribution: GSI_ATTRIBUTION,
    coverage: { dem5a: a / total, dem5b: b / total, dem10b: c / total },
    context: { file: `${region.id}.context.f32`, width: cSize, height: cSize, cellSize: CONTEXT_CELL, originX: -CONTEXT_RADIUS, originZ: -CONTEXT_RADIUS },
  };
  await mkdir(OUT, { recursive: true });
  await writeFile(path.join(OUT, `${region.id}.f32`), new Uint8Array(grid.buffer));
  await writeFile(path.join(OUT, meta.context!.file), new Uint8Array(cGrid.buffer));
  await writeFile(path.join(OUT, `${region.id}.meta.json`), JSON.stringify(meta, null, 2) + '\n');
  const pct = (n: number) => `${((100 * n) / total).toFixed(1)}%`;
  console.log(`${region.id}: ${width}x${height} @ ${CELL} m, ${min.toFixed(0)}-${max.toFixed(0)} m  [5A ${pct(a)}, 5B ${pct(b)}, 10B ${pct(c)}]`);
}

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
  for (const r of parseArgs(process.argv.slice(2))) await bake(r);
  console.log(GSI_ATTRIBUTION);
} catch (err) {
  console.error(`fetch-dem failed: ${(err as Error).message}`);
  process.exitCode = 1;
}
