import type { TerrainMeta } from '../geo/regions.ts';
import { metersPerDegLon, METERS_PER_DEG_LAT } from '../geo/projection.ts';
import type { Course } from './courses.ts';
import { COURSES } from './courses.ts';
import { DemTerrainField, type HeightGrid } from './DemTerrainField.ts';
import { gridFromBuffer } from './load.ts';
import type { BakedTerrain } from './Mountain.ts';

/** What a PNG heightmap cannot tell us about itself. */
export interface PngScale { cellSize: number; minElevation: number; maxElevation: number }
export interface ImportedTerrain { course: Course; baked: BakedTerrain }

const MAX_DIM = 1100;

export async function importTerrain(files: File[], askScale: (name: string) => Promise<PngScale | null>): Promise<ImportedTerrain | null> {
  const find = (re: RegExp) => files.find((f) => re.test(f.name));
  const f32 = find(/(?<!\.context)\.f32$/i);
  const tif = find(/\.tiff?$/i);
  const png = find(/\.png$/i);
  if (f32) {
    const metaFile = find(/\.meta\.json$/i) ?? find(/\.json$/i);
    if (!metaFile) throw new Error('Select the .meta.json file together with the .f32 file.');
    const meta = JSON.parse(await metaFile.text()) as TerrainMeta;
    for (const k of ['width', 'height', 'cellSize', 'originX', 'originZ'] as const) {
      if (typeof meta[k] !== 'number') throw new Error(`The metadata file has no valid "${k}".`);
    }
    return finish(meta.name || f32.name, gridFromBuffer(await f32.arrayBuffer(), meta), meta.attribution);
  }
  if (tif) return finish(tif.name.replace(/\.tiff?$/i, ''), await readGeoTiff(await tif.arrayBuffer()));
  if (png) {
    const { decode } = await import('fast-png');
    const img = decode(await png.arrayBuffer());
    if (img.depth !== 16) throw new Error(`Heightmap PNGs must be 16-bit; this one is ${img.depth}-bit.`);
    const scale = await askScale(png.name);
    if (!scale) return null;
    const n = img.width * img.height;
    const data = new Float32Array(n);
    const span = scale.maxElevation - scale.minElevation;
    for (let i = 0; i < n; i++) data[i] = scale.minElevation + (img.data[i * img.channels] / 65535) * span;
    return finish(png.name.replace(/\.png$/i, ''), resample(data, img.width, img.height, scale.cellSize, scale.cellSize));
  }
  throw new Error('Unsupported files. Use .f32 with .meta.json, a GeoTIFF, or a 16-bit PNG.');
}

async function readGeoTiff(buffer: ArrayBuffer): Promise<HeightGrid> {
  const { fromArrayBuffer } = await import('geotiff');
  const image = await (await fromArrayBuffer(buffer)).getImage();
  const w = image.getWidth();
  const h = image.getHeight();
  const raster = (await image.readRasters({ samples: [0], interleave: true })) as unknown as ArrayLike<number>;
  const nodata = image.getGDALNoData();
  const data = new Float32Array(w * h);
  for (let i = 0; i < data.length; i++) {
    const v = raster[i];
    data[i] = v === nodata || !Number.isFinite(v) || v < -500 || v > 9000 ? NaN : v;
  }
  fillHoles(data, w);
  const [rx, ry] = image.getResolution();
  let dx = Math.abs(rx);
  let dz = Math.abs(ry);
  // Judge degrees by magnitude: exporters often mislabel projected grids as geographic.
  if (dx < 0.02 && dz < 0.02) {
    const [, south, , north] = image.getBoundingBox();
    dx *= metersPerDegLon((south + north) / 2);
    dz *= METERS_PER_DEG_LAT;
  }
  return resample(data, w, h, dx, dz);
}

/** Grow valid neighbours into NoData holes. */
function fillHoles(d: Float32Array, w: number): void {
  let holes: number[] = [];
  for (let i = 0; i < d.length; i++) if (Number.isNaN(d[i])) holes.push(i);
  if (holes.length === d.length) throw new Error('The heightmap has no valid elevations.');
  while (holes.length) {
    const next: number[] = [];
    const filled: [number, number][] = [];
    for (const i of holes) {
      const x = i % w;
      let sum = 0;
      let n = 0;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j >= 0 && j < d.length && !Number.isNaN(d[j])) { sum += d[j]; n++; }
      }
      if (n) filled.push([i, sum / n]);
      else next.push(i);
    }
    for (const [i, v] of filled) d[i] = v;
    holes = next;
  }
}

