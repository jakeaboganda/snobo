/** Turns GSI Japan elevation tiles into local metric height grids. Used by the command line tools and the dev server. */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decode } from 'fast-png';
import { blendSeams, decodeGsiTile, fillFromCoarser, GSI_ATTRIBUTION, TileMosaic } from '../../src/geo/gsi.ts';
import { EnuProjection, latLonToTile, tileRange, type BBox } from '../../src/geo/projection.ts';
import type { Region, TerrainMeta } from '../../src/geo/regions.ts';

net.setDefaultAutoSelectFamilyAttemptTimeout(5000); // Node's 250 ms default is too short for distant hosts
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CACHE = path.join(ROOT, '.cache/gsi-tiles');
const BASE = 'https://cyberjapandata.gsi.go.jp/xyz';
const MAX_PARALLEL = 4;
const CELL = 5;
const CONTEXT_CELL = 80;
const CONTEXT_RADIUS = 13000;
const CONTEXT_ZOOM = 11;

let active = 0;
let scratch = 0;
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
  const bytes = await tileBytes(layer, z, x, y, 'png');
  if (bytes.length === 0) return null;
  const png = decode(bytes);
  if (png.depth !== 8 || png.channels < 3) throw new Error(`Unexpected PNG format in ${layer}/${z}/${x}/${y}`);
  return decodeGsiTile(png.data, png.channels);
}

/** One square of the seamless aerial picture, or an empty buffer where there is none. */
export const photoTile = (z: number, x: number, y: number): Promise<Buffer> => tileBytes('seamlessphoto', z, x, y, 'jpg');

