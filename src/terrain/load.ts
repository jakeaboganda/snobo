import type { TerrainMeta } from '../geo/regions.ts';
import type { HeightGrid } from './DemTerrainField.ts';
import type { BakedTerrain } from './Mountain.ts';

export function gridFromBuffer(buf: ArrayBuffer, m: Pick<TerrainMeta, 'width' | 'height' | 'cellSize' | 'originX' | 'originZ'>): HeightGrid {
  if (buf.byteLength !== m.width * m.height * 4) {
    throw new Error(`Terrain size mismatch: expected ${m.width}x${m.height} float32, got ${buf.byteLength} bytes`);
  }
  const data = new Float32Array(buf);
  for (const v of data) if (!Number.isFinite(v)) throw new Error('Terrain contains NoData values');
  return { data, width: m.width, height: m.height, cellSize: m.cellSize, originX: m.originX, originZ: m.originZ };
}

const cache = new Map<string, Promise<BakedTerrain | null>>();

/** Load a baked region, or null when it has not been built (the dev server answers with HTML then). */
export function loadBaked(region: string): Promise<BakedTerrain | null> {
  let p = cache.get(region);
  if (!p) {
    p = fetchBaked(region).catch((err) => {
      console.warn(`Baked terrain "${region}" unavailable:`, err);
      return null;
    });
    cache.set(region, p);
  }
  return p;
}

async function fetchBaked(region: string): Promise<BakedTerrain | null> {
  const base = `${import.meta.env.BASE_URL}terrain/`;
  const res = await fetch(`${base}${region}.meta.json`);
  if (!res.ok || !res.headers.get('content-type')?.includes('json')) return null;
  const meta = (await res.json()) as TerrainMeta;
  const c = meta.context;
  const [main, ctx] = await Promise.all([
    fetch(`${base}${region}.f32`).then((r) => (r.ok ? r.arrayBuffer() : null)),
    c ? fetch(`${base}${c.file}`).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null) : null,
  ]);
  if (!main) return null;
  return {
    meta,
    grid: gridFromBuffer(main, meta),
    context: c && ctx && ctx.byteLength === c.width * c.height * 4 ? gridFromBuffer(ctx, c) : null,
  };
}