/** Bilinear resample to square cells, centred on the origin. */
function resample(d: Float32Array, w: number, h: number, dx: number, dz: number): HeightGrid {
  const sx = (w - 1) * dx;
  const sz = (h - 1) * dz;
  if (!(sx > 200 && sz > 200)) throw new Error(`The heightmap covers only ${Math.round(sx)} × ${Math.round(sz)} m. At least 200 m each way is needed.`);
  const cellSize = Math.max(2, Math.min(dx, dz), sx / MAX_DIM, sz / MAX_DIM);
  const width = Math.floor(sx / cellSize) + 1;
  const height = Math.floor(sz / cellSize) + 1;
  const data = new Float32Array(width * height);
  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      const gx = Math.min(w - 1.001, (c * cellSize) / dx);
      const gz = Math.min(h - 1.001, (r * cellSize) / dz);
      const x = Math.floor(gx);
      const z = Math.floor(gz);
      const u = gx - x;
      const v = gz - z;
      const i = z * w + x;
      data[r * width + c] = (d[i] * (1 - u) + d[i + 1] * u) * (1 - v) + (d[i + w] * (1 - u) + d[i + w + 1] * u) * v;
    }
  }
  return { data, width, height, cellSize, originX: -sx / 2, originZ: -sz / 2 };
}

/** Trace a skiable fall line: steepest descent with momentum, keeping the best vertical drop. */
export function traceRun(grid: HeightGrid): { x: number; z: number }[] {
  // Block-average to ~20 m so the line follows the mountain rather than its bumps.
  const k = Math.max(1, Math.round(20 / grid.cellSize));
  const w = Math.floor(grid.width / k);
  const h = Math.floor(grid.height / k);
  if (w < 6 || h < 6) throw new Error('The heightmap is too small to lay a run on.');
  const coarse = new Float32Array(w * h);
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      let sum = 0;
      for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) sum += grid.data[(r * k + j) * grid.width + c * k + i];
      coarse[r * w + c] = sum / (k * k);
    }
  }
  const half = ((k - 1) / 2) * grid.cellSize;
  const field = new DemTerrainField({ data: coarse, width: w, height: h, cellSize: grid.cellSize * k, originX: grid.originX + half, originZ: grid.originZ + half });
  const s = { h: 0, hx: 0, hz: 0 };
  let best: { x: number; z: number }[] = [];
  let bestScore = 0;
  const MARGIN = Math.min(70, (field.maxX - field.minX) * 0.12, (field.maxZ - field.minZ) * 0.12);
  for (let j = 1; j < 18; j++) {
    for (let i = 1; i < 18; i++) {
      let x = field.minX + ((field.maxX - field.minX) * i) / 18;
      let z = field.minZ + ((field.maxZ - field.minZ) * j) / 18;
      if (!field.contains(x, z, MARGIN)) continue;
      const line = [{ x, z }];
      const top = field.getHeightAt(x, z);
      let dx = 0;
      let dz = 0;
      let steep = 0;
      for (let n = 0; n < 62; n++) {
        field.sample(x, z, s);
        const g = Math.hypot(s.hx, s.hz);
        if (g < 0.07) break;
        steep += Math.max(0, g - 0.6); // discourage cliffs
        dx = dx * 0.6 - (s.hx / g) * 0.4;
        dz = dz * 0.6 - (s.hz / g) * 0.4;
        const l = Math.hypot(dx, dz) || 1;
        x += (dx / l) * 35;
        z += (dz / l) * 35;
        if (!field.contains(x, z, MARGIN)) break;
        line.push({ x, z });
      }
      const last = line[line.length - 1];
      const score = (top - field.getHeightAt(last.x, last.z)) / (1 + steep * 0.5);
      if (line.length >= 6 && score > bestScore) { bestScore = score; best = line; }
    }
  }
  if (!best.length) throw new Error('No downhill line of at least 200 m was found on this terrain.');
  return best;
}

function finish(name: string, grid: HeightGrid, attribution?: string): ImportedTerrain {
  const line = traceRun(grid);
  const id = `import-${name.toLowerCase().replace(/[^\w]+/g, '-')}`;
  return {
    baked: { grid, context: null, meta: null },
    course: {
      ...COURSES[0], id, region: id, resort: attribution ? `Imported. ${attribution}` : 'Imported heightmap', title: name, titleJp: 'インポート',
      focus: 'The run follows the best natural fall line found on this terrain.', halfWidth: 20, points: line.map((p) => [p.x, p.z, 0]),
    },
  };
}