async function tileBytes(layer: string, z: number, x: number, y: number, ext: 'png' | 'jpg'): Promise<Buffer> {
  const file = path.join(CACHE, layer, `${z}`, `${x}`, `${y}.${ext}`);
  let bytes = await readFile(file).catch(() => null);
  if (!bytes) {
    bytes = await limited(async () => {
      const url = `${BASE}/${layer}/${z}/${x}/${y}.${ext}`;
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
    const part = `${file}.${process.pid}-${scratch++}`; // two bakes may want the same tile
    await writeFile(part, bytes);
    await rename(part, file);
  }
  return bytes;
}

type Tick = () => void;

async function loadLayer(mosaic: TileMosaic, layer: string, tick?: Tick): Promise<number> {
  const jobs: Promise<number>[] = [];
  for (let ty = mosaic.y0; ty < mosaic.y0 + mosaic.rows; ty++) {
    for (let tx = mosaic.x0; tx < mosaic.x0 + mosaic.cols; tx++) {
      jobs.push(fetchTile(layer, mosaic.zoom, tx, ty).then((t) => { tick?.(); return t ? mosaic.fillTile(tx, ty, t) : 0; }));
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

export interface Baked { meta: TerrainMeta; grid: Float32Array; context: Float32Array }

/** Composite the three elevation layers, best first, hiding the height step where one takes over from another. */
async function composite(bbox: BBox, tick?: Tick): Promise<{ fine: TileMosaic; a: number; b: number; c: number; datum: number }> {
  const fine = mosaicFor(bbox, 15);
  const total = fine.data.length;
  const a = await loadLayer(fine, 'dem5a_png', tick);
  let b = 0;
  let c = 0;
  let datum = 0;
  if (a < total) {
    const second = mosaicFor(bbox, 15);
    await loadLayer(second, 'dem5b_png', tick);
    b = blendSeams(fine, second.data).filled;
  } else for (let i = 0; i < fine.cols * fine.rows; i++) tick?.();
  const coarse = mosaicFor(bbox, 14);
  if (a + b < total) {
    await loadLayer(coarse, 'dem_png', tick);
    const third = new TileMosaic(fine.zoom, fine.x0, fine.y0, fine.cols, fine.rows);
    fillFromCoarser(third, coarse);
    const r = blendSeams(fine, third.data);
    c = r.filled;
    datum = r.shift;
  } else for (let i = 0; i < coarse.cols * coarse.rows; i++) tick?.();
  return { fine, a, b, c, datum };
}

/** Heights at any point of a box. */
export async function heightLookup(b: BBox): Promise<(lat: number, lon: number) => number> {
  const { fine } = await composite(b);
  return (lat, lon) => { const t = latLonToTile(lat, lon, 15); const v = fine.sampleTile(t.x, t.y); return Number.isNaN(v) ? 0 : v; };
}

export async function bake(region: Region, progress?: (done: number, total: number) => void): Promise<Baked> {
  const { bbox } = region;
  const proj = new EnuProjection(region.origin);
  const cs = proj.toLatLon(-CONTEXT_RADIUS, CONTEXT_RADIUS);
  const cn = proj.toLatLon(CONTEXT_RADIUS, -CONTEXT_RADIUS);
  const ctx = mosaicFor({ south: cs.lat, west: cs.lon, north: cn.lat, east: cn.lon }, CONTEXT_ZOOM);
  const tiles = (m: TileMosaic) => m.cols * m.rows;
  const jobs = 2 * tiles(mosaicFor(bbox, 15)) + tiles(mosaicFor(bbox, 14)) + tiles(ctx);
  let done = 0;
  const tick = () => progress?.(++done, jobs);

  // Backdrop: the real surrounding mountains at low resolution. Sea and lake voids become the regional minimum.
  const [{ fine, a, b, c, datum }] = await Promise.all([composite(bbox, tick), loadLayer(ctx, 'dem_png', tick)]);
  const nw = proj.toLocal(bbox.north, bbox.west);
  const se = proj.toLocal(bbox.south, bbox.east);
  const width = Math.floor((se.x - nw.x) / CELL) + 1;
  const height = Math.floor((se.z - nw.z) / CELL) + 1;
  const grid = resample(fine, proj, width, height, CELL, nw.x, nw.z);
  let min = Infinity;
  let max = -Infinity;
  let voids = 0;
  for (const v of grid) {
    if (Number.isNaN(v)) { voids++; continue; }
    min = Math.min(min, v);
    max = Math.max(max, v);
  }
  if (voids > grid.length * 0.4) throw new Error(`${region.id}: GSI has no heights for most of this area`);
  if (voids) for (let i = 0; i < grid.length; i++) if (Number.isNaN(grid[i])) grid[i] = min; // lakes and sea
  const cSize = Math.floor((2 * CONTEXT_RADIUS) / CONTEXT_CELL) + 1;
  const context = resample(ctx, proj, cSize, cSize, CONTEXT_CELL, -CONTEXT_RADIUS, -CONTEXT_RADIUS);
  for (let i = 0; i < context.length; i++) if (Number.isNaN(context[i])) context[i] = min;

  const total = fine.data.length;
  const meta: TerrainMeta = {
    id: region.id, name: region.name, width, height, cellSize: CELL, originX: nw.x, originZ: nw.z,
    origin: region.origin, minElevation: min, maxElevation: max,
    source: 'GSI DEM5A / DEM5B / DEM10B', attribution: GSI_ATTRIBUTION,
    coverage: { dem5a: a / total, dem5b: b / total, dem10b: c / total }, datumShift: Number(datum.toFixed(3)),
    context: { file: `${region.id}.context.f32`, width: cSize, height: cSize, cellSize: CONTEXT_CELL, originX: -CONTEXT_RADIUS, originZ: -CONTEXT_RADIUS },
  };
  return { meta, grid, context };
}

/** Write a baked region; the metadata goes last, so its presence means the rest is complete. */
export async function save(dir: string, { meta, grid, context }: Baked): Promise<void> {
  await mkdir(dir, { recursive: true });
  const put = async (name: string, data: Uint8Array | string) => {
    const part = path.join(dir, `${name}.${process.pid}-${scratch++}`);
    await writeFile(part, data);
    await rename(part, path.join(dir, name));
  };
  await put(`${meta.id}.f32`, new Uint8Array(grid.buffer, grid.byteOffset, grid.byteLength));
  await put(meta.context!.file, new Uint8Array(context.buffer, context.byteOffset, context.byteLength));
  await put(`${meta.id}.meta.json`, JSON.stringify(meta, null, 2) + '\n');
}

export function describe({ meta }: Baked): string {
  const pct = (n: number) => `${(100 * n).toFixed(1)}%`;
  const c = meta.coverage!;
  return `${meta.id}: ${meta.width}x${meta.height} @ ${meta.cellSize} m, ${meta.minElevation.toFixed(0)}-${meta.maxElevation.toFixed(0)} m  [5A ${pct(c.dem5a)}, 5B ${pct(c.dem5b)}, 10B ${pct(c.dem10b)}, datum step ${meta.datumShift!.toFixed(2)} m]`;
}
